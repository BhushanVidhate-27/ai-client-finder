import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Short-lived, server-verified deployment observations (Prompt 4 hardening).
 *
 * The read-only status route issues a signed receipt for a matched provider
 * observation. The reconcile route accepts *only* that receipt — never a
 * browser-supplied status or URL — so a forged request with a matching run ID
 * cannot falsely mark a deployment ready or failed. Receipts expire after a
 * short window and are bound to the exact deployment, run ID and record
 * version the operator inspected.
 */

export const DEPLOYMENT_RECEIPT_TTL_MS = 60_000;

const VALID_STATUSES = new Set([
  "pending",
  "validating",
  "uploading",
  "building",
  "deploying",
  "ready",
  "failed",
  "cancelled",
]);

export interface DeploymentObservationPayload {
  deploymentId: string;
  providerDeploymentId: string;
  providerStatus: string;
  url: string | null;
  expectedUpdatedAt: string;
  issuedAt: number;
}

function signingSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET is required to sign deployment observations.");
  }
  return secret;
}

function encodePayload(payload: DeploymentObservationPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function signPayload(receipt: string): string {
  return createHmac("sha256", signingSecret()).update(receipt).digest("base64url");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "base64url"), Buffer.from(b, "base64url"));
}

/**
 * Sign a provider observation so the reconcile route can trust it without
 * re-calling the provider. Callers are the read-only status route only.
 */
export function createVerifiedDeploymentObservation(
  payload: Omit<DeploymentObservationPayload, "issuedAt">,
  now = Date.now(),
): { receipt: string; signature: string } {
  const full: DeploymentObservationPayload = { ...payload, issuedAt: now };
  const receipt = encodePayload(full);
  return { receipt, signature: signPayload(receipt) };
}

/**
 * Verify a receipt issued by the status route. Returns null for any
 * tampered, expired, malformed or wrongly-shaped receipt — including a valid
 * signature over a payload whose fields fail validation.
 */
export function parseVerifiedDeploymentObservation(
  receipt: string,
  signature: string,
  now = Date.now(),
): DeploymentObservationPayload | null {
  try {
    const decoded = Buffer.from(receipt, "base64url").toString("utf8");
    const full = JSON.parse(decoded) as unknown;
    if (!full || typeof full !== "object" || Array.isArray(full)) return null;
    const p = full as Partial<DeploymentObservationPayload>;

    if (typeof p.deploymentId !== "string" || !p.deploymentId) return null;
    if (typeof p.providerDeploymentId !== "string" || !p.providerDeploymentId) return null;
    if (typeof p.providerStatus !== "string" || !VALID_STATUSES.has(p.providerStatus)) return null;
    if (p.url !== null && p.url !== undefined && typeof p.url !== "string") return null;
    if (typeof p.expectedUpdatedAt !== "string" || !p.expectedUpdatedAt) return null;
    if (typeof p.issuedAt !== "number" || !Number.isFinite(p.issuedAt)) return null;
    if (p.issuedAt > now || now - p.issuedAt > DEPLOYMENT_RECEIPT_TTL_MS) return null;

    // The signature is over the exact receipt bytes the client sends, so any
    // tampering with the receipt (including field re-ordering) fails here.
    if (!constantTimeEqual(signature, signPayload(receipt))) return null;

    return p as DeploymentObservationPayload;
  } catch {
    return null;
  }
}
