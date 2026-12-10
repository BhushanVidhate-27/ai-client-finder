import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/data/db";
import type { FollowUpRunnerSnapshot } from "@/lib/outreach-safety/follow-up-runner-summary";

export const RUNNER_LEASE_MS = 120_000;

export class FollowUpLeaseLost extends Error {}

export function claimFollowUpLease(now = Date.now()): string | null {
  const id = randomUUID();
  const result = getDb().prepare(`
    INSERT INTO followup_runner_state (id, lease_id, lease_expires_at, started_at)
    VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      last_finished_at = CASE WHEN followup_runner_state.lease_id IS NOT NULL
        THEN followup_runner_state.lease_expires_at ELSE followup_runner_state.last_finished_at END,
      last_outcome = CASE WHEN followup_runner_state.lease_id IS NOT NULL
        THEN 'expired' ELSE followup_runner_state.last_outcome END,
      prepared_count = CASE WHEN followup_runner_state.lease_id IS NOT NULL
        THEN NULL ELSE followup_runner_state.prepared_count END,
      lease_id = excluded.lease_id, lease_expires_at = excluded.lease_expires_at,
      started_at = excluded.started_at
    WHERE followup_runner_state.lease_id IS NULL OR followup_runner_state.lease_expires_at <= excluded.started_at
  `).run(id, now + RUNNER_LEASE_MS, now);
  return Number(result.changes) === 1 ? id : null;
}

/** Call as the first statement inside the same transaction as draft writes. */
export function assertActiveFollowUpLease(id: string, now = Date.now()): void {
  // A scoped no-op update takes the SQLite write lock before checking the queue.
  const row = getDb().prepare(`UPDATE followup_runner_state SET lease_id = lease_id
    WHERE id = 1 AND lease_id = ? AND lease_expires_at > ?`).run(id, now);
  if (Number(row.changes) !== 1) throw new FollowUpLeaseLost("Run lease expired or was replaced.");
}

export function finishFollowUpLease(id: string, outcome: "succeeded" | "failed", prepared: number | null,
                                    now = Date.now()): boolean {
  const result = getDb().prepare(`UPDATE followup_runner_state SET
    lease_id = NULL, lease_expires_at = NULL, last_finished_at = ?, last_outcome = ?, prepared_count = ?
    WHERE id = 1 AND lease_id = ? AND lease_expires_at > ?`).run(now, outcome, prepared, id, now);
  return Number(result.changes) === 1;
}

export function readFollowUpRunnerState(now = Date.now()): Omit<FollowUpRunnerSnapshot, "enabled"> {
  const row = getDb().prepare(`SELECT lease_expires_at, started_at,
    last_finished_at, last_outcome, prepared_count FROM followup_runner_state WHERE id = 1`).get() as {
      lease_expires_at: number | null; started_at: number; last_finished_at: number | null;
      last_outcome: "succeeded" | "failed" | "expired" | null; prepared_count: number | null;
    } | undefined;
  const iso = (value: number | null | undefined) => value == null ? null : new Date(value).toISOString();
  return {
    state: !row ? "never_run" : row.lease_expires_at == null ? "idle" : row.lease_expires_at <= now ? "stale" : "running",
    startedAt: iso(row?.started_at),
    leaseExpiresAt: iso(row?.lease_expires_at),
    lastResult: row?.last_outcome ? {
      outcome: row.last_outcome, finishedAt: iso(row.last_finished_at), prepared: row.prepared_count,
    } : null,
  };
}
