import { NextResponse } from "next/server";
import {
  DEPLOYMENT_STATUSES,
  getDeploymentRecord,
  needsDeploymentProviderConfirmation,
  type DeploymentRecord,
} from "@/lib/data/deployments";
import { DeploymentNotConfiguredError, DeploymentReceiptMismatchError } from "@/lib/deployment/errors";
import { getDefaultDeploymentRegistry } from "@/lib/deployment/registry";
import { isHttpsDeploymentUrl, readMatchedDeploymentStatus } from "@/lib/deployment/service";
import type { DeploymentStatus } from "@/lib/deployment/types";
import {
  createVerifiedDeploymentObservation,
  type DeploymentObservationPayload,
} from "@/lib/deployment/verification";
import { requireAuth } from "@/lib/auth/http";

const checkMessages = {
  no_receipt: "No provider deployment ID is on record; the provider may still have accepted it.",
  reference_missing: "This attempt lacks the provider reference needed to check it.",
  mock: "Mock deployments use local recorded status.",
  not_configured: "The hosting connection is not configured.",
  unavailable: "The provider status could not be verified.",
  mismatch: "The provider returned a different or missing deployment ID.",
  changed: "The local attempt changed during the check. Refresh before relying on it.",
  matched: null,
} as const;

function statusResponse(
  row: DeploymentRecord,
  providerCheck: keyof typeof checkMessages,
  providerStatus: DeploymentStatus | null = null,
  providerUrl: string | null = null,
  observationToken: string | null = null,
  observationSignature: string | null = null,
) {
  return NextResponse.json({
    deploymentId: row.id,
    status: row.status,
    url: row.deploymentUrl,
    confirmationRequired: needsDeploymentProviderConfirmation(row),
    providerCheck,
    providerStatus,
    providerMessage: checkMessages[providerCheck],
    // Evidence for the operator: the persisted run ID and, when the provider
    // answered with a matching receipt, the URL it reported. Neither is
    // written back by this route.
    receipt: row.providerDeploymentId,
    providerUrl,
    // A short-lived server-signed receipt binding this exact observation to
    // the deployment, run ID and record version the operator inspected. The
    // reconcile route accepts only this signed receipt — never a
    // browser-supplied status or URL — so a forged request cannot falsely
    // mark a deployment ready or failed.
    observationToken,
    observationSignature,
  }, { headers: { "Cache-Control": "no-store" } });
}

function readProviderRef(row: DeploymentRecord): string | null {
  const value = row.metadata.providerRef;
  return typeof value === "string" && value.trim() ? value : null;
}

const notFound = () => NextResponse.json({ error: "Deployment not found." }, {
  status: 404, headers: { "Cache-Control": "no-store" },
});

export async function GET(
  request: Request,
  { params }: { params: Promise<{ leadId: string; deploymentId: string }> },
) {
  if (!await requireAuth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, {
      status: 401, headers: { "Cache-Control": "no-store" },
    });
  }
  const { leadId, deploymentId } = await params;
  const record = getDeploymentRecord(deploymentId);
  if (!record || record.leadId !== leadId) return notFound();
  if (record.provider === "mock") return statusResponse(record, "mock");
  if (!record.providerDeploymentId) return statusResponse(record, "no_receipt");
  const providerRef = readProviderRef(record);
  if (record.provider === "cloudflare" && !providerRef) {
    return statusResponse(record, "reference_missing");
  }
  const adapter = getDefaultDeploymentRegistry().getAdapter(record.provider);
  if (!adapter) return statusResponse(record, "not_configured");

  let check: keyof typeof checkMessages;
  let providerStatus: DeploymentStatus | null = null;
  let observedUrl: string | null = null;
  try {
    const snapshot = await readMatchedDeploymentStatus(adapter, {
      providerDeploymentId: record.providerDeploymentId,
      status: record.status,
      url: record.deploymentUrl,
      providerRef,
    });
    if (!DEPLOYMENT_STATUSES.includes(snapshot.status) || (snapshot.status === "ready" && !isHttpsDeploymentUrl(snapshot.url))) {
      check = "unavailable";
    } else {
      check = "matched";
      providerStatus = snapshot.status;
      observedUrl = snapshot.url ?? null;
    }
  } catch (error) {
    check = error instanceof DeploymentReceiptMismatchError ? "mismatch"
      : error instanceof DeploymentNotConfiguredError ? "not_configured"
        : "unavailable";
  }
  let observationToken: string | null = null;
  let observationSignature: string | null = null;
  // A point-in-time observation cannot reconcile a record that changed during
  // the request. The route never adopts the provider URL or updates any row.
  const latest = getDeploymentRecord(deploymentId);
  if (!latest || latest.leadId !== leadId) return notFound();
  if (latest.updatedAt !== record.updatedAt || latest.status !== record.status ||
      latest.provider !== record.provider || latest.providerDeploymentId !== record.providerDeploymentId ||
      latest.websiteVersionId !== record.websiteVersionId || latest.artifactHash !== record.artifactHash ||
      latest.deploymentUrl !== record.deploymentUrl || readProviderRef(latest) !== providerRef) {
    return statusResponse(latest, "changed");
  }
  if (check === "matched" && latest.providerDeploymentId) {
    const observation: Omit<DeploymentObservationPayload, "issuedAt"> = {
      deploymentId: latest.id,
      providerDeploymentId: latest.providerDeploymentId,
      providerStatus: providerStatus!,
      url: observedUrl,
      expectedUpdatedAt: latest.updatedAt,
    };
    ({ receipt: observationToken, signature: observationSignature } =
      createVerifiedDeploymentObservation(observation));
  }
  return statusResponse(latest, check, providerStatus, observedUrl, observationToken, observationSignature);
}
