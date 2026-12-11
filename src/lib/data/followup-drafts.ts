import { getDb, withTransaction } from "@/lib/data/db";
import { createOutreachDraft } from "@/lib/data/outreach";

export function prepareDueFollowUpDrafts(now = new Date().toISOString(), assertActive?: () => void): string[] {
  if (!Number.isFinite(Date.parse(now))) throw new Error("Invalid follow-up clock");
  return withTransaction(() => {
    assertActive?.();
    const db = getDb();
    const rows = db.prepare(`SELECT f.initial_send_id, f.day, s.lead_id, s.recipient_email,
      d.subject, d.website_version_id, d.website_url
      FROM outreach_followups f JOIN outreach_sends s ON s.id = f.initial_send_id
      JOIN outreach_drafts d ON d.id = s.draft_id AND d.lead_id = s.lead_id
      WHERE f.status = 'pending' AND julianday(f.due_at) <= julianday(?)
      AND s.status = 'sent' AND s.provider != 'mock'
      AND NOT EXISTS (SELECT 1 FROM outreach_sequence_stops x WHERE x.lead_id = s.lead_id)
      AND NOT EXISTS (SELECT 1 FROM outreach_opt_outs x WHERE x.lead_id = s.lead_id)
      AND NOT EXISTS (SELECT 1 FROM outreach_drafts x WHERE x.lead_id = s.lead_id
        AND json_extract(x.metadata_json, '$.followUpInitialSendId') = f.initial_send_id
        AND json_extract(x.metadata_json, '$.followUpDay') = f.day)
      AND NOT EXISTS (
        SELECT 1 FROM outreach_drafts final JOIN outreach_sends fs ON fs.draft_id = final.id
        WHERE final.lead_id = s.lead_id AND fs.lead_id = s.lead_id
        AND fs.recipient_email = s.recipient_email AND fs.status = 'sent' AND fs.provider != 'mock'
        AND json_extract(final.metadata_json, '$.followUpInitialSendId') = f.initial_send_id
        AND json_extract(final.metadata_json, '$.followUpDay') = 7)
      AND (f.day = 3 OR EXISTS (
        SELECT 1 FROM outreach_drafts p JOIN outreach_sends ps ON ps.draft_id = p.id
        WHERE p.lead_id = s.lead_id AND ps.lead_id = s.lead_id
        AND ps.recipient_email = s.recipient_email AND ps.status = 'sent' AND ps.provider != 'mock'
        AND json_extract(p.metadata_json, '$.followUpInitialSendId') = f.initial_send_id
        AND json_extract(p.metadata_json, '$.followUpDay') = 3
        AND julianday(?) - julianday(ps.updated_at) >= 4))
      ORDER BY f.due_at LIMIT 100`).all(now, now) as {
        initial_send_id: string; day: number; lead_id: string; recipient_email: string;
        subject: string | null; website_version_id: string | null; website_url: string | null;
      }[];
    return rows.map(row => createOutreachDraft({
      leadId: row.lead_id,
      subject: row.subject ? "Following up: " + row.subject : "Following up",
      body: row.day === 3
        ? "Hi, I wanted to follow up on my previous message about your website. Would you be interested in discussing it? If not, please let me know and I will stop following up."
        : "Hi, this is my final follow-up about your website. If you would like to discuss it, I would be happy to hear from you. Otherwise, I will leave it here.",
      status: "pending_review",
      websiteVersionId: row.website_version_id,
      websiteUrl: row.website_url,
      metadata: { followUpInitialSendId: row.initial_send_id, followUpDay: row.day, intendedRecipient: row.recipient_email }
    }).id);
  });
}
