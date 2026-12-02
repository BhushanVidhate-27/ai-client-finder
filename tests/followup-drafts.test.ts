import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { createOutreachDraft, getOutreachDraft } from "@/lib/data/outreach";
import { scheduleFollowUps, stopFollowUps } from "@/lib/data/followups";
import { prepareDueFollowUpDrafts } from "@/lib/data/followup-drafts";

describe("due follow-up drafts", () => {
  beforeEach(() => {
    resetDatabase(getDb());
    const d = createOutreachDraft({leadId:"l", subject:"Website", body:"Hello"});
    getDb().prepare(`INSERT INTO outreach_sends
      (id, lead_id, draft_id, recipient_email, draft_hash, idempotency_key, decision, status, provider, message_id, created_at, updated_at)
      VALUES ('s', 'l', ?, 'test@example.invalid', ?, 'key', 'SEND', 'sent', 'resend', 'message', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run(d.id,d.contentHash);
    scheduleFollowUps("s");
  });
  it("creates one review-only draft and waits for the first actual follow-up", () => {
    expect(prepareDueFollowUpDrafts("2026-12-03T00:00:00Z")).toEqual([]);
    const ids = prepareDueFollowUpDrafts("2026-12-08T00:00:00Z");
    expect(ids).toHaveLength(1);
    expect(getOutreachDraft(ids[0])?.status).toBe("pending_review");
    expect(prepareDueFollowUpDrafts("2026-12-09T00:00:00Z")).toEqual([]);
  });
  it("does not create drafts after a reply", () => {
    stopFollowUps("l","reply");
    expect(prepareDueFollowUpDrafts("2026-12-08T00:00:00Z")).toEqual([]);
  });
});
