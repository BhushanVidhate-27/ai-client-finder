import { beforeEach, describe, expect, it } from "vitest";
import { recordOutreachOptOut, removeOutreachOptOut } from "@/lib/data/outreach";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { scheduleFollowUps, stopFollowUps } from "@/lib/data/followups";

function seed(provider = "resend", status = "sent") {
  getDb().prepare(`INSERT INTO outreach_sends
    (id, lead_id, draft_id, recipient_email, draft_hash, idempotency_key, decision, status, provider, message_id, created_at, updated_at)
    VALUES ('s', 'l', 'd', 'test@example.invalid', 'hash', 'key', 'SEND', ?, ?, 'message', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run(status, provider);
}
describe("durable follow-ups", () => {
  beforeEach(() => resetDatabase(getDb()));
  it("persists exactly two schedules without duplicates", () => {
    seed();
    expect(scheduleFollowUps("s")).toBe(2);
    expect(scheduleFollowUps("s")).toBe(0);
    expect(getDb().prepare("SELECT day, due_at FROM outreach_followups ORDER BY day").all()).toEqual([
      {day: 3, due_at: "2026-12-04T00:00:00.000Z"},
      {day: 7, due_at: "2026-12-08T00:00:00.000Z"}
    ]);
  });
  it("cancels pending schedules and prevents rescheduling", () => {
    seed();
    scheduleFollowUps("s");
    stopFollowUps("l", "reply");
    expect(scheduleFollowUps("s")).toBe(0);
    expect(getDb().prepare("SELECT * FROM outreach_followups WHERE status = 'pending'").all()).toHaveLength(0);
  });
  it("cancels schedules on opt-out and never silently resumes them", () => {
    seed();
    scheduleFollowUps("s");
    recordOutreachOptOut("l", "unsubscribe", "test");
    expect(getDb().prepare("SELECT * FROM outreach_followups WHERE status = 'pending'").all()).toHaveLength(0);
    removeOutreachOptOut("l");
    expect(scheduleFollowUps("s")).toBe(0);
  });
  it("does not schedule mock sends", () => {
    seed("mock");
    expect(scheduleFollowUps("s")).toBe(0);
  });
  it("does not schedule failed sends", () => {
    seed("resend", "failed");
    expect(scheduleFollowUps("s")).toBe(0);
  });
});
