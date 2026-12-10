import { NextResponse } from "next/server";
import { isSameOriginRequest, requireAuth, unauthorizedResponse } from "@/lib/auth/http";
import { getLeadById } from "@/lib/data/leads";
import { getFollowUpStatus, stopFollowUps } from "@/lib/data/followups";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  if (!(await requireAuth(request))) return unauthorizedResponse();
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  const { id } = await params;
  if (!getLeadById(id)) {
    return NextResponse.json({ error: "Lead not found." }, { status: 404 });
  }
  stopFollowUps(id, "cancelled");
  return NextResponse.json(getFollowUpStatus(id), {
    headers: { "Cache-Control": "private, no-store" },
  });
}
