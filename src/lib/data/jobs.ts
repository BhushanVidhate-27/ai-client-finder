import { randomUUID } from "node:crypto";
import { getDb, withTransaction } from "@/lib/data/db";

export type JobStatus =
  | "queued"
  | "running"
  | "paused"
  | "stopping"
  | "stopped"
  | "interrupted"
  | "completed"
  | "failed";

export type JobType =
  | "campaign_discovery"
  | "contact_discovery"
  | "research"
  | "website_generation"
  | "deployment"
  | "outreach_safety"
  | "campaign_orchestration"
  | "lead_update";

export interface AgentJobRow {
  id: string;
  type: JobType | string;
  campaignId: string | null;
  leadId: string | null;
  status: JobStatus;
  progress: number;
  currentStep: string | null;
  startedAt: string | null;
  completedAt: string | null;
  stoppedAt: string | null;
  error: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface JobUpdate {
  status?: JobStatus;
  progress?: number;
  currentStep?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  stoppedAt?: string | null;
  error?: string | null;
}

type StoredRow = Record<string, unknown>;

function parseStored(row: StoredRow): AgentJobRow {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(String(row.metadata_json ?? "{}"));
    if (parsed && typeof parsed === "object") {
      metadata = parsed as Record<string, unknown>;
    }
  } catch {
    metadata = {};
  }

  return {
    id: String(row.id),
    type: String(row.type),
    campaignId: row.campaign_id ? String(row.campaign_id) : null,
    leadId: row.lead_id ? String(row.lead_id) : null,
    status: String(row.status) as JobStatus,
    progress: Number(row.progress ?? 0),
    currentStep: row.current_step ? String(row.current_step) : null,
    startedAt: row.started_at ? String(row.started_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    stoppedAt: row.stopped_at ? String(row.stopped_at) : null,
    error: row.error ? String(row.error) : null,
    metadata,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function createJob(input: {
  type: JobType | string;
  campaignId?: string | null;
  leadId?: string | null;
  metadata?: Record<string, unknown>;
}): AgentJobRow {
  const db = getDb();
  const now = new Date().toISOString();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO agent_jobs (
       id, type, campaign_id, lead_id, status, progress, current_step,
       metadata_json, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'queued', 0, NULL, ?, ?, ?)`,
  ).run(
    id,
    input.type,
    input.campaignId ?? null,
    input.leadId ?? null,
    JSON.stringify(input.metadata ?? {}),
    now,
    now,
  );
  return getJob(id)!;
}

const ACTIVE_CAMPAIGN_STATES = "('queued', 'running', 'paused', 'stopping')";

export const CAMPAIGN_HEARTBEAT_MS = 15_000;
const CAMPAIGN_HEARTBEAT_MAX_AGE_MS = 45_000;
export type CampaignExecutionGuard = "idle" | "recent_signal" | "needs_review";

/**
 * Operator visibility only. An expired/missing signal is not proof that an
 * in-flight deployment stopped, so this never releases a claim.
 */
export function getCampaignExecutionGuard(campaignId: string, now = Date.now()): CampaignExecutionGuard {
  const rows = getDb().prepare(
    `SELECT campaign_heartbeat_at FROM agent_jobs WHERE campaign_id = ?
     AND type = 'campaign_orchestration' AND status IN ${ACTIVE_CAMPAIGN_STATES}
     LIMIT 2`,
  ).all(campaignId);
  if (!rows.length) return "idle";
  const heartbeat = rows[0].campaign_heartbeat_at;
  if (rows.length !== 1 || typeof heartbeat !== "number" || !Number.isSafeInteger(heartbeat) ||
      heartbeat < 0 || heartbeat > now || now - heartbeat >= CAMPAIGN_HEARTBEAT_MAX_AGE_MS) {
    return "needs_review";
  }
  return "recent_signal";
}

export function renewCampaignHeartbeat(jobId: string, now = Date.now()): boolean {
  return Number(getDb().prepare(
    `UPDATE agent_jobs SET campaign_heartbeat_at = ? WHERE id = ?
     AND type = 'campaign_orchestration' AND campaign_heartbeat_at IS NOT NULL
     AND campaign_heartbeat_at <= ? AND status IN ${ACTIVE_CAMPAIGN_STATES}`,
  ).run(now, jobId, now).changes) === 1;
}


/** Claim an execution in one SQLite write, even across independent processes. */
export function tryStartCampaignExecutionJob(
  campaignId: string,
  metadata: Record<string, unknown>,
): AgentJobRow | null {
  const db = getDb();
  const now = new Date().toISOString();
  const id = randomUUID();
  const result = db.prepare(
    `INSERT INTO agent_jobs (
       id, type, campaign_id, status, progress, current_step, started_at,
       metadata_json, created_at, updated_at, campaign_heartbeat_at
     )
     SELECT ?, 'campaign_orchestration', ?, 'running', 0, 'starting', ?, ?, ?, ?, ?
     WHERE NOT EXISTS (
       SELECT 1 FROM agent_jobs WHERE campaign_id = ?
       AND type = 'campaign_orchestration' AND status IN ${ACTIVE_CAMPAIGN_STATES}
     )`,
  ).run(id, campaignId, now, JSON.stringify(metadata), now, now, Date.now(), campaignId);
  return Number(result.changes) === 1 ? getJob(id)! : null;
}

export function hasOtherActiveCampaignExecution(
  campaignId: string,
  owningJobId: string,
): boolean {
  return Boolean(getDb().prepare(
    `SELECT 1 FROM agent_jobs WHERE campaign_id = ? AND id <> ?
     AND type = 'campaign_orchestration' AND status IN ${ACTIVE_CAMPAIGN_STATES}
     LIMIT 1`,
  ).get(campaignId, owningJobId));
}

// --------------------- operator reconciliation (Prompt 4) --------------------
//
// A worker that disappears during a deployment leaves its campaign_orchestration
// row in an active state forever, because `interruptStaleJobs` deliberately
// never touches campaign claims. The guard above reports that as `needs_review`
// but never releases it: an expired or missing signal is not proof that an
// in-flight run stopped. These helpers are the controlled release path — they
// only ever act on claims that are *provably* stale, they never start, retry or
// resubmit anything, and every release is reported as evidence for the operator.

export type CampaignClaimReason =
  /** Heartbeat present but younger than the review window: a worker may live. */
  | "live"
  /** Heartbeat absent (legacy row) and untouched for the review window. */
  | "missing"
  /** Heartbeat present and at least the review window old. */
  | "stale"
  /** Heartbeat present but unreadable; staleness cannot be proven. */
  | "invalid";

export interface CampaignClaimEvidence {
  jobId: string;
  status: JobStatus;
  reason: CampaignClaimReason;
  heartbeatAt: number | null;
  heartbeatAgeMs: number | null;
  updatedAt: string;
}

export class CampaignReconciliationBlocked extends Error {
  constructor(message: string, public readonly claims: CampaignClaimEvidence[]) {
    super(message);
    this.name = "CampaignReconciliationBlocked";
  }
}

const CAMPAIGN_CLAIM_SELECT = `
  SELECT id, status, campaign_heartbeat_at, updated_at FROM agent_jobs
  WHERE campaign_id = ? AND type = 'campaign_orchestration'
    AND status IN ${ACTIVE_CAMPAIGN_STATES}
  ORDER BY created_at, id`;

function classifyCampaignClaim(
  row: Record<string, unknown>,
  now: number,
): CampaignClaimEvidence {
  const raw = row.campaign_heartbeat_at;
  const updatedAt = String(row.updated_at);
  const touchedAt = Date.parse(updatedAt);
  const touchedAge = Number.isFinite(touchedAt) ? now - touchedAt : Number.NaN;
  let heartbeatAt: number | null = null;
  let heartbeatAgeMs: number | null = null;
  let reason: CampaignClaimReason;

  if (raw === null || raw === undefined) {
    // Legacy rows predate the heartbeat column; a recently touched one may be
    // a claim that was only just created, so treat it as live until it ages.
    reason = !Number.isFinite(touchedAge) ? "invalid"
      : touchedAge < CAMPAIGN_HEARTBEAT_MAX_AGE_MS ? "live"
        : "missing";
  } else if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) {
    heartbeatAt = raw;
    heartbeatAgeMs = now - raw;
    // A future timestamp is not stale either: it cannot be renewed and may
    // belong to a worker whose clock has not caught up yet.
    reason = heartbeatAgeMs < CAMPAIGN_HEARTBEAT_MAX_AGE_MS ? "live" : "stale";
  } else {
    reason = "invalid";
  }

  return {
    jobId: String(row.id),
    status: String(row.status) as JobStatus,
    reason,
    heartbeatAt,
    heartbeatAgeMs,
    updatedAt,
  };
}

/** Read-only evidence for the operator. Never releases, retries or contacts anything. */
export function inspectCampaignExecutionClaims(
  campaignId: string,
  now = Date.now(),
): CampaignClaimEvidence[] {
  const rows = getDb().prepare(CAMPAIGN_CLAIM_SELECT).all(campaignId) as Array<Record<string, unknown>>;
  return rows.map((row) => classifyCampaignClaim(row, now));
}

export function isReleasableClaim(claim: CampaignClaimEvidence): boolean {
  return claim.reason === "stale" || claim.reason === "missing";
}

/**
 * Releases every provably orphaned campaign execution claim in one guarded
 * write. All-or-nothing: if a single claim still carries a live, unreadable or
 * just-touched signal, nothing is released and the evidence is thrown back.
 *
 * Preconditions (enforced by the authenticated route): the campaign is stopped,
 * so releasing a claim can never race a second execution into the same run.
 * The statement re-checks staleness in its WHERE clause, so a claim that is
 * renewed between the read and the write is skipped and the whole release is
 * rolled back instead of half-applied.
 */
export function reconcileOrphanedCampaignExecution(
  campaignId: string,
  now = Date.now(),
): CampaignClaimEvidence[] {
  return withTransaction(() => {
    const claims = inspectCampaignExecutionClaims(campaignId, now);
    if (claims.length === 0) {
      throw new CampaignReconciliationBlocked(
        "No active execution claim is holding this campaign.",
        claims,
      );
    }
    const blocking = claims.filter((claim) => !isReleasableClaim(claim));
    if (blocking.length > 0) {
      throw new CampaignReconciliationBlocked(
        blocking.some((claim) => claim.reason === "invalid")
          ? "An execution claim has an unreadable heartbeat. Preserve the database and inspect it before any recovery."
          : "A recent worker signal is present, so a live execution may still be running. Nothing was released.",
        claims,
      );
    }

    const releasedAt = new Date(now).toISOString();
    const cutoff = now - CAMPAIGN_HEARTBEAT_MAX_AGE_MS;
    const result = getDb().prepare(
      `UPDATE agent_jobs
         SET status = 'interrupted', current_step = ?, stopped_at = ?, error = ?, updated_at = ?
       WHERE campaign_id = ? AND type = 'campaign_orchestration'
         AND status IN ${ACTIVE_CAMPAIGN_STATES}
         AND ((campaign_heartbeat_at IS NOT NULL AND campaign_heartbeat_at <= ?)
           OR (campaign_heartbeat_at IS NULL AND updated_at <= ?))`,
    ).run(
      "execution claim released by operator reconciliation",
      releasedAt,
      "Orphaned campaign execution released after operator review; no provider call or retry was made.",
      releasedAt,
      campaignId,
      cutoff,
      new Date(cutoff).toISOString(),
    );
    if (Number(result.changes) !== claims.length) {
      throw new CampaignReconciliationBlocked(
        "The execution claims changed while reconciling. Refresh and review them again.",
        claims,
      );
    }
    return claims;
  });
}

export function getJob(id: string): AgentJobRow | null {
  const row = getDb().prepare("SELECT * FROM agent_jobs WHERE id = ?").get(id);
  return row ? parseStored(row) : null;
}

export function listJobs(limit = 50): AgentJobRow[] {
  const rows = getDb()
    .prepare("SELECT * FROM agent_jobs ORDER BY created_at DESC LIMIT ?")
    .all(limit) as StoredRow[];
  return rows.map(parseStored);
}

export function listJobsByLead(leadId: string): AgentJobRow[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM agent_jobs WHERE lead_id = ? ORDER BY created_at DESC LIMIT 50",
    )
    .all(leadId) as StoredRow[];
  return rows.map(parseStored);
}

export function listJobsByCampaign(
  campaignId: string,
  limit = 50,
): AgentJobRow[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM agent_jobs WHERE campaign_id = ? ORDER BY created_at DESC LIMIT ?",
    )
    .all(campaignId, limit) as StoredRow[];
  return rows.map(parseStored);
}

/** Statuses that indicate a job is still being actively executed. */
export function isActiveJobStatus(status: string): boolean {
  return (
    status === "running" ||
    status === "stopping" ||
    status === "paused" ||
    status === "queued"
  );
}

export function updateJob(id: string, patch: JobUpdate): AgentJobRow | null {
  const allowedFields: Array<keyof JobUpdate> = [
    "status",
    "progress",
    "currentStep",
    "startedAt",
    "completedAt",
    "stoppedAt",
    "error",
  ];
  const sets = allowedFields
    .filter((field) => patch[field] !== undefined)
    .map((field) => `${fieldToColumn(field)} = ?`);
  if (sets.length === 0) return getJob(id);

  const params: unknown[] = allowedFields
    .filter((field) => patch[field] !== undefined)
    .map((field) => patch[field]!);
  params.push(new Date().toISOString(), id);

  getDb()
    .prepare(
      `UPDATE agent_jobs SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`,
    )
    .run(...params);
  return getJob(id);
}

/**
 * Merges a patch into the job's metadata_json column. Only the keys present in
 * `patch` are written; all other metadata is preserved. This is the only safe
 * way to write structured agent data without touching the fixed columns.
 */
export function updateJobMetadata(
  id: string,
  patch: Record<string, unknown>,
): AgentJobRow | null {
  const job = getJob(id);
  if (!job) return null;

  const merged = { ...job.metadata, ...patch };
  getDb()
    .prepare(
      `UPDATE agent_jobs SET metadata_json = ?, updated_at = ? WHERE id = ?`,
    )
    .run(JSON.stringify(merged), new Date().toISOString(), id);
  return getJob(id);
}

function fieldToColumn(field: keyof JobUpdate): string {
  switch (field) {
    case "currentStep":
      return "current_step";
    case "startedAt":
      return "started_at";
    case "completedAt":
      return "completed_at";
    case "stoppedAt":
      return "stopped_at";
    default:
      return field;
  }
}

/**
 * Atomically moves a job from one of the allowed source states to a target
 * state with a single UPDATE ... WHERE id AND status IN (...) statement.
 * Returns true when exactly one row was updated, false when the job was not
 * in a permitted state (e.g. already claimed by a concurrent retry).
 */
export function tryTransitionJobStatus(
  id: string,
  allowedFrom: readonly JobStatus[],
  to: JobStatus,
  patch?: Omit<JobUpdate, "status">,
): boolean {
  const sets = ["status = ?"];
  const values: unknown[] = [to];

  const columns: Array<keyof Omit<JobUpdate, "status">> = [
    "progress",
    "currentStep",
    "startedAt",
    "completedAt",
    "stoppedAt",
    "error",
  ];
  for (const field of columns) {
    if (patch?.[field] !== undefined) {
      sets.push(`${fieldToColumn(field)} = ?`);
      values.push(patch[field]);
    }
  }
  values.push(new Date().toISOString(), id);

  const placeholders = allowedFrom.map(() => "?").join(", ");
  const result = getDb()
    .prepare(
      `UPDATE agent_jobs
       SET ${sets.join(", ")}, updated_at = ?
       WHERE id = ? AND status IN (${placeholders})`,
    )
    .run(...values, ...allowedFrom);

  return Number(result.changes) === 1;
}

/**
 * Legacy recovery for non-campaign jobs. Starting another server does not
 * prove a campaign worker is dead or that an external deployment did not run.
 * Never remove a campaign's durable execution guard through this sweep.
 */
export function interruptStaleJobs(): number {
  const now = new Date().toISOString();
  const result = getDb().prepare(
    `UPDATE agent_jobs SET
       status = 'interrupted',
       current_step = 'interrupted',
       stopped_at = ?,
       error = 'Server restarted; job interrupted.',
       updated_at = ?
     WHERE status IN ('running', 'stopping') AND type <> 'campaign_orchestration'`,
  ).run(now, now);
  return Number(result.changes);
}

let stateCheckedOnce = false;

/**
 * Idempotent per-process check that marks stale jobs as interrupted. Safe to
 * call on every request; performs a single cheap UPDATE when there is nothing
 * stale and is a no-op on subsequent calls within the same process.
 */
export function ensureJobStateFresh(): number {
  if (!stateCheckedOnce) {
    stateCheckedOnce = true;
    return interruptStaleJobs();
  }
  return 0;
}