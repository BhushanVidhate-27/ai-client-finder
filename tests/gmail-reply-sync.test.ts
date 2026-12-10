import { describe, expect, it, vi } from "vitest";
import { synchronizeGmailReplies } from "@/lib/outreach-safety/gmail-reply-sync";
describe("Gmail reply reconciliation", () => {
  it("uses exact RFC mapping and sender", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({messages: [{id: "m"}]}))
      .mockResolvedValueOnce(Response.json({payload: {headers: [{name: "From", value: "Owner <owner@example.invalid>"}, {name: "In-Reply-To", value: "<original@example.invalid>"}]}}));
    const resolveOriginal = vi.fn(async () => ({provider: "resend", originalMessageId: "provider-id"}));
    const recordReply = vi.fn(() => true);
    expect(await synchronizeGmailReplies({accessToken: "mock", afterSeconds: 1700000000, fetcher, resolveOriginal, recordReply})).toBe(1);
    expect(resolveOriginal).toHaveBeenCalledWith("<original@example.invalid>");
    expect(recordReply).toHaveBeenCalledWith({provider: "resend", originalMessageId: "provider-id", senderEmail: "owner@example.invalid"});
  });
  it("rejects failed authentication without recording replies", async () => {
    const recordReply = vi.fn(() => true);
    await expect(synchronizeGmailReplies({accessToken: "mock", afterSeconds: 1700000000, fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {status: 401})), resolveOriginal: async () => null, recordReply})).rejects.toThrow("401");
    expect(recordReply).not.toHaveBeenCalled();
  });
  it("includes archived mail, fetches headers only and deduplicates paged deliveries", async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({messages: [{id: "archived"}], nextPageToken: "next"}))
      .mockResolvedValueOnce(Response.json({messages: [{id: "archived"}, {id: "draft"}]}))
      .mockResolvedValueOnce(Response.json({labelIds: [], payload: {headers: [
        {name: "From", value: "lead@example.invalid"},
        {name: "In-Reply-To", value: "<original@example.invalid>"},
      ]}}))
      .mockResolvedValueOnce(Response.json({labelIds: ["DRAFT"], payload: {headers: [
        {name: "From", value: "lead@example.invalid"},
        {name: "In-Reply-To", value: "<original@example.invalid>"},
      ]}}));
    const recordReply = vi.fn(() => true);
    expect(await synchronizeGmailReplies({
      accessToken: "mock", afterSeconds: 1700000000, fetcher, recordReply,
      resolveOriginal: async () => ({provider: "resend", originalMessageId: "delivery"}),
    })).toBe(1);
    const first = new URL(String(fetcher.mock.calls[0][0]));
    expect(first.searchParams.get("q")).toBe("in:anywhere -in:drafts after:1700000000");
    expect(first.searchParams.get("includeSpamTrash")).toBe("true");
    const metadata = new URL(String(fetcher.mock.calls[2][0]));
    expect(metadata.searchParams.get("format")).toBe("metadata");
    expect(metadata.searchParams.getAll("metadataHeaders")).toEqual(["From", "In-Reply-To"]);
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(recordReply).toHaveBeenCalledTimes(1);
  });

  it("fails closed on truncated pagination before fetching any message or resolving any reply", async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const page of ["one", "two", "three"]) {
      fetcher.mockResolvedValueOnce(Response.json({messages: [{id: page}], nextPageToken: page}));
    }
    const recordReply = vi.fn(() => true);
    const resolveOriginal = vi.fn(async () => null);
    await expect(synchronizeGmailReplies({
      accessToken: "mock", afterSeconds: 1700000000, fetcher, resolveOriginal, recordReply,
    })).rejects.toThrow("page limit");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(resolveOriginal).not.toHaveBeenCalled();
    expect(recordReply).not.toHaveBeenCalled();
  });
});
