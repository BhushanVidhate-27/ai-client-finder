import { afterEach, expect, it, vi } from "vitest";
import { qualifyLeads } from "@/lib/lead-qualification";
import { classifyLead } from "@/lib/website-opportunity";
import type { Lead } from "@/lib/google-places";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("rejects closed businesses and low scores despite model approval", async () => {
  vi.stubEnv("GEMINI_API_KEY", "test");
  const leads: Lead[] = ["closed", "low", "valid"].map(placeId => ({
    placeId, businessName: placeId, address: "Test", googleMapsUrl: "",
    websiteUrl: undefined, internationalPhoneNumber: undefined,
    nationalPhoneNumber: undefined, rating: 4.5, reviewCount: 20,
    businessStatus: placeId === "closed" ? "CLOSED_PERMANENTLY" : "OPERATIONAL",
    primaryType: "plumber", types: ["plumber"],
  }));
  const qualifications = leads.map(lead => ({
    placeId: lead.placeId, qualified: true,
    opportunityScore: lead.placeId === "low" ? 30 : 90,
    reason: "Relevant", websiteAssessment: "No website listed",
  }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ text: JSON.stringify({ qualifications }) }] } }],
  }))));
  const websiteAssessments = new Map(leads.map(lead => [lead.placeId, classifyLead(lead, null)]));
  const result = await qualifyLeads("plumber", "Test", leads, { websiteAssessments });
  expect(result.map(lead => lead.qualification.qualified)).toEqual([false, false, true]);
});
