import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), sameOrigin: vi.fn(), search: vi.fn(), lead: vi.fn(), optedOut: vi.fn() }));
vi.mock("@/lib/auth/http", () => ({
  requireAuth: mocks.auth, isSameOriginRequest: mocks.sameOrigin,
  unauthorizedResponse: () => Response.json({ error: "Unauthorized" }, { status: 401 }),
}));
vi.mock("@/lib/google-places", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/google-places")>(),
  searchPlacesWithCoverage: mocks.search,
}));
vi.mock("@/lib/data/leads", () => ({ getLeadByPlaceId: mocks.lead, upsertLeadFromDiscovery: vi.fn() }));
vi.mock("@/lib/data/outreach", () => ({ getOutreachOptOut: mocks.optedOut, recordOutreachOptOut: vi.fn() }));
import { GET, POST } from "@/app/api/product-sales/route";
import { PlacesSearchError } from "@/lib/google-places";

const request = (body: unknown) => new Request("http://localhost/api/product-sales", {
  method: "POST", body: JSON.stringify(body),
});
const sample = { action: "search", mode: "print_shop", count: 3, location: " Pune " };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue(true);
  mocks.sameOrigin.mockReturnValue(true);
});

describe("Product Sales search endpoint", () => {
  it("rejects unauthorized writes and never calls Places", async () => {
    mocks.auth.mockResolvedValueOnce(false);
    expect((await POST(request(sample))).status).toBe(401);
    mocks.sameOrigin.mockReturnValueOnce(false);
    expect((await POST(request(sample))).status).toBe(403);
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("protects pipeline reads and requires same-origin authenticated ledger and stage changes", async () => {
    mocks.auth.mockResolvedValue(false);
    for (const query of ["view=pipeline", "history=fixture"]) {
      expect((await GET(new Request(`http://localhost/api/product-sales?${query}`))).status).toBe(401);
    }
    for (const action of ["record_transaction", "set_stage"]) {
      mocks.auth.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      mocks.sameOrigin.mockReturnValueOnce(false);
      expect((await POST(request({ action }))).status).toBe(401);
      expect((await POST(request({ action }))).status).toBe(403);
    }
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("rejects arrays and invalid modes, locations and counts before provider calls", async () => {
    for (const body of [
      [], null, {...sample, mode: "constructor"}, {...sample, location: " "},
      {...sample, count: "3"}, {...sample, count: 61}, {...sample, count: 2.1},
    ]) {
      expect((await POST(request(body))).status).toBe(400);
    }
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("narrows both sales modes, trims location and filters closed and opted-out leads", async () => {
    mocks.search.mockResolvedValue({ partial: false, leads: [
      { placeId: "current", businessName: "Example Print", address: "Example address", websiteUrl: "https://example.test" },
      { placeId: "closed", businessStatus: "CLOSED_PERMANENTLY" },
      { placeId: "blocked", businessName: "Opted Out Print" },
    ] });
    mocks.lead.mockImplementation((id: string) => id === "blocked" ? { id: "lead-id" } : undefined);
    mocks.optedOut.mockReturnValue({ reason: "Do not contact" });
    const response = await POST(request(sample));
    expect(mocks.search).toHaveBeenNthCalledWith(1, expect.stringContaining("print"), "Pune", 3);
    expect(await response.json()).toEqual({ partial: false, candidates: [
      { placeId: "current", name: "Example Print", address: "Example address" },
    ] });
    expect((await POST(request({...sample, mode: "printer_dealer"}))).status).toBe(200);
    expect(mocks.search.mock.calls[0][0]).not.toBe(mocks.search.mock.calls[1][0]);
  });

  it("distinguishes empty results from a bounded search with filtered candidates", async () => {
    mocks.search.mockResolvedValueOnce({ leads: [], partial: false }).mockResolvedValueOnce({
      leads: [{ placeId: "closed", businessStatus: "CLOSED_TEMPORARILY" }],
      partial: true, warning: "Request limit reached.",
    });
    expect(await (await POST(request(sample))).json()).toEqual({ candidates: [], partial: false });
    expect(await (await POST(request(sample))).json()).toEqual({ candidates: [], partial: true, warning: "Request limit reached." });
  });

  it("surfaces actionable provider failures", async () => {
    mocks.search.mockRejectedValue(new PlacesSearchError("Check server key or enter a business manually."));
    const response = await POST(request(sample));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Check server key or enter a business manually." });
  });
});
