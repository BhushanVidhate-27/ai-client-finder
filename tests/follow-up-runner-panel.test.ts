import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/admin/outreach/followup-status/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { claimFollowUpLease, finishFollowUpLease, RUNNER_LEASE_MS } from "@/lib/data/followup-runner-state";
import { getFollowUpRunnerSnapshot } from "@/lib/data/followup-runner-snapshot";
import {
  describeFollowUpResult,
  describeFollowUpRunner,
  type FollowUpRunnerSnapshot,
} from "@/lib/outreach-safety/follow-up-runner-summary";

const secret = "synthetic-runner-secret-at-least-32-chars";
const path = "http://localhost/api/admin/outreach/followup-status";
const summary = () => describeFollowUpRunner(getFollowUpRunnerSnapshot());
beforeEach(() => {
  resetDatabase(getDb());
  vi.stubEnv("FOLLOWUP_RUNNER_ENABLED", "1");
  vi.stubEnv("FOLLOWUP_RUNNER_SECRET", secret);
  vi.stubEnv("SESSION_SECRET", "synthetic-session-secret-at-least-32-chars");
  vi.stubEnv("ADMIN_USERNAME", "operator");
});
afterEach(() => vi.unstubAllEnvs());

describe("follow-up runner operator snapshot", () => {
  it("separates disabled, unavailable, never run, running and stale", () => {
    expect(describeFollowUpRunner(null).label).toBe("Status unavailable");
    expect(summary().label).toBe("No runs yet");
    expect(claimFollowUpLease()).toBeTruthy();
    expect(summary().label).toBe("Run in progress");
    getDb().prepare("UPDATE followup_runner_state SET lease_expires_at = ?").run(Date.now() - 1);
    expect(summary().label).toBe("Last run expired");
    vi.stubEnv("FOLLOWUP_RUNNER_ENABLED", "0");
    expect(summary().label).toBe("Scheduler disabled");
  });

  it("keeps blocked, expired and successful zero-draft outcomes distinct", () => {
    const failed = claimFollowUpLease();
    expect(finishFollowUpLease(failed!, "failed", null)).toBe(true);
    expect(summary().label).toBe("Last run blocked");
    expect(describeFollowUpResult(getFollowUpRunnerSnapshot()!.lastResult)).toBe("Blocked");
    const old = Date.now() - RUNNER_LEASE_MS - 100;
    expect(claimFollowUpLease(old)).toBeTruthy();
    const current = claimFollowUpLease();
    expect(current).toBeTruthy();
    expect(describeFollowUpResult(getFollowUpRunnerSnapshot()!.lastResult)).toBe("Expired");
    expect(finishFollowUpLease(current!, "succeeded", 0)).toBe(true);
    expect(summary().label).toBe("Waiting for next run");
    expect(describeFollowUpResult(getFollowUpRunnerSnapshot()!.lastResult)).toBe("0 drafts prepared");
  });

  it("serves only a private no-cache snapshot and never serializes the lease or secret", async () => {
    const internalLease = claimFollowUpLease();
    expect(internalLease).toBeTruthy();
    expect((await GET(new Request(path))).status).toBe(401);
    const token = await createSessionToken("operator");
    const result = await GET(new Request(path, {
      headers: {cookie: SESSION_COOKIE_NAME + "=" + encodeURIComponent(token)},
    }));
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    const body = await result.text();
    const data = JSON.parse(body) as FollowUpRunnerSnapshot;
    expect(Object.keys(data).sort()).toEqual(["enabled", "lastResult", "leaseExpiresAt", "startedAt", "state"]);
    expect(data.state).toBe("running");
    expect(body).not.toContain(internalLease);
    expect(body).not.toContain(secret);
  });
});
