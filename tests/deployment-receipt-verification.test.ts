import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createVerifiedDeploymentObservation,
  DEPLOYMENT_RECEIPT_TTL_MS,
  parseVerifiedDeploymentObservation,
} from "@/lib/deployment/verification";

const NOW = 1_700_000_000_000;

const basePayload = {
  deploymentId: "deployment-fixture",
  providerDeploymentId: "run-fixture",
  providerStatus: "ready",
  url: "https://fixture.example.test",
  expectedUpdatedAt: "2026-12-22T00:00:00.000Z",
};

beforeEach(() => {
  vi.useFakeTimers().setSystemTime(NOW);
  vi.stubEnv("SESSION_SECRET", "synthetic-session-key-32-bytes-or-longer");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("signed deployment observations (Prompt 4 hardening)", () => {
  it("round-trips a valid signed receipt", () => {
    const { receipt, signature } = createVerifiedDeploymentObservation(basePayload);
    const parsed = parseVerifiedDeploymentObservation(receipt, signature);
    expect(parsed).toMatchObject({
      deploymentId: "deployment-fixture",
      providerDeploymentId: "run-fixture",
      providerStatus: "ready",
      url: "https://fixture.example.test",
      expectedUpdatedAt: "2026-12-22T00:00:00.000Z",
      issuedAt: NOW,
    });
  });

  it("rejects a tampered receipt body", () => {
    const { receipt, signature } = createVerifiedDeploymentObservation(basePayload);
    const tampered = receipt.slice(0, -1) + (receipt.endsWith("A") ? "B" : "A");
    expect(parseVerifiedDeploymentObservation(tampered, signature)).toBeNull();
  });

  it("rejects a tampered signature", () => {
    const { receipt } = createVerifiedDeploymentObservation(basePayload);
    expect(parseVerifiedDeploymentObservation(receipt, "forged-signature")).toBeNull();
    expect(parseVerifiedDeploymentObservation(receipt, receipt)).toBeNull();
  });

  it("rejects an expired receipt", () => {
    const { receipt, signature } = createVerifiedDeploymentObservation(
      basePayload,
      NOW - DEPLOYMENT_RECEIPT_TTL_MS - 1,
    );
    expect(parseVerifiedDeploymentObservation(receipt, signature)).toBeNull();
  });

  it("accepts a receipt at the exact TTL boundary", () => {
    const { receipt, signature } = createVerifiedDeploymentObservation(
      basePayload,
      NOW - DEPLOYMENT_RECEIPT_TTL_MS,
    );
    expect(parseVerifiedDeploymentObservation(receipt, signature)).not.toBeNull();
  });

  it("rejects a receipt issued in the future", () => {
    const { receipt, signature } = createVerifiedDeploymentObservation(basePayload, NOW + 1);
    expect(parseVerifiedDeploymentObservation(receipt, signature)).toBeNull();
  });

  it("rejects malformed receipts", () => {
    expect(parseVerifiedDeploymentObservation("not-json", "sig")).toBeNull();
    expect(parseVerifiedDeploymentObservation("", "sig")).toBeNull();
    expect(parseVerifiedDeploymentObservation("!!!", "sig")).toBeNull();
    expect(parseVerifiedDeploymentObservation(
      Buffer.from(JSON.stringify({ not: "a receipt" })).toString("base64url"), "sig",
    )).toBeNull();
  });

  it("rejects invalid statuses and missing fields", () => {
    expect(() =>
      createVerifiedDeploymentObservation({ ...basePayload, providerStatus: "teleporting" as any }),
    ).not.toThrow(); // signing accepts anything the caller passes
    const { receipt, signature } = createVerifiedDeploymentObservation({
      ...basePayload,
      providerStatus: "teleporting",
    });
    expect(parseVerifiedDeploymentObservation(receipt, signature)).toBeNull();

    expect(parseVerifiedDeploymentObservation(
      Buffer.from(JSON.stringify({ ...basePayload, deploymentId: "" })).toString("base64url"),
      createVerifiedDeploymentObservation({ ...basePayload, deploymentId: "" }).signature,
    )).toBeNull();

    expect(parseVerifiedDeploymentObservation(
      Buffer.from(JSON.stringify({ ...basePayload, providerDeploymentId: "" })).toString("base64url"),
      createVerifiedDeploymentObservation({ ...basePayload, providerDeploymentId: "" }).signature,
    )).toBeNull();
  });

  it("binds the receipt to the exact deployment and run ID", () => {
    const { receipt: r1, signature: s1 } = createVerifiedDeploymentObservation({
      ...basePayload,
      deploymentId: "deployment-a",
      providerDeploymentId: "run-a",
    });
    const parsed = parseVerifiedDeploymentObservation(r1, s1);
    expect(parsed?.deploymentId).toBe("deployment-a");
    expect(parsed?.providerDeploymentId).toBe("run-a");
    expect(parsed?.deploymentId).not.toBe("deployment-b");
  });

  it("is bound to the inspected record version via expectedUpdatedAt", () => {
    const { receipt, signature } = createVerifiedDeploymentObservation({
      ...basePayload,
      expectedUpdatedAt: "2026-01-01T00:00:00.000Z",
    });
    const parsed = parseVerifiedDeploymentObservation(receipt, signature);
    expect(parsed?.expectedUpdatedAt).toBe("2026-01-01T00:00:00.000Z");
  });
});
