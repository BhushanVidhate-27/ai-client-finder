import { getDb } from "@/lib/data/db";

const WINDOW_MS = 60_000;
const ATTEMPT_LIMIT = 20;

export function reserveAdminLoginAttempt(nowMs = Date.now()): { allowed: boolean; retryAfterSeconds?: number } {
  // A deliberately shared, short limit for this single-admin application. No
  // dependence on a client-supplied IP or a process-local counter.
  const windowStartMs = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
  const row = getDb().prepare(`
    INSERT INTO admin_login_rate_limit (id, window_start_ms, attempts)
    VALUES (1, ?, 1)
    ON CONFLICT(id) DO UPDATE SET
      window_start_ms = excluded.window_start_ms,
      attempts = CASE WHEN admin_login_rate_limit.window_start_ms = excluded.window_start_ms
                      THEN admin_login_rate_limit.attempts + 1 ELSE 1 END
    WHERE admin_login_rate_limit.window_start_ms < excluded.window_start_ms
       OR (admin_login_rate_limit.window_start_ms = excluded.window_start_ms
           AND admin_login_rate_limit.attempts < ?)
    RETURNING attempts
  `).get(windowStartMs, ATTEMPT_LIMIT);
  if (row) return { allowed: true };
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowStartMs + WINDOW_MS - nowMs) / 1000)) };
}
