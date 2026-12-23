import { NextResponse } from "next/server";
import { isSameOriginRequest, noStoreJson, requireAuth, unauthorizedResponse } from "@/lib/auth/http";
import { getLeadById } from "@/lib/data/leads";
import { getFollowUpStatus, stopFollowUps } from "@/lib/data/followups";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!(await requireAuth(request))) return unauthorizedResponse();
  if (!isSameOriginRequest(request)) {
    return noStoreJson({ error: "Forbidden." }, 403);
  }
  const { id } = await params;
  if (!getLeadById(id)) {
    return noStoreJson({ error: "Lead not found." }, 404);
  }
  stopFollowUps(id, "cancelled");
  return NextResponse.json(getFollowUpStatus(id), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
