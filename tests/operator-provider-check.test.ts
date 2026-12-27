import { afterEach, describe, expect, it, vi } from "vitest";
import { runProviderCheck } from "../scripts/operator-provider-check.mjs";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
function clearGuards() {
  vi.stubEnv("ACF_PILOT_OFFLINE", "0");
  vi.stubEnv("ACF_PROBE_CONFIRM_FREE_PLACES", "");
  vi.stubEnv("ACF_PROBE_CONFIRM_FREE_GEMINI", "");
  vi.stubEnv("GEMINI_FALLBACK_MODELS", "");
}
describe("bounded provider probe", () => {
  it("default status and missing confirmation never use network", async () => {
    clearGuards();
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await runProviderCheck()).toMatchObject({ mode: "configuration-only" });
    await expect(runProviderCheck("--places")).rejects.toThrow("Blocked");
    await expect(runProviderCheck("--gemini")).rejects.toThrow("Blocked");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("offline mode rejects even confirmed credentials", async () => {
    clearGuards();
    vi.stubEnv("ACF_PILOT_OFFLINE", "1");
    vi.stubEnv("ACF_PROBE_CONFIRM_FREE_PLACES", "YES");
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "1");
    vi.stubEnv("GOOGLE_MAPS_API_KEY", "synthetic");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(runProviderCheck("--places")).rejects.toThrow("Offline mode");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("Places uses exactly one page and the app field mask; no lead record is returned", async () => {
    clearGuards();
    vi.stubEnv("ACF_PROBE_CONFIRM_FREE_PLACES", "YES");
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "1");
    vi.stubEnv("GOOGLE_MAPS_API_KEY", "synthetic");
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      places: [{ id: "fixture", displayName: { text: "Synthetic" } }], nextPageToken: "never-follow",
    })));
    vi.stubGlobal("fetch", fetcher);
    expect(await runProviderCheck("--places")).toEqual({ mode: "places", ok: true, results: 1, limited: true, requestsMax: 1 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].headers["X-Goog-FieldMask"]).toContain("places.rating");
    expect(JSON.parse(fetcher.mock.calls[0][1].body).pageSize).toBe(1);
  });
  it("Gemini rejects configured fallbacks and uses one request with a synthetic bounded prompt", async () => {
    clearGuards();
    vi.stubEnv("ACF_PROBE_CONFIRM_FREE_GEMINI", "YES");
    vi.stubEnv("GEMINI_API_KEY", "synthetic");
    vi.stubEnv("GEMINI_MODEL", "approved-free-model");
    vi.stubEnv("GEMINI_FALLBACK_MODELS", "not-allowed");
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"status":"ok"}' }] } }],
    })));
    vi.stubGlobal("fetch", fetcher);
    await expect(runProviderCheck("--gemini")).rejects.toThrow("Blocked");
    expect(fetcher).not.toHaveBeenCalled();
    vi.stubEnv("GEMINI_FALLBACK_MODELS", "");
    expect(await runProviderCheck("--gemini")).toMatchObject({ mode: "gemini", ok: true, requestsMax: 1, maxOutputTokens: 128 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0][1].body).generationConfig.maxOutputTokens).toBe(128);
  });
});
