#!/usr/bin/env node
// Only run with web/worker writes stopped and operator-controlled private paths.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readSync, readdirSync, realpathSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const snapshotScript = fileURLToPath(new URL("./sqlite-snapshot.mjs", import.meta.url));
const dbName = "app.sqlite";
const workspaceName = "workspaces";
const manifestName = "manifest.json";
const projectId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;
const maxEntries = 50_000;
const maxManifest = 16 * 1024 * 1024;
const buffer = Buffer.alloc(256 * 1024);

class RecoveryError extends Error {}
const fail = code => { throw new RecoveryError(code); };

function requireDirectory(path) {
  if (!lstatSync(path).isDirectory()) fail("NOT_A_REGULAR_DIRECTORY");
}

function unusedPath(path) {
  // Canonicalize the existing parent to catch overlap through a parent alias.
  return join(realpathSync(dirname(path)), basename(path));
}

function contains(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

function syncDirectory(path) {
  if (process.platform === "win32") return;
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function sqlite(action, ...paths) {
  // Never forward child stderr or paths to production logs.
  const child = spawnSync(process.execPath, [snapshotScript, action, ...paths], {
    stdio: "ignore", timeout: 120_000,
  });
  if (child.status !== 0) fail("SQLITE_CHECK_FAILED");
}

function streamFile(source, target) {
  const before = lstatSync(source);
  if (!before.isFile() || before.nlink !== 1) fail("NON_REGULAR_OR_LINKED_FILE");
  const input = openSync(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let output;
  try {
    const opened = fstatSync(input);
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.nlink !== 1 ||
        !opened.isFile()) fail("SOURCE_CHANGED_DURING_COPY");
    if (target) output = openSync(target, "wx", 0o600);
    const hash = createHash("sha256");
    let bytes = 0;
    for (;;) {
      const n = readSync(input, buffer, 0, buffer.length, null);
      if (!n) break;
      bytes += n;
      const chunk = buffer.subarray(0, n);
      hash.update(chunk);
      if (output !== undefined) writeFileSync(output, chunk);
    }
    const after = fstatSync(input);
    if (bytes !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs) fail("SOURCE_CHANGED_DURING_COPY");
    if (output !== undefined) fsyncSync(output);
    return { bytes, sha256: hash.digest("hex") };
  } finally {
    closeSync(input);
    if (output !== undefined) closeSync(output);
  }
}

function workspaceEntries(source, target) {
  const entries = [];
  requireDirectory(source);
  if (target) mkdirSync(target, { mode: 0o700 });
  function visit(from, to, prefix = "", depth = 0) {
    if (depth > 32) fail("WORKSPACE_TREE_TOO_DEEP");
    for (const name of readdirSync(from).sort()) {
      if (entries.length >= maxEntries) fail("TOO_MANY_WORKSPACE_ENTRIES");
      if (name.includes("\\") || [...name].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) fail("UNSUPPORTED_WORKSPACE_PATH");
      const input = join(from, name);
      const output = to ? join(to, name) : undefined;
      const path = prefix + name;
      const entry = lstatSync(input);
      if (depth === 0 && (!projectId.test(name) || !entry.isDirectory())) {
        fail("NOT_A_WORKSPACES_ROOT");
      }
      if (entry.isDirectory()) {
        if (output) mkdirSync(output, { mode: 0o700 });
        entries.push({ path, directory: true });
        visit(input, output, path + "/", depth + 1);
      } else {
        entries.push({ path, ...streamFile(input, output) });
      }
    }
    if (to) syncDirectory(to);
  }
  visit(source, target);
  return entries;
}

function serialize(manifest) {
  const result = JSON.stringify(manifest) + "\n";
  if (Buffer.byteLength(result) > maxManifest) fail("MANIFEST_TOO_LARGE");
  return result;
}

function checkPreviewReferences(database, entries) {
  const db = new DatabaseSync(database, { readOnly: true, allowExtension: false });
  try {
    const files = new Set(entries.filter(entry => !entry.directory).map(entry => entry.path));
    for (const row of db.prepare(
      "SELECT DISTINCT workspace_id FROM website_versions WHERE workspace_id IS NOT NULL AND build_status = 'success' AND qa_status = 'pass'",
    ).iterate()) {
      if (!projectId.test(row.workspace_id) || !files.has(row.workspace_id + "/index.html")) {
        fail("VERIFIED_PREVIEW_MISSING_FROM_WORKSPACE");
      }
    }
  } finally { db.close(); }
}

function inspectBundle(path) {
  requireDirectory(path);
  const children = readdirSync(path).sort();
  if (children.length !== 3 || [dbName, manifestName, workspaceName].some((name, i) => name !== children[i])) {
    fail("INCOMPLETE_OR_UNEXPECTED_BUNDLE");
  }
  const manifestPath = join(path, manifestName);
  const info = lstatSync(manifestPath);
  if (!info.isFile() || info.nlink !== 1 || info.size > maxManifest) fail("INVALID_MANIFEST");
  const manifest = readFileSync(manifestPath, "utf8");
  const dbPath = join(path, dbName);
  const recordedDatabase = streamFile(dbPath);
  const workspaces = workspaceEntries(join(path, workspaceName));
  // Reconstruct the manifest; never interpret its paths as instructions.
  if (manifest !== serialize({ format: 1, database: recordedDatabase, workspaces })) {
    fail("BUNDLE_INTEGRITY_MISMATCH");
  }
  sqlite("verify", dbPath);
  checkPreviewReferences(dbPath, workspaces);
  return manifest;
}

function finish(destination, database, workspaces) {
  checkPreviewReferences(join(destination, dbName), workspaces);
  writeFileSync(join(destination, manifestName), serialize({ format: 1, database, workspaces }),
    { flag: "wx", mode: 0o600, flush: true });
  syncDirectory(destination);
  syncDirectory(dirname(destination));
}

function main(args) {
  const [action, first, second, third] = args;
  const candidates = action === "backup" ? [first, second, third]
    : action === "restore" ? [first, second] : action === "verify" ? [first] : [];
  if (!candidates.length || candidates.length + 1 !== args.length ||
      candidates.some(path => typeof path !== "string" || !isAbsolute(path))) {
    process.stderr.write("Usage: recovery-bundle.mjs backup ABS_DB ABS_WORKSPACES ABS_NEW_BUNDLE; verify ABS_BUNDLE; restore ABS_BUNDLE ABS_NEW_ROOT\n");
    return 2;
  }
  try {
    if (action === "backup") {
      requireDirectory(second);
      const source = realpathSync(second);
      const destination = unusedPath(third);
      if (!lstatSync(first).isFile() || lstatSync(first).nlink !== 1) fail("INVALID_DATABASE_SOURCE");
      if (contains(source, realpathSync(first)) || contains(source, destination) ||
          contains(destination, source)) fail("OVERLAPPING_PATHS");
      mkdirSync(destination, { mode: 0o700 });
      const dbPath = join(destination, dbName);
      sqlite("backup", first, dbPath);
      const workspaces = workspaceEntries(source, join(destination, workspaceName));
      if (JSON.stringify(workspaces) !== JSON.stringify(workspaceEntries(source))) {
        fail("SOURCE_CHANGED_DURING_COPY");
      }
      finish(destination, streamFile(dbPath), workspaces);
      inspectBundle(destination);
    } else if (action === "restore") {
      const previous = inspectBundle(first);
      const source = realpathSync(first);
      const destination = unusedPath(second);
      if (contains(source, destination) || contains(destination, source)) fail("OVERLAPPING_PATHS");
      mkdirSync(destination, { mode: 0o700 });
      const database = streamFile(join(source, dbName), join(destination, dbName));
      const workspaces = workspaceEntries(join(source, workspaceName), join(destination, workspaceName));
      if (previous !== serialize({ format: 1, database, workspaces })) fail("SOURCE_CHANGED_DURING_COPY");
      finish(destination, database, workspaces);
      inspectBundle(destination);
    } else {
      inspectBundle(first);
    }
    process.stdout.write(JSON.stringify({ ok: true, action }) + "\n");
    return 0;
  } catch (error) {
    const code = error instanceof RecoveryError ? error.message
      : error?.code === "EEXIST" ? "TARGET_EXISTS" : "RECOVERY_IO_OR_SCHEMA_ERROR";
    process.stderr.write(JSON.stringify({ ok: false, code }) + "\n");
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
