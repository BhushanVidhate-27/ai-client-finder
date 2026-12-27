// Preloaded only by the disposable production smoke. Never configure this in an app server.
import { appendFileSync } from "node:fs";

if (process.env.GOOGLE_MAPS_API_KEY !== "synthetic-pilot-smoke-key" ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.PILOT_SMOKE_ORIGIN ?? "") ||
    !process.env.PILOT_SMOKE_FETCH_LOG) {
  throw new Error("Missing isolated pilot fixture configuration");
}
const originalFetch = globalThis.fetch;
function place(id, name, status) {
  return { id, displayName: { text: name }, formattedAddress: "Synthetic Fixture City",
    googleMapsUri: "https://fixture.invalid/map", businessStatus: status };
}

globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  const method = options?.method ?? input?.method ?? "GET";
  if (url.origin === process.env.PILOT_SMOKE_ORIGIN) return originalFetch(input, options);
  if (process.env.PILOT_SMOKE_VERCEL_MOCK === "1" &&
      url.origin === "https://api.vercel.com" &&
      method === "GET" &&
      /^\/v13\/deployments\/[^/]+$/.test(url.pathname)) {
    appendFileSync(process.env.PILOT_SMOKE_FETCH_LOG, "mock vercel status\n");
    return Response.json({ id: decodeURIComponent(url.pathname.split("/").pop()), readyState: "READY", url: "fixture.example.test" });
  }
  if (url.href === "https://places.googleapis.com/v1/places:searchText" && method === "POST") {
    const request = JSON.parse(options.body);
    if (typeof request.textQuery !== "string" || !request.textQuery.endsWith(" in Synthetic Fixture City") ||
        request.pageToken || request.pageSize !== 3) {
      appendFileSync(process.env.PILOT_SMOKE_FETCH_LOG, "blocked\n");
      throw new Error("Unexpected synthetic Places request");
    }
    if (request.textQuery === "fixture rebuild studios in Synthetic Fixture City") {
      appendFileSync(process.env.PILOT_SMOKE_FETCH_LOG, "mock rebuild places\n");
      return Response.json({ places: [
        place("pilot-fixture-rebuild", "Synthetic Rebuild Studio", "OPERATIONAL"),
      ] });
    }
    appendFileSync(process.env.PILOT_SMOKE_FETCH_LOG, "mock places\n");
    return Response.json({ places: [
      place("pilot-fixture-primary", "Synthetic Print Supplier", "OPERATIONAL"),
      place("pilot-fixture-primary", "Synthetic Alias", "OPERATIONAL"),
      place("pilot-fixture-closed", "Synthetic Closed Supplier", "CLOSED_PERMANENTLY"),
    ] });
  }
  appendFileSync(process.env.PILOT_SMOKE_FETCH_LOG, "blocked\n");
  throw new Error("Outbound network fetch blocked during the synthetic pilot");
};
