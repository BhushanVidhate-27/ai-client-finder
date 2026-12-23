import { beforeEach, describe, expect, it, vi } from "vitest";
import { runGmailFollowUpCycle } from "@/lib/outreach-safety/gmail-follow-up-cycle";
import { createOutreachDraft } from "@/lib/data/outreach";
import { recordOutreachOptOut } from "@/lib/data/outreach";
import { bindVerifiedOutboundMessage } from "@/lib/data/outreach-message-bindings";
import { getFollowUpStatus, scheduleFollowUps } from "@/lib/data/followups";
import { resetDatabase } from "@/lib/data/schema";
import { getDb } from "@/lib/data/db";

/**
 * Follow-up regressions (Prompt 5): timeouts, retry invariants, opt-out
 * short-circuits and the drafts-only guarantee. Every scenario runs against
 * synthetic fixtures and must prove that no mail was sent.
 */

const now = "2026-12-10T00:00:00Z";
const sentAt = "2026-12-01T00:00:00Z";

function seed(id: string) {
  const draft = createOutreachDraft({ leadId: id, subject: "Synthetic", body: "Synthetic note" });
  getDb().prepare(`INSERT INTO outreach_sends
    (id, lead_id, draft_id, recipient_email, draft_hash, idempotency_key,
     decision, status, provider, message_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'SEND', 'sent', 'resend', ?, ?, ?)`
  ).run(id, id, draft.id, id + "@example.invalid", draft.contentHash,
    id, "provider-" + id, sentAt, sentAt);
  expect(bindVerifiedOutboundMessage(id, "<" + id + "@example.invalid>")).toBe(true);
  expect(scheduleFollowUps(id)).toBe(2);
}

const count = (table: string) =>
  (getDb().prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;

/** Empty but healthy mailbox: every message indexed, no replies. */
const emptyInbox = () => vi.fn<typeof fetch>().mockResolvedValue(
  Response.json({ messages: [] }));

beforeEach(() => resetDatabase(getDb()));

describe("follow-up regressions (Prompt 5)", () => {
  it("an aborted (timed-out) cycle contacts no provider and prepares no drafts", async () => {
    seed("active");
    const token = vi.fn(async () => "token");
    const fetcher = vi.fn<typeof fetch>();
    const signal = AbortSignal.abort(new Error("cycle timeout"));

    await expect(runGmailFollowUpCycle(token, now, fetcher, { signal }))
      .rejects.toThrow("cycle timeout");

    expect(token).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(count("outreach_drafts")).toBe(1); // only the seeded note
    expect(getFollowUpStatus("active").steps.every(s => s.state === "scheduled")).toBe(true);
  });

  it("retry after an aborted cycle prepares exactly one review draft and never sends", async () => {
    seed("active");
    const aborted = AbortSignal.abort(new Error("cycle timeout"));
    await expect(
      runGmailFollowUpCycle("token", now, vi.fn<typeof fetch>(), { signal: aborted }),
    ).rejects.toThrow("cycle timeout");

    // Retry with a healthy fixture inbox: exactly one draft, review-only.
    const ids = await runGmailFollowUpCycle("token", now, emptyInbox());
    expect(ids).toHaveLength(1);
    const { getOutreachDraft } = await import("@/lib/data/outreach");
    expect(getOutreachDraft(ids[0])).toMatchObject({ leadId: "active", status: "pending_review" });

    // Repeated invocations settle to the same state: no duplicate draft,
    // no schedule change, and — critically — no send row was ever created.
    const sendsBefore = count("outreach_sends");
    const draftsBefore = count("outreach_drafts");
    expect(await runGmailFollowUpCycle("token", now, emptyInbox())).toEqual([]);
    expect(await runGmailFollowUpCycle("token", now, emptyInbox())).toEqual([]);
    expect(count("outreach_sends")).toBe(sendsBefore);
    expect(count("outreach_drafts")).toBe(draftsBefore);
    expect(getDb().prepare("SELECT count(*) n FROM outreach_sends WHERE provider != 'resend'").get())
      .toEqual({ n: 0 });
    expect(getFollowUpStatus("active").steps.every(
      s => s.state === "draft_prepared" || s.state === "scheduled",
    )).toBe(true);
  });

  it("an opt-out short-circuits the cycle before any provider read", async () => {
    seed("optout-lead");
    recordOutreachOptOut("optout-lead", "unsubscribe", "test");
    const token = vi.fn(async () => "token");
    const fetcher = vi.fn<typeof fetch>();

    await expect(runGmailFollowUpCycle(token, now, fetcher)).resolves.toEqual([]);
    expect(token).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(count("outreach_drafts")).toBe(1); // seeded note only
    expect(count("outreach_sends")).toBe(1);
  });

  it("a failed mailbox read leaves schedules untouched so retry can succeed", async () => {
    seed("active");
    const failing = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 500 }));
    await expect(runGmailFollowUpCycle("token", now, failing)).rejects.toThrow("500");

    expect(getFollowUpStatus("active").steps.every(s => s.state === "scheduled")).toBe(true);
    expect(count("outreach_drafts")).toBe(1);

    const ids = await runGmailFollowUpCycle("token", now, emptyInbox());
    expect(ids).toHaveLength(1);
    expect(count("outreach_sends")).toBe(1); // retry drafted, never sent
  });
});
