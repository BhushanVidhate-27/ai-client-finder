import { requireAuth, unauthorizedResponse } from "@/lib/auth/http";
import { readFollowUpRunnerState } from "@/lib/data/followup-runner-state";
import { getFollowUpRunnerSecret } from "@/lib/outreach-safety/follow-up-config";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!(await requireAuth(request))) return unauthorizedResponse();
  const headers = { "Cache-Control": "private, no-store" };
  try {
    return Response.json({
      enabled: getFollowUpRunnerSecret() !== null,
      ...readFollowUpRunnerState(),
    }, { headers });
  } catch {
    return Response.json({ error: "Runner state unavailable" }, { status: 503, headers });
  }
}
