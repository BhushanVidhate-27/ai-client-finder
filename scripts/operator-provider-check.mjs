// Isolated, read-only, operator-started probe against a single provider.
// No network in the default mode; no delivery, deployment, DB writes or lead persistence.
import { fileURLToPath } from "node:url";

const confirmed = (value) => value === "YES";
const configured = (key) => Boolean(process.env[key]?.trim());
const checks = () => ({
  placesConfigured: configured("GOOGLE_MAPS_API_KEY"),
  geminiConfigured: configured("GEMINI_API_KEY"),
  gmailConfigured: ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN"].every(configured),
  resendConfigured: ["RESEND_API_KEY", "RESEND_FROM_EMAIL"].every(configured),
  hostingConfigured: configured("VERCEL_TOKEN") || configured("NETLIFY_TOKEN") ||
    ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"].every(configured),
});

export async function runProviderCheck(mode = "--status") {
  if (mode === "--status") return { mode: "configuration-only", ...checks() };
  if (mode !== "--places" && mode !== "--gemini") throw new Error("Choose --status, --places or --gemini.");
  if (process.env.ACF_PILOT_OFFLINE === "1") throw new Error("Offline mode: no live request permitted.");
  if (mode === "--places") {
    if (!confirmed(process.env.ACF_PROBE_CONFIRM_FREE_PLACES) ||
        !configured("GOOGLE_MAPS_API_KEY") || process.env.GOOGLE_PLACES_MAX_PAGES !== "1") {
      throw new Error("Blocked: verify remaining free Text Search Enterprise quota, configure a key, and set GOOGLE_PLACES_MAX_PAGES=1 and ACF_PROBE_CONFIRM_FREE_PLACES=YES.");
    }
    const { searchPlacesWithCoverage } = await import("../src/lib/google-places.ts");
    const result = await searchPlacesWithCoverage("printing services", "Nashik, Maharashtra, India", 1);
    if (result.providerError) throw new Error("Places returned a provider error.");
    return { mode: "places", ok: true, results: result.leads.length, limited: result.partial, requestsMax: 1 };
  }
  if (!confirmed(process.env.ACF_PROBE_CONFIRM_FREE_GEMINI) ||
      !configured("GEMINI_API_KEY") || !configured("GEMINI_MODEL") || configured("GEMINI_FALLBACK_MODELS")) {
    throw new Error("Blocked: verify the selected model's remaining free allowance, configure a key and explicit model, unset fallbacks, and set ACF_PROBE_CONFIRM_FREE_GEMINI=YES.");
  }
  const { callGemini } = await import("../src/lib/gemini.ts");
  const result = await callGemini(
    "A synthetic connectivity check. Return a JSON object with status equal to the literal string ok. Do not include real data.",
    { type: "object", properties: { status: { type: "string" } }, required: ["status"] },
    { temperature: 0, maxOutputTokens: 128 },
  );
  if (result?.status !== "ok") throw new Error("Gemini returned an unexpected response.");
  return { mode: "gemini", ok: true, requestsMax: 1, maxOutputTokens: 128 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    if (process.argv.length > 3) throw new Error("Choose one provider per invocation.");
    console.log(JSON.stringify(await runProviderCheck(process.argv[2]), null, 2));
  } catch {
    // Do not expose arbitrary upstream text or keys in terminal output.
    console.error("BLOCKED: provider check failed or its explicit free-quota prerequisites were not satisfied. No retry performed. See docs/operator-staging.md.");
    process.exitCode = 1;
  }
}
