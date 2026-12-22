import { describe, expect, it, vi } from "vitest";
import { refreshGmailAccessToken } from "@/lib/outreach-safety/gmail-oauth";

const env = {NODE_ENV: "test" as const, GMAIL_CLIENT_ID: "client", GMAIL_CLIENT_SECRET: "secret", GMAIL_REFRESH_TOKEN: "refresh"};
describe("Gmail OAuth refresh", () => {
  it("fails before network access when configuration is missing", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(refreshGmailAccessToken({NODE_ENV: "test"}, fetcher)).rejects.toThrow("configuration missing");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("returns a valid bearer token", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({access_token: "token", token_type: "Bearer"}));
    await expect(refreshGmailAccessToken(env, fetcher)).resolves.toBe("token");
    expect(fetcher.mock.calls[0][0]).toBe("https://oauth2.googleapis.com/token");
    expect(fetcher.mock.calls[0][1]?.redirect).toBe("error");
  });
  it("does not expose provider response contents on failure", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("secret", {status: 401}));
    await expect(refreshGmailAccessToken(env, fetcher)).rejects.toThrow("Gmail OAuth refresh failed: 401");
  });
  it("rejects malformed token responses", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({access_token: "", token_type: "Bearer"}));
    await expect(refreshGmailAccessToken(env, fetcher)).rejects.toThrow("Invalid Gmail OAuth response");
  });
});
