import { getDb, withTransaction } from "@/lib/data/db";
import type { FollowUpStatus } from "@/lib/outreach-safety/follow-up-status";

export function scheduleFollowUps(sendId: string): number {
  return withTransaction(() => {
    const db = getDb();
    const send = db.prepare("SELECT lead_id, updated_at FROM outreach_sends WHERE id = ? AND NOT EXISTS (SELECT 1 FROM outreach_drafts d WHERE d.id = outreach_sends.draft_id AND json_extract(d.metadata_json, '$.followUpInitialSendId') IS NOT NULL) AND status = 'sent' AND provider IS NOT NULL AND provider != 'mock' AND message_id IS NOT NULL").get(sendId) as {lead_id: string; updated_at: string} | undefined;
    if (!send || db.prepare("SELECT lead_id FROM outreach_sequence_stops WHERE lead_id = ? UNION SELECT lead_id FROM outreach_opt_outs WHERE lead_id = ?").get(send.lead_id, send.lead_id)) return 0;
    const sent = Date.parse(send.updated_at);
    if (!Number.isFinite(sent)) return 0;
    let count = 0;
    for (const day of [3, 7]) {
      count += Number(db.prepare("INSERT OR IGNORE INTO outreach_followups(initial_send_id, day, due_at) VALUES (?, ?, ?)").run(sendId, day, new Date(sent + day * 86400000).toISOString()).changes);
    }
    return count;
  });
}

/** Stop future drafts after a verified reply or operator cancellation. */
export function stopFollowUps(leadId: string, reason: "reply" | "cancelled" | "opt_out"): void {
  withTransaction(() => {
    const db = getDb();
    db.prepare("INSERT OR IGNORE INTO outreach_sequence_stops(lead_id, reason, created_at) VALUES (?, ?, ?)").run(leadId, reason, new Date().toISOString());
    db.prepare("UPDATE outreach_followups SET status = 'cancelled' WHERE status = 'pending' AND initial_send_id IN (SELECT id FROM outreach_sends WHERE lead_id = ?)").run(leadId);
  });
}

/** Status-only: do not expose contacts, provider IDs, or draft text. */
export function getFollowUpStatus(leadId: string): FollowUpStatus {
  const db = getDb();
  const stop = getOutreachSequenceStop(leadId);
  const rows = db.prepare(`SELECT f.initial_send_id, f.day, f.due_at, f.status,
    EXISTS (SELECT 1 FROM outreach_drafts d WHERE d.lead_id = s.lead_id
      AND json_extract(d.metadata_json, '$.followUpInitialSendId') = f.initial_send_id
      AND json_extract(d.metadata_json, '$.followUpDay') = f.day) AS drafted,
    EXISTS (SELECT 1 FROM outreach_drafts d JOIN outreach_sends x ON x.draft_id = d.id
      WHERE d.lead_id = s.lead_id AND x.lead_id = s.lead_id
      AND x.recipient_email = s.recipient_email AND x.status = 'sent' AND x.provider != 'mock'
      AND json_extract(d.metadata_json, '$.followUpInitialSendId') = f.initial_send_id
      AND json_extract(d.metadata_json, '$.followUpDay') = f.day) AS sent
    FROM outreach_followups f JOIN outreach_sends s ON s.id = f.initial_send_id
    WHERE s.lead_id = ? ORDER BY f.due_at DESC, f.initial_send_id, f.day LIMIT 21`).all(leadId) as {
      initial_send_id: string; day: 3 | 7; due_at: string;
      status: string; drafted: number; sent: number;
    }[];
  return {
    stop,
    steps: rows.slice(0, 20).map(row => ({
      id: `${row.initial_send_id}:${row.day}`,
      day: row.day,
      dueAt: row.due_at,
      state: row.sent ? "sent"
        : stop || row.status === "cancelled" ? "cancelled"
        : row.drafted ? "draft_prepared" : "scheduled",
    })),
    hasMore: rows.length > 20,
  };
}

/** Opt-out is stronger than an earlier cancellation or verified reply. */
export function getOutreachSequenceStop(leadId: string): FollowUpStatus["stop"] {
  const db = getDb();
  const row = db.prepare(`SELECT reason, created_at FROM (
    SELECT 'opt_out' AS reason, created_at, 0 AS priority FROM outreach_opt_outs WHERE lead_id = ?
    UNION ALL
    SELECT reason, created_at, 1 AS priority FROM outreach_sequence_stops WHERE lead_id = ?
  ) ORDER BY priority LIMIT 1`).get(leadId, leadId) as { reason: string; created_at: string } | undefined;
  if (!row) return null;
  const reason = row.reason === "reply" || row.reason === "cancelled" || row.reason === "opt_out"
    ? row.reason : "stopped";
  return { reason, at: row.created_at };
}
