import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Restart reconciliation (Prompt 4).
 *
 * Every phase below loads a fresh module registry against the same on-disk
 * SQLite file, which is what a process restart looks like from the state's
 * point of view: only persisted rows survive, no in-memory claim, lock or
 * heartbeat does. The reconciled state must therefore be identical before and
 * after the restart.
 */

let tempDir: string | null = null;
let originalDatabasePath: string | undefined;

function enterRestartEnvironment() {
  tempDir = mkdtempSync(path.join(tmpdir(), "acf-reconcile-restart-"));
  originalDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tempDir, "app.sqlite");
}

function leaveRestartEnvironment() {
  if (originalDatabasePath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = originalDatabasePath;
  originalDatabasePath = undefined;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
  vi.resetModules();
}

afterEach(() => {
  leaveRestartEnvironment();
  vi.unstubAllEnvs();
});

async function loadFresh() {
  vi.resetModules();
  const [db, jobs, campaigns, deployments] = await Promise.all([
    import("@/lib/data/db"),
    import("@/lib/data/jobs"),
    import("@/lib/data/campaigns"),
    import("@/lib/data/deployments"),
  ]);
  return { db, jobs, campaigns, deployments };
}

describe("reconciled state survives a restart", () => {
  it("keeps a released campaign claim identical across a process restart", async () => {
    enterRestartEnvironment();

    // --- first process: seed an orphaned claim and reconcile it -------------
    const first = await loadFresh();
    const campaignId = first.campaigns.createCampaign({
      niche: "Fixture",
      location: "Fixture City",
      requestedLeadCount: 1,
      status: "stopped",
    }).id;
    const job = first.jobs.tryStartCampaignExecutionJob(campaignId, { source: "fixture" })!;
    first.db.getDb().prepare(
      "UPDATE agent_jobs SET campaign_heartbeat_at = ? WHERE id = ?",
    ).run(Date.now() - 60_000, job.id);
    expect(first.jobs.getCampaignExecutionGuard(campaignId)).toBe("needs_review");

    const released = first.jobs.reconcileOrphanedCampaignExecution(campaignId);
    expect(released).toHaveLength(1);
    const beforeRestart = {
      guard: first.jobs.getCampaignExecutionGuard(campaignId),
      claims: first.jobs.inspectCampaignExecutionClaims(campaignId),
      row: first.db.getDb().prepare(
        "SELECT status, current_step, error FROM agent_jobs WHERE id = ?",
      ).get(job.id),
    };
    expect(beforeRestart.guard).toBe("idle");

    // --- second process: only the SQLite file is shared ---------------------
    const second = await loadFresh();
    expect(second.jobs.getCampaignExecutionGuard(campaignId)).toBe("idle");
    expect(second.jobs.inspectCampaignExecutionClaims(campaignId)).toHaveLength(0);
    expect(
      second.db.getDb().prepare(
        "SELECT status, current_step, error FROM agent_jobs WHERE id = ?",
      ).get(job.id),
    ).toEqual(beforeRestart.row);

    // Reconciliation cannot run twice against the persisted result.
    expect(() => second.jobs.reconcileOrphanedCampaignExecution(campaignId)).toThrow(
      /No active execution claim/,
    );
    expect(second.jobs.getCampaignExecutionGuard(campaignId)).toBe("idle");
    // A fresh claim can be taken again after the persisted release.
    expect(second.jobs.tryStartCampaignExecutionJob(campaignId, {})).not.toBeNull();
  });

  it("keeps a settled deployment hold identical across a process restart", async () => {
    enterRestartEnvironment();

    // --- first process: hold a submission and adopt the verified result -----
    const first = await loadFresh();
    const created = first.deployments.createDeploymentRecord({
      websiteProjectId: "project-fixture",
      leadId: "lead-fixture",
      websiteVersionId: "version-fixture",
      version: 1,
      provider: "vercel",
      artifactHash: "fixture-hash",
    });
    const held = first.deployments.updateDeploymentRecord(created.id, {
      status: "uploading",
      providerDeploymentId: "fixture-run",
      metadata: { submissionAttempted: 1, reviewRequired: true, providerRef: "fixture-project" },
    });
    expect(first.deployments.needsDeploymentProviderConfirmation(held)).toBe(true);

    const settled = first.deployments.reconcileDeploymentRecord({
      deploymentId: held.id,
      action: "adopt",
      observation: {
        providerDeploymentId: "fixture-run",
        providerStatus: "ready",
        url: "https://fixture.example.test",
      },
      expectedUpdatedAt: held.updatedAt,
      actor: "operator",
    });
    expect(settled.status).toBe("ready");
    const beforeRestart = {
      state: first.deployments.inspectDeploymentReconciliation(held.id).state,
      record: first.deployments.getDeploymentRecord(held.id),
    };

    // --- second process: only the SQLite file is shared ---------------------
    const second = await loadFresh();
    expect(second.deployments.inspectDeploymentReconciliation(held.id).state).toBe("settled");
    expect(second.deployments.getDeploymentRecord(held.id)).toEqual(beforeRestart.record);
    expect(second.deployments.needsDeploymentProviderConfirmation(
      second.deployments.getDeploymentRecord(held.id)!,
    )).toBe(false);

    // Repeated reconciliation after the restart stays blocked, same state.
    expect(() => second.deployments.reconcileDeploymentRecord({
      deploymentId: held.id,
      action: "adopt",
      observation: {
        providerDeploymentId: "fixture-run",
        providerStatus: "ready",
        url: "https://fixture.example.test",
      },
      expectedUpdatedAt: second.deployments.getDeploymentRecord(held.id)!.updatedAt,
      actor: "operator",
    })).toThrow(/no provider hold/);
    expect(second.deployments.getDeploymentRecord(held.id)).toEqual(beforeRestart.record);
    // The submission fence persisted too: one attempt record, never a duplicate.
    expect(second.deployments.listDeploymentRecordsByLead("lead-fixture")).toHaveLength(1);
    expect(second.deployments.getDeploymentRecord(held.id)!.metadata.submissionAttempted).toBe(1);
  });
});
