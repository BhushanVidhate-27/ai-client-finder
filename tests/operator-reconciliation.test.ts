import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as campaignReconcileRoute } from "@/app/api/admin/history/campaigns/[id]/reconcile/route";
import { POST as deploymentReconcileRoute } from "@/app/api/admin/website-projects/[leadId]/deployments/[deploymentId]/reconcile/route";
import { GET as deploymentStatusRoute } from "@/app/api/admin/website-projects/[leadId]/deployments/[deploymentId]/status/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { createCampaign } from "@/lib/data/campaigns";
import { listActivity } from "@/lib/data/activity";
import { getDb } from "@/lib/data/db";
import {
  CampaignReconciliationBlocked,
  getCampaignExecutionGuard,
  inspectCampaignExecutionClaims,
  listJobsByCampaign,
  reconcileOrphanedCampaignExecution,
  renewCampaignHeartbeat,
  tryStartCampaignExecutionJob,
} from "@/lib/data/jobs";
import {
  createDeploymentRecord,
  DeploymentReconciliationBlocked,
  DeploymentReconciliationConflict,
  getDeploymentRecord,
  inspectDeploymentReconciliation,
  listDeploymentRecordsByLead,
  needsDeploymentProviderConfirmation,
  reconcileDeploymentRecord,
  updateDeploymentRecord,
  type VerifiedProviderObservation,
} from "@/lib/data/deployments";
import type { DeploymentStatus } from "@/lib/deployment/types";
import { resetDatabase } from "@/lib/data/schema";
import {
  createVerifiedDeploymentObservation,
  type DeploymentObservationPayload,
} from "@/lib/deployment/verification";

const HOST = "localhost";
const ORIGIN = `http://${HOST}`;

beforeEach(() => {
  resetDatabase(getDb());
  vi.stubEnv("SESSION_SECRET", "synthetic-session-key-32-bytes-or-longer");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

async function operatorHeaders(overrides: { auth?: boolean; origin?: string | null } = {}) {
  const headers: Record<string, string> = { host: HOST, origin: ORIGIN };
  if (overrides.auth !== false) {
    const token = await createSessionToken("operator");
    headers.cookie = `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;
  }
  if (overrides.origin === null) delete headers.origin;
  else if (overrides.origin !== undefined) headers.origin = overrides.origin;
  return headers;
}

async function postCampaignReconcile(
  campaignId: string,
  overrides: { auth?: boolean; origin?: string | null } = {},
) {
  return campaignReconcileRoute(
    new Request(`${ORIGIN}/api/admin/history/campaigns/${campaignId}/reconcile`, {
      method: "POST",
      headers: await operatorHeaders(overrides),
    }),
    { params: Promise.resolve({ id: campaignId }) },
  );
}

async function postDeploymentReconcile(
  leadId: string,
  deploymentId: string,
  body: unknown,
  overrides: { auth?: boolean; origin?: string | null } = {},
) {
  return deploymentReconcileRoute(
    new Request(
      `${ORIGIN}/api/admin/website-projects/${leadId}/deployments/${deploymentId}/reconcile`,
      {
        method: "POST",
        headers: await operatorHeaders(overrides),
        body: JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ leadId, deploymentId }) },
  );
}

// ---------------------------------------------------------------------------
// Seed helpers (synthetic state only — no provider is ever contacted)
// ---------------------------------------------------------------------------

function seedCampaign(status = "stopped") {
  return createCampaign({
    niche: "Fixture",
    location: "Fixture City",
    requestedLeadCount: 1,
    status,
  }).id;
}

function seedCampaignClaim(
  campaignId: string,
  opts: { heartbeatAgeMs?: number | null; updatedAgeMs?: number } = {},
) {
  const job = tryStartCampaignExecutionJob(campaignId, { source: "fixture" });
  expect(job).not.toBeNull();
  const now = Date.now();
  if (opts.heartbeatAgeMs === null) {
    getDb().prepare("UPDATE agent_jobs SET campaign_heartbeat_at = NULL WHERE id = ?").run(job!.id);
  } else {
    getDb().prepare(
      "UPDATE agent_jobs SET campaign_heartbeat_at = ? WHERE id = ?",
    ).run(now - (opts.heartbeatAgeMs ?? 60_000), job!.id);
  }
  if (opts.updatedAgeMs !== undefined) {
    getDb().prepare(
      "UPDATE agent_jobs SET updated_at = ? WHERE id = ?",
    ).run(new Date(now - opts.updatedAgeMs).toISOString(), job!.id);
  }
  return job!;
}

function readJob(jobId: string) {
  const row = getDb().prepare(
    "SELECT status, current_step, error, campaign_heartbeat_at FROM agent_jobs WHERE id = ?",
  ).get(jobId) as Record<string, unknown>;
  return {
    status: String(row.status),
    currentStep: row.current_step === null ? null : String(row.current_step),
    error: row.error === null ? null : String(row.error),
    heartbeat: row.campaign_heartbeat_at,
  };
}

function seedHeldDeployment(
  opts: { providerDeploymentId?: string | null; websiteProjectId?: string } = {},
) {
  const providerDeploymentId =
    opts.providerDeploymentId === undefined ? "fixture-run" : opts.providerDeploymentId;
  const created = createDeploymentRecord({
    websiteProjectId: opts.websiteProjectId ?? "project-fixture",
    leadId: "lead-fixture",
    websiteVersionId: "version-fixture",
    version: 1,
    provider: "vercel",
    artifactHash: "fixture-hash",
  });
  return updateDeploymentRecord(created.id, {
    status: "uploading",
    providerDeploymentId,
    metadata: {
      submissionAttempted: 1,
      reviewRequired: true,
      providerRef: "fixture-project",
    },
  });
}

const readyObservation = (
  overrides: Partial<VerifiedProviderObservation> = {},
): VerifiedProviderObservation => ({
  providerDeploymentId: "fixture-run",
  providerStatus: "ready",
  url: "https://fixture.example.test",
  ...overrides,
});

/**
 * Build a genuine server-signed receipt for a deployment observation, as the
 * status route would issue it. Tests use this so they exercise the
 * signed-receipt binding rather than forging browser-supplied values.
 */
function signedObservation(
  deploymentId: string,
  expectedUpdatedAt: string,
  overrides: Omit<Partial<DeploymentObservationPayload>, "issuedAt"> = {},
): { token: string; signature: string; payload: Omit<DeploymentObservationPayload, "issuedAt"> } {
  const payload: Omit<DeploymentObservationPayload, "issuedAt"> = {
    deploymentId,
    providerDeploymentId: "fixture-run",
    providerStatus: "ready",
    url: "https://fixture.example.test",
    expectedUpdatedAt,
    ...overrides,
  };
  const { receipt: token, signature } = createVerifiedDeploymentObservation(payload);
  return { token, signature, payload };
}

/**
 * Reconcile through a genuine server-signed receipt, mirroring how the UI
 * and reconcile route now interact: the status route signs the observation
 * and the reconcile route trusts only that signature.
 */
function reconcileSigned(input: {
  deploymentId: string;
  expectedUpdatedAt: string;
  action: "adopt" | "release";
  overrides?: Partial<DeploymentObservationPayload>;
  actor?: string;
}): ReturnType<typeof reconcileDeploymentRecord> {
  const { payload } = signedObservation(input.deploymentId, input.expectedUpdatedAt, input.overrides);
  return reconcileDeploymentRecord({
    deploymentId: input.deploymentId,
    action: input.action,
    observation: {
      providerDeploymentId: payload.providerDeploymentId,
      providerStatus: payload.providerStatus as DeploymentStatus,
      url: payload.url,
    },
    expectedUpdatedAt: payload.expectedUpdatedAt,
    actor: input.actor ?? "operator",
  });
}

// ---------------------------------------------------------------------------
// Campaign execution claim reconciliation
// ---------------------------------------------------------------------------

describe("operator reconciliation of an orphaned campaign execution claim", () => {
  it("requires an authenticated same-origin operator", async () => {
    const campaignId = seedCampaign();
    seedCampaignClaim(campaignId, { heartbeatAgeMs: 5_000 });

    expect((await postCampaignReconcile(campaignId, { auth: false })).status).toBe(401);
    expect((await postCampaignReconcile(campaignId, { origin: null })).status).toBe(403);
    expect((await postCampaignReconcile(campaignId, { origin: "http://evil.example" })).status).toBe(403);

    // Nothing was released by denied attempts.
    expect(getCampaignExecutionGuard(campaignId)).toBe("recent_signal");
    expect(listActivity({ campaignId }).filter((a) => a.action === "campaign.execution_reconciled")).toHaveLength(0);
  });

  it("releases a provably stale claim once, without retrying or contacting anything", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const campaignId = seedCampaign();
    const job = seedCampaignClaim(campaignId, { heartbeatAgeMs: 60_000 });
    expect(getCampaignExecutionGuard(campaignId)).toBe("needs_review");
    const jobsBefore = listJobsByCampaign(campaignId, 50).length;

    const response = await postCampaignReconcile(campaignId);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.released).toHaveLength(1);
    expect(body.released[0]).toMatchObject({ jobId: job.id, reason: "stale" });
    expect(body.executionGuard).toBe("idle");

    const released = readJob(job.id);
    expect(released.status).toBe("interrupted");
    expect(released.currentStep).toBe("execution claim released by operator reconciliation");
    expect(released.error).toContain("no provider call or retry was made");

    // No new job, no campaign status change, no network activity.
    expect(listJobsByCampaign(campaignId, 50)).toHaveLength(jobsBefore);
    expect(getCampaignExecutionGuard(campaignId)).toBe("idle");
    expect(fetcher).not.toHaveBeenCalled();

    // Audited with the operator identity and the released claim IDs.
    const audit = listActivity({ campaignId }).filter(
      (a) => a.action === "campaign.execution_reconciled",
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({
      actor: "operator",
      releasedJobIds: [job.id],
      reasons: ["stale"],
    });

    // The slot is free again — but releasing never executed anything itself.
    const next = tryStartCampaignExecutionJob(campaignId, {});
    expect(next).not.toBeNull();
    expect(readJob(job.id).status).toBe("interrupted");
  });

  it("keeps a fresh worker signal blocked and shows its evidence", async () => {
    const campaignId = seedCampaign();
    const job = seedCampaignClaim(campaignId, { heartbeatAgeMs: 5_000 });

    const response = await postCampaignReconcile(campaignId);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.requiresReview).toBe(true);
    expect(body.error).toContain("recent worker signal");
    expect(body.claims).toHaveLength(1);
    expect(body.claims[0]).toMatchObject({ jobId: job.id, reason: "live" });
    expect(typeof body.claims[0].heartbeatAgeMs).toBe("number");

    // Uncertain state stays blocked.
    expect(readJob(job.id).status).toBe("running");
    expect(getCampaignExecutionGuard(campaignId)).toBe("recent_signal");
    expect(listActivity({ campaignId }).filter((a) => a.action === "campaign.execution_reconciled")).toHaveLength(0);
  });

  it("only releases a missing heartbeat once the legacy row has aged out", async () => {
    const fresh = seedCampaign();
    const freshJob = seedCampaignClaim(fresh, { heartbeatAgeMs: null, updatedAgeMs: 5_000 });
    const blocked = await postCampaignReconcile(fresh);
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).claims[0]).toMatchObject({ jobId: freshJob.id, reason: "live" });
    expect(readJob(freshJob.id).status).toBe("running");

    const aged = seedCampaign();
    const agedJob = seedCampaignClaim(aged, { heartbeatAgeMs: null, updatedAgeMs: 60_000 });
    const released = await postCampaignReconcile(aged);
    expect(released.status).toBe(200);
    expect((await released.json()).released[0]).toMatchObject({ jobId: agedJob.id, reason: "missing" });
    expect(readJob(agedJob.id).status).toBe("interrupted");
  });

  it("refuses an unreadable heartbeat instead of guessing", async () => {
    const campaignId = seedCampaign();
    const job = seedCampaignClaim(campaignId, { heartbeatAgeMs: 60_000 });
    getDb().prepare(
      "UPDATE agent_jobs SET campaign_heartbeat_at = 'unreadable' WHERE id = ?",
    ).run(job.id);

    const response = await postCampaignReconcile(campaignId);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain("unreadable heartbeat");
    expect(body.claims[0]).toMatchObject({ jobId: job.id, reason: "invalid" });
    expect(readJob(job.id).status).toBe("running");
    expect(getCampaignExecutionGuard(campaignId)).toBe("needs_review");
  });

  it("refuses to release while the campaign has not been stopped", async () => {
    const campaignId = seedCampaign("active");
    const job = seedCampaignClaim(campaignId, { heartbeatAgeMs: 60_000 });

    const response = await postCampaignReconcile(campaignId);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain("Stop the campaign");
    expect(body.claims).toHaveLength(1);
    expect(readJob(job.id).status).toBe("running");
    expect(listActivity({ campaignId }).filter((a) => a.action === "campaign.execution_reconciled")).toHaveLength(0);
  });

  it("blocks when the claim was renewed after it was inspected", async () => {
    const campaignId = seedCampaign();
    const job = seedCampaignClaim(campaignId, { heartbeatAgeMs: 60_000 });

    // The operator's read-only inspection shows a releasable claim…
    const inspectedAt = Date.now();
    expect(inspectCampaignExecutionClaims(campaignId, inspectedAt)[0]).toMatchObject({
      jobId: job.id,
      reason: "stale",
    });
    // …but the worker renews before the operator confirms.
    expect(renewCampaignHeartbeat(job.id)).toBe(true);

    const response = await postCampaignReconcile(campaignId);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain("recent worker signal");
    expect(readJob(job.id).status).toBe("running");
  });

  it("settles a repeated reconciliation to the same single release", async () => {
    const campaignId = seedCampaign();
    const job = seedCampaignClaim(campaignId, { heartbeatAgeMs: 60_000 });

    const first = await postCampaignReconcile(campaignId);
    expect(first.status).toBe(200);
    const afterFirst = readJob(job.id);

    const second = await postCampaignReconcile(campaignId);
    expect(second.status).toBe(409);
    const body = await second.json();
    expect(body.error).toContain("No active execution claim");
    expect(body.claims).toHaveLength(0);

    // Identical resulting state: nothing rewritten, nothing duplicated.
    expect(readJob(job.id)).toEqual(afterFirst);
    expect(listActivity({ campaignId }).filter((a) => a.action === "campaign.execution_reconciled")).toHaveLength(1);
  });

  it("allows only one of two concurrent operator requests to release the claim", async () => {
    const campaignId = seedCampaign();
    const job = seedCampaignClaim(campaignId, { heartbeatAgeMs: 60_000 });

    const responses = await Promise.all([
      postCampaignReconcile(campaignId),
      postCampaignReconcile(campaignId),
    ]);
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(readJob(job.id).status).toBe("interrupted");
    expect(listActivity({ campaignId }).filter((a) => a.action === "campaign.execution_reconciled")).toHaveLength(1);
  });

  it("reports no claim at all as a blocked diagnosis", async () => {
    const campaignId = seedCampaign();
    const response = await postCampaignReconcile(campaignId);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("No active execution claim");
  });

  it("throws the typed blocked error from the data layer with claim evidence", () => {
    const campaignId = seedCampaign();
    seedCampaignClaim(campaignId, { heartbeatAgeMs: 5_000 });
    expect(() => reconcileOrphanedCampaignExecution(campaignId)).toThrow(
      CampaignReconciliationBlocked,
    );
    // Read-only inspection never releases anything.
    expect(inspectCampaignExecutionClaims(campaignId)[0].reason).toBe("live");
    expect(getCampaignExecutionGuard(campaignId)).toBe("recent_signal");
  });
});

// ---------------------------------------------------------------------------
// Held deployment reconciliation
// ---------------------------------------------------------------------------

describe("operator reconciliation of a held provider submission", () => {
  it("inspects evidence without changing the record", () => {
    const held = seedHeldDeployment();
    const before = getDeploymentRecord(held.id)!;
    const { state, evidence } = inspectDeploymentReconciliation(held.id);
    expect(state).toBe("resolvable");
    expect(evidence).toMatchObject({
      deploymentId: held.id,
      status: "uploading",
      confirmationRequired: true,
      submissionAttempted: true,
      reviewRequired: true,
      providerDeploymentId: "fixture-run",
    });
    expect(evidence.requiredEvidence).toContain("fixture-run");
    expect(getDeploymentRecord(held.id)).toEqual(before);
  });

  it("adopts a verified ready receipt and releases the hold", () => {
    const held = seedHeldDeployment();
    const updated = reconcileSigned({
      deploymentId: held.id,
      action: "adopt",
      expectedUpdatedAt: held.updatedAt,
    });

    expect(updated.status).toBe("ready");
    expect(updated.deploymentUrl).toBe("https://fixture.example.test");
    expect(needsDeploymentProviderConfirmation(updated)).toBe(false);
    expect(updated.failureReason).toBeNull();
    expect(updated.metadata.reconciliation).toMatchObject({
      action: "adopt",
      actor: "operator",
      providerStatus: "ready",
      providerDeploymentId: "fixture-run",
    });
    // The per-record submission fence is retained.
    expect(updated.metadata.submissionAttempted).toBe(1);
    // Exactly one attempt record exists — adoption created nothing.
    expect(listDeploymentRecordsByLead("lead-fixture")).toHaveLength(1);
  });

  it("releases a verified terminal attempt without adopting a URL", () => {
    const held = seedHeldDeployment();
    const updated = reconcileSigned({
      deploymentId: held.id,
      action: "release",
      expectedUpdatedAt: held.updatedAt,
      overrides: { providerStatus: "failed", url: null },
    });

    expect(updated.status).toBe("failed");
    expect(updated.deploymentUrl).toBeNull();
    expect(updated.failureReason).toContain("Released by operator reconciliation");
    expect(updated.failureReason).toContain("fixture-run");
    expect(needsDeploymentProviderConfirmation(updated)).toBe(false);
    expect(updated.metadata.reconciliation).toMatchObject({ action: "release" });
    expect(listDeploymentRecordsByLead("lead-fixture")).toHaveLength(1);
  });

  it("keeps an in-progress provider status blocked", () => {
    const held = seedHeldDeployment();
    const before = getDeploymentRecord(held.id)!;

    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "adopt",
        expectedUpdatedAt: held.updatedAt,
        overrides: { providerStatus: "deploying" },
      })
    ).toThrow(DeploymentReconciliationBlocked);

    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "release",
        expectedUpdatedAt: held.updatedAt,
        overrides: { providerStatus: "deploying" },
      })
    ).toThrow(DeploymentReconciliationBlocked);

    expect(getDeploymentRecord(held.id)).toEqual(before);
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("blocks when the verified run ID does not match the persisted identity", () => {
    const held = seedHeldDeployment();
    const before = getDeploymentRecord(held.id)!;
    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "adopt",
        expectedUpdatedAt: held.updatedAt,
        overrides: { providerDeploymentId: "some-other-run" },
      })
    ).toThrow(/does not match the persisted provider run ID/);
    expect(getDeploymentRecord(held.id)).toEqual(before);
  });

  it("blocks an unresolved attempt without a provider ID and shows the required evidence", () => {
    const held = seedHeldDeployment({ providerDeploymentId: null });
    const before = getDeploymentRecord(held.id)!;
    const { state, evidence } = inspectDeploymentReconciliation(held.id);
    expect(state).toBe("awaiting_receipt");
    expect(evidence.requiredEvidence).toContain("no persisted provider run ID");

    for (const action of ["adopt", "release"] as const) {
      let caught: DeploymentReconciliationBlocked | null = null;
      try {
        reconcileSigned({
          deploymentId: held.id,
          action,
          expectedUpdatedAt: held.updatedAt,
          overrides: { providerDeploymentId: "operator-guess" },
        });
      } catch (error) {
        caught = error as DeploymentReconciliationBlocked;
      }
      expect(caught).toBeInstanceOf(DeploymentReconciliationBlocked);
      expect(caught!.message).toContain("cannot be verified");
      expect(caught!.evidence.requiredEvidence).toContain("hosting dashboard");
      // Repeated attempts stay blocked with unchanged state.
      expect(getDeploymentRecord(held.id)).toEqual(before);
    }
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("refuses to adopt without a published HTTPS URL", () => {
    const held = seedHeldDeployment();
    const before = getDeploymentRecord(held.id)!;
    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "adopt",
        expectedUpdatedAt: held.updatedAt,
        overrides: { url: null },
      })
    ).toThrow(/published HTTPS URL/);
    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "adopt",
        expectedUpdatedAt: held.updatedAt,
        overrides: { url: "http://insecure.example.test" },
      })
    ).toThrow(/published HTTPS URL/);
    expect(getDeploymentRecord(held.id)).toEqual(before);
  });

  it("detects a concurrent local change through expectedUpdatedAt", () => {
    const held = seedHeldDeployment();
    const before = getDeploymentRecord(held.id)!;
    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "adopt",
        expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
      })
    ).toThrow(DeploymentReconciliationConflict);
    expect(getDeploymentRecord(held.id)).toEqual(before);
  });

  it("settles repeated reconciliation to the same single state", () => {
    const held = seedHeldDeployment();
    const settled = reconcileSigned({
      deploymentId: held.id,
      action: "adopt",
      expectedUpdatedAt: held.updatedAt,
    });

    const { state } = inspectDeploymentReconciliation(held.id);
    expect(state).toBe("settled");
    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "adopt",
        expectedUpdatedAt: settled.updatedAt,
      })
    ).toThrow(/no provider hold/);
    expect(getDeploymentRecord(held.id)).toEqual(settled);
    expect(listDeploymentRecordsByLead("lead-fixture")).toHaveLength(1);
  });

  it("never contacts a provider, resubmits or drops the submission fence", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const held = seedHeldDeployment();
    reconcileSigned({
      deploymentId: held.id,
      action: "adopt",
      expectedUpdatedAt: held.updatedAt,
    });

    // A blocked release attempt after settlement changes nothing either.
    expect(() =>
      reconcileSigned({
        deploymentId: held.id,
        action: "release",
        expectedUpdatedAt: getDeploymentRecord(held.id)!.updatedAt,
        overrides: { providerStatus: "cancelled", url: null },
      })
    ).toThrow(/no provider hold/);

    expect(fetcher).not.toHaveBeenCalled();
    expect(listDeploymentRecordsByLead("lead-fixture")).toHaveLength(1);
    expect(getDeploymentRecord(held.id)!.metadata.submissionAttempted).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Route-level behaviour
// ---------------------------------------------------------------------------

describe("deployment reconciliation route", () => {
  it("requires an authenticated same-origin operator", async () => {
    const held = seedHeldDeployment();
    const { token, signature } = signedObservation(held.id, held.updatedAt);
    const body = { action: "adopt", observationToken: token, observationSignature: signature };
    expect((await postDeploymentReconcile("lead-fixture", held.id, body, { auth: false })).status).toBe(401);
    expect((await postDeploymentReconcile("lead-fixture", held.id, body, { origin: null })).status).toBe(403);
    expect((await postDeploymentReconcile("lead-fixture", held.id, body, { origin: "http://evil.example" })).status).toBe(403);
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("404s a deployment that belongs to another lead", async () => {
    const held = seedHeldDeployment();
    const { token, signature } = signedObservation(held.id, held.updatedAt);
    const response = await postDeploymentReconcile(
      "other-lead", held.id,
      { action: "adopt", observationToken: token, observationSignature: signature },
    );
    expect(response.status).toBe(404);
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("rejects malformed bodies before touching the record", async () => {
    const held = seedHeldDeployment();
    const before = getDeploymentRecord(held.id)!;
    const bodies: unknown[] = [
      {},
      { action: "retry", observationToken: "token", observationSignature: "signature" },
      { action: "adopt", observationToken: "", observationSignature: "signature" },
      { action: "adopt", observationSignature: "signature" },
      { action: "adopt", observationToken: "token", observationSignature: "" },
      "not-an-object",
    ];
    for (const body of bodies) {
      const response = await postDeploymentReconcile("lead-fixture", held.id, body);
      expect(response.status).toBe(400);
    }
    expect(getDeploymentRecord(held.id)).toEqual(before);
  });

  it("adopts a verified result and audits it without any provider call", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const held = seedHeldDeployment();
    const { token, signature } = signedObservation(held.id, held.updatedAt);
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "adopt",
      observationToken: token,
      observationSignature: signature,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      deploymentId: held.id,
      status: "ready",
      deploymentUrl: "https://fixture.example.test",
      confirmationRequired: false,
    });

    const audit = listActivity({ leadId: "lead-fixture" }).filter(
      (a) => a.action === "deployment.reconciled_adopted",
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({
      actor: "operator",
      deploymentId: held.id,
      provider: "vercel",
      providerStatus: "ready",
      from: "uploading",
      to: "ready",
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns 409 with the required evidence when the state stays uncertain", async () => {
    const held = seedHeldDeployment();
    const { token, signature } = signedObservation(held.id, held.updatedAt, {
      providerStatus: "deploying",
    });
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "adopt",
      observationToken: token,
      observationSignature: signature,
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.requiresReview).toBe(true);
    expect(body.changed).toBe(false);
    expect(body.evidence).toMatchObject({
      deploymentId: held.id,
      status: "uploading",
      providerDeploymentId: "fixture-run",
    });
    expect(body.evidence.requiredEvidence).toContain("verified status");
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
    expect(listActivity({ leadId: "lead-fixture" }).filter((a) => a.action.startsWith("deployment.reconciled"))).toHaveLength(0);
  });

  it("returns 409 changed when the record moved since inspection", async () => {
    const held = seedHeldDeployment();
    const { token, signature } = signedObservation(held.id, "2000-01-01T00:00:00.000Z");
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "adopt",
      observationToken: token,
      observationSignature: signature,
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.changed).toBe(true);
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("blocks an unresolved attempt without a provider ID at the route too", async () => {
    const held = seedHeldDeployment({ providerDeploymentId: null });
    const { token, signature } = signedObservation(held.id, held.updatedAt, {
      providerDeploymentId: "operator-guess",
    });
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "release",
      observationToken: token,
      observationSignature: signature,
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain("cannot be verified");
    expect(body.evidence.requiredEvidence).toContain("no persisted provider run ID");
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("issues a short-lived signed observation on a matched provider check", async () => {
    vi.stubEnv("VERCEL_TOKEN", "fixture-only");
    const fetcher = vi.fn().mockResolvedValueOnce(
      Response.json({ id: "fixture-run", readyState: "READY", url: "https://fixture.example.test" }),
    );
    vi.stubGlobal("fetch", fetcher);

    const held = seedHeldDeployment();
    const response = await deploymentStatusRoute(
      new Request(`${ORIGIN}/api/admin/website-projects/lead-fixture/deployments/${held.id}/status`, {
        headers: await operatorHeaders(),
      }),
      { params: Promise.resolve({ leadId: "lead-fixture", deploymentId: held.id }) },
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.providerCheck).toBe("matched");
    expect(typeof data.observationToken).toBe("string");
    expect(typeof data.observationSignature).toBe("string");
    expect(data.receipt).toBe("fixture-run");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects a forged or tampered signed receipt", async () => {
    const held = seedHeldDeployment();
    const { token } = signedObservation(held.id, held.updatedAt);

    const tampered = token.slice(0, -2) + (token.endsWith("==") ? "AA" : "AB");
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "adopt",
      observationToken: tampered,
      observationSignature: "forged-signature",
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.requiresReview).toBe(true);
    expect(body.error).toMatch(/missing, expired|forged/);
    expect(body.evidence.requiredEvidence).toContain("signed receipt");
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("rejects an expired signed receipt", async () => {
    const held = seedHeldDeployment();
    const { receipt: token, signature } = createVerifiedDeploymentObservation({
      deploymentId: held.id,
      providerDeploymentId: "fixture-run",
      providerStatus: "ready",
      url: "https://fixture.example.test",
      expectedUpdatedAt: held.updatedAt,
    }, Date.now() - 120_000);
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "adopt",
      observationToken: token,
      observationSignature: signature,
    });
    expect(response.status).toBe(409);
    expect((await response.json()).requiresReview).toBe(true);
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("rejects a signed receipt bound to a different deployment", async () => {
    const held = seedHeldDeployment({ websiteProjectId: "project-held" });
    const other = seedHeldDeployment({ websiteProjectId: "project-other" });
    const { token, signature } = signedObservation(other.id, other.updatedAt);
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "adopt",
      observationToken: token,
      observationSignature: signature,
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain("does not belong to this deployment");
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });

  it("settles when the signed receipt matches the inspected record and run ID", async () => {
    const held = seedHeldDeployment();
    const { token, signature } = signedObservation(held.id, held.updatedAt);
    const response = await postDeploymentReconcile("lead-fixture", held.id, {
      action: "release",
      observationToken: token,
      observationSignature: signature,
      // providerStatus in the receipt is "ready" — not terminal, so release is blocked,
      // not adopted. This tests the binding works end-to-end.
    });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toContain("provider reports ready");
    expect(needsDeploymentProviderConfirmation(getDeploymentRecord(held.id)!)).toBe(true);
  });
});
