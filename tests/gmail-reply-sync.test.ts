import { describe, expect, it, vi } from "vitest";
import { synchronizeGmailReplies } from "@/lib/outreach-safety/gmail-reply-sync";
describe("Gmail reply reconciliation", () => {
  it("uses exact RFC mapping and sender", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({messages: [{id: "m"}]}))
      .mockResolvedValueOnce(Response.json({payload: {headers: [{name: "From", value: "Owner <owner@example.invalid>"}, {name: "In-Reply-To", value: "<original@example.invalid>"}]}}));
    const resolveOriginal = vi.fn(async () => ({provider: "resend", originalMessageId: "provider-id"}));
    const recordReply = vi.fn(() => true);
    expect(await synchronizeGmailReplies({accessToken: "mock", fetcher, resolveOriginal, recordReply})).toBe(1);
    expect(resolveOriginal).toHaveBeenCalledWith("<original@example.invalid>");
    expect(recordReply).toHaveBeenCalledWith({provider: "resend", originalMessageId: "provider-id", senderEmail: "owner@example.invalid"});
  });
  it("rejects failed authentication without recording replies", async () => {
    const recordReply = vi.fn(() => true);
    await expect(synchronizeGmailReplies({accessToken: "mock", fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {status: 401})), resolveOriginal: async () => null, recordReply})).rejects.toThrow("401");
    expect(recordReply).not.toHaveBeenCalled();
  });
});
