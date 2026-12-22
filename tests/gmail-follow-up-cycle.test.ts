import { beforeEach, describe, expect, it, vi } from "vitest";
import { runGmailFollowUpCycle } from "@/lib/outreach-safety/gmail-follow-up-cycle";
import { createOutreachDraft, getOutreachDraft } from "@/lib/data/outreach";
import { bindVerifiedOutboundMessage } from "@/lib/data/outreach-message-bindings";
import { getFollowUpStatus, scheduleFollowUps, stopFollowUps } from "@/lib/data/followups";
import { resetDatabase } from "@/lib/data/schema";
import { getDb } from "@/lib/data/db";

const now = "2026-12-10T00:00:00Z";
const sentAt = "2026-12-01T00:00:00Z";

function seed(id: string, bound = true, initial?: string, day = 3) {
  const lead = initial ?? id;
  const draft = createOutreachDraft({
    leadId: lead, subject: "Synthetic", body: "Synthetic note",
    metadata: initial ? {followUpInitialSendId: initial, followUpDay: day} : {},
  });
  getDb().prepare(`INSERT INTO outreach_sends
    (id, lead_id, draft_id, recipient_email, draft_hash, idempotency_key,
     decision, status, provider, message_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'SEND', 'sent', 'resend', ?, ?, ?)`
  ).run(id, lead, draft.id, lead + "@example.invalid", draft.contentHash, id, "provider-" + id, sentAt, sentAt);
  if (bound) expect(bindVerifiedOutboundMessage(id, "<" + id + "@example.invalid>")).toBe(true);
  if (!initial) expect(scheduleFollowUps(id)).toBe(2);
}

beforeEach(() => resetDatabase(getDb()));

describe("Gmail follow-up cycle", () => {
  it("skips OAuth and reads when there are no active sequences", async () => {
    seed("stopped", false);
    stopFollowUps("stopped", "cancelled");
    seed("completed", false);
    seed("final", false, "completed", 7);
    const token = vi.fn(async () => "token");
    const fetcher = vi.fn<typeof fetch>();
    await expect(runGmailFollowUpCycle(token, now, fetcher)).resolves.toEqual([]);
    expect(token).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("blocks unmapped initial and follow-up deliveries before contacting Gmail", async () => {
    const token = vi.fn(async () => "token");
    const fetcher = vi.fn<typeof fetch>();
    seed("initial", false);
    await expect(runGmailFollowUpCycle(token, now, fetcher)).rejects.toThrow("binding missing");
    expect(bindVerifiedOutboundMessage("initial", "<initial@example.invalid>")).toBe(true);
    seed("day-three", false, "initial");
    await expect(runGmailFollowUpCycle(token, now, fetcher)).rejects.toThrow("binding missing");
    expect(token).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(getFollowUpStatus("initial").steps.find(s => s.day === 7)?.state).toBe("scheduled");
  });

  it("blocks drafts on provider auth failure or partial pagination", async () => {
    seed("active");
    const failed = vi.fn<typeof fetch>().mockResolvedValue(new Response("", {status: 401}));
    await expect(runGmailFollowUpCycle("token", now, failed)).rejects.toThrow("401");
    const incomplete = vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({messages: [], nextPageToken: "repeat"}));
    await expect(runGmailFollowUpCycle("token", now, incomplete)).rejects.toThrow("page token");
    expect(getFollowUpStatus("active").steps.every(s => s.state === "scheduled")).toBe(true);
  });

  it("stops a matched archived reply to day three; only the unrelated lead gets a review draft", async () => {
    seed("reply-lead");
    seed("day-three", true, "reply-lead");
    seed("other-lead");
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({messages: [{id: "archived"}]}))
      .mockResolvedValueOnce(Response.json({labelIds: [], payload: {headers: [
        {name: "From", value: "reply-lead@example.invalid"},
        {name: "In-Reply-To", value: "<day-three@example.invalid>"},
      ]}}));
    const ids = await runGmailFollowUpCycle("token", now, fetcher);
    expect(getFollowUpStatus("reply-lead").stop?.reason).toBe("reply");
    expect(ids).toHaveLength(1);
    expect(getOutreachDraft(ids[0])).toMatchObject({leadId: "other-lead", status: "pending_review"});
    const q = new URL(String(fetcher.mock.calls[0][0])).searchParams.get("q");
    expect(q).toContain("after:" + (Date.parse(sentAt) / 1_000 - 86_400));
    expect((getDb().prepare("SELECT count(*) n FROM outreach_sends").get() as {n: number}).n).toBe(3);
  });

  it("refuses to draft for any sequence that changed during mailbox reconciliation", async () => {
    seed("first");
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
      seed("arrived-during-scan");
      return Response.json({messages: []});
    });
    await expect(runGmailFollowUpCycle("token", now, fetcher)).rejects.toThrow("coverage changed");
    for (const id of ["first", "arrived-during-scan"]) {
      expect(getFollowUpStatus(id).steps.every(s => s.state === "scheduled")).toBe(true);
    }
  });
});
