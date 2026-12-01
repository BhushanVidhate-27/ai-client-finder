type Header = { name: string; value: string };
type GmailMessage = { payload?: { headers?: Header[] } };
export interface GmailReplySyncOptions {
  accessToken: string;
  /** Resolve an RFC Message-ID to a verified outbound provider ID; never guess. */
  resolveOriginal: (rfcMessageId: string) => Promise<{provider: string; originalMessageId: string} | null>;
  recordReply: (input: {provider: string; originalMessageId: string; senderEmail: string}) => boolean;
  fetcher?: typeof fetch;
}
export async function synchronizeGmailReplies(options: GmailReplySyncOptions): Promise<number> {
  if (!options.accessToken.trim()) throw new Error("Gmail access token missing");
  const fetcher = options.fetcher ?? fetch;
  const base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
  async function read<T>(url: string): Promise<T> {
    const response = await fetcher(url, {headers: {Authorization: "Bearer " + options.accessToken}, signal: AbortSignal.timeout(15000), redirect: "error"});
    if (!response.ok) throw new Error("Gmail reconciliation failed: " + response.status);
    return await response.json() as T;
  }
  let token: string | undefined;
  const seen = new Set<string>();
  let count = 0;
  do {
    const params = new URLSearchParams({q: "in:inbox", maxResults: "100"});
    if (token) params.set("pageToken", token);
    const page = await read<{messages?: {id: string}[]; nextPageToken?: string}>(base + "?" + params);
    for (const item of page.messages ?? []) {
      const message = await read<GmailMessage>(base + "/" + encodeURIComponent(item.id) + "?format=metadata&metadataHeaders=From&metadataHeaders=In-Reply-To");
      const headers = message.payload?.headers ?? [];
      const from = headers.filter(h => h.name.toLowerCase() === "from");
      const reply = headers.filter(h => h.name.toLowerCase() === "in-reply-to");
      if (from.length !== 1 || reply.length !== 1) continue;
      const sender = from[0].value.trim().match(/^(?:[^<>]*<)?([^<>\\s,;]+@[^<>\\s,;]+)>?$/)?.[1];
      const original = reply[0].value.trim();
      if (!sender || !/^<[^<>\\s]+>$/.test(original)) continue;
      const binding = await options.resolveOriginal(original);
      if (binding && options.recordReply({...binding, senderEmail: sender})) count++;
    }
    token = page.nextPageToken;
    if (token && seen.has(token)) throw new Error("Repeated Gmail page token");
    if (token) seen.add(token);
    if (seen.size > 100) throw new Error("Gmail reconciliation page limit exceeded");
  } while (token);
  return count;
}
