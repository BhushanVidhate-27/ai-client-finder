#!/usr/bin/env node
// Restore to a NEW path; never replace a running database or its sidecars.
import {
  chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync,
  rmSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

const requiredTables = ["migrations", "campaigns", "leads", "outreach_sends", "product_sales_drafts"];

class SnapshotError extends Error {}

function syncFile(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function pathExists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function requireUnusedTarget(path) {
  if (["", "-wal", "-shm", "-journal"].some(suffix => pathExists(path + suffix))) {
    throw new SnapshotError("TARGET_OR_SIDECAR_EXISTS");
  }
}

function readSource(path) {
  if (!pathExists(path) || !lstatSync(path).isFile()) {
    throw new SnapshotError("SOURCE_NOT_REGULAR_FILE");
  }
  return new DatabaseSync(path, { readOnly: true, allowExtension: false, timeout: 5_000 });
}

function verifySchema(db) {
  const table = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  if (!requiredTables.every(name => table.get(name))) {
    throw new SnapshotError("UNRECOGNIZED_CLIENT_FINDER_SCHEMA");
  }
}

function verifyContent(db) {
  verifySchema(db);
  if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok"
      || db.prepare("PRAGMA foreign_key_check").get()) {
    throw new SnapshotError("DATABASE_INTEGRITY_CHECK_FAILED");
  }
}

async function copyToFreshPath(source, destination) {
  requireUnusedTarget(destination);
  const input = readSource(source);
  let temp;
  try {
    verifySchema(input);
    temp = mkdtempSync(join(dirname(destination), ".aicf-snapshot-"));
    const staged = join(temp, "staged.sqlite");
    writeFileSync(staged, "", { flag: "wx", mode: 0o600 });
    // SQLite's native backup captures committed pages, including those still in WAL.
    await backup(input, staged);
    const check = new DatabaseSync(staged, { allowExtension: false });
    try {
      if (check.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode !== "delete") {
        throw new SnapshotError("SNAPSHOT_NOT_STANDALONE");
      }
      verifyContent(check);
    } finally {
      check.close();
    }
    chmodSync(staged, 0o600);
    syncFile(staged);
    requireUnusedTarget(destination);
    // A hard link atomically publishes the verified file and refuses replacement.
    linkSync(staged, destination);
    if (process.platform !== "win32") syncFile(dirname(destination));
  } finally {
    try {
      input.close();
    } finally {
      if (temp) rmSync(temp, { force: true, recursive: true });
    }
  }
}

async function main(args) {
  const [action, source, destination] = args;
  if ((action !== "verify" && action !== "backup" && action !== "restore")
      || args.length !== (action === "verify" ? 2 : 3)
      || !isAbsolute(source) || (action !== "verify" && !isAbsolute(destination))) {
    process.stderr.write("Usage: sqlite-snapshot.mjs backup|restore ABSOLUTE_SOURCE ABSOLUTE_NEW_TARGET; verify ABSOLUTE_SOURCE\n");
    return 2;
  }
  try {
    if (action === "verify") {
      const db = readSource(source);
      try {
        verifyContent(db);
      } finally {
        db.close();
      }
    } else {
      await copyToFreshPath(source, destination);
    }
    process.stdout.write(JSON.stringify({ ok: true, action }) + "\n");
    return 0;
  } catch (error) {
    const code = error instanceof SnapshotError ? error.message
      : error?.code === "EEXIST" ? "TARGET_OR_SIDECAR_EXISTS" : "SNAPSHOT_IO_OR_SQLITE_ERROR";
    process.stderr.write(JSON.stringify({ ok: false, code }) + "\n");
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
