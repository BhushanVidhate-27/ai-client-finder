import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/admin/outreach/followup-status/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { prepareDueFollowUpDrafts } from "@/lib/data/followup-drafts";
import {
  assertActiveFollowUpLease, claimFollowUpLease, finishFollowUpLease, FollowUpLeaseLost,
  readFollowUpRunnerState, RUNNER_LEASE_MS,
} from "@/lib/data/followup-runner-state";

beforeEach(() => {
  resetDatabase(getDb());
  vi.stubEnv("SESSION_SECRET", "synthetic-long-secret-fixture-32-bytes");
  vi.stubEnv("FOLLOWUP_RUNNER_ENABLED", "1");
  vi.stubEnv("FOLLOWUP_RUNNER_SECRET", "fixture-only-runner-secret-at-least-32-bytes");
});
afterEach(() => vi.unstubAllEnvs());

describe("persistent runner lease", () => {
  it("cannot overlap, records expiry, and fences stale finishes and draft writes", () => {
    const start = Date.parse("2026-12-01T00:00:00Z");
    expect(readFollowUpRunnerState(start).state).toBe("never_run");
    const first = claimFollowUpLease(start)!;
    expect(first).toBeTruthy();
    expect(claimFollowUpLease(start + 1)).toBeNull();
    expect(readFollowUpRunnerState(start + 1).state).toBe("running");
    expect(readFollowUpRunnerState(start + RUNNER_LEASE_MS).state).toBe("stale");
    const second = claimFollowUpLease(start + RUNNER_LEASE_MS)!;
    expect(second).not.toBe(first);
    const now = start + RUNNER_LEASE_MS + 1;
    expect(readFollowUpRunnerState(now).lastResult?.outcome).toBe("expired");
    expect(() => prepareDueFollowUpDrafts(new Date(now).toISOString(), () => assertActiveFollowUpLease(first, now))).toThrow(FollowUpLeaseLost);
    expect(finishFollowUpLease(first, "succeeded", 100, now)).toBe(false);
    expect(() => assertActiveFollowUpLease(second, now)).not.toThrow();
    expect(prepareDueFollowUpDrafts(new Date(now).toISOString(), () => assertActiveFollowUpLease(second, now))).toEqual([]);
    expect(finishFollowUpLease(second, "succeeded", 0, now)).toBe(true);
    const status = readFollowUpRunnerState(now);
    expect(status.state).toBe("idle");
    expect(status.lastResult).toEqual({ outcome: "succeeded", prepared: 0, finishedAt: new Date(now).toISOString() });
    expect(JSON.stringify(status)).not.toContain(first);
    expect(JSON.stringify(status)).not.toContain(second);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM outreach_sends").get()?.n).toBe(0);
  });

  it("status is owner-only, redacted and not cached", async () => {
    const base = "http://localhost/api/admin/outreach/followup-status";
    expect((await GET(new Request(base))).status).toBe(401);
    const lease = claimFollowUpLease()!;
    expect(finishFollowUpLease(lease, "failed", null)).toBe(true);
    const cookie = `${SESSION_COOKIE_NAME}=${await createSessionToken("fixture-owner")}`;
    const response = await GET(new Request(base, { headers: { cookie } }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const text = await response.text();
    expect(text).not.toContain(lease);
    expect(text).not.toContain(process.env.FOLLOWUP_RUNNER_SECRET);
    expect(JSON.parse(text)).toMatchObject({ enabled: true, state: "idle", lastResult: { outcome:"failed", prepared: null } });
  });
});
