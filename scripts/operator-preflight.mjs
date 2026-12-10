import { accessSync, constants, statSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

function writableDirectory(path) {
  try {
    return statSync(path).isDirectory() && (accessSync(path, constants.R_OK | constants.W_OK), true);
  } catch {
    return false;
  }
}

/** Presence and local filesystem checks only; never sends requests or prints secret values.
 * @param {Record<string, string | undefined>} env
 */
export function operatorPreflight(env = process.env, runtimeVersion = process.versions.node) {
  const has = (key) => Boolean(env[key]?.trim());
  const issues = [];
  const nodeVersion = Number(runtimeVersion.split(".")[0]);
  if (!Number.isFinite(nodeVersion) || nodeVersion < 24) issues.push("Use Node 24 or newer.");
  if (!has("ADMIN_USERNAME") || !has("ADMIN_PASSWORD")) issues.push("Configure the operator username and password.");
  if (!has("SESSION_SECRET") || Buffer.byteLength(env.SESSION_SECRET) < 32) issues.push("Configure a random session secret of at least 32 bytes.");
  if (!has("DATABASE_PATH") || !isAbsolute(env.DATABASE_PATH) || !writableDirectory(dirname(env.DATABASE_PATH))) {
    issues.push("Set DATABASE_PATH to an absolute file path inside a writable persistent directory.");
  }
  if (!has("WORKSPACES_ROOT") || !isAbsolute(env.WORKSPACES_ROOT) || !writableDirectory(env.WORKSPACES_ROOT)) {
    issues.push("Set WORKSPACES_ROOT to an absolute, writable persistent directory.");
  }
  const followups = env.FOLLOWUP_RUNNER_ENABLED === "1";
  const followupSecretBytes = Buffer.byteLength(env.FOLLOWUP_RUNNER_SECRET?.trim() ?? "");
  if (followups && (followupSecretBytes < 32 || followupSecretBytes > 500 ||
      !has("GMAIL_CLIENT_ID") || !has("GMAIL_CLIENT_SECRET") || !has("GMAIL_REFRESH_TOKEN"))) {
    issues.push("Disable the draft-only follow-up runner or complete its authorization settings.");
  }
  return {
    ok: issues.length === 0,
    issues,
    placesConfigured: has("GOOGLE_MAPS_API_KEY"),
    geminiConfigured: has("GEMINI_API_KEY"),
    followupRunnerConfigured: followups,
    resendCredentialConfigured: has("RESEND_API_KEY"),
    checks: "local configuration only; does not verify a durable mount or contact providers",
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = operatorPreflight();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
