import { afterEach, describe, expect, it, vi } from "vitest";
import { callGemini } from "@/lib/gemini";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("Gemini fallback", () => {
  function configure() {
    vi.stubEnv("GEMINI_API_KEY", "test-key");
    vi.stubEnv("GEMINI_MODEL", "primary");
    vi.stubEnv("GEMINI_FALLBACK_MODELS", "backup,backup");
  }
  it("uses backup on rate limit", async () => {
    configure();
    const fetcher = vi.fn().mockResolvedValueOnce(new Response("", { status: 429 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] })));
    vi.stubGlobal("fetch", fetcher);
    expect(await callGemini("test", {})).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toContain("/backup:");
  });
  it("does not retry rejected credentials", async () => {
    configure();
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(callGemini("test", {})).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
