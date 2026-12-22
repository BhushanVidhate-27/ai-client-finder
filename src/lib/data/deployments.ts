import { randomUUID } from "node:crypto";
import { getDb, withTransaction } from "@/lib/data/db";
import { isHttpsDeploymentUrl } from "@/lib/deployment/service";
import type { DeploymentProviderId, DeploymentStatus } from "@/lib/deployment/types";

// ---------------------------------------------------------------------------
// Deployment record persistence (Step 13)
// ---------------------------------------------------------------------------

export const DEPLOYMENT_STATUSES: readonly DeploymentStatus[] = [
  "pending",
  "validating",
  "uploading",
  "building",
  "deploying",
  "ready",
  "failed",
  "cancelled",
];

export const ACTIVE_DEPLOYMENT_STATUSES: readonly DeploymentStatus[] = [
  "pending",
  "validating",
  "uploading",
  "building",
  "deploying",
];

export function isActiveDeploymentStatus(status: string): status is DeploymentStatus {
  return (ACTIVE_DEPLOYMENT_STATUSES as readonly string[]).includes(status);
}

export interface DeploymentRecord {
  id: string;
  websiteProjectId: string;
  leadId: string;
  websiteVersionId: string;
  version: number;
  provider: DeploymentProviderId;
  status: DeploymentStatus;
  providerDeploymentId: string | null;
  deploymentUrl: string | null;
  jobId: string | null;
  artifactHash: string | null;
  failureReason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/**
 * Once a real provider could have received work, local failure/stop does not
 * establish a safe terminal state. Legacy active rows get the same protection.
 */
export function needsDeploymentProviderConfirmation(
  record: Pick<DeploymentRecord, "provider" | "status">,
): boolean {
  return record.provider !== "mock" &&
    ["uploading", "building", "deploying"].includes(record.status);
}

export class DeploymentReconciliationRequired extends Error {
  constructor() {
    super("Provider outcome needs reconciliation before cancelling or retrying this deployment.");
    this.name = "DeploymentReconciliationRequired";
  }
}

/** Permanently fence this record's submit tool before attempting the provider call. */
export function claimDeploymentSubmission(deploymentId: string): void {
  const result = getDb().prepare(
    `UPDATE deployments
     SET metadata_json = json_set(metadata_json, '$.submissionAttempted', 1), updated_at = ?
     WHERE id = ? AND provider <> 'mock' AND status = 'uploading'
       AND COALESCE(json_extract(metadata_json, '$.submissionAttempted'), 0) = 0`,
  ).run(new Date().toISOString(), deploymentId);
  if (Number(result.changes) !== 1) throw new DeploymentReconciliationRequired();
}

export interface DeploymentRecordPatch {
  status?: DeploymentStatus;
  providerDeploymentId?: string | null;
  deploymentUrl?: string | null;
  jobId?: string | null;
  artifactHash?: string | null;
  failureReason?: string | null;
  metadata?: Record<string, unknown>;
}

// ------------------------------ transitions --------------------------------

const LEGAL_DEPLOYMENT_TRANSITIONS: Record<string, readonly DeploymentStatus[]> = {
  pending: ["validating", "uploading", "failed", "cancelled"],
  validating: ["uploading", "failed", "cancelled"],
  uploading: ["building", "failed", "cancelled"],
  building: ["deploying", "failed", "cancelled"],
  deploying: ["ready", "failed", "cancelled"],
  ready: [],
  failed: [],
  cancelled: [],
};

export function isLegalDeploymentTransition(
  from: string,
  to: string,
): boolean {
  if (from === to) return true;
  return (LEGAL_DEPLOYMENT_TRANSITIONS[from] ?? []).includes(to as DeploymentStatus);
}

export class DeploymentTransitionError extends Error {
  constructor(from: string, to: string) {
    super(`Illegal deployment transition "${from}" -> "${to}".`);
    this.name = "DeploymentTransitionError";
  }
}

// ------------------------------ parsing ------------------------------------

type StoredRow = Record<string, unknown>;

function parseMetadata(json: unknown): Record<string, unknown> {
  if (typeof json !== "string" || !json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function parseRow(row: StoredRow): DeploymentRecord {
  return {
    id: String(row.id),
    websiteProjectId: String(row.website_project_id),
    leadId: String(row.lead_id),
    websiteVersionId: String(row.website_version_id),
    version: Number(row.version),
    provider: String(row.provider) as DeploymentProviderId,
    status: String(row.status) as DeploymentStatus,
    providerDeploymentId: row.provider_deployment_id
      ? String(row.provider_deployment_id)
      : null,
    deploymentUrl: row.deployment_url ? String(row.deployment_url) : null,
    jobId: row.job_id ? String(row.job_id) : null,
    artifactHash: row.artifact_hash ? String(row.artifact_hash) : null,
    failureReason: row.failure_reason ? String(row.failure_reason) : null,
    metadata: parseMetadata(row.metadata_json),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function isUniqueViolation(error: unknown): boolean {
  const code =
    error && typeof error === "object" && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  return /UNIQUE|SQLITE_CONSTRAINT/i.test(code);
}

// ------------------------------ queries ------------------------------------

export function getDeploymentRecord(id: string): DeploymentRecord | null {
  const row = getDb()
    .prepare("SELECT * FROM deployments WHERE id = ?")
    .get(id);
  return row ? parseRow(row) : null;
}

export function listDeploymentRecordsByLead(
  leadId: string,
  limit = 100,
): DeploymentRecord[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM deployments WHERE lead_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .all(leadId, limit) as StoredRow[];
  return rows.map(parseRow);
}

export function listDeploymentRecordsByProject(
  websiteProjectId: string,
): DeploymentRecord[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM deployments WHERE website_project_id = ? ORDER BY created_at DESC",
    )
    .all(websiteProjectId) as StoredRow[];
  return rows.map(parseRow);
}

export function getActiveDeploymentForProject(
  websiteProjectId: string,
): DeploymentRecord | null {
  const statuses = ACTIVE_DEPLOYMENT_STATUSES.map(() => "?").join(", ");
  const row = getDb()
    .prepare(
      `SELECT * FROM deployments
       WHERE website_project_id = ? AND status IN (${statuses})
       ORDER BY created_at DESC LIMIT 1`,
    )
    .get(websiteProjectId, ...ACTIVE_DEPLOYMENT_STATUSES);
  return row ? parseRow(row) : null;
}

// ------------------------------ writes -------------------------------------

/**
 * Creates a pending deployment record. Runs in a transaction so the existence
 * check and the insert are atomic; the one-active-per-project partial unique
 * index is the backstop that makes racing starts deterministic.
 */
export function createDeploymentRecord(input: {
  websiteProjectId: string;
  leadId: string;
  websiteVersionId: string;
  version: number;
  provider: DeploymentProviderId;
  artifactHash: string;
  jobId?: string;
  metadata?: Record<string, unknown>;
}): DeploymentRecord {
  return withTransaction(() => {
    const db = getDb();
    const existing = getActiveDeploymentForProject(input.websiteProjectId);
    if (existing) {
      if (needsDeploymentProviderConfirmation(existing)) throw new DeploymentReconciliationRequired();
      throw new Error(
        `A deployment for this website project is already active (${existing.id}).`,
      );
    }

    const now = new Date().toISOString();
    const id = randomUUID();
    db.prepare(
      `INSERT INTO deployments (
         id, website_project_id, lead_id, website_version_id, version, provider,
         status, provider_deployment_id, deployment_url, job_id, artifact_hash,
         failure_reason, metadata_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?, NULL, ?, ?, ?)`,
    ).run(
      id,
      input.websiteProjectId,
      input.leadId,
      input.websiteVersionId,
      input.version,
      input.provider,
      input.jobId ?? null,
      input.artifactHash,
      JSON.stringify(input.metadata ?? {}),
      now,
      now,
    );

    return parseRow(db.prepare("SELECT * FROM deployments WHERE id = ?").get(id)!);
  });
}

/**
 * Applies a status/shape update to a deployment record with legal-transition
 * enforcement. Refuses to move a failed/cancelled/ready attempt backwards.
 */
export function updateDeploymentRecord(
  deploymentId: string,
  patch: DeploymentRecordPatch,
): DeploymentRecord {
  return withTransaction(() => {
    const db = getDb();
    const row = db
      .prepare("SELECT * FROM deployments WHERE id = ?")
      .get(deploymentId) as StoredRow | undefined;
    if (!row) {
      throw new Error(`Deployment "${deploymentId}" not found.`);
    }

    const from = String(row.status);
    const to = patch.status ? patch.status : from;
    if (patch.status && !isLegalDeploymentTransition(from, patch.status)) {
      throw new DeploymentTransitionError(from, patch.status);
    }

    if ((to === "failed" || to === "cancelled") && needsDeploymentProviderConfirmation(parseRow(row))) {
      throw new DeploymentReconciliationRequired();
    }

    const sets: string[] = [];
    const values: unknown[] = [];
    if (patch.providerDeploymentId !== undefined) {
      sets.push("provider_deployment_id = ?");
      values.push(patch.providerDeploymentId);
    }
    if (patch.deploymentUrl !== undefined) {
      sets.push("deployment_url = ?");
      values.push(patch.deploymentUrl);
    }
    if (patch.jobId !== undefined) {
      sets.push("job_id = ?");
      values.push(patch.jobId);
    }
    if (patch.artifactHash !== undefined) {
      sets.push("artifact_hash = ?");
      values.push(patch.artifactHash);
    }
    if (patch.failureReason !== undefined) {
      sets.push("failure_reason = ?");
      values.push(patch.failureReason);
    }
    if (to !== from) {
      sets.push("status = ?");
      values.push(to);
    }
    if (sets.length > 0) {
      const now = new Date().toISOString();
      values.push(now, deploymentId);
      db.prepare(
        `UPDATE deployments SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`,
      ).run(...values);
    }

    if (patch.metadata) {
      const current = db
        .prepare("SELECT metadata_json FROM deployments WHERE id = ?")
        .get(deploymentId) as StoredRow;
      const merged = { ...parseMetadata(current.metadata_json), ...patch.metadata };
      db.prepare("UPDATE deployments SET metadata_json = ? WHERE id = ?").run(
        JSON.stringify(merged),
        deploymentId,
      );
    }

    const finalRow = db
      .prepare("SELECT * FROM deployments WHERE id = ?")
      .get(deploymentId)!;
    return parseRow(finalRow);
  });
}

export function markDeploymentFailed(
  deploymentId: string,
  reason: string | null,
  metadata?: Record<string, unknown>,
): DeploymentRecord {
  return updateDeploymentRecord(deploymentId, {
    status: "failed",
    failureReason: reason,
    metadata,
  });
}

export function markDeploymentCancelled(
  deploymentId: string,
  metadata?: Record<string, unknown>,
): DeploymentRecord {
  return updateDeploymentRecord(deploymentId, {
    status: "cancelled",
    metadata,
  });
}

/** Returns true when an active deployment exists for the project. */
export function hasActiveDeploymentForProject(websiteProjectId: string): boolean {
  return getActiveDeploymentForProject(websiteProjectId) !== null;
}

// --------------------- operator reconciliation (Prompt 4) --------------------
//
// A non-mock submission that reaches `uploading` can be interrupted before the
// provider answer is recorded. The record then holds the site's deployment
// slot forever, because local failure is not provider evidence. These helpers
// are the controlled way out of that hold: they act only on the *persisted*
// provider run ID plus a verified status the operator obtained from the
// read-only status route, they never contact a provider, never submit
// anything, and every settle carries an audit entry written by the route.

export type DeploymentReconciliationState =
  /** No provider hold on this record (never submitted, mock, or terminal. */
  | "not_required"
  /** Submission attempted but no persisted run ID: the outcome is unverifiable. */
  | "awaiting_receipt"
  /** A persisted run ID exists; a verified terminal status can settle the hold. */
  | "resolvable"
  /** The record already reached a terminal state. */
  | "settled";

export interface DeploymentReconciliationEvidence {
  deploymentId: string;
  leadId: string;
  provider: DeploymentProviderId;
  status: DeploymentStatus;
  confirmationRequired: boolean;
  submissionAttempted: boolean;
  reviewRequired: boolean;
  providerDeploymentId: string | null;
  providerRef: string | null;
  deploymentUrl: string | null;
  updatedAt: string;
  /** What is still missing when the record cannot be reconciled yet. */
  requiredEvidence: string;
}

export class DeploymentReconciliationBlocked extends Error {
  constructor(
    message: string,
    public readonly evidence: DeploymentReconciliationEvidence,
  ) {
    super(message);
    this.name = "DeploymentReconciliationBlocked";
  }
}

export class DeploymentReconciliationConflict extends Error {
  constructor(
    message: string,
    public readonly evidence: DeploymentReconciliationEvidence,
  ) {
    super(message);
    this.name = "DeploymentReconciliationConflict";
  }
}

const DEPLOYMENT_STATUS_CHAIN: DeploymentStatus[] = [
  "pending",
  "validating",
  "uploading",
  "building",
  "deploying",
  "ready",
];

/**
 * Read-only evidence for the operator. Never adopts, releases, retries or
 * contacts a provider. `requiredEvidence` states exactly what is still
 * needed when the hold cannot be released yet.
 */
export function inspectDeploymentReconciliation(deploymentId: string): {
  state: DeploymentReconciliationState;
  evidence: DeploymentReconciliationEvidence;
} {
  const record = getDeploymentRecord(deploymentId);
  if (!record) throw new Error(`Deployment "${deploymentId}" not found.`);

  const submissionAttempted =
    record.metadata.submissionAttempted === 1 ||
    record.metadata.submissionAttempted === true;
  const reviewRequired = record.metadata.reviewRequired === true;
  const rawRef = record.metadata.providerRef;
  const providerRef =
    typeof rawRef === "string" && rawRef.trim() ? rawRef : null;

  let state: DeploymentReconciliationState;
  let requiredEvidence: string;
  if (["ready", "failed", "cancelled"].includes(record.status)) {
    state = "settled";
    requiredEvidence = `This attempt already reached ${record.status}; there is no hold to reconcile.`;
  } else if (!needsDeploymentProviderConfirmation(record)) {
    state = "not_required";
    requiredEvidence = record.provider === "mock"
      ? "Mock deployments use the local record only."
      : "No provider hold is active on this record; it never reached a real submission.";
  } else if (!record.providerDeploymentId) {
    state = "awaiting_receipt";
    requiredEvidence =
      "This attempt has no persisted provider run ID, so the provider outcome cannot be verified. " +
      "Locate the run ID in the hosting dashboard; until it is recorded here, the attempt stays blocked.";
  } else {
    state = "resolvable";
    requiredEvidence =
      `A verified status for run ${record.providerDeploymentId} is required: ` +
      "a matching ready receipt with a published HTTPS URL adopts it, a matching failed or " +
      "cancelled receipt releases it. Any other observation keeps the hold.";
  }

  return {
    state,
    evidence: {
      deploymentId: record.id,
      leadId: record.leadId,
      provider: record.provider,
      status: record.status,
      confirmationRequired: needsDeploymentProviderConfirmation(record),
      submissionAttempted,
      reviewRequired,
      providerDeploymentId: record.providerDeploymentId,
      providerRef,
      deploymentUrl: record.deploymentUrl,
      updatedAt: record.updatedAt,
      requiredEvidence,
    },
  };
}

/** A provider observation the operator verified via the read-only status route. */
export interface VerifiedProviderObservation {
  providerDeploymentId: string;
  providerStatus: DeploymentStatus;
  url?: string | null;
}

export interface ReconcileDeploymentInput {
  deploymentId: string;
  action: "adopt" | "release";
  observation: VerifiedProviderObservation;
  /** The record version the operator inspected; guards against concurrent edits. */
  expectedUpdatedAt: string;
  actor: string;
}

/**
 * Settles a held non-mock deployment from persisted identity plus a verified
 * provider observation. All-or-nothing inside one transaction:
 *
 *  - the record must still be held and unchanged since inspection (CAS);
 *  - the observation's run ID must equal the persisted run ID;
 *  - `adopt` requires a verified ready status with a published HTTPS URL;
 *  - `release` requires a verified terminal failed/cancelled status;
 *  - anything else throws `DeploymentReconciliationBlocked` with the evidence
 *    the operator still needs — uncertain state is never settled.
 *
 * This never calls a provider, never submits, and never clears the per-record
 * submission fence (`metadata.submissionAttempted`).
 */
export function reconcileDeploymentRecord(
  input: ReconcileDeploymentInput,
): DeploymentRecord {
  return withTransaction(() => {
    const record = getDeploymentRecord(input.deploymentId);
    if (!record) throw new Error(`Deployment "${input.deploymentId}" not found.`);
    const { state, evidence } = inspectDeploymentReconciliation(input.deploymentId);

    if (state === "awaiting_receipt") {
      throw new DeploymentReconciliationBlocked(
        "This submission has no provider run ID on record, so its outcome cannot be verified. Nothing was changed.",
        evidence,
      );
    }
    if (state !== "resolvable") {
      throw new DeploymentReconciliationBlocked(
        "There is no provider hold to reconcile on this record. Nothing was changed.",
        evidence,
      );
    }
    if (record.updatedAt !== input.expectedUpdatedAt) {
      throw new DeploymentReconciliationConflict(
        "This deployment changed since it was inspected. Refresh the local record and check the provider again.",
        evidence,
      );
    }
    if (input.observation.providerDeploymentId !== record.providerDeploymentId) {
      throw new DeploymentReconciliationBlocked(
        "The verified result does not match the persisted provider run ID. Nothing was changed.",
        evidence,
      );
    }

    let target: DeploymentStatus;
    if (input.action === "adopt") {
      if (input.observation.providerStatus !== "ready") {
        throw new DeploymentReconciliationBlocked(
          `The provider reports ${input.observation.providerStatus}, not a matching ready receipt. ` +
          "Adopting requires a verified ready status with a published URL.",
          evidence,
        );
      }
      if (!isHttpsDeploymentUrl(input.observation.url ?? null)) {
        throw new DeploymentReconciliationBlocked(
          "Adopting requires the published HTTPS URL from the verified ready receipt.",
          evidence,
        );
      }
      target = "ready";
    } else {
      if (
        input.observation.providerStatus !== "failed" &&
        input.observation.providerStatus !== "cancelled"
      ) {
        throw new DeploymentReconciliationBlocked(
          `The provider reports ${input.observation.providerStatus}. Only a terminal failed or ` +
          "cancelled receipt proves this attempt is abandoned; nothing was released.",
          evidence,
        );
      }
      target = input.observation.providerStatus;
    }

    // Transition legality follows the hop path of the transition map; the
    // write lands on the final state inside one transaction, so no
    // intermediate status is ever observable.
    if (input.action === "adopt") {
      const from = DEPLOYMENT_STATUS_CHAIN.indexOf(record.status);
      const to = DEPLOYMENT_STATUS_CHAIN.indexOf("ready");
      for (let i = from; i < to; i += 1) {
        if (!isLegalDeploymentTransition(DEPLOYMENT_STATUS_CHAIN[i], DEPLOYMENT_STATUS_CHAIN[i + 1])) {
          throw new DeploymentTransitionError(DEPLOYMENT_STATUS_CHAIN[i], DEPLOYMENT_STATUS_CHAIN[i + 1]);
        }
      }
    } else if (!isLegalDeploymentTransition(record.status, target)) {
      throw new DeploymentTransitionError(record.status, target);
    }

    const now = new Date().toISOString();
    const metadata = {
      ...record.metadata,
      reviewRequired: false,
      reconciliation: {
        action: input.action,
        actor: input.actor,
        at: now,
        providerStatus: input.observation.providerStatus,
        providerDeploymentId: record.providerDeploymentId,
      },
    };
    const result = getDb().prepare(
      `UPDATE deployments
         SET status = ?, deployment_url = ?, failure_reason = ?, metadata_json = ?, updated_at = ?
       WHERE id = ? AND status = ? AND updated_at = ?`,
    ).run(
      target,
      input.action === "adopt"
        ? (input.observation.url ?? null)
        : record.deploymentUrl,
      input.action === "adopt"
        ? null
        : `Released by operator reconciliation: provider confirmed ${input.observation.providerStatus} for run ${record.providerDeploymentId}.`,
      JSON.stringify(metadata),
      now,
      record.id,
      record.status,
      input.expectedUpdatedAt,
    );
    if (Number(result.changes) !== 1) {
      throw new DeploymentReconciliationConflict(
        "This deployment changed while reconciling. Refresh and review it again.",
        evidence,
      );
    }
    return getDeploymentRecord(record.id)!;
  });
}

/** Re-export used by tests to assert the DB-level guard is not bypassable. */
export function isUniqueViolationError(error: unknown): boolean {
  return isUniqueViolation(error);
}