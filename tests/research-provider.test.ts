import { afterEach, describe, expect, it, vi } from "vitest";
import { researchLead } from "@/lib/lead-research";
import type { QualifiedLead } from "@/lib/lead-qualification";

const lead: QualifiedLead = {
  placeId: "synthetic-lead",
  businessName: "Synthetic Business",
  address: "Synthetic Fixture City",
  googleMapsUrl: "https://fixture.invalid/maps",
  websiteUrl: "https://fixture.invalid/site",
  internationalPhoneNumber: undefined, nationalPhoneNumber: undefined,
  rating: undefined, reviewCount: undefined, businessStatus: "OPERATIONAL",
  primaryType: undefined, types: [],
  qualification: {
    opportunityScore: 90, qualified: true, reason: "Fixture",
    websiteAssessment: "Fixture", qualificationStatus: "complete",
  },
};
const result = {
  businessSummary: "Synthetic", services: [], targetAudience: "Unknown",
  location: "Fixture", brandObservations: [], existingWebsiteAssessment: "Unknown",
  suggestedPages: [], suggestedSections: [], primaryCTA: "Contact",
  copyDirection: "Concise", visualDirection: "Simple", verifiedFacts: [],
  unknowns: [], sources: ["https://fixture.invalid/maps", "https://invented.invalid",
    "https://fixture.invalid/maps", "https://fixture.invalid/site"],
};

function success() {
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(result) }] } }] }));
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("research provider configuration", () => {
  function configure() {
    vi.stubEnv("GEMINI_API_KEY", "synthetic-key");
    vi.stubEnv("GEMINI_MODEL", "approved-primary");
    vi.stubEnv("GEMINI_FALLBACK_MODELS", "");
  }
  it("honors the configured model, performs one request and drops invented sources", async () => {
    configure();
    const fetcher = vi.fn().mockResolvedValue(success());
    vi.stubGlobal("fetch", fetcher);
    const response = await researchLead(lead, null);
    expect(response.status).toBe("complete");
    expect(response.websiteResearch?.sources).toEqual([lead.googleMapsUrl, lead.websiteUrl]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toContain("/approved-primary:generateContent");
    expect(JSON.parse(fetcher.mock.calls[0][1].body).generationConfig.temperature).toBe(0.4);
  });
  it("uses only explicitly configured fallback models after rate limit", async () => {
    configure();
    vi.stubEnv("GEMINI_FALLBACK_MODELS", "approved-backup");
    const fetcher = vi.fn().mockResolvedValueOnce(new Response("", { status: 429 })).mockResolvedValueOnce(success());
    vi.stubGlobal("fetch", fetcher);
    expect((await researchLead(lead, null)).status).toBe("complete");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toContain("/approved-backup:generateContent");
  });
  it("fails without falling back when credentials are rejected", async () => {
    configure();
    vi.stubEnv("GEMINI_FALLBACK_MODELS", "approved-backup");
    const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 401 }));
    vi.stubGlobal("fetch", fetcher);
    expect(await researchLead(lead, null)).toMatchObject({ status: "failed", websiteResearch: null });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not begin a fallback after the original research deadline", async () => {
    configure();
    vi.stubEnv("GEMINI_FALLBACK_MODELS", "approved-backup");
    const clock = vi.spyOn(Date, "now").mockReturnValueOnce(1_000).mockReturnValueOnce(1_001).mockReturnValue(31_001);
    try {
      const fetcher = vi.fn().mockResolvedValue(new Response("", { status: 429 }));
      vi.stubGlobal("fetch", fetcher);
      expect((await researchLead(lead, null)).status).toBe("failed");
      expect(fetcher).toHaveBeenCalledTimes(1);
    } finally { clock.mockRestore(); }
  });
  it("makes no request without any key", async () => {
    configure();
    vi.stubEnv("GEMINI_API_KEY", "");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await researchLead(lead, null)).toMatchObject({ status: "failed", websiteResearch: null });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
