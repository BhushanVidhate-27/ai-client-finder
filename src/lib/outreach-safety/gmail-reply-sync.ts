type Header = { name: string; value: string };
type GmailMessage = { payload?: { headers?: Header[] }; labelIds?: string[] };
type Page = { messages?: { id: string }[]; nextPageToken?: string };

const MAX_PAGES = 3;
const PAGE_SIZE = 100;

export interface GmailReplySyncOptions {
  accessToken: string;
  /** Conservative lower bound derived from the earliest active outbound record. */
  afterSeconds: number;
  /** Resolve an RFC Message-ID to a verified outbound provider ID; never guess. */
  resolveOriginal: (rfcMessageId: string) => Promise<{ provider: string; originalMessageId: string } | null>;
  recordReply: (input: { provider: string; originalMessageId: string; senderEmail: string }) => boolean;
  fetcher?: typeof fetch;
}

export async function synchronizeGmailReplies(options: GmailReplySyncOptions): Promise<number> {
  if (!options.accessToken.trim()) throw new Error("Gmail access token missing");
  if (!Number.isSafeInteger(options.afterSeconds) || options.afterSeconds < 1) {
    throw new Error("Invalid Gmail reconciliation window");
  }
  const fetcher = options.fetcher ?? fetch;
  const base = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
  async function read<T>(url: string): Promise<T> {
    const response = await fetcher(url, {
      headers: { Authorization: "Bearer " + options.accessToken },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) throw new Error("Gmail reconciliation failed: " + response.status);
    const data = await response.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Malformed Gmail reconciliation response");
    }
    return data as T;
  }

  const tokens = new Set<string>();
  const ids = new Set<string>();
  let token: string | undefined;
  // Gmail date strings use PST; epoch seconds preserve the absolute boundary.
  // Do not restrict to the inbox: archived/spam/trash replies can still ask us to stop.
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
    const params = new URLSearchParams({
      q: `in:anywhere -in:drafts after:${options.afterSeconds}`,
      includeSpamTrash: "true",
      maxResults: String(PAGE_SIZE),
    });
    if (token) params.set("pageToken", token);
    const page = await read<Page>(base + "?" + params);
    const messages = page.messages === undefined ? [] : page.messages;
    if (!Array.isArray(messages) || messages.length > PAGE_SIZE) {
      throw new Error("Malformed Gmail reconciliation page");
    }
    for (const item of messages) {
      if (!item || typeof item.id !== "string" || !item.id.trim()) {
        throw new Error("Malformed Gmail message identifier");
      }
      ids.add(item.id);
    }
    token = page.nextPageToken;
    if (token === undefined) break;
    if (typeof token !== "string" || !token.trim() || tokens.has(token)) {
      throw new Error("Invalid Gmail page token");
    }
    tokens.add(token);
  }
  // No metadata work or drafting after an incomplete index scan. Do not treat
  // a capped mailbox as proof nobody replied.
  if (token !== undefined) throw new Error("Gmail reconciliation page limit exceeded");

  let count = 0;
  for (const id of ids) {
    const message = await read<GmailMessage>(
      base + "/" + encodeURIComponent(id) + "?format=metadata&metadataHeaders=From&metadataHeaders=In-Reply-To",
    );
    if (message.labelIds?.includes("DRAFT")) continue;
    const headers = message.payload?.headers ?? [];
    if (!Array.isArray(headers) ||
      !headers.every(h => h && typeof h.name === "string" && typeof h.value === "string")) {
      throw new Error("Malformed Gmail message headers");
    }
    const from = headers.filter(h => h.name.toLowerCase() === "from");
    const reply = headers.filter(h => h.name.toLowerCase() === "in-reply-to");
    if (from.length !== 1 || reply.length !== 1) continue;
    const sender = from[0].value.trim().match(/^(?:[^<>]*<)?([^<>\s,;]+@[^<>\s,;]+)>?$/)?.[1];
    const original = reply[0].value.trim();
    if (!sender || !/^<[^<>\s]+>$/.test(original)) continue;
    const binding = await options.resolveOriginal(original);
    if (binding && options.recordReply({ ...binding, senderEmail: sender })) count++;
  }
  return count;
}
