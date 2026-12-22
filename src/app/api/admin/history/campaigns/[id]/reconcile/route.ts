import { NextResponse } from "next/server";
import { isSameOriginRequest, requireAuth, unauthorizedResponse } from "@/lib/auth/http";
import { getCampaign } from "@/lib/data/campaigns";
import {
  CampaignReconciliationBlocked,
  getCampaignExecutionGuard,
  inspectCampaignExecutionClaims,
  reconcileOrphanedCampaignExecution,
} from "@/lib/data/jobs";
import { logActivity } from "@/lib/data/activity";

/**
 * POST /api/admin/history/campaigns/[id]/reconcile
 *
 * Controlled release of an orphaned campaign execution claim (Prompt 4).
 *
 * A worker that disappears leaves its campaign_orchestration row active
 * forever; the guard reports `needs_review` but never releases it. This route
 * is the smallest auditable way out: it requires an authenticated same-origin
 * operator, requires the campaign to be stopped first, and only releases
 * claims whose heartbeat is provably stale or absent for the full review
 * window. A recent, unreadable or concurrently renewed signal keeps the state
 * blocked and is returned as evidence. Nothing here starts, retries, resends
 * or contacts a provider.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const sessionUser = await requireAuth(request);
  if (!sessionUser) return unauthorizedResponse();
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }

  const { id } = await params;
  const campaign = getCampaign(id);
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
  }

  // The runbook order is stop, then inspect, then recover: releasing a claim
  // on a campaign that is still active could race a second execution into
  // work the operator believes finished.
  if (campaign.status !== "stopped") {
    return NextResponse.json(
      {
        error: "Stop the campaign before releasing its execution claim. Stopping confirms no further work should run.",
        claims: inspectCampaignExecutionClaims(id),
        requiresReview: true,
      },
      { status: 409, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const released = reconcileOrphanedCampaignExecution(id);
    logActivity({
      action: "campaign.execution_reconciled",
      campaignId: id,
      metadata: {
        actor: sessionUser,
        releasedJobIds: released.map((claim) => claim.jobId),
        reasons: released.map((claim) => claim.reason),
        note: "Orphaned execution claim released after operator review; no retry or provider call was made.",
      },
    });
    return NextResponse.json(
      {
        campaignId: id,
        released,
        executionGuard: getCampaignExecutionGuard(id),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof CampaignReconciliationBlocked) {
      return NextResponse.json(
        {
          error: error.message,
          claims: error.claims,
          requiresReview: true,
        },
        { status: 409, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    throw error;
  }
}
