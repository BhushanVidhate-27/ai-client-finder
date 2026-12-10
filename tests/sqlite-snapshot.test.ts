import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "@/lib/data/schema";

const script = resolve("scripts/sqlite-snapshot.mjs");
const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], {
  encoding: "utf8", timeout: 15_000,
});

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "finder-fixture-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("operator SQLite snapshots", () => {
  it("backs up committed WAL contents and restores a standalone rehearsal copy", () => {
    const source = join(dir, "source.sqlite");
    const snapshot = join(dir, "backup.sqlite");
    const restored = join(dir, "rehearsal.sqlite");
    const open = new DatabaseSync(source);
    try {
      open.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
      migrate(open);
      open.exec(`INSERT INTO leads (id, place_id, business_name, address, maps_url, created_at, updated_at)
        VALUES ('lead', 'place', 'Synthetic fixture', 'Fixture address', '', 'now', 'now');
        INSERT INTO outreach_sequence_stops (lead_id, reason, created_at) VALUES ('lead', 'cancelled', 'now');
        INSERT INTO sales_offers(id,current_revision,created_at) VALUES ('offer',1,'now');
        INSERT INTO sales_offer_revisions(offer_id,revision,name,search_niche,intent,offer_note,created_at)
        VALUES ('offer',1,'Fixture offer','Fixture niche','direct','Fixture note','now');`);
      expect(statSync(source + "-wal").size).toBeGreaterThan(0);
      const before = readFileSync(source);
      const result = run("backup", source, snapshot);
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ ok: true, action: "backup" });
      expect(readFileSync(source)).toEqual(before);
      expect(run("verify", snapshot).status).toBe(0);
      if (process.platform !== "win32") expect(statSync(snapshot).mode & 0o777).toBe(0o600);

      // The live database advances after the fixed snapshot.
      open.exec("UPDATE sales_offers SET current_revision = 2 WHERE id = 'offer';");
      const restore = run("restore", snapshot, restored);
      expect(restore.status, restore.stderr).toBe(0);
      expect(run("verify", restored).status).toBe(0);
      expect(existsSync(restored + "-wal")).toBe(false);
      const db = new DatabaseSync(restored);
      try {
        expect(db.prepare("SELECT business_name FROM leads").get()?.business_name).toBe("Synthetic fixture");
        expect(db.prepare("SELECT reason FROM outreach_sequence_stops").get()?.reason).toBe("cancelled");
        expect(db.prepare("SELECT current_revision FROM sales_offers").get()?.current_revision).toBe(1);
        expect(db.prepare("SELECT COUNT(*) AS n FROM outreach_sends").get()?.n).toBe(0);
      } finally {
        db.close();
      }
      expect(open.prepare("SELECT current_revision FROM sales_offers").get()?.current_revision).toBe(2);
    } finally {
      open.close();
    }
  });

  it("never overwrites an existing target or a stale destination sidecar", () => {
    const src = join(dir, "source.sqlite");
    const dst = join(dir, "target.sqlite");
    const db = new DatabaseSync(src);
    try { migrate(db); } finally { db.close(); }
    for (const existing of [dst, dst + "-wal", dst + "-shm", dst + "-journal"]) {
      writeFileSync(existing, "keep-existing");
      const res = run("restore", src, dst);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("TARGET_OR_SIDECAR_EXISTS");
      expect(readFileSync(existing, "utf8")).toBe("keep-existing");
      rmSync(existing);
      expect(existsSync(dst)).toBe(false);
    }
    expect(run("restore", src, src).status).toBe(1);
    expect(run("verify", src).status).toBe(0);
  });

  it("rejects non-Finder and corrupt files without exposing paths or leaving output", () => {
    const wrong = join(dir, "private-fixture-name.sqlite");
    const out = join(dir, "output.sqlite");
    const db = new DatabaseSync(wrong);
    try { db.exec("CREATE TABLE unrelated (id INTEGER)"); } finally { db.close(); }
    const other = run("backup", wrong, out);
    expect(other.status).toBe(1);
    expect(other.stderr).toContain("UNRECOGNIZED_CLIENT_FINDER_SCHEMA");
    expect(other.stderr).not.toContain(wrong);
    writeFileSync(wrong, "fixture-not-a-database");
    const corrupt = run("backup", wrong, out);
    expect(corrupt.status).toBe(1);
    expect(corrupt.stderr).not.toContain(wrong);
    expect(corrupt.stderr).not.toContain("fixture-not-a-database");
    expect(readdirSync(dir)).toEqual(["private-fixture-name.sqlite"]);
  });

  it.skipIf(process.platform === "win32")("does not use a symlink as the source or replace a dangling target", () => {
    const src = join(dir, "source.sqlite");
    const alias = join(dir, "alias.sqlite");
    const broken = join(dir, "broken.sqlite");
    const db = new DatabaseSync(src);
    try { migrate(db); } finally { db.close(); }
    symlinkSync(src, alias);
    symlinkSync(join(dir, "missing.sqlite"), broken);
    expect(run("verify", alias).stderr).toContain("SOURCE_NOT_REGULAR_FILE");
    expect(run("restore", src, broken).stderr).toContain("TARGET_OR_SIDECAR_EXISTS");
  });
});
