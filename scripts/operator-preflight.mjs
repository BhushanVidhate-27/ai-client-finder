import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const checkoutDirectory = fileURLToPath(new URL("../", import.meta.url));
const sqliteSuffixes = ["", "-wal", "-shm", "-journal"];

function localAbsolutePath(value) {
  return typeof value === "string" && isAbsolute(value) &&
    !value.split(process.platform === "win32" ? /[\\/]/ : "/")
      .some(segment => segment === "." || segment === "..");
}

function writableDirectory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error("Directory required");
  accessSync(path, constants.R_OK | constants.W_OK | constants.X_OK);
  return realpathSync(path);
}

function writableFileIfPresent(path) {
  let info;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (!info.isFile() || info.nlink !== 1) throw new Error("A separate regular file is required");
  accessSync(path, constants.R_OK | constants.W_OK);
}

function inspectDatabase(path) {
  if (!localAbsolutePath(path) || path.endsWith(sep) ||
      (process.platform === "win32" && path.endsWith("/"))) return null;
  try {
    const parent = writableDirectory(dirname(path));
    const canonical = join(parent, basename(path));
    for (const suffix of sqliteSuffixes) writableFileIfPresent(canonical + suffix);
    return canonical;
  } catch {
    return null;
  }
}

function inspectWorkspaces(path) {
  if (!localAbsolutePath(path)) return null;
  try {
    return writableDirectory(resolve(path));
  } catch {
    return null;
  }
}

function contains(parent, candidate) {
  const rel = relative(parent, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}

const productionEnvironmentFiles = [".env", ".env.local", ".env.production", ".env.production.local"];
const outboundGroups = [
  [["GOOGLE_MAPS_API_KEY", "GEMINI_API_KEY"], "Unset live Places and Gemini keys."],
  [["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "FOLLOWUP_RUNNER_SECRET"], "Unset mailbox and follow-up credentials."],
  [["RESEND_API_KEY", "RESEND_FROM_EMAIL", "EMAIL_TRANSPORT_PROVIDER"], "Unset email transport settings."],
  [["VERCEL_TOKEN", "NETLIFY_TOKEN", "NETLIFY_SITE_ID", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"], "Unset candidate-site hosting settings."],
];

export function productionEnvironmentFilesAbsent(directory) {
  return productionEnvironmentFiles.every(name => {
    try {
      lstatSync(join(directory, name));
      return false;
    } catch (error) {
      return error?.code === "ENOENT";
    }
  });
}

/** Presence and local filesystem checks only; never sends requests or prints secret values.
 * @param {Record<string, string | undefined>} env
 */
export function operatorPreflight(env = process.env, runtimeVersion = process.versions.node, offline = false) {
  const has = (key) => Boolean(env[key]?.trim());
  const issues = [];
  const nodeVersion = Number(runtimeVersion.split(".")[0]);
  if (!Number.isFinite(nodeVersion) || nodeVersion < 24) issues.push("Use Node 24 or newer.");
  if (!has("ADMIN_USERNAME") || !has("ADMIN_PASSWORD")) issues.push("Configure the operator username and password.");
  if (!has("SESSION_SECRET") || Buffer.byteLength(env.SESSION_SECRET) < 32) issues.push("Configure a random session secret of at least 32 bytes.");
  const database = inspectDatabase(env.DATABASE_PATH);
  const workspaces = inspectWorkspaces(env.WORKSPACES_ROOT);
  if (!database) {
    issues.push("Set DATABASE_PATH to an absolute writable SQLite file. Existing database and sidecars must be regular files, not links.");
  }
  if (!workspaces) {
    issues.push("Set WORKSPACES_ROOT to an absolute writable directory, not a symlink.");
  }
  const checkout = realpathSync(checkoutDirectory);
  if (workspaces && (contains(checkout, workspaces) || contains(workspaces, checkout))) {
    issues.push("Keep the dedicated generated-workspace directory outside the application checkout.");
  }
  if (database && contains(checkout, database)) {
    issues.push("Keep the SQLite database outside the application checkout.");
  }
  if (database && workspaces && sqliteSuffixes.some(suffix => contains(workspaces, database + suffix))) {
    issues.push("Keep the SQLite database and sidecars outside the generated-workspace directory.");
  }
  const followups = env.FOLLOWUP_RUNNER_ENABLED === "1";
  const followupSecretBytes = Buffer.byteLength(env.FOLLOWUP_RUNNER_SECRET?.trim() ?? "");
  if (followups && (followupSecretBytes < 32 || followupSecretBytes > 500 ||
      !has("GMAIL_CLIENT_ID") || !has("GMAIL_CLIENT_SECRET") || !has("GMAIL_REFRESH_TOKEN"))) {
    issues.push("Disable the draft-only follow-up runner or complete its authorization settings.");
  }
  if (offline) {
    if (!productionEnvironmentFilesAbsent(checkout)) {
      issues.push("Use a clean production checkout without runtime .env files.");
    }
    for (const [keys, message] of outboundGroups) {
      if (keys.some(has)) issues.push(message);
    }
    if (followups || ["1", "true"].includes(env.EMAIL_TRANSPORT_CONFIGURED?.trim().toLowerCase())) {
      issues.push("Disable the follow-up runner and email transport gate.");
    }
  }
  return {
    ok: issues.length === 0,
    issues,
    placesConfigured: has("GOOGLE_MAPS_API_KEY"),
    geminiConfigured: has("GEMINI_API_KEY"),
    followupRunnerConfigured: followups,
    resendCredentialConfigured: has("RESEND_API_KEY"),
    checks: "local configuration only; does not verify mount durability, permissions for another user, or provider connectivity",
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--offline")) {
    console.error("Usage: node scripts/operator-preflight.mjs [--offline]");
    process.exit(2);
  }
  const result = operatorPreflight(process.env, process.versions.node, args[0] === "--offline");
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
