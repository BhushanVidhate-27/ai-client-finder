import { runFollowUpCycle } from "./follow-up-runner";
import { synchronizeGmailReplies } from "./gmail-reply-sync";
import { prepareDueFollowUpDrafts } from "@/lib/data/followup-drafts";
import { recordVerifiedReply } from "@/lib/data/outreach-replies";
import { getDb } from "@/lib/data/db";

type Anchor = {
  id: string;
  provider: string;
  message_id: string | null;
  registered_at: string;
  rfc_id: string | null;
  required: number;
};

// Cover the initial delivery and each delivered follow-up in live sequences.
// Never read Gmail merely because an old, completed or stopped sequence exists.
function activeAnchors(): Anchor[] {
  return getDb().prepare(`WITH active AS (
    SELECT DISTINCT s.id, s.lead_id, s.recipient_email
    FROM outreach_sends s JOIN outreach_followups f ON f.initial_send_id = s.id
    WHERE f.status = 'pending' AND s.status = 'sent' AND s.provider != 'mock'
      AND NOT EXISTS (SELECT 1 FROM outreach_sequence_stops x WHERE x.lead_id = s.lead_id)
      AND NOT EXISTS (SELECT 1 FROM outreach_opt_outs x WHERE x.lead_id = s.lead_id)
      AND NOT EXISTS (
        SELECT 1 FROM outreach_drafts d JOIN outreach_sends final ON final.draft_id = d.id
        WHERE d.lead_id = s.lead_id AND final.lead_id = s.lead_id
          AND final.recipient_email = s.recipient_email AND final.status = 'sent'
          AND final.provider != 'mock'
          AND json_extract(d.metadata_json, '$.followUpInitialSendId') = s.id
          AND json_extract(d.metadata_json, '$.followUpDay') = 7)
  )
  SELECT s.id, s.provider, s.message_id, s.created_at AS registered_at, b.rfc_message_id AS rfc_id,
    MAX(CASE WHEN s.id = a.id OR (s.recipient_email = a.recipient_email
      AND json_extract(d.metadata_json, '$.followUpInitialSendId') = a.id) THEN 1 ELSE 0 END) AS required
  FROM active a JOIN outreach_sends s ON s.lead_id = a.lead_id
  LEFT JOIN outreach_drafts d ON d.id = s.draft_id AND d.lead_id = s.lead_id
  LEFT JOIN outreach_message_bindings b ON b.send_id = s.id
  WHERE s.status = 'sent' AND s.provider != 'mock'
  GROUP BY s.id, s.provider, s.message_id, s.created_at, b.rfc_message_id
  HAVING required = 1 OR b.rfc_message_id IS NOT NULL
  ORDER BY s.id LIMIT 301`).all() as Anchor[];
}

export interface GmailFollowUpHooks {
  signal?: AbortSignal;
  prepareDrafts?: (now: string, assertReconciled: () => void) => string[];
}

export async function runGmailFollowUpCycle(
  accessToken: string | (() => Promise<string>), now = new Date().toISOString(), fetcher?: typeof fetch,
  hooks?: GmailFollowUpHooks,
): Promise<string[]> {
  const indexed = new Map<string, string>();
  const byRfc = new Map<string, { provider: string; originalMessageId: string }>();
  const anchorVersion = (row: Anchor) => JSON.stringify([row.provider, row.message_id, row.registered_at, row.rfc_id]);
  function assertReconciled() {
    hooks?.signal?.throwIfAborted();
    // Recheck after the async scan, inside the same write transaction as drafting.
    // Rows removed by verified replies or operator stops do not invalidate coverage.
    if (activeAnchors().some(row => indexed.get(row.id) !== anchorVersion(row))) {
      throw new Error("Outbound reply coverage changed during reconciliation");
    }
  }
  return runFollowUpCycle({
    synchronizeReplies: async () => {
      hooks?.signal?.throwIfAborted();
      const anchors = activeAnchors();
      if (!anchors.length) return;
      if (anchors.length > 300) throw new Error("Gmail reconciliation outbound limit exceeded");
      let earliest = Infinity;
      for (const row of anchors) {
        if (!row.rfc_id || !row.message_id) throw new Error("Verified outbound message binding missing");
        const registered = Date.parse(row.registered_at);
        if (!Number.isFinite(registered)) throw new Error("Invalid outbound clock");
        earliest = Math.min(earliest, registered);
        indexed.set(row.id, anchorVersion(row));
        byRfc.set(row.rfc_id, { provider: row.provider, originalMessageId: row.message_id });
      }
      if (byRfc.size !== indexed.size) throw new Error("Ambiguous outbound reply coverage");
      const token = typeof accessToken === "function" ? await accessToken() : accessToken;
      await synchronizeGmailReplies({
        accessToken: token,
        afterSeconds: Math.max(1, Math.floor(earliest / 1_000) - 86_400),
        fetcher,
        resolveOriginal: async messageId => byRfc.get(messageId) ?? null,
        recordReply: reply => {
          hooks?.signal?.throwIfAborted();
          return recordVerifiedReply(reply);
        },
      });
      hooks?.signal?.throwIfAborted();
    },
    prepareDrafts: stamp => (hooks?.prepareDrafts ?? prepareDueFollowUpDrafts)(stamp, assertReconciled),
  }, now);
}
