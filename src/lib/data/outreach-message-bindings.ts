import { getDb, withTransaction } from "@/lib/data/db";

const valid = (id: string) => /^<[^<>\s]+@[^<>\s]+>$/.test(id);

/** Call only with an RFC identifier verified by the outbound provider. */
export function bindVerifiedOutboundMessage(sendId: string, rfcMessageId: string): boolean {
  if (!valid(rfcMessageId)) return false;
  return withTransaction(() => {
    const db = getDb();
    if (!db.prepare("SELECT id FROM outreach_sends WHERE id = ? AND status = 'sent' AND provider != 'mock' AND message_id IS NOT NULL").get(sendId)) return false;
    db.prepare("INSERT OR IGNORE INTO outreach_message_bindings(rfc_message_id, send_id) VALUES (?, ?)").run(rfcMessageId, sendId);
    return Boolean(db.prepare("SELECT send_id FROM outreach_message_bindings WHERE rfc_message_id = ? AND send_id = ?").get(rfcMessageId, sendId));
  });
}

export async function resolveVerifiedOutboundMessage(rfcMessageId: string): Promise<{provider: string; originalMessageId: string} | null> {
  if (!valid(rfcMessageId)) return null;
  const row = getDb().prepare("SELECT s.provider, s.message_id FROM outreach_message_bindings b JOIN outreach_sends s ON s.id = b.send_id WHERE b.rfc_message_id = ? AND s.status = 'sent' AND s.provider != 'mock' AND s.message_id IS NOT NULL").get(rfcMessageId) as {provider: string; message_id: string} | undefined;
  return row ? {provider: row.provider, originalMessageId: row.message_id} : null;
}
