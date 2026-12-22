import { NextResponse } from "next/server";
import { isSameOriginRequest, requireAuth, unauthorizedResponse } from "@/lib/auth/http";
import {
  DEPLOYMENT_STATUSES,
  DeploymentReconciliationBlocked,
  DeploymentReconciliationConflict,
  getDeploymentRecord,
  needsDeploymentProviderConfirmation,
  reconcileDeploymentRecord,
} from "@/lib/data/deployments";
import { logActivity } from "@/lib/data/activity";
import { parseVerifiedDeploymentObservation } from "@/lib/deployment/verification";
import type { DeploymentStatus } from "@/lib/deployment/types";

/**
 * POST /api/admin/website-projects/[leadId]/deployments/[deploymentId]/reconcile
 *
 * Controlled settlement of a held non-mock submission (Prompt 4).
 *
 * The operator first runs the read-only status route, which issues a
 * short-lived, server-signed receipt binding the verified observation
 * (matching run ID, provider status, published URL) to the exact deployment
 * and record version inspected. The client posts that receipt back here;
 * the server re-validates the signature, expiry, run ID and record version
 * before settling anything. A browser-supplied status or URL is never
 * accepted, so a forged request cannot falsely mark a deployment ready or
 * failed.
 *
 *   adopt   — requires a signed matched ready receipt with a published HTTPS
 *             URL; settles the record to `ready` and releases the hold;
 *   release — requires a signed matched terminal failed/cancelled receipt;
 *             releases the hold without adopting anything.
 *
 * Anything else (no receipt, forged/expired receipt, mismatched run ID,
 * in-progress or unreachable provider status, record changed since
 * inspection) stays blocked and returns the evidence required for
 * resolution. This route never contacts a provider, never submits, and never
 * clears the per-record submission fence.
 */
const ACTIONS = new Set(["adopt", "release"]);

function badRequest(message: string) {
  return NextResponse.json(
    { error: message },
    { status: 400, headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ leadId: string; deploymentId: string }> },
) {
  const sessionUser = await requireAuth(request);
  if (!sessionUser) return unauthorizedResponse();
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }

  const { leadId, deploymentId } = await params;
  const record = getDeploymentRecord(deploymentId);
  if (!record || record.leadId !== leadId) {
    return NextResponse.json(
      { error: "Deployment not found." },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return badRequest("A JSON body with action, observationToken and observationSignature is required.");
  }
  if (!body || typeof body !== "object") {
    return badRequest("A JSON body with action, observationToken and observationSignature is required.");
  }
  const { action, observationToken, observationSignature } = body as Record<string, unknown>;
  if (typeof action !== "string" || !ACTIONS.has(action)) {
    return badRequest(`action must be "adopt" or "release".`);
  }
  if (typeof observationToken !== "string" || !observationToken) {
    return badRequest("observationToken must be the signed receipt returned by the status check.");
  }
  if (typeof observationSignature !== "string" || !observationSignature) {
    return badRequest("observationSignature must be the signature returned by the status check.");
  }

  const observation = parseVerifiedDeploymentObservation(observationToken, observationSignature);
  if (!observation) {
    const evidence = {
      deploymentId: record.id,
      status: record.status,
      confirmationRequired: needsDeploymentProviderConfirmation(record),
      providerDeploymentId: record.providerDeploymentId,
      requiredEvidence:
        "Re-run Check hosting status to obtain a fresh signed receipt; the previous receipt is missing, " +
        "expired (they are short-lived) or was forged.",
    };
    return NextResponse.json(
      {
        error: "The provider observation is missing, expired or forged. Re-check hosting status first.",
        evidence,
        requiresReview: true,
      },
      { status: 409, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  // The receipt is bound to this exact deployment and run ID; a receipt for a
  // different deployment or run ID must not settle this record.
  if (observation.deploymentId !== deploymentId) {
    return NextResponse.json(
      {
        error: "The signed observation does not belong to this deployment.",
        evidence: {
          deploymentId: record.id,
          status: record.status,
          confirmationRequired: needsDeploymentProviderConfirmation(record),
          providerDeploymentId: record.providerDeploymentId,
          requiredEvidence:
            "Re-run Check hosting status for this deployment and use its receipt.",
        },
        requiresReview: true,
      },
      { status: 409, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  try {
    const updated = reconcileDeploymentRecord({
      deploymentId,
      action: action as "adopt" | "release",
      observation: {
        providerDeploymentId: observation.providerDeploymentId,
        providerStatus: observation.providerStatus as DeploymentStatus,
        url: observation.url,
      },
      expectedUpdatedAt: observation.expectedUpdatedAt,
      actor: sessionUser,
    });
    logActivity({
      action: action === "adopt" ? "deployment.reconciled_adopted" : "deployment.reconciled_released",
      leadId,
      metadata: {
        actor: sessionUser,
        deploymentId,
        provider: record.provider,
        providerDeploymentId: record.providerDeploymentId,
        providerStatus: observation.providerStatus,
        from: record.status,
        to: updated.status,
        verifiedBy: "signed-receipt",
      },
    });
    return NextResponse.json(
      {
        deploymentId: updated.id,
        status: updated.status,
        deploymentUrl: updated.deploymentUrl,
        confirmationRequired: needsDeploymentProviderConfirmation(updated),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (
      error instanceof DeploymentReconciliationBlocked ||
      error instanceof DeploymentReconciliationConflict
    ) {
      return NextResponse.json(
        {
          error: error.message,
          evidence: error.evidence,
          requiresReview: true,
          changed: error instanceof DeploymentReconciliationConflict,
        },
        { status: 409, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    throw error;
  }
}
