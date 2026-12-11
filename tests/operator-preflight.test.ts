import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { operatorPreflight, productionEnvironmentFilesAbsent } from "../scripts/operator-preflight.mjs";

const synthetic = "synthetic-value-that-must-not-be-echoed";
let root: string, workspaces: string, database: string;
const config = () => ({
  ADMIN_USERNAME: "fixture-operator", ADMIN_PASSWORD: synthetic, SESSION_SECRET: synthetic,
  DATABASE_PATH: database, WORKSPACES_ROOT: workspaces, GOOGLE_MAPS_API_KEY: synthetic,
});
const check = (overrides: Record<string, string> = {}) => operatorPreflight({ ...config(), ...overrides }, "24.0.0");

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "operator-preflight-"));
  workspaces = path.join(root, "workspaces");
  database = path.join(root, "test.sqlite");
  mkdirSync(workspaces);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("reports missing persistence, auth and incomplete follow-up configuration", () => {
  const result = operatorPreflight({ FOLLOWUP_RUNNER_ENABLED: "1" }, "24.0.0");
  expect(result.ok).toBe(false);
  expect(result.issues).toHaveLength(5);
  expect(result.placesConfigured).toBe(false);
});

it("passes explicit sibling storage without creating a database or including configuration values", () => {
  const result = check();
  expect(result.ok).toBe(true);
  expect(result.placesConfigured).toBe(true);
  expect(JSON.stringify(result)).not.toContain(synthetic);
  expect(JSON.stringify(result)).not.toContain(root);
  expect(existsSync(database)).toBe(false);
  expect(readdirSync(root)).toEqual(["workspaces"]);
});

it("rejects SQLite paths inside generated workspaces, including nonexistent databases", () => {
  const overlap = path.join(workspaces, "private.sqlite");
  const result = check({ DATABASE_PATH: overlap });
  expect(result.ok).toBe(false);
  expect(result.issues).toContainEqual(expect.stringMatching(/outside the generated-workspace directory/));
  expect(existsSync(overlap)).toBe(false);
  expect(JSON.stringify(result)).not.toContain(root);
});

it("rejects checkout paths for either storage role", () => {
  expect(check({ WORKSPACES_ROOT: path.resolve("scripts") }).issues)
    .toContainEqual(expect.stringMatching(/directory outside the application checkout/));
  expect(check({ DATABASE_PATH: path.resolve("not-a-real-database.sqlite") }).issues)
    .toContainEqual(expect.stringMatching(/database outside the application checkout/));
});

it("rejects directory-shaped databases and traversal-like configuration", () => {
  expect(check({ DATABASE_PATH: workspaces }).ok).toBe(false);
  expect(check({ DATABASE_PATH: database + path.sep }).ok).toBe(false);
  expect(check({ WORKSPACES_ROOT: workspaces + path.sep + ".." }).ok).toBe(false);
});

it.skipIf(process.platform === "win32")("rejects linked database files, sidecars and workspace roots without modifying them", () => {
  const unrelated = path.join(root, "unrelated-fixture");
  const alias = path.join(root, "workspace-alias");
  writeFileSync(unrelated, "unchanged");
  symlinkSync(workspaces, alias, "dir");
  expect(check({ WORKSPACES_ROOT: alias + path.sep }).ok).toBe(false);
  symlinkSync(unrelated, database);
  expect(check().ok).toBe(false);
  rmSync(database);
  linkSync(unrelated, database);
  expect(check().ok).toBe(false);
  rmSync(database);
  symlinkSync(unrelated, database + "-wal");
  expect(check().ok).toBe(false);
  expect(readFileSync(unrelated, "utf8")).toBe("unchanged");
});

it.skipIf(process.platform === "win32")("checks checkout overlap through a canonicalized ancestor alias", () => {
  const alias = path.join(root, "checkout-alias");
  symlinkSync(path.resolve("."), alias, "dir");
  expect(check({ WORKSPACES_ROOT: path.join(alias, "scripts") }).issues)
    .toContainEqual(expect.stringMatching(/directory outside the application checkout/));
});

it("returns a redacted nonzero CLI status for a storage collision", () => {
  const result = spawnSync(process.execPath, [path.resolve("scripts/operator-preflight.mjs")], {
    env: { NODE_ENV: "test", ...config(), DATABASE_PATH: path.join(workspaces, "private-fixture.sqlite") },
    encoding: "utf8", timeout: 10_000,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain(root);
  expect(result.stdout).not.toContain(synthetic);
  expect(JSON.parse(result.stdout).issues).toContainEqual(expect.stringMatching(/outside the generated-workspace directory/));
});


it("offline mode rejects provider settings without echoing their values", () => {
  const offline = { ...config(), GOOGLE_MAPS_API_KEY: "" };
  expect(operatorPreflight(offline, "24.0.0", true).ok).toBe(true);
  for (const key of [
    "GOOGLE_MAPS_API_KEY", "GEMINI_API_KEY", "GMAIL_REFRESH_TOKEN", "FOLLOWUP_RUNNER_SECRET",
    "RESEND_API_KEY", "EMAIL_TRANSPORT_PROVIDER", "VERCEL_TOKEN", "NETLIFY_TOKEN", "CLOUDFLARE_API_TOKEN",
  ]) {
    const result = operatorPreflight({ ...offline, [key]: synthetic }, "24.0.0", true);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain(synthetic);
  }
  expect(operatorPreflight({ ...offline, EMAIL_TRANSPORT_CONFIGURED: "true" }, "24.0.0", true).ok).toBe(false);
  expect(operatorPreflight({ ...offline, FOLLOWUP_RUNNER_ENABLED: "1" }, "24.0.0", true).ok).toBe(false);
  expect(existsSync(database)).toBe(false);
});

it.skipIf(process.platform === "win32")("detects an env file even when it is a dangling link", () => {
  expect(productionEnvironmentFilesAbsent(root)).toBe(true);
  const name = path.join(root, ".env.production.local");
  symlinkSync(path.join(root, "missing"), name);
  expect(productionEnvironmentFilesAbsent(root)).toBe(false);
  rmSync(name);
  writeFileSync(path.join(root, ".env.production"), synthetic);
  expect(productionEnvironmentFilesAbsent(root)).toBe(false);
});

it("returns nonzero for an unsafe offline CLI environment", () => {
  const result = spawnSync(process.execPath, [path.resolve("scripts/operator-preflight.mjs"), "--offline"], {
    env: { NODE_ENV: "production", ...config(), GOOGLE_MAPS_API_KEY: "", NETLIFY_TOKEN: synthetic }, encoding: "utf8", timeout: 10_000,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain(synthetic);
  expect(JSON.parse(result.stdout).issues).toContain("Unset candidate-site hosting settings.");
  expect(existsSync(database)).toBe(false);
});
