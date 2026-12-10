import { runGmailFollowUpCycle } from "./gmail-follow-up-cycle";

export async function refreshGmailAccessToken(env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): Promise<string> {
  const clientId = env.GMAIL_CLIENT_ID?.trim();
  const clientSecret = env.GMAIL_CLIENT_SECRET?.trim();
  const refreshToken = env.GMAIL_REFRESH_TOKEN?.trim();
  if (!clientId || !clientSecret || !refreshToken) throw new Error("Gmail OAuth configuration missing");
  const response = await fetcher("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: {"Content-Type": "application/x-www-form-urlencoded"},
    body: new URLSearchParams({client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token"}),
    signal: AbortSignal.timeout(15000),
    redirect: "error"
  });
  if (!response.ok) throw new Error("Gmail OAuth refresh failed: " + response.status);
  const data = await response.json() as {access_token?: unknown; token_type?: unknown};
  if (typeof data.access_token !== "string" || !data.access_token.trim() || typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer") throw new Error("Invalid Gmail OAuth response");
  return data.access_token;
}

export async function runConfiguredGmailFollowUpCycle(
  hooks: { signal?: AbortSignal; prepareDrafts?: (now: string) => string[] } = {},
): Promise<string[]> {
  const signal = hooks.signal;
  const boundedFetch: typeof fetch = (resource, init) => {
    signal?.throwIfAborted();
    const perRequest = init?.signal;
    return fetch(resource, {
      ...init,
      signal: signal && perRequest ? AbortSignal.any([signal, perRequest]) : signal ?? perRequest,
    });
  };
  const token = await refreshGmailAccessToken(process.env, boundedFetch);
  return runGmailFollowUpCycle(token, undefined, boundedFetch, hooks);
}
