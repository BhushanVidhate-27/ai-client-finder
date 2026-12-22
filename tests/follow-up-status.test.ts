import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/admin/history/leads/[id]/stop-outreach/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { getDb } from "@/lib/data/db";
import { prepareDueFollowUpDrafts } from "@/lib/data/followup-drafts";
import { getFollowUpStatus, scheduleFollowUps, stopFollowUps } from "@/lib/data/followups";
import { createOutreachDraft, recordOutreachOptOut } from "@/lib/data/outreach";
import { resetDatabase } from "@/lib/data/schema";

function seedLead(id: string) {
  getDb().prepare(`INSERT INTO leads (id, place_id, business_name, address, maps_url, created_at, updated_at)
    VALUES (?, ?, 'Synthetic storefront', 'Fixture address', '', '2026-12-01', '2026-12-01')`).run(id, id);
}
function seedSend(leadId: string, sendId: string, draftId: string, provider = "resend") {
  getDb().prepare(`INSERT INTO outreach_sends
    (id, lead_id, draft_id, recipient_email, draft_hash, idempotency_key, decision, status, provider, message_id, created_at, updated_at)
    VALUES (?, ?, ?, 'fixture@example.invalid', 'hash', ?, 'SEND', 'sent', ?, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`)
    .run(sendId, leadId, draftId, "key-" + sendId, provider, "fixture-message-" + sendId);
}
async function request(authenticated: boolean, origin?: string) {
  const headers = new Headers({ host: "finder.example.invalid" });
  if (origin) headers.set("origin", origin);
  if (authenticated) headers.set("cookie", `${SESSION_COOKIE_NAME}=${await createSessionToken("fixture-operator")}`);
  return new Request("https://finder.example.invalid/api/admin/history/leads/demo-a/stop-outreach", {
    method: "POST", headers,
  });
}
const localOrigin = "https://finder.example.invalid";
const context = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "fixture-only-thirty-two-characters-or-more");
  resetDatabase(getDb());
  for (const id of ["a", "b"]) {
    seedLead(id);
    const draft = createOutreachDraft({ leadId: id, body: "Initial fixture" });
    seedSend(id, "initial-" + id, draft.id);
    expect(scheduleFollowUps("initial-" + id)).toBe(2);
  }
});
afterEach(() => vi.unstubAllEnvs());

describe("operator outreach stop", () => {
  it("requires authentication and matching origin and validates the lead", async () => {
    expect((await POST(await request(false, localOrigin), context("a"))).status).toBe(401);
    expect((await POST(await request(true), context("a"))).status).toBe(403);
    expect((await POST(await request(true, "https://other.example.invalid"), context("a"))).status).toBe(403);
    expect((await POST(await request(true, localOrigin), context("unknown"))).status).toBe(404);
    expect(getFollowUpStatus("a").stop).toBe(null);
  });

  it("cancels only the selected lead, persists idempotently and blocks future draft preparation", async () => {
    const result = await POST(await request(true, localOrigin), context("a"));
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    const response = await result.json();
    expect(response.stop.reason).toBe("cancelled");
    expect(response.steps.map((s: { state: string }) => s.state)).toEqual(["cancelled", "cancelled"]);
    expect(getFollowUpStatus("b").steps.map(s => s.state)).toEqual(["scheduled", "scheduled"]);
    expect(await (await POST(await request(true, localOrigin), context("a"))).json()).toEqual(response);
    expect(prepareDueFollowUpDrafts("2026-12-04T00:00:00Z")).toHaveLength(1);
    expect(getFollowUpStatus("b").steps.find(s => s.day === 3)?.state).toBe("draft_prepared");
    expect(scheduleFollowUps("initial-a")).toBe(0);
  });

  it("preserves reply and opt-out reasons, and only reports non-mock sends as sent", async () => {
    const draft = createOutreachDraft({ leadId: "a", body: "Follow up fixture",
      metadata: { followUpInitialSendId: "initial-a", followUpDay: 3 } });
    seedSend("a", "follow-up-a", draft.id, "mock");
    expect(getFollowUpStatus("a").steps.find(s => s.day === 3)?.state).toBe("draft_prepared");
    getDb().prepare("UPDATE outreach_sends SET provider = 'resend' WHERE id = 'follow-up-a'").run();
    stopFollowUps("a", "reply");
    await POST(await request(true, localOrigin), context("a"));
    expect(getFollowUpStatus("a").stop?.reason).toBe("reply");
    expect(getFollowUpStatus("a").steps.find(s => s.day === 3)?.state).toBe("sent");
    recordOutreachOptOut("a", "explicit", "fixture");
    expect(getFollowUpStatus("a").stop?.reason).toBe("opt_out");
    expect(JSON.stringify(getFollowUpStatus("a"))).not.toContain("fixture@example.invalid");
  });
});
