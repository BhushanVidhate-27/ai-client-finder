import { describe, it, expect, vi } from "vitest";
vi.mock("@/lib/data/db", () => ({ getDb: () => ({ prepare: () => ({ get: missing }) }) }));
vi.mock("@/lib/data/followup-drafts", () => ({ prepareDueFollowUpDrafts: prepare }));
vi.mock("@/lib/data/outreach-message-bindings", () => ({ resolveVerifiedOutboundMessage: vi.fn() }));
vi.mock("@/lib/data/outreach-replies", () => ({ recordVerifiedReply: vi.fn() }));
const { missing, prepare } = vi.hoisted(() => ({ missing: vi.fn(), prepare: vi.fn(() => ["draft"]) }));
import { runGmailFollowUpCycle } from "@/lib/outreach-safety/gmail-follow-up-cycle";
describe("Gmail follow-up cycle", () => {
  it("blocks unmapped sends before contacting Gmail", async () => {
    missing.mockReturnValueOnce({id: "send"});
    const fetcher = vi.fn<typeof fetch>();
    await expect(runGmailFollowUpCycle("token", undefined, fetcher)).rejects.toThrow("binding missing");
    expect(fetcher).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
  it("blocks drafts on Gmail authentication failure", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", {status: 401}));
    await expect(runGmailFollowUpCycle("token", undefined, fetcher)).rejects.toThrow("401");
    expect(prepare).not.toHaveBeenCalled();
  });
  it("prepares drafts after successful reconciliation", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({messages: []})));
    await expect(runGmailFollowUpCycle("token", undefined, fetcher)).resolves.toEqual(["draft"]);
  });
});
