import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { resetDatabase } from "@/lib/data/schema";
import { getDb } from "@/lib/data/db";
import { createCampaign } from "@/lib/data/campaigns";

import { GET as historyCampaigns } from "@/app/api/admin/history/campaigns/route";
import { GET as historyCampaign } from "@/app/api/admin/history/campaigns/[id]/route";
import { GET as historyLead } from "@/app/api/admin/history/leads/[id]/route";
import { POST as stopOutreach } from "@/app/api/admin/history/leads/[id]/stop-outreach/route";
import { POST as campaignReconcile } from "@/app/api/admin/history/campaigns/[id]/reconcile/route";
import { GET as sendStatus } from "@/app/api/admin/outreach/send-status/route";
import { GET as followupStatus } from "@/app/api/admin/outreach/followup-status/route";
import { GET as deploymentStatus } from "@/app/api/admin/website-projects/[leadId]/deployments/[deploymentId]/status/route";
import { GET as previewRoot } from "@/app/preview/[projectId]/route";
import { GET as previewAsset } from "@/app/preview/[projectId]/[...path]/route";

/**
 * Authorization and cache-control regressions (Prompt 5).
 *
 * These tests use ordinary signed-in and signed-out sessions — a real
 * HMAC-signed session cookie, exactly what the login route issues — against
 * the real route handlers (no auth mocks). Every response from every audited
 * route must be unauthenticated-safe and uncacheable even without the proxy.
 */

const secret = "synthetic-session-key-32-bytes-or-longer";
const NO_STORE = "private, no-store";
let cookie: string;

beforeEach(async () => {
  vi.stubEnv("SESSION_SECRET", secret);
  resetDatabase(getDb());
  cookie = `${SESSION_COOKIE_NAME}=${await createSessionToken("operator")}`;
});

afterEach(() => vi.unstubAllEnvs());

function request(
  url: string,
  opts: { signedIn?: boolean; method?: string; origin?: string | null } = {},
): Request {
  const headers: Record<string, string> = { host: "localhost" };
  if (opts.signedIn) headers.cookie = cookie;
  if (opts.origin !== null) headers.origin = opts.origin ?? "http://localhost";
  return new Request(url, { method: opts.method ?? "GET", headers });
}

const campaignParams = (id: string) => ({ params: Promise.resolve({ id }) });
const leadParams = (id: string) => ({ params: Promise.resolve({ id }) });
const previewParams = (projectId: string) => ({ params: Promise.resolve({ projectId }) });
const assetParams = (projectId: string, path: string[]) =>
  ({ params: Promise.resolve({ projectId, path }) });
const deploymentParams = (leadId: string, deploymentId: string) =>
  ({ params: Promise.resolve({ leadId, deploymentId }) });

describe("signed-out sessions are rejected with uncacheable responses", () => {
  const cases: Array<[string, () => Promise<Response>]> = [
    ["history campaign list", () => historyCampaigns(request("http://localhost/api/admin/history/campaigns"))],
    ["history campaign detail", () => historyCampaign(request("http://localhost/api/admin/history/campaigns/x"), campaignParams("x"))],
    ["history lead detail", () => historyLead(request("http://localhost/api/admin/history/leads/x"), leadParams("x"))],
    ["stop outreach", () => stopOutreach(request("http://localhost/api/admin/history/leads/x/stop-outreach", { method: "POST" }), leadParams("x"))],
    ["campaign reconcile", () => campaignReconcile(request("http://localhost/api/admin/history/campaigns/x/reconcile", { method: "POST" }), campaignParams("x"))],
    ["send status", () => sendStatus(request("http://localhost/api/admin/outreach/send-status?prospectId=a&draftId=b"))],
    ["follow-up status", () => followupStatus(request("http://localhost/api/admin/outreach/followup-status"))],
    ["deployment status", () => deploymentStatus(request("http://localhost/api/admin/website-projects/l/d/status"), deploymentParams("l", "d"))],
    ["preview page", () => previewRoot(request("http://localhost/preview/p"), previewParams("p"))],
    ["preview asset", () => previewAsset(request("http://localhost/preview/p/style.css"), assetParams("p", ["style.css"]))],
  ];

  it.each(cases)("%s rejects a signed-out session without caching", async (_name, call) => {
    const response = await call();
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });
});

describe("signed-in responses are never cacheable", () => {
  it("history campaign list", async () => {
    const response = await historyCampaigns(
      request("http://localhost/api/admin/history/campaigns", { signedIn: true }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
  });

  it("history campaign detail (existing and missing)", async () => {
    const campaign = createCampaign({
      niche: "Fixture", location: "Fixture City", requestedLeadCount: 1, status: "stopped",
    });
    const ok = await historyCampaign(
      request(`http://localhost/api/admin/history/campaigns/${campaign.id}`, { signedIn: true }),
      campaignParams(campaign.id),
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Cache-Control")).toContain("no-store");

    const missing = await historyCampaign(
      request("http://localhost/api/admin/history/campaigns/missing", { signedIn: true }),
      campaignParams("missing"),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Cache-Control")).toBe(NO_STORE);
  });

  it("history lead detail 404", async () => {
    const response = await historyLead(
      request("http://localhost/api/admin/history/leads/missing", { signedIn: true }),
      leadParams("missing"),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
  });

  it("send status 400 and 404", async () => {
    const missingParams = await sendStatus(
      request("http://localhost/api/admin/outreach/send-status", { signedIn: true }),
    );
    expect(missingParams.status).toBe(400);
    expect(missingParams.headers.get("Cache-Control")).toBe(NO_STORE);

    const unknownProspect = await sendStatus(
      request("http://localhost/api/admin/outreach/send-status?prospectId=a&draftId=b", { signedIn: true }),
    );
    expect(unknownProspect.status).toBe(404);
    expect(unknownProspect.headers.get("Cache-Control")).toBe(NO_STORE);
  });

  it("follow-up runner status", async () => {
    const response = await followupStatus(
      request("http://localhost/api/admin/outreach/followup-status", { signedIn: true }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe(NO_STORE);
    expect(await response.json()).toMatchObject({ enabled: false, state: "never_run" });
  });

  it("deployment status 404", async () => {
    const response = await deploymentStatus(
      request("http://localhost/api/admin/website-projects/l/d/status", { signedIn: true }),
      deploymentParams("l", "d"),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });

  it("preview page and preview asset 404", async () => {
    const page = await previewRoot(
      request("http://localhost/preview/missing-project", { signedIn: true }),
      previewParams("missing-project"),
    );
    expect(page.status).toBe(404);
    expect(page.headers.get("Cache-Control")).toBe(NO_STORE);

    const asset = await previewAsset(
      request("http://localhost/preview/missing-project/style.css", { signedIn: true }),
      assetParams("missing-project", ["style.css"]),
    );
    expect(asset.status).toBe(404);
    expect(asset.headers.get("Cache-Control")).toBe(NO_STORE);
  });
});

describe("same-origin gates answer with uncacheable errors and no side effects", () => {
  it("stop outreach rejects cross-origin and missing Origin", async () => {
    const crossOrigin = await stopOutreach(
      request("http://localhost/api/admin/history/leads/x/stop-outreach", {
        signedIn: true, method: "POST", origin: "http://evil.example",
      }),
      leadParams("x"),
    );
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get("Cache-Control")).toBe(NO_STORE);

    const noOrigin = await stopOutreach(
      request("http://localhost/api/admin/history/leads/x/stop-outreach", {
        signedIn: true, method: "POST", origin: null,
      }),
      leadParams("x"),
    );
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.headers.get("Cache-Control")).toBe(NO_STORE);

    const missingLead = await stopOutreach(
      request("http://localhost/api/admin/history/leads/missing/stop-outreach", { signedIn: true, method: "POST" }),
      leadParams("missing"),
    );
    expect(missingLead.status).toBe(404);
    expect(missingLead.headers.get("Cache-Control")).toBe(NO_STORE);

    // None of the rejections may stop any sequence or touch persisted state.
    expect(getDb().prepare("SELECT count(*) n FROM outreach_sequence_stops").get()).toEqual({ n: 0 });
    expect(getDb().prepare("SELECT count(*) n FROM outreach_followups WHERE status = 'cancelled'").get()).toEqual({ n: 0 });
  });

  it("campaign reconcile rejects cross-origin and unknown campaigns", async () => {
    const crossOrigin = await campaignReconcile(
      request("http://localhost/api/admin/history/campaigns/x/reconcile", {
        signedIn: true, method: "POST", origin: "http://evil.example",
      }),
      campaignParams("x"),
    );
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get("Cache-Control")).toBe(NO_STORE);

    const missing = await campaignReconcile(
      request("http://localhost/api/admin/history/campaigns/missing/reconcile", { signedIn: true, method: "POST" }),
      campaignParams("missing"),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Cache-Control")).toBe(NO_STORE);

    expect(getDb().prepare("SELECT count(*) n FROM agent_jobs").get()).toEqual({ n: 0 });
  });
});
