import { afterEach, expect, it, vi } from "vitest";
import { qualifyLeads } from "@/lib/lead-qualification";
import { classifyLead } from "@/lib/website-opportunity";
import type { Lead } from "@/lib/google-places";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("fails closed when the model returns conflicting decisions for one place", async () => {
  vi.stubEnv("GEMINI_API_KEY", "test");
  const lead: Lead = {
    placeId: "duplicate", businessName: "Test", address: "Test", googleMapsUrl: "",
    websiteUrl: undefined, internationalPhoneNumber: undefined, nationalPhoneNumber: undefined,
    rating: 4.5, reviewCount: 20, businessStatus: "OPERATIONAL", primaryType: "plumber", types: ["plumber"],
  };
  const decision = { placeId: lead.placeId, opportunityScore: 90, qualified: true, reason: "Relevant", websiteAssessment: "No website" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ qualifications: [decision, {...decision, qualified: false}] }) }] } }],
  }))));
  const result = await qualifyLeads("plumber", "Test", [lead], { websiteAssessments: new Map([[lead.placeId, classifyLead(lead, null)]]) });
  expect(result[0].qualification.qualified).toBe(false);
  expect(result[0].qualification.qualificationStatus).toBe("unavailable");
});

it("does not call the provider for an empty batch", async () => {
  vi.stubEnv("GEMINI_API_KEY", "test");
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect(await qualifyLeads("plumber", "Test", [])).toEqual([]);
  expect(fetcher).not.toHaveBeenCalled();
});
