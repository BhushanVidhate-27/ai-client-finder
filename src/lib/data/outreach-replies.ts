import { getDb } from "@/lib/data/db";
import { stopFollowUps } from "@/lib/data/followups";

/** Only call with authenticated inbound provider data, not public request fields. */
export function recordVerifiedReply(input: {
  provider: string;
  originalMessageId: string;
  senderEmail: string;
}): boolean {
  const sender = input.senderEmail.trim().toLowerCase();
  if (!sender || !input.originalMessageId.trim() || !input.provider || input.provider === "mock") return false;
  const rows = getDb().prepare(
    "SELECT DISTINCT lead_id FROM outreach_sends WHERE provider = ? AND message_id = ? AND lower(recipient_email) = ? AND status = 'sent'"
  ).all(input.provider, input.originalMessageId, sender) as {lead_id: string}[];
  if (rows.length !== 1) return false;
  stopFollowUps(rows[0].lead_id, "reply");
  return true;
}
