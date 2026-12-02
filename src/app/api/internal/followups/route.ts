import { createHash, timingSafeEqual } from "node:crypto";
import { runConfiguredGmailFollowUpCycle } from "@/lib/outreach-safety/gmail-oauth";

export const runtime = "nodejs";

let running = false;
const digest = (value: string) => createHash("sha256").update(value).digest();

export async function POST(request: Request) {
  const secret = process.env.FOLLOWUP_RUNNER_SECRET?.trim();
  if (process.env.FOLLOWUP_RUNNER_ENABLED !== "1" || !secret || secret.length < 32) {
    return Response.json({ error: "Runner disabled" }, { status: 503 });
  }
  const supplied = request.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(supplied), digest("Bearer " + secret))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (running) return Response.json({ error: "Runner busy" }, { status: 409 });
  running = true;
  try {
    const drafts = await runConfiguredGmailFollowUpCycle();
    return Response.json({ prepared: drafts.length });
  } catch {
    return Response.json({ error: "Follow-up reconciliation failed" }, { status: 502 });
  } finally {
    running = false;
  }
}
