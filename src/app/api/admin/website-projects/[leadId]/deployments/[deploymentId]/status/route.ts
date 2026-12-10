import { NextResponse } from "next/server";
import { getDeploymentRecord, needsDeploymentProviderConfirmation } from "@/lib/data/deployments";
import { getDefaultDeploymentRegistry } from "@/lib/deployment/registry";
import { requireAuth, unauthorizedResponse } from "@/lib/auth/http";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ leadId: string; deploymentId: string }> },
) {
  const sessionUser = await requireAuth(request);
  if (!sessionUser) return unauthorizedResponse();

  const { leadId, deploymentId } = await params;
  const record = getDeploymentRecord(deploymentId);
  if (!record || record.leadId !== leadId) {
    return NextResponse.json({ error: "Deployment not found." }, { status: 404 });
  }

  const confirmationRequired = needsDeploymentProviderConfirmation(record);
  const registry = getDefaultDeploymentRegistry();
  const adapter = registry.getAdapter(record.provider);
  if (!adapter || !record.providerDeploymentId) {
    return NextResponse.json({
      deploymentId: record.id,
      status: record.status,
      url: record.deploymentUrl,
      confirmationRequired,
      providerStatus: null,
      providerMessage: null,
    });
  }

  try {
    const snapshot = await adapter.getDeploymentStatus({
      providerDeploymentId: record.providerDeploymentId,
      status: record.status,
      url: record.deploymentUrl,
      providerRef: typeof record.metadata.providerRef === "string" ? record.metadata.providerRef : null,
    });
    return NextResponse.json({
      deploymentId: record.id,
      status: record.status,
      url: record.deploymentUrl,
      confirmationRequired,
      providerStatus: snapshot.status,
      providerMessage: snapshot.message,
    });
  } catch {
    return NextResponse.json({
      deploymentId: record.id,
      status: record.status,
      url: record.deploymentUrl,
      confirmationRequired,
      providerStatus: null,
      providerMessage: "Could not reach provider.",
    });
  }
}
