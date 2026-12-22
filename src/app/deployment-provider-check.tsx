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

/** The verified observation kept after a successful read-only status check. */
interface MatchedObservation {
  providerStatus: string;
  receipt: string;
  providerUrl: string | null;
  /** Server-signed receipt binding this observation; reconcile accepts only this. */
  observationToken: string;
  observationSignature: string;
}

export default function DeploymentProviderCheck({
  leadId,
  deploymentId,
  confirmationRequired = false,
  onReconciled,
}: {
  leadId: string;
  deploymentId: string;
  confirmationRequired?: boolean;
  onReconciled?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [observation, setObservation] = useState<MatchedObservation | null>(null);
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
      if (response.ok) {
        const data = await response.json();
        const nextMessage = providerCheckText(deploymentId, data);
        if (!request.signal.aborted) {
          setMessage(nextMessage);
          const matched = data as Record<string, unknown>;
          if (
            matched.providerCheck === "matched" &&
            typeof matched.providerStatus === "string" &&
            typeof matched.receipt === "string" &&
            matched.receipt &&
            typeof matched.observationToken === "string" &&
            matched.observationToken &&
            typeof matched.observationSignature === "string" &&
            matched.observationSignature
          ) {
            setObservation({
              providerStatus: matched.providerStatus,
              receipt: matched.receipt,
              providerUrl: typeof matched.providerUrl === "string" ? matched.providerUrl : null,
              observationToken: matched.observationToken,
              observationSignature: matched.observationSignature,
            });
          } else {
            setObservation(null);
          }
        }
      } else {
        const nextMessage = response.status === 401
          ? "Sign in again to check hosting status."
          : response.status === 404
            ? "This deployment is no longer in this record. Refresh History."
            : providerCheckMessages.unavailable;
        if (!request.signal.aborted) {
          setMessage(nextMessage);
          setObservation(null);
        }
      }
    } catch {
      if (!request.signal.aborted) {
        setMessage(providerCheckMessages.unavailable);
        setObservation(null);
      }
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  async function reconcile(action: "adopt" | "release") {
    if (!observation) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(
        `/api/admin/website-projects/${encodeURIComponent(leadId)}/deployments/${encodeURIComponent(deploymentId)}/reconcile`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            observationToken: observation.observationToken,
            observationSignature: observation.observationSignature,
          }),
        },
      );
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        evidence?: { requiredEvidence?: string };
      };
      if (!response.ok) {
        const detail = data.evidence?.requiredEvidence
          ? `${data.error ?? "Reconciliation was blocked."} ${data.evidence.requiredEvidence}`
          : data.error ?? "Reconciliation was blocked. Refresh and review this attempt.";
        setMessage(detail);
      } else {
        setMessage(
          action === "adopt"
            ? "Adopted the verified ready result. The hold is released."
            : "Released the verified abandoned attempt. Nothing was resubmitted.",
        );
        setObservation(null);
        onReconciled?.();
      }
    } catch {
      setMessage("Could not reach the reconciliation endpoint. Refresh and try again.");
    } finally {
      setBusy(false);
    }
  }

  const canAdopt = observation?.providerStatus === "ready";
  const canRelease =
    observation?.providerStatus === "failed" || observation?.providerStatus === "cancelled";

  return (
    <div className="mt-2 w-full space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void check()} disabled={busy}
          className="rounded-md border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          {busy ? "Checking…" : "Check hosting status"}
        </button>
        {confirmationRequired && canAdopt ? (
          <button type="button" onClick={() => void reconcile("adopt")} disabled={busy}
            className="rounded-md border border-green-300 px-2 py-1 text-xs font-medium text-green-800 hover:bg-green-50 disabled:opacity-50"
            title="Settle this attempt to ready from the verified matching receipt.">
            Adopt verified result
          </button>
        ) : null}
        {confirmationRequired && canRelease ? (
          <button type="button" onClick={() => void reconcile("release")} disabled={busy}
            className="rounded-md border border-amber-300 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50 disabled:opacity-50"
            title="Release this hold from the verified terminal receipt. Nothing is resubmitted.">
            Release verified attempt
          </button>
        ) : null}
      </div>
      {confirmationRequired && observation && !canAdopt && !canRelease ? (
        <p className="text-xs text-amber-800">
          The provider still reports an in-progress status. Keep the hold; nothing can be adopted or released yet.
        </p>
      ) : null}
      <p role="status" className="text-xs text-gray-600">{message}</p>
    </div>
  );
}
