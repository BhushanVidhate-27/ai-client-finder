import { getDb, withTransaction } from "@/lib/data/db";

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
