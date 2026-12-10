import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as historyRoute } from "@/app/api/admin/history/campaigns/[id]/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { createCampaign } from "@/lib/data/campaigns";
import { getDb } from "@/lib/data/db";
import {
  CAMPAIGN_HEARTBEAT_MS,
  createJob,
  getCampaignExecutionGuard,
  renewCampaignHeartbeat,
  tryStartCampaignExecutionJob,
  tryTransitionJobStatus,
} from "@/lib/data/jobs";
import { migrate, resetDatabase } from "@/lib/data/schema";
import { runJob } from "@/lib/jobs/run-job";

const NOW = 1_800_000_000_000;
const campaign = (location = "Fixture") => createCampaign({
  niche: "Fixture",
  location,
  requestedLeadCount: 1,
  status: "active",
}).id;
const readHeartbeat = (id: string) => getDb().prepare(
  "SELECT campaign_heartbeat_at FROM agent_jobs WHERE id = ?",
).get(id)?.campaign_heartbeat_at;

beforeEach(() => {
  resetDatabase(getDb());
  vi.stubEnv("SESSION_SECRET", "synthetic-session-key-32-bytes-or-longer");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("campaign execution guard", () => {
  it("distinguishes idle, recent, and expired without releasing the claim", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const id = campaign();
    expect(getCampaignExecutionGuard(id)).toBe("idle");
    const job = tryStartCampaignExecutionJob(id, {})!;
    expect(getCampaignExecutionGuard(id, NOW + 44_999)).toBe("recent_signal");
    expect(getCampaignExecutionGuard(id, NOW + 45_000)).toBe("needs_review");
    expect(getCampaignExecutionGuard(id, NOW - 1)).toBe("needs_review");
    expect(readHeartbeat(job.id)).toBe(NOW);
    expect(tryStartCampaignExecutionJob(id, {})).toBeNull();
  });

  it("does not revive a legacy claim or normalize multiple active claims", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const id = campaign();
    const active = tryStartCampaignExecutionJob(id, {})!;
    const legacy = createJob({ type: "campaign_orchestration", campaignId: id });
    expect(getCampaignExecutionGuard(id)).toBe("needs_review");
    expect(renewCampaignHeartbeat(legacy.id)).toBe(false);
    tryTransitionJobStatus(active.id, ["running"], "completed");
    expect(renewCampaignHeartbeat(active.id)).toBe(false);
    expect(getCampaignExecutionGuard(id)).toBe("needs_review");
    expect(tryStartCampaignExecutionJob(id, {})).toBeNull();
  });

  it("renews while long-running work is waiting and stops renewal once settled", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const id = campaign();
    let release!: () => void;
    let jobId = "";
    const pending = runJob(
      { type: "campaign_orchestration", campaignId: id },
      async (controller) => {
        jobId = controller.jobId;
        await new Promise<void>((resolve) => { release = resolve; });
      },
    );
    try {
      expect(readHeartbeat(jobId)).toBe(NOW);
      vi.advanceTimersByTime(CAMPAIGN_HEARTBEAT_MS * 4);
      expect(readHeartbeat(jobId)).toBe(NOW + CAMPAIGN_HEARTBEAT_MS * 4);
      expect(getCampaignExecutionGuard(id)).toBe("recent_signal");
    } finally {
      release();
      await pending;
    }
    vi.advanceTimersByTime(CAMPAIGN_HEARTBEAT_MS * 5);
    expect(readHeartbeat(jobId)).toBe(NOW + CAMPAIGN_HEARTBEAT_MS * 4);
    expect(getCampaignExecutionGuard(id)).toBe("idle");
  });

  it("gives an authenticated, uncached History read only the guard projection", async () => {
    const id = campaign();
    const other = campaign("Second");
    const active = tryStartCampaignExecutionJob(id, { secret: "private-metadata-fixture" })!;
    getDb().prepare("UPDATE agent_jobs SET campaign_heartbeat_at = ? WHERE id = ?").run(1, active.id);
    const origin = "http://localhost";
    const options = { params: Promise.resolve({ id }) };
    expect((await historyRoute(new Request(origin), options)).status).toBe(401);
    const token = await createSessionToken("operator");
    const request = new Request(origin, { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } });
    const response = await historyRoute(request, options);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const raw = await response.text();
    expect(JSON.parse(raw).executionGuard).toBe("needs_review");
    expect(raw).not.toContain("private-metadata-fixture");
    expect(raw).not.toContain("campaign_heartbeat_at");
    expect(readHeartbeat(active.id)).toBe(1);
    const second = await historyRoute(request, { params: Promise.resolve({ id: other }) });
    expect((await second.json()).executionGuard).toBe("idle");
    expect(tryStartCampaignExecutionJob(id, {})).toBeNull();
  });

  it("rolls a failed schema upgrade back before a later retry", () => {
    const fixture = new DatabaseSync(":memory:");
    try {
      // Minimal shape present just before migration 14.
      fixture.exec(`
        CREATE TABLE migrations(version INTEGER PRIMARY KEY);
        CREATE TABLE agent_jobs(id TEXT, type TEXT, campaign_id TEXT, status TEXT);
        CREATE INDEX idx_jobs_campaign_active ON agent_jobs(id);
      `);
      const version = fixture.prepare("INSERT INTO migrations VALUES (?)");
      for (let n = 1; n < 14; n += 1) version.run(n);
      expect(() => migrate(fixture)).toThrow();
      expect(fixture.prepare("PRAGMA table_info(agent_jobs)").all().map((row) => row.name))
        .not.toContain("campaign_heartbeat_at");
      expect(fixture.prepare("SELECT version FROM migrations WHERE version = 14").get()).toBeUndefined();
      fixture.exec("DROP INDEX idx_jobs_campaign_active");
      migrate(fixture);
      expect(fixture.prepare("SELECT version FROM migrations WHERE version = 14").get()?.version).toBe(14);
    } finally {
      fixture.close();
    }
  });
});
