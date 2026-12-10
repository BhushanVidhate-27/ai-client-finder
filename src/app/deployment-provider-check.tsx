import { useEffect, useRef, useState } from "react";

export const providerCheckMessages = {
  no_receipt: "No provider receipt is recorded. The host may still have accepted the deployment.",
  reference_missing: "The recorded hosting reference is missing. Check the hosting dashboard.",
  not_configured: "The hosting connection is not configured.",
  unavailable: "Could not verify the status. Check the hosting dashboard or try again.",
  mismatch: "The host returned a different or missing receipt. Do not retry based on this result.",
  changed: "This deployment changed during the check. Refresh the local record and check again.",
  mock: "Mock deployments use the local record only.",
} as const;

const providerStatusLabels = new Map([
  ["pending", "Pending"], ["validating", "Validating"], ["uploading", "Uploading"],
  ["building", "Building"], ["deploying", "Deploying"], ["ready", "Ready"],
  ["failed", "Failed"], ["cancelled", "Cancelled"],
]);

export function providerCheckText(deploymentId: string, data: unknown): string {
  if (!data || typeof data !== "object") return providerCheckMessages.unavailable;
  const { deploymentId: checkedId, providerCheck, providerStatus } = data as Record<string, unknown>;
  if (checkedId !== deploymentId || typeof providerCheck !== "string") return providerCheckMessages.unavailable;
  if (providerCheck === "matched") {
    const label = typeof providerStatus === "string" ? providerStatusLabels.get(providerStatus) : undefined;
    return label ? `Hosting provider reports: ${label}. Local record unchanged.` : providerCheckMessages.unavailable;
  }
  return Object.hasOwn(providerCheckMessages, providerCheck)
    ? providerCheckMessages[providerCheck as keyof typeof providerCheckMessages]
    : providerCheckMessages.unavailable;
}

export default function DeploymentProviderCheck({ leadId, deploymentId }: { leadId: string; deploymentId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function check() {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/website-projects/${encodeURIComponent(leadId)}/deployments/${encodeURIComponent(deploymentId)}/status`,
        { method: "GET", cache: "no-store", credentials: "same-origin", signal: request.signal },
      );
      const nextMessage = response.status === 401
        ? "Sign in again to check hosting status."
        : response.status === 404
          ? "This deployment is no longer in this record. Refresh History."
          : response.ok
            ? providerCheckText(deploymentId, await response.json())
            : providerCheckMessages.unavailable;
      if (!request.signal.aborted) setMessage(nextMessage);
    } catch {
      if (!request.signal.aborted) setMessage(providerCheckMessages.unavailable);
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <div className="mt-2 w-full space-y-1">
      <button type="button" onClick={() => void check()} disabled={busy}
        className="rounded-md border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
        {busy ? "Checking…" : "Check hosting status"}
      </button>
      <p role="status" className="text-xs text-gray-600">{message}</p>
    </div>
  );
}
