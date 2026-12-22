import { requireAuth, unauthorizedResponse } from "@/lib/auth/http";
import { getFollowUpRunnerSnapshot } from "@/lib/data/followup-runner-snapshot";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!(await requireAuth(request))) return unauthorizedResponse();
  const headers = { "Cache-Control": "private, no-store" };
  const snapshot = getFollowUpRunnerSnapshot();
  return snapshot
    ? Response.json(snapshot, { headers })
    : Response.json({ error: "Runner state unavailable" }, { status: 503, headers });
}
