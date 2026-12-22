import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { migrate } from "@/lib/data/schema";

const script = resolve("scripts/recovery-bundle.mjs");
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 15_000 });
let root: string, dbPath: string, workspaces: string, bundle: string, recovery: string, asset: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fixture-finder-recovery-"));
  dbPath = join(root, "private-fixture.sqlite");
  workspaces = join(root, "live-workspaces");
  bundle = join(root, "checkpoint");
  recovery = join(root, "rehearsal");
  asset = join(workspaces, "fixture-project", "assets", "image.png");
  mkdirSync(join(workspaces, "fixture-project", "assets"), { recursive: true });
  writeFileSync(join(workspaces, "fixture-project", "index.html"), "<h1>Original synthetic preview</h1>");
  writeFileSync(asset, Buffer.from([0, 255, 4, 145]));
  const db = new DatabaseSync(dbPath);
  try {
    migrate(db);
    db.exec(`
      INSERT INTO leads (id, place_id, business_name, address, maps_url, created_at, updated_at)
        VALUES ('lead', 'place', 'Old fixture name', 'Fixture address', '', 'now', 'now');
      INSERT INTO website_versions
        (id, lead_id, version, status, website_project_json, is_current, created_at, updated_at, workspace_id, build_status, qa_status)
        VALUES ('version', 'lead', 1, 'current', '{}', 1, 'now', 'now', 'fixture-project', 'success', 'pass');
    `);
  } finally { db.close(); }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("pairs verified preview files and SQLite, preserving historical bytes after live edits", () => {
  const result = run("backup", dbPath, workspaces, bundle);
  expect(result.status, result.stderr).toBe(0);
  expect(run("verify", bundle).status).toBe(0);
  const active = new DatabaseSync(dbPath);
  try { active.exec("UPDATE leads SET business_name='New fixture name'"); } finally { active.close(); }
  writeFileSync(asset, Buffer.from([7]));
  const restored = run("restore", bundle, recovery);
  expect(restored.status, restored.stderr).toBe(0);
  const copied = join(recovery, "app.sqlite");
  expect(run("verify", recovery).status).toBe(0);
  expect(readFileSync(join(recovery, "workspaces", "fixture-project", "assets", "image.png"))).toEqual(Buffer.from([0, 255, 4, 145]));
  expect(readFileSync(join(recovery, "manifest.json"), "utf8")).not.toContain(root);
  const db = new DatabaseSync(copied);
  try { expect(db.prepare("SELECT business_name FROM leads").get()?.business_name).toBe("Old fixture name"); } finally { db.close(); }
  if (process.platform !== "win32") {
    expect(statSync(recovery).mode & 0o777).toBe(0o700);
    expect(statSync(copied).mode & 0o777).toBe(0o600);
    expect(statSync(join(recovery, "manifest.json")).mode & 0o777).toBe(0o600);
  }
  expect(run("restore", bundle, recovery).stderr).toContain("TARGET_EXISTS");
  expect(run("backup", dbPath, workspaces, join(workspaces, "nested")).stderr).toContain("OVERLAPPING_PATHS");
  expect(run("restore", bundle, recovery).status).toBe(1);
  expect(run("verify", recovery).status).toBe(0);
});

it.each(["remove", "modify", "extra file", "sqlite sidecar", "change database"])("refuses any inconsistent bundle: %s", mutation => {
  expect(run("backup", dbPath, workspaces, bundle).status).toBe(0);
  const file = join(bundle, "workspaces", "fixture-project", "assets", "image.png");
  if (mutation === "remove") rmSync(file);
  if (mutation === "modify") writeFileSync(file, Buffer.from([0, 255, 4, 146]));
  if (mutation === "extra file") writeFileSync(file + ".extra", "");
  if (mutation === "sqlite sidecar") writeFileSync(join(bundle, "app.sqlite-wal"), "");
  if (mutation === "change database") {
    const db = new DatabaseSync(join(bundle, "app.sqlite"));
    try { db.exec("UPDATE leads SET business_name='Another fixture name'"); } finally { db.close(); }
  }
  const restored = run("restore", bundle, recovery);
  expect(restored.status).toBe(1);
  expect(restored.stderr).not.toContain(root);
  expect(existsSync(recovery)).toBe(false);
});

it("fails closed when the source already lacks a verified preview", () => {
  rmSync(join(workspaces, "fixture-project", "index.html"));
  const result = run("backup", dbPath, workspaces, bundle);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("VERIFIED_PREVIEW_MISSING_FROM_WORKSPACE");
  expect(existsSync(join(bundle, "manifest.json"))).toBe(false);
  expect(run("restore", bundle, recovery).status).toBe(1);
});

it.skipIf(process.platform === "win32")("rejects linked artifacts instead of copying another file's bytes", () => {
  const external = join(root, "unrelated-fixture.txt");
  writeFileSync(external, "Do not copy this");
  symlinkSync(external, join(workspaces, "fixture-project", "alias"));
  expect(run("backup", dbPath, workspaces, bundle).stderr).toContain("NON_REGULAR_OR_LINKED_FILE");
  expect(existsSync(join(bundle, "manifest.json"))).toBe(false);
  rmSync(join(workspaces, "fixture-project", "alias"));
  linkSync(external, join(workspaces, "fixture-project", "hard-link"));
  const second = run("backup", dbPath, workspaces, recovery);
  expect(second.stderr).toContain("NON_REGULAR_OR_LINKED_FILE");
  expect(second.stderr).not.toContain(external);
  expect(existsSync(join(recovery, "manifest.json"))).toBe(false);
});
