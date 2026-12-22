import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { scheduleFollowUps } from "@/lib/data/followups";
import { recordVerifiedReply } from "@/lib/data/outreach-replies";

describe("verified replies", () => {
  beforeEach(() => {
    resetDatabase(getDb());
    getDb().prepare(`INSERT INTO outreach_sends
      (id, lead_id, draft_id, recipient_email, draft_hash, idempotency_key, decision, status, provider, message_id, created_at, updated_at)
      VALUES ('s', 'l', 'd', 'test@example.invalid', 'hash', 'key', 'SEND', 'sent', 'resend', 'message', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run();
    scheduleFollowUps("s");
  });
  it("rejects mismatched sender or message", () => {
    expect(recordVerifiedReply({provider:"resend", originalMessageId:"message", senderEmail:"other@example.invalid"})).toBe(false);
    expect(recordVerifiedReply({provider:"resend", originalMessageId:"wrong", senderEmail:"test@example.invalid"})).toBe(false);
    expect(getDb().prepare("SELECT * FROM outreach_followups WHERE status = 'pending'").all()).toHaveLength(2);
  });
  it("cancels on exact match and tolerates duplicate replies", () => {
    const reply = {provider:"resend", originalMessageId:"message", senderEmail:"TEST@example.invalid"};
    expect(recordVerifiedReply(reply)).toBe(true);
    expect(recordVerifiedReply(reply)).toBe(true);
    expect(getDb().prepare("SELECT * FROM outreach_followups WHERE status = 'pending'").all()).toHaveLength(0);
  });
});
