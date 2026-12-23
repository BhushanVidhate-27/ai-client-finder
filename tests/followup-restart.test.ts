import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Follow-up restart regressions (Prompt 5).
 *
 * Every phase loads a fresh module registry against the same on-disk SQLite
 * file, which is what a process restart looks like from persisted state's
 * point of view: only rows survive. Verified replies, owner stops, opt-outs
 * and prepared review drafts must therefore be identical before and after
 * the restart, and no mail may ever be sent by reconciliation.
 */

let tempDir: string | null = null;
let originalDatabasePath: string | undefined;

function enterRestartEnvironment() {
  tempDir = mkdtempSync(path.join(tmpdir(), "acf-followup-restart-"));
  originalDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(tempDir, "app.sqlite");
}

function leaveRestartEnvironment() {
  if (originalDatabasePath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = originalDatabasePath;
  originalDatabasePath = undefined;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
  vi.resetModules();
}

afterEach(() => {
  leaveRestartEnvironment();
  vi.unstubAllEnvs();
});

async function loadFresh() {
  vi.resetModules();
  const [db, followups, followupDrafts, outreach, replies, bindings] = await Promise.all([
    import("@/lib/data/db"),
    import("@/lib/data/followups"),
    import("@/lib/data/followup-drafts"),
    import("@/lib/data/outreach"),
    import("@/lib/data/outreach-replies"),
    import("@/lib/data/outreach-message-bindings"),
  ]);
  return { db, followups, followupDrafts, outreach, replies, bindings };
}

type Modules = Awaited<ReturnType<typeof loadFresh>>;

const sentAt = "2026-12-01T00:00:00Z";
const dueNow = "2026-12-10T00:00:00Z";

function seedSentSequence(mods: Modules, leadId: string, sendId: string) {
  const draft = mods.outreach.createOutreachDraft({
    leadId, subject: "Synthetic", body: "Synthetic note",
  });
  mods.db.getDb().prepare(`INSERT INTO outreach_sends
    (id, lead_id, draft_id, recipient_email, draft_hash, idempotency_key,
     decision, status, provider, message_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'SEND', 'sent', 'resend', ?, ?, ?)`
  ).run(sendId, leadId, draft.id, leadId + "@example.invalid", draft.contentHash,
    sendId, "provider-" + sendId, sentAt, sentAt);
  expect(mods.bindings.bindVerifiedOutboundMessage(sendId, "<" + sendId + "@example.invalid>")).toBe(true);
  expect(mods.followups.scheduleFollowUps(sendId)).toBe(2);
}

function snapshot(mods: Modules) {
  const all = (sql: string) => mods.db.getDb().prepare(sql).all();
  return {
    stops: all("SELECT lead_id, reason, created_at FROM outreach_sequence_stops ORDER BY lead_id"),
    followups: all("SELECT initial_send_id, day, due_at, status FROM outreach_followups ORDER BY initial_send_id, day"),
    drafts: all("SELECT id, lead_id, status, metadata_json FROM outreach_drafts ORDER BY id"),
    sends: all("SELECT id, lead_id, status, provider, message_id FROM outreach_sends ORDER BY id"),
    replyStop: mods.followups.getFollowUpStatus("reply-lead").stop,
    optOutStop: mods.followups.getFollowUpStatus("optout-lead").stop,
  };
}

describe("follow-up state survives a restart", () => {
  it("keeps verified replies, opt-outs and review drafts identical across a process restart", async () => {
    enterRestartEnvironment();

    // --- first process: verify a reply, record an opt-out, draft one follow-up
    const first = await loadFresh();
    seedSentSequence(first, "reply-lead", "send-reply");
    seedSentSequence(first, "draft-lead", "send-draft");
    seedSentSequence(first, "optout-lead", "send-optout");

    expect(first.replies.recordVerifiedReply({
      provider: "resend",
      originalMessageId: "provider-send-reply",
      senderEmail: "reply-lead@example.invalid",
    })).toBe(true);
    first.outreach.recordOutreachOptOut("optout-lead", "unsubscribe", "test");

    // Only the un-stopped, due sequence gets a review-only draft.
    const prepared = first.followupDrafts.prepareDueFollowUpDrafts(dueNow);
    expect(prepared).toHaveLength(1);
    expect(first.outreach.getOutreachDraft(prepared[0])?.status).toBe("pending_review");

    const before = snapshot(first);
    expect(before.replyStop?.reason).toBe("reply");
    expect(before.optOutStop?.reason).toBe("opt_out");
    expect(before.stops.map(row => (row as { lead_id: string }).lead_id)).toEqual([
      "optout-lead", "reply-lead",
    ]);
    expect(before.drafts).toHaveLength(4); // three seeded notes + one prepared follow-up
    expect(before.sends).toHaveLength(3);  // reconciliation never sends

    // --- second process: only the SQLite file is shared ---------------------
    const second = await loadFresh();
    const after = snapshot(second);
    expect(after).toEqual(before);

    // Re-running draft preparation after the restart changes nothing: no
    // duplicate review draft, no rescheduled follow-up, no mail sent.
    expect(second.followupDrafts.prepareDueFollowUpDrafts(dueNow)).toEqual([]);
    expect(snapshot(second)).toEqual(before);

    // Stops remain enforced for new due work after the restart.
    expect(second.followups.getFollowUpStatus("reply-lead").stop?.reason).toBe("reply");
    expect(second.followups.getFollowUpStatus("optout-lead").stop?.reason).toBe("opt_out");
    expect(second.followups.getFollowUpStatus("draft-lead").steps.every(
      step => step.state === "draft_prepared" || step.state === "scheduled",
    )).toBe(true);
  });
});
