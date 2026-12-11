import { createHash, timingSafeEqual } from "node:crypto";
import { prepareDueFollowUpDrafts } from "@/lib/data/followup-drafts";
import { assertActiveFollowUpLease, claimFollowUpLease, finishFollowUpLease } from "@/lib/data/followup-runner-state";
import { getFollowUpRunnerSecret } from "@/lib/outreach-safety/follow-up-config";
import { runConfiguredGmailFollowUpCycle } from "@/lib/outreach-safety/gmail-oauth";

export const runtime = "nodejs";

const digest = (value: string) => createHash("sha256").update(value).digest();
const reply = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  const secret = getFollowUpRunnerSecret();
  if (!secret) return reply({ error: "Runner disabled" }, 503);
  const supplied = request.headers.get("authorization") ?? "";
  if (Buffer.byteLength(supplied) > 512 || !timingSafeEqual(digest(supplied), digest("Bearer " + secret))) {
    return reply({ error: "Unauthorized" }, 401);
  }
  let lease: string | null;
  try {
    lease = claimFollowUpLease();
  } catch {
    return reply({ error: "Runner state unavailable" }, 503);
  }
  if (lease === null) return reply({ error: "Runner busy" }, 409);
  const leaseId = lease;
  const signal = AbortSignal.timeout(90_000);
  let count: number;
  try {
    const drafts = await runConfiguredGmailFollowUpCycle({
      signal,
      prepareDrafts: (now, assertReconciled) => prepareDueFollowUpDrafts(now, () => {
        signal.throwIfAborted();
        assertActiveFollowUpLease(leaseId);
        assertReconciled();
      }),
    });
    count = drafts.length;
  } catch {
    try {
      if (!finishFollowUpLease(leaseId, "failed", null)) return reply({ error: "Runner lease lost" }, 409);
    } catch {
      return reply({ error: "Runner state unavailable" }, 503);
    }
    return reply({ error: "Follow-up reconciliation failed" }, 502);
  }
  try {
    if (!finishFollowUpLease(leaseId, "succeeded", count)) return reply({ error: "Runner lease lost" }, 409);
  } catch {
    return reply({ error: "Runner state unavailable" }, 503);
  }
  return reply({ prepared: count });
}
