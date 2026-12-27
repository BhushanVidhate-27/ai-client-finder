#!/usr/bin/env node
// Synthetic, local-only rehearsal. Requires an existing production build in a clean checkout.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { productionEnvironmentFilesAbsent } from "./operator-preflight.mjs";

const checkout = fileURLToPath(new URL("../", import.meta.url));
const username = "synthetic-operator";
const password = "fixture-password-only";
const baseRoute = "/api/product-sales";
const preview = "/preview/pilot-fixture-version";

function requireIsolatedCheckout() {
  assert(existsSync(join(checkout, ".next", "BUILD_ID")), "Run npm run build first.");
  assert(productionEnvironmentFilesAbsent(checkout), "Use a clean checkout with no .env files for this rehearsal.");
}

async function unusedLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  for (let i = 0; i < 30 && child.exitCode === null && child.signalCode === null; i++) await delay(100);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    for (let i = 0; i < 30 && child.signalCode === null; i++) await delay(100);
  }
  assert(child.exitCode !== null || child.signalCode !== null, "Local fixture server did not stop.");
}

async function start(root, database, workspaces, fetchLog) {
  requireIsolatedCheckout();
  const port = await unusedLoopbackPort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [
    "--import", join(checkout, "scripts", "pilot-fixture-fetch.mjs"),
    join(checkout, "node_modules", "next", "dist", "bin", "next"), "start",
    "--hostname", "127.0.0.1", "--port", String(port),
  ], {
    cwd: checkout, stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: dirname(process.execPath), HOME: root, TMPDIR: root, NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1", DATABASE_PATH: database, WORKSPACES_ROOT: workspaces,
      ADMIN_USERNAME: username, ADMIN_PASSWORD: password, SESSION_SECRET: "synthetic-pilot-session-not-a-secret-32",
      GOOGLE_MAPS_API_KEY: "synthetic-pilot-smoke-key", GOOGLE_PLACES_MAX_PAGES: "1",
      VERCEL_TOKEN: "synthetic-pilot-vercel-token", PILOT_SMOKE_ORIGIN: origin, PILOT_SMOKE_FETCH_LOG: fetchLog,
      PILOT_SMOKE_VERCEL_MOCK: "1",
    },
  });
  let ready = "";
  let spawnError = null;
  child.stdout.on("data", chunk => { ready = (ready + chunk).slice(-2048); });
  child.stderr.resume();
  child.once("error", error => { spawnError = error; });
  try {
    for (let tries = 0; tries < 100; tries++) {
      assert(!spawnError && child.exitCode === null && child.signalCode === null, "Local production fixture did not start.");
      if (ready.includes(origin) && /Ready in/.test(ready)) return { child, origin };
      await delay(100);
    }
    throw new Error("Timed out starting the loopback-only production fixture.");
  } catch (error) {
    if (child.pid) await stop(child);
    throw error;
  }
}

function client(origin) {
  let cookie;
  async function request(path, { body, signed = true, originHeader = origin } = {}) {
    const headers = {};
    if (signed && cookie) headers.Cookie = cookie;
    if (body !== undefined) {
      headers.Origin = originHeader;
      headers["Content-Type"] = "application/json";
    }
    return fetch(new URL(path, origin), {
      method: body === undefined ? "GET" : "POST", headers, redirect: "manual",
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
  }
  async function signIn() {
    const response = await request("/api/auth/login", { body: { username, password }, signed: false });
    assert.equal(response.status, 200, "Synthetic operator sign-in");
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const header = response.headers.get("set-cookie");
    assert(header?.includes("HttpOnly") && header.includes("Secure"));
    cookie = header.split(";")[0];
  }
  return { request, signIn };
}

function seedPreview(database, workspaces, leadId) {
  const site = join(workspaces, "pilot-fixture-site");
  mkdirSync(site, { mode: 0o700 });
  writeFileSync(join(site, "index.html"),
    '<!doctype html><html><head><link rel="stylesheet" href="site.css"></head><body><h1>Synthetic Pilot Preview</h1><script defer src="site.js"></script></body></html>');
  writeFileSync(join(site, "site.css"), "h1 { color: rgb(12, 34, 56); }");
  writeFileSync(join(site, "site.js"), "document.body.dataset.fixture = 'restored';");
  const db = new DatabaseSync(database);
  try {
    db.prepare(`INSERT INTO website_versions
      (id, lead_id, version, status, website_project_json, is_current, created_at, updated_at, workspace_id, build_status, qa_status)
      VALUES ('pilot-fixture-version', ?, 1, 'current', '{}', 1, 'fixture', 'fixture', 'pilot-fixture-site', 'success', 'pass')`).run(leadId);
  } finally { db.close(); }
}

async function json(response, status, label) {
  assert.equal(response.status, status, label);
  return response.json();
}

function recovery(action, ...paths) {
  const result = spawnSync(process.execPath, [join(checkout, "scripts", "recovery-bundle.mjs"), action, ...paths], {
    cwd: checkout, env: { PATH: dirname(process.execPath), NODE_ENV: "production" },
    timeout: 30000, encoding: "utf8",
  });
  assert.equal(result.error, undefined, `Synthetic recovery ${action} must execute`);
  assert.equal(result.status, 0, `Synthetic recovery ${action} must pass`);
}

async function main() {
  requireIsolatedCheckout();
  const root = mkdtempSync(join(tmpdir(), "acf-synthetic-pilot-"));
  const database = join(root, "app.sqlite");
  const workspaces = join(root, "workspaces");
  const fetchLog = join(root, "fixture-fetch.log");
  let instance;
  try {
    mkdirSync(workspaces, { mode: 0o700 });
    writeFileSync(fetchLog, "", { mode: 0o600 });
    instance = await start(root, database, workspaces, fetchLog);
    let api = client(instance.origin);
    const anonymousSales = await api.request(baseRoute, { signed: false });
    assert.equal(anonymousSales.status, 401);
    assert.equal(anonymousSales.headers.get("cache-control"), "private, no-store");
    const redirect = await api.request("/history", { signed: false });
    assert.equal(redirect.status, 307);
    assert.equal(redirect.headers.get("cache-control"), "private, no-store");
    assert.equal(new URL(redirect.headers.get("location"), instance.origin).pathname, "/login");
    await api.signIn();
    const post = body => api.request(baseRoute, { body });
    const offerBody = { action: "save_offer", name: "Synthetic Pilot Offer", niche: "fixture print shops",
      intent: "direct", note: "This is a synthetic draft for an isolated rehearsal." };
    const firstOffer = (await json(await post(offerBody), 200, "Save the reusable offer")).offer;
    const search = { action: "search", location: "Synthetic Fixture City", count: 3,
      offerId: firstOffer.id, offerRevision: firstOffer.revision };
    const rejectedOrigin = await api.request(baseRoute, { body: search, originHeader: "http://fixture.invalid" });
    assert.equal(rejectedOrigin.status, 403);
    assert.equal(rejectedOrigin.headers.get("cache-control"), "private, no-store");
    const candidates = (await json(await post(search), 200, "Synthetic search")).candidates;
    assert.deepEqual(candidates.map(candidate => candidate.placeId), ["pilot-fixture-primary"]);
    const save = { action: "save", placeId: candidates[0].placeId, verifiedName: candidates[0].name,
      evidence: "Synthetic independent review note", confirmed: true, offerId: firstOffer.id, offerRevision: firstOffer.revision };
    assert.equal((await post({ ...save, confirmed: false })).status, 400);
    const first = await json(await post(save), 200, "Create first reviewed draft");
    assert.equal(first.reused, false);
    const second = await json(await post(save), 200, "Reuse the existing draft");
    assert.equal(second.reused, true);
    assert.equal(second.draft.id, first.draft.id);

    const revised = (await json(await post({ ...offerBody, offerId: firstOffer.id, offerRevision: 1,
      note: "An updated synthetic offer description." }), 200, "Create offer revision two")).offer;
    assert.equal(revised.revision, 2);
    assert.equal((await post(save)).status, 409, "Reject the stale offer revision");
    const updatedDraft = await json(await post({ ...save, offerRevision: 2 }), 200, "Do not rewrite historical draft copy");
    assert.equal(updatedDraft.reused, true);
    assert.equal(updatedDraft.draft.offerRevision, 1);
    assert.equal(updatedDraft.draft.body, first.draft.body);

    const leadId = first.draft.leadId;
    const partner = await json(await post({ ...save, offerId: undefined, offerRevision: undefined,
      mode: "printer_dealer" }), 200, "Save separate review for the same business");
    assert.equal(partner.draft.leadId, leadId);

    // Print Fast workflow extras: advance the first draft's opportunity stage
    // and record a synthetic payment plus refund (no real money moves).
    const staged = await json(await post({ action: "set_stage", draftId: first.draft.id,
      stage: "Conversation" }), 200, "Advance first draft stage");
    const firstStage = staged.pipeline.opportunities.find(o => o.draftId === first.draft.id)?.stage;
    assert.equal(firstStage, "Conversation", "Stage update persisted");
    const payment = await json(await post({ action: "record_transaction", draftId: first.draft.id,
      reference: "synthetic-pilot-txn-1", kind: "payment", amountMinor: 1250, currency: "INR" }),
      200, "Record synthetic payment");
    assert.equal(payment.transaction.reference, "synthetic-pilot-txn-1");
    assert.equal(payment.transaction.kind, "payment");
    const refund = await json(await post({ action: "record_transaction", draftId: first.draft.id,
      reference: "synthetic-pilot-txn-2", kind: "refund", amountMinor: 500, currency: "INR" }),
      200, "Record synthetic refund");
    assert.equal(refund.transaction.reference, "synthetic-pilot-txn-2");
    assert.equal(refund.transaction.kind, "refund");

    const history = `/api/admin/history/leads/${encodeURIComponent(leadId)}`;
    const stopped = await json(await api.request(history + "/stop-outreach", { body: {} }), 200, "Persist outreach stop");
    assert.equal(stopped.stop.reason, "cancelled");
    const suppression = await json(await post({ action: "suppress", id: first.draft.id }), 200, "Persist cross-offer suppression");
    assert.equal(suppression.drafts.length, 2);
    assert(suppression.drafts.every(draft => draft.suppressed && !draft.subject && !draft.body));
    assert.equal((await post({ ...save, offerRevision: 2 })).status, 400);
    assert.deepEqual((await json(await post({ ...search, offerRevision: 2 }), 200, "Exclude suppressed discovery results")).candidates, []);


    const campaignBody = { niche: "fixture rebuild studios", location: "Synthetic Fixture City", leadCount: 1 };
    const campaign = await json(await api.request("/api/campaigns", { body: campaignBody }),
      201, "Run independent Website Rebuild discovery");
    assert.equal(campaign.leads.length, 1);
    const rebuild = campaign.leads[0];
    assert.equal(rebuild.placeId, "pilot-fixture-rebuild");
    assert.notEqual(rebuild.leadId, leadId);
    assert.equal(rebuild.qualification.qualified, false, "No model key must not silently qualify");
    assert.equal(rebuild.qualification.qualificationStatus, "unavailable");
    const rebuildHistory = `/api/admin/history/leads/${encodeURIComponent(rebuild.leadId)}`;
    const before = await json(await api.request(rebuildHistory), 200, "Read the separate rebuild lead");
    assert.deepEqual(before.websiteVersions, []);
    assert.deepEqual(before.outreachSends, []);

    await stop(instance.child);
    seedPreview(database, workspaces, rebuild.leadId);
    const bundle = join(root, "backup");
    const replacement = join(root, "restored");
    recovery("backup", database, workspaces, bundle);
    recovery("verify", bundle);
    recovery("restore", bundle, replacement);
    const restoredDatabase = join(replacement, "app.sqlite");
    const restoredWorkspaces = join(replacement, "workspaces");
    instance = await start(root, restoredDatabase, restoredWorkspaces, fetchLog);
    api = client(instance.origin);
    const signedOut = await api.request(preview, { signed: false });
    assert([401, 307].includes(signedOut.status));
    assert(!((await signedOut.text()).includes("Synthetic Pilot Preview")));
    await api.signIn();
    const listing = await api.request(baseRoute);
    assert.equal(listing.headers.get("cache-control"), "private, no-store");
    const persisted = await json(listing, 200, "Read private pilot state after restart");
    assert.equal(persisted.offers[0].revision, 2);
    assert.equal(persisted.drafts.length, 2);
    assert(persisted.drafts.every(draft => draft.suppressed && !draft.body));
    const historyResponse = await api.request(history);
    assert.equal(historyResponse.headers.get("cache-control"), "private, no-store");
    const detail = await json(historyResponse, 200, "Read lead history after restart");
    assert.equal(detail.lead.leadId, leadId);
    assert.equal(detail.followUpStatus.stop.reason, "opt_out");
    assert.deepEqual(detail.websiteVersions, [], "Print Fast draft must not have a rebuild preview");
    const recovered = await json(await api.request(rebuildHistory), 200, "Read separate rebuild history after restart");
    assert.equal(recovered.websiteVersions[0].projectId, "pilot-fixture-version");
    assert.deepEqual(recovered.outreachSends, []);
    assert.deepEqual(detail.outreachSends, []);
    const page = await api.request(preview);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "private, no-store");
    assert.match(page.headers.get("content-security-policy") ?? "", /sandbox allow-scripts/);
    const html = await page.text();
    assert(html.includes("Synthetic Pilot Preview") && html.includes("rgb(12, 34, 56)") &&
      html.includes("document.body.dataset.fixture"));

    // Website Rebuild deployment hold -> verified ready adoption through the
    // mocked Vercel provider receipt. The status route issues a short-lived
    // signed observation; a forged observation must not settle the record.
    const deploymentId = "pilot-fixture-deployment";
    const seedDb = new DatabaseSync(restoredDatabase);
    try {
      seedDb.prepare(`INSERT INTO deployments
        (id, website_project_id, lead_id, website_version_id, version, provider, status,
         provider_deployment_id, job_id, artifact_hash, failure_reason, metadata_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, 'vercel', 'uploading', 'vercel-fixture-run', NULL, 'fixture-hash', NULL,
        '{"submissionAttempted":1,"reviewRequired":true,"providerRef":"fixture-project"}',
        '2026-12-22T00:00:00Z', '2026-12-22T00:00:00Z')`).run(
        deploymentId, "pilot-fixture-version", rebuild.leadId, "pilot-fixture-version");
    } finally { seedDb.close(); }
    const deploymentStatusUrl = `/api/admin/website-projects/${encodeURIComponent(rebuild.leadId)}/deployments/${deploymentId}/status`;
    const status = await json(await api.request(deploymentStatusUrl), 200,
      "Mocked Vercel provider status for the held deployment");
    assert.equal(status.providerCheck, "matched");
    assert.equal(status.providerStatus, "ready");
    assert.equal(status.providerUrl, "https://fixture.example.test");
    assert.equal(typeof status.observationToken, "string");
    assert.equal(typeof status.observationSignature, "string");
    const forgedReconcile = await api.request(deploymentStatusUrl.replace("/status", "/reconcile"), {
      body: { action: "adopt", observationToken: "forged-token", observationSignature: "forged-signature" },
    });
    assert.equal(forgedReconcile.status, 409, "A forged observation must not settle the deployment");
    const adopted = await json(await api.request(deploymentStatusUrl.replace("/status", "/reconcile"), {
      body: { action: "adopt", observationToken: status.observationToken,
        observationSignature: status.observationSignature },
    }), 200, "Adopt verified deployment result from the signed receipt");
    assert.equal(adopted.status, "ready");
    assert.equal(adopted.deploymentUrl, "https://fixture.example.test");
    assert.equal(adopted.confirmationRequired, false);

    await stop(instance.child);
    const db = new DatabaseSync(restoredDatabase, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM outreach_sends").get().n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM deployments").get().n, 1);
      assert.equal(db.prepare("SELECT status, deployment_url FROM deployments WHERE id = 'pilot-fixture-deployment'").get().status, "ready");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM leads").get().n, 2);
      assert.equal(db.prepare("SELECT lead_id FROM website_versions WHERE id = ?").get("pilot-fixture-version").lead_id, rebuild.leadId);
      assert.equal(db.prepare("SELECT reason FROM outreach_sequence_stops WHERE lead_id = ?").get(leadId).reason, "cancelled");
    } finally { db.close(); }
    assert.equal(readFileSync(fetchLog, "utf8"),
      "mock places\nmock places\nmock rebuild places\nmock vercel status\n",
      "Only the expected synthetic Places and Vercel status requests are allowed");
    console.log("Synthetic pilot passed: separate Print Fast drafts and Website Rebuild history/preview, stage and transaction updates, deployment hold adopted from a signed mocked receipt, fail-closed missing AI, verified backup restored into fresh storage, zero sends and one adopted deployment.");
  } finally {
    if (instance?.child) await stop(instance.child);
    rmSync(root, { recursive: true, force: true });
  }
}

await main();
