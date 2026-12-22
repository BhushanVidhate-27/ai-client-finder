import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/admin/website-projects/[leadId]/deployments/[deploymentId]/status/route";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { getDb } from "@/lib/data/db";
import { createDeploymentRecord, getDeploymentRecord, updateDeploymentRecord } from "@/lib/data/deployments";
import { resetDatabase } from "@/lib/data/schema";
import { DeploymentReceiptMismatchError } from "@/lib/deployment/errors";
import { CloudflarePagesDeploymentAdapter } from "@/lib/deployment/providers/cloudflare";
import { NetlifyDeploymentAdapter } from "@/lib/deployment/providers/netlify";
import { VercelDeploymentAdapter } from "@/lib/deployment/providers/vercel";
import { pollDeploymentUntilTerminal } from "@/lib/deployment/service";
import type { DeploymentProviderId } from "@/lib/deployment/types";

const handle = {
  providerDeploymentId: "fixture-run",
  providerRef: "fixture-project",
  status: "uploading" as const,
  url: null,
};

beforeEach(() => {
  resetDatabase(getDb());
  vi.stubEnv("SESSION_SECRET", "synthetic-session-key-32-bytes-or-longer");
  vi.stubEnv("VERCEL_TOKEN", "fixture-only");
  vi.stubEnv("NETLIFY_TOKEN", "fixture-only");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "fixture-account");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "fixture-only");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function seed(provider: DeploymentProviderId, addHandle = true, addRef = true) {
  const row = createDeploymentRecord({
    websiteProjectId: "project-fixture", leadId: "lead-fixture",
    websiteVersionId: "version-fixture", version: 1, provider, artifactHash: "fixture-hash",
  });
  return updateDeploymentRecord(row.id, {
    status: "uploading",
    providerDeploymentId: addHandle ? handle.providerDeploymentId : null,
    metadata: { providerRef: addRef ? handle.providerRef : null },
  });
}

async function status(id: string, leadId = "lead-fixture", signedIn = true) {
  const token = signedIn ? await createSessionToken("fixture") : "";
  return GET(new Request("http://fixture.test", {
    headers: token ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : {},
  }), { params: Promise.resolve({ leadId, deploymentId: id }) });
}

describe("provider readback verifies the returned ID rather than echoing the request", () => {
  const adapters = [
    ["vercel", new VercelDeploymentAdapter(), (id: string | undefined) => ({
      id, readyState: "READY", url: "fixture.example.test",
    })],
    ["netlify", new NetlifyDeploymentAdapter(), (id: string | undefined) => ({
      id, state: "ready", deploy_ssl_url: "https://fixture.example.test",
    })],
    ["cloudflare", new CloudflarePagesDeploymentAdapter(), (id: string | undefined) => ({
      success: true, result: { id, status: "success", url: "https://fixture.example.test" },
    })],
  ] as const;

  it.each(adapters)("%s accepts a matching receipt and rejects missing or mismatched IDs", async (_name, adapter, body) => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json(body("fixture-run")))
      .mockResolvedValueOnce(Response.json(body("wrong-run")))
      .mockResolvedValueOnce(Response.json(body(undefined)));
    vi.stubGlobal("fetch", fetcher);
    expect(await adapter.getDeploymentStatus(handle)).toMatchObject({
      providerDeploymentId: "fixture-run", status: "ready",
    });
    await expect(adapter.getDeploymentStatus(handle)).rejects.toBeInstanceOf(DeploymentReceiptMismatchError);
    await expect(adapter.getDeploymentStatus(handle)).rejects.toBeInstanceOf(DeploymentReceiptMismatchError);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);
  });

  it("never lets terminal polling overwrite the actual response ID", async () => {
    const getDeploymentStatus = vi.fn(async () => ({
      providerDeploymentId: "wrong-run", status: "ready" as const,
      url: "https://fixture.example.test", message: null,
    }));
    await expect(pollDeploymentUntilTerminal({ getDeploymentStatus }, handle))
      .rejects.toBeInstanceOf(DeploymentReceiptMismatchError);
    expect(getDeploymentStatus).toHaveBeenCalledTimes(1);
  });
});

describe("operator deployment status is private and read-only", () => {
  it("discards mismatched receipts and never adopts an observed provider URL", async () => {
    const row = seed("vercel");
    const responses = vi.fn()
      .mockResolvedValueOnce(Response.json({ id: "different-run", readyState: "READY", url: "wrong.fixture.test" }))
      .mockResolvedValueOnce(Response.json({ id: "fixture-run", readyState: "READY", url: "ready.fixture.test" }));
    vi.stubGlobal("fetch", responses);
    const denied = await status(row.id, row.leadId, false);
    expect(denied.status).toBe(401);
    expect((await status(row.id, "wrong-lead")).status).toBe(404);
    expect(responses).not.toHaveBeenCalled();

    const result = await status(row.id);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toMatchObject({
      providerCheck: "mismatch", confirmationRequired: true, providerStatus: null, url: null,
    });
    const matched = await (await status(row.id)).json();
    expect(matched).toMatchObject({
      providerCheck: "matched", confirmationRequired: true, providerStatus: "ready",
      status: "uploading", url: null, providerMessage: null,
    });
    expect(getDeploymentRecord(row.id)).toEqual(row);
  });

  it("discards stale observations if the recorded deployment changes mid-read", async () => {
    const row = seed("vercel");
    const receipt = vi.fn(async () => {
      updateDeploymentRecord(row.id, { providerDeploymentId: "changed-fixture-run" });
      return Response.json({ id: "fixture-run", readyState: "READY", url: "a.fixture.test" });
    });
    vi.stubGlobal("fetch", receipt);
    expect(await (await status(row.id)).json()).toMatchObject({
      providerCheck: "changed", providerStatus: null, confirmationRequired: true, url: null,
    });
    expect(getDeploymentRecord(row.id)?.providerDeploymentId).toBe("changed-fixture-run");
    expect(getDeploymentRecord(row.id)?.status).toBe("uploading");
  });

  it("does not guess a missing Cloudflare project or consult mock state", async () => {
    const row = seed("cloudflare", true, false);
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await (await status(row.id)).json()).toMatchObject({
      providerCheck: "reference_missing", providerStatus: null, confirmationRequired: true,
    });
    resetDatabase(getDb());
    const mock = seed("mock");
    expect(await (await status(mock.id)).json()).toMatchObject({
      providerCheck: "mock", providerStatus: null, confirmationRequired: false,
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("distinguishes no receipt, absent configuration, network failure and missing ready URL", async () => {
    const row = seed("vercel", false);
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("Do not expose fixture diagnostics"))
      .mockResolvedValueOnce(Response.json({ id: "fixture-run", readyState: "READY" }))
      .mockResolvedValueOnce(Response.json({ id: "fixture-run", readyState: "READY", url: "name:secret@fixture.test" }));
    vi.stubGlobal("fetch", fetcher);
    expect(await (await status(row.id)).json()).toMatchObject({ providerCheck: "no_receipt" });
    const record = updateDeploymentRecord(row.id, { providerDeploymentId: "fixture-run" });
    vi.stubEnv("VERCEL_TOKEN", "");
    expect(await (await status(row.id)).json()).toMatchObject({ providerCheck: "not_configured" });
    expect(fetcher).not.toHaveBeenCalled();
    vi.stubEnv("VERCEL_TOKEN", "fixture-only");
    for (let i = 0; i < 3; i++) {
      expect(await (await status(row.id)).json()).toMatchObject({
        providerCheck: "unavailable", providerStatus: null,
        providerMessage: "The provider status could not be verified.",
      });
    }
    expect(getDeploymentRecord(row.id)).toEqual(record);
  });
});
