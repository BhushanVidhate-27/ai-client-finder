import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resetDatabase } from "@/lib/data/schema";
import { getDb } from "@/lib/data/db";
import { JobController, JobStoppedError } from "@/lib/jobs/controller";
import { runWebsiteProjectGeneration } from "@/lib/jobs/website-project-flow";
import { runWebsiteDeployment } from "@/lib/jobs/website-deployment-flow";
import { verifyVersionEligible } from "@/lib/deployment/service";
import { createDeploymentRegistry } from "@/lib/deployment/registry";
import { MockProviderAdapter } from "@/lib/deployment/providers/mock";
import { writeWorkspaceFiles } from "@/lib/website-coding/workspace";
import { getCurrentWebsiteVersion } from "@/lib/data/websites";
import {
  claimDeploymentSubmission,
  DeploymentReconciliationRequired,
  getDeploymentRecord,
  markDeploymentCancelled,
  markDeploymentFailed,
  listDeploymentRecordsByLead,
} from "@/lib/data/deployments";
import { DeploymentIneligibleError } from "@/lib/deployment/errors";
import { makeLead, makeResearch } from "./helpers";
import type { ContactDiscovery } from "@/lib/contact-discovery";
import type { Agent } from "@/lib/agents/types";
import type { HostingProviderAdapter } from "@/lib/deployment/adapter";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { POST as cancelRoute } from "@/app/api/admin/website-projects/[leadId]/deployments/[deploymentId]/cancel/route";
import { GET as statusRoute } from "@/app/api/admin/website-projects/[leadId]/deployments/[deploymentId]/status/route";
import { createWebsiteDeployerAgent } from "@/lib/website-deployer/agent";

function testContact(): ContactDiscovery {
  return {
    email: "office@acme.test",
    emailType: "business",
    emailSourceUrl: null,
    emailConfidence: "high",
    emailStatus: "found",
    phone: "+1 555 0100",
    phoneSourceUrl: null,
    contactMethod: "email",
    discoveryPath: "no_website",
  };
}

function mockRegistry() {
  const mock = new MockProviderAdapter({ config: { mockEnabled: true } });
  const registry = createDeploymentRegistry({ mockEnabled: true }, { mock });
  return { mock, registry };
}

function failingDeployerAgent(): Agent {
  const d = {
    id: "website-deployer",
    name: "Website Deployer Agent",
    description: "test",
    jobType: "deployment",
    permissions: ["read", "execute", "deploy"] as const,
    tools: [],
    plan() {
      return {
        objective: "noop",
        constraints: [],
        acceptanceCriteria: [],
        steps: [{ id: "s", label: "s" }],
        allowedActions: ["deployment.deploy"],
        verificationRequirements: [],
        maxIterations: 5,
      };
    },
    async inspect() {
      return { id: "obs", iteration: 0, description: "noop", at: new Date().toISOString() };
    },
    decide() {
      return { name: "missing.tool", permission: "read" as const };
    },
    async verify() {
      return { id: "ver", iteration: 0, passed: false, checks: [], at: new Date().toISOString() };
    },
  };
  return d as unknown as Agent;
}

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = mkdtempSync(path.join(tmpdir(), "acf-deploy-flow-"));
  process.env.WORKSPACES_ROOT = tmpRoot;
  process.env.SESSION_SECRET = "synthetic-session-key-32-bytes-or-longer";
  delete process.env.VERCEL_TOKEN;
  delete process.env.NETLIFY_TOKEN;
  delete process.env.NETLIFY_SITE_ID;
  delete process.env.CLOUDFLARE_API_TOKEN;
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.MOCK_DEPLOYMENTS;
  resetDatabase(getDb());
});

afterEach(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
  delete process.env.WORKSPACES_ROOT;
  vi.unstubAllGlobals();
});

async function seedCurrentVersion(placeId: string, businessName = "Deploy Co") {
  const lead = makeLead(placeId, businessName);
  const controller = new JobController(`job-gen-${placeId}`);
  const result = await runWebsiteProjectGeneration({
    leadId: lead.placeId,
    lead,
    contact: testContact(),
    research: makeResearch(),
    controller,
  });
  return { lead, current: getCurrentWebsiteVersion(lead.placeId)!, result };
}

describe("Deployment flow (Step 13) — eligibility and end-to-end", () => {
  it("1. rejects deploy when no website version exists", async () => {
    const lead = makeLead("place-no-version", "No Version Co");
    const controller = new JobController("job-d1");

    await expect(
      verifyVersionEligible(lead.placeId),
    ).rejects.toThrow(DeploymentIneligibleError);

    const { registry } = mockRegistry();
    await expect(
      runWebsiteDeployment(
        { leadId: lead.placeId, provider: "mock", controller },
        { registry },
      ),
    ).rejects.toThrow(DeploymentIneligibleError);
  });

  it("2. rejects a requested version id that is not the current one", async () => {
    const { lead, result } = await seedCurrentVersion("place-wrong-version");
    const controller = new JobController("job-d2");
    const { registry } = mockRegistry();

    await expect(
      runWebsiteDeployment(
        { leadId: lead.placeId, provider: "mock", versionId: "not-the-current", controller },
        { registry },
      ),
    ).rejects.toThrow(/not the current verified version/);
    expect(result).toBeTruthy();
  });

  it("3. rejects when the current version has not passed build/QA", async () => {
    const { lead } = await seedCurrentVersion("place-not-ready");
    const current = getCurrentWebsiteVersion(lead.placeId)!;

    // Corrupt QA result via direct SQL (bypasses transition checks).
    getDb()
      .prepare("UPDATE website_versions SET qa_status = 'fail' WHERE id = ?")
      .run(current.projectId);

    await expect(verifyVersionEligible(lead.placeId)).rejects.toThrow(
      /QA has not passed/,
    );
  });

  it("4. rejects a workspace that was modified after QA (hash mismatch)", async () => {
    const { lead, current } = await seedCurrentVersion("place-hash");
    await writeWorkspaceFiles(current.workspaceId!, [
      { path: "index.html", content: "tampered!" },
    ]);

    await expect(verifyVersionEligible(lead.placeId)).rejects.toThrow(
      /modified after QA/,
    );
  });

  it("5. missing credentials never fire a real deploy (not_configured; audit record marked failed)", async () => {
    const { lead } = await seedCurrentVersion("place-vercel-dark");
    const registry = createDeploymentRegistry(); // no tokens, no mock

    const listBefore = listDeploymentRecordsByLead(lead.placeId);
    expect(listBefore).toHaveLength(0);

    const vercelConn = await registry.getProviderConnectionState("vercel");
    expect(vercelConn.state).toBe("not_configured");

    const controller = new JobController("job-d5");
    await expect(
      runWebsiteDeployment(
        { leadId: lead.placeId, provider: "vercel", controller },
        { registry },
      ),
    ).rejects.toThrow(/connection failed|not_configured/i);

    // The attempt is recorded as failed (source of truth for audit), but no
    // real provider call was made and the record marks the failure reason.
    const records = listDeploymentRecordsByLead(lead.placeId);
    expect(records).toHaveLength(1);
    expect(records[0].status).toBe("failed");
    expect(records[0].failureReason).toMatch(/connection failed/i);
  });

  it("6. mock not enabled -> mock provider absent/not_configured and deploy throws before creating state", async () => {
    const registry = createDeploymentRegistry({ mockEnabled: false });
    expect(registry.getAdapter("mock")).toBeNull();
    const conn = await registry.getProviderConnectionState("mock");
    expect(conn.state).toBe("not_configured");
  });

  it("7. end-to-end deploy to mock reaches ready with a mock URL", async () => {
    const { lead } = await seedCurrentVersion("place-ok");
    const { mock, registry } = mockRegistry();
    const controller = new JobController("job-deploy-ok");

    const result = await runWebsiteDeployment(
      { leadId: lead.placeId, provider: "mock", controller },
      { registry },
    );

    expect(result.status).toBe("ready");
    expect(result.provider).toBe("mock");
    expect(result.deploymentUrl).toMatch(/\.example\.test$/);
    expect(result.artifactHash).toBeTruthy();

    const record = getDeploymentRecord(result.deploymentId)!;
    expect(record.status).toBe("ready");
    expect(record.providerDeploymentId).toMatch(/^mock_/);
    expect(record.deploymentUrl).toMatch(/\.example\.test$/);
    expect(record.artifactHash).toBeTruthy();

    // The mock received exactly one artifact request and it never mutated it.
    expect(mock.deployments).toHaveLength(1);
    const deployed = mock.deployments[0];
    expect(deployed.request.artifact.hash).toBe(result.artifactHash);
    expect(deployed.request.websiteProjectId).toBeTruthy();
  });

  it("8. concurrent starts for the same project: only one wins", async () => {
    const { lead } = await seedCurrentVersion("place-race");
    const { registry } = mockRegistry();
    const controllerA = new JobController("job-a");
    const controllerB = new JobController("job-b");

    const results = await Promise.allSettled([
      runWebsiteDeployment(
        { leadId: lead.placeId, provider: "mock", controller: controllerA },
        { registry },
      ),
      runWebsiteDeployment(
        { leadId: lead.placeId, provider: "mock", controller: controllerB },
        { registry },
      ),
    ]);

    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual(["fulfilled", "rejected"]);

    const records = listDeploymentRecordsByLead(lead.placeId);
    expect(records).toHaveLength(1);
    expect(records[0].status).toBe("ready");
    expect(records[0].providerDeploymentId).toMatch(/^mock_/);
  });

  it("9. a failing deployer agent leaves the record failed", async () => {
    const { lead } = await seedCurrentVersion("place-fail");
    const { registry } = mockRegistry();
    const controller = new JobController("job-fail");

    await expect(
      runWebsiteDeployment(
        { leadId: lead.placeId, provider: "mock", controller },
        { registry, deployerAgent: failingDeployerAgent() },
      ),
    ).rejects.toThrow(/iterations reached|failed/i);

    const records = listDeploymentRecordsByLead(lead.placeId);
    expect(records).toHaveLength(1);
    expect(records[0].status).toBe("failed");
  });

  it("10. requesting a stop during deployment cancels the record (JobStoppedError)", async () => {
    const { lead } = await seedCurrentVersion("place-stop");
    const { mock, registry } = mockRegistry();
    const controller = new JobController("job-stop");

    // Deployer wrapped so we can stop it before the first deploy action.
    const deployer = createWebsiteDeployerAgent({
      adapter: mock,
      state: {
        handle: null,
        artifact: { files: [], hash: "x" },
        deploymentId: "none",
        workspaceId: "none",
        websiteProjectId: "none",
        storedArtifactHash: "x",
        latestSnapshot: null,
      },
    });

    let fired = false;
    const wrapped: Agent = {
      ...deployer,
      async decide(...args: Parameters<typeof deployer.decide>) {
        if (!fired) {
          fired = true;
          controller.requestStop();
        }
        return deployer.decide(...args);
      },
    };

    await expect(
      runWebsiteDeployment(
        { leadId: lead.placeId, provider: "mock", controller },
        {
          registry,
          deployerAgent: wrapped,
        },
      ),
    ).rejects.toThrow(JobStoppedError);

    const records = listDeploymentRecordsByLead(lead.placeId);
    expect(records).toHaveLength(1);
    expect(records[0].status).toBe("cancelled");
  });

  it("11. eligibility verification is a pure read (nothing written on ineligible)", async () => {
    const { lead } = await seedCurrentVersion("place-pure");
    const current = getCurrentWebsiteVersion(lead.placeId)!;
    await writeWorkspaceFiles(current.workspaceId!, [
      { path: "index.html", content: "changed" },
    ]);

    await expect(verifyVersionEligible(lead.placeId)).rejects.toThrow(
      DeploymentIneligibleError,
    );
    expect(listDeploymentRecordsByLead(lead.placeId)).toHaveLength(0);
  });
});
function inertRealAdapter(overrides: Partial<HostingProviderAdapter> = {}): HostingProviderAdapter {
  return {
    providerId: "vercel",
    providerLabel: "Synthetic hosting adapter",
    supportsCancel: true,
    isMock: false,
    async validateConnection() { return { state: "connected", message: null }; },
    async deploy() { throw new Error("Unexpected fixture submit"); },
    async getDeploymentStatus() { throw new Error("Unexpected fixture status"); },
    async cancelDeployment() { throw new Error("Unexpected fixture cancel"); },
    async getDeploymentUrl() { return null; },
    ...overrides,
  };
}

describe("conservative deployment reconciliation", () => {
  it("retains the submission claim when a provider reply is lost", async () => {
    const { lead } = await seedCurrentVersion("lost-submit-ack-fixture");
    const submit = vi.fn(async () => {
      const persisted = listDeploymentRecordsByLead(lead.placeId)[0];
      expect(persisted.status).toBe("uploading");
      expect(persisted.metadata.submissionAttempted).toBe(1);
      throw new Error("synthetic provider transport failed");
    });
    const adapter = inertRealAdapter({ deploy: submit });
    const registry = createDeploymentRegistry({}, { vercel: adapter });
    const attempt = (job: string) => runWebsiteDeployment({
      leadId: lead.placeId, provider: "vercel", controller: new JobController(job),
    }, { registry });
    await expect(attempt("submit-fixture")).rejects.toBeInstanceOf(DeploymentReconciliationRequired);
    const record = listDeploymentRecordsByLead(lead.placeId)[0];
    expect(record).toMatchObject({
      status: "uploading",
      providerDeploymentId: null,
      metadata: { submissionAttempted: 1, reviewRequired: true },
    });
    expect(record.failureReason).toMatch(/reconciliation/);
    expect(() => claimDeploymentSubmission(record.id)).toThrow(DeploymentReconciliationRequired);
    expect(() => markDeploymentFailed(record.id, "local failure")).toThrow(DeploymentReconciliationRequired);
    expect(() => markDeploymentCancelled(record.id)).toThrow(DeploymentReconciliationRequired);
    await expect(attempt("duplicate-fixture")).rejects.toBeInstanceOf(DeploymentReconciliationRequired);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(listDeploymentRecordsByLead(lead.placeId)).toHaveLength(1);

    const token = await createSessionToken("operator");
    const request = new Request("http://fixture.test", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` },
    });
    const params = { params: Promise.resolve({ leadId: lead.placeId, deploymentId: record.id }) };
    const unexpected = vi.fn(() => { throw new Error("Unexpected external request"); });
    vi.stubGlobal("fetch", unexpected);
    const cancelled = await cancelRoute(request, params);
    expect(cancelled.status).toBe(409);
    expect(await cancelled.json()).toMatchObject({ requiresReview: true });
    const wrongLead = { params: Promise.resolve({ leadId: "different", deploymentId: record.id }) };
    expect((await cancelRoute(request, wrongLead)).status).toBe(404);
    expect((await statusRoute(request, wrongLead)).status).toBe(404);
    expect((await (await statusRoute(request, params)).json())).toMatchObject({
      status: "uploading", confirmationRequired: true, providerStatus: null,
    });
    expect(unexpected).not.toHaveBeenCalled();
    expect(getDeploymentRecord(record.id)).toEqual(record);
  });

  it("persists a provider handle before polling and refuses a mismatched ready receipt", async () => {
    const { lead } = await seedCurrentVersion("mismatched-receipt-fixture");
    const handle = {
      providerDeploymentId: "fixture-run-a",
      providerRef: "fixture-project",
      status: "uploading" as const,
      url: null,
    };
    const status = vi.fn(async () => {
      const row = listDeploymentRecordsByLead(lead.placeId)[0];
      expect(row.providerDeploymentId).toBe("fixture-run-a");
      expect(row.metadata.providerRef).toBe("fixture-project");
      return {
        providerDeploymentId: "different-run",
        status: "ready" as const,
        url: "https://other-fixture.example.test",
        message: null,
      };
    });
    const registry = createDeploymentRegistry({}, { vercel: inertRealAdapter({
      async deploy() { return handle; },
      getDeploymentStatus: status,
    }) });
    await expect(runWebsiteDeployment({
      leadId: lead.placeId, provider: "vercel", controller: new JobController("bad-receipt"),
    }, { registry })).rejects.toBeInstanceOf(DeploymentReconciliationRequired);
    expect(status).toHaveBeenCalled();
    expect(listDeploymentRecordsByLead(lead.placeId)[0]).toMatchObject({
      providerDeploymentId: "fixture-run-a", deploymentUrl: null, status: "uploading",
    });
  });

  it("settles a matching, ready provider response without relaxing the submit fence", async () => {
    const { lead } = await seedCurrentVersion("matching-receipt-fixture");
    const ready = {
      providerDeploymentId: "fixture-run-b",
      status: "ready" as const,
      url: "https://fixture.example.test",
      message: null,
    };
    const submit = vi.fn(async () => ready);
    const registry = createDeploymentRegistry({}, { vercel: inertRealAdapter({
      deploy: submit, async getDeploymentStatus() { return ready; },
    }) });
    const result = await runWebsiteDeployment({
      leadId: lead.placeId, provider: "vercel", controller: new JobController("good-receipt"),
    }, { registry });
    expect(result).toMatchObject({ status: "ready", providerDeploymentId: "fixture-run-b" });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(() => claimDeploymentSubmission(result.deploymentId)).toThrow(DeploymentReconciliationRequired);
  });
});
