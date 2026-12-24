import { fileURLToPath } from "node:url";

const limit = 4096;

/** An anonymous GET check on an explicitly selected HTTPS staging hostname. */
export function stagingOrigin(raw) {
  if (typeof raw !== "string" || !raw.startsWith("https://") || /[\\\s]/.test(raw)) {
    throw new Error("Use an explicit HTTPS staging hostname.");
  }
  const url = new URL(raw);
  if (/^https:\/\/[^/?#]*:/.test(raw)) {
    throw new Error("Use an explicit HTTPS staging hostname without a port.");
  }
  const labels = url.hostname.split(".");
  const validHost = labels.length >= 2 && labels.every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  const staging = labels.some(label => /^(?:staging|preview)(?:-|$)|-(?:staging|preview)$/.test(label));
  if (url.protocol !== "https:" || !validHost || !staging || url.username || url.password ||
      url.port || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use an explicit HTTPS staging or preview hostname, without credentials or a path.");
  }
  return url.origin;
}

function privateResponse(response) {
  const directives = new Set((response.headers.get("cache-control") ?? "").toLowerCase()
    .split(",").map(item => item.trim().split("=")[0]));
  return directives.has("private") && directives.has("no-store") && !directives.has("public") &&
    !response.headers.has("set-cookie") && Number(response.headers.get("age") ?? "0") === 0;
}

async function denial(response) {
  if (response.status !== 401 || !privateResponse(response) ||
      !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    return false;
  }
  if (!response.body) return false;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > limit) return false;
      chunks.push(item.value);
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed !== null && typeof parsed === "object" &&
      !Array.isArray(parsed) && Object.keys(parsed).length === 1 && parsed.error === "Unauthorized";
  } catch {
    return false;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export async function verifyStaging(raw, request = fetch) {
  const origin = stagingOrigin(raw);
  const get = path => request(origin + path, {
    method: "GET", credentials: "omit", redirect: "manual",
    headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(8000),
  });
  const history = await get("/history");
  let redirectOK = false;
  try {
    const location = new URL(history.headers.get("location") ?? "", origin);
    redirectOK = history.status === 307 && privateResponse(history) &&
      location.origin === origin && location.pathname === "/login" &&
      location.search === "?next=%2Fhistory" && !location.hash;
  } finally {
    await history.body?.cancel();
  }
  return [
    ["History redirects to same-origin sign-in without caching", redirectOK],
    ["Print Fast drafts deny anonymous access without caching", await denial(await get("/api/product-sales"))],
    ["Campaign history denies anonymous access without caching", await denial(await get("/api/admin/history/campaigns"))],
  ];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const results = await verifyStaging(process.env.ACF_STAGING_ORIGIN);
    for (const [label, ok] of results) console.log(`${ok ? "OK" : "BLOCKED"}: ${label}`);
    if (results.some(([, ok]) => !ok)) process.exitCode = 1;
  } catch {
    console.error("BLOCKED: staging hostname or read-only response was invalid.");
    process.exitCode = 1;
  }
}
