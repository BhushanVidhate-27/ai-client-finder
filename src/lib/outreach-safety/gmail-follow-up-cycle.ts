import { runFollowUpCycle } from "./follow-up-runner";
import { synchronizeGmailReplies } from "./gmail-reply-sync";
import { resolveVerifiedOutboundMessage } from "@/lib/data/outreach-message-bindings";
import { recordVerifiedReply } from "@/lib/data/outreach-replies";
import { getDb } from "@/lib/data/db";

export async function runGmailFollowUpCycle(
  accessToken: string, now = new Date().toISOString(), fetcher?: typeof fetch,
  hooks?: { signal?: AbortSignal; prepareDrafts?: (now: string) => string[] },
): Promise<string[]> {
  return runFollowUpCycle({
    prepareDrafts: hooks?.prepareDrafts,
    synchronizeReplies: async () => {
      hooks?.signal?.throwIfAborted();
      // Unmapped outbound messages cannot be reconciled safely. Fail closed.
      const missing = getDb().prepare(`SELECT s.id FROM outreach_sends s
        JOIN outreach_followups f ON f.initial_send_id = s.id
        WHERE f.status = 'pending' AND s.status = 'sent' AND s.provider != 'mock'
        AND NOT EXISTS (SELECT 1 FROM outreach_sequence_stops x WHERE x.lead_id = s.lead_id)
        AND NOT EXISTS (SELECT 1 FROM outreach_opt_outs x WHERE x.lead_id = s.lead_id)
        AND NOT EXISTS (SELECT 1 FROM outreach_message_bindings b WHERE b.send_id = s.id)
        LIMIT 1`).get();
      if (missing) throw new Error("Verified outbound message binding missing");
      await synchronizeGmailReplies({
        accessToken, fetcher, resolveOriginal: resolveVerifiedOutboundMessage,
        recordReply: reply => {
          hooks?.signal?.throwIfAborted();
          return recordVerifiedReply(reply);
        },
      });
      hooks?.signal?.throwIfAborted();
    }
  }, now);
}
