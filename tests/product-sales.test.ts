import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { getLeadById, getLeadByPlaceId } from "@/lib/data/leads";
import { getOutreachOptOut } from "@/lib/data/outreach";
import { listSalesDrafts, saveSalesDraft, suppressSalesDraft } from "@/lib/data/product-sales";
import { saveOfferDraft, saveSalesOffer } from "@/lib/data/sales-offers";
import { POST } from "@/app/api/product-sales/route";

vi.mock("@/lib/auth/http", () => ({
  requireAuth: () => true, isSameOriginRequest: () => true, unauthorizedResponse: () => new Response(null, { status: 401 }),
}));

const input = { mode: "print_shop", placeId: "example-place-id", verifiedName: "Example Printing", evidence: "Independently verified by operator", confirmed: true };
const manual = {
  mode: "print_shop", verifiedName: "Example Printing", streetAddress: "12 Main St.", city: "Pune",
  source: "Owner confirmed in person", observedOn: "2026-01-04", relevance: "fit", confirmed: true,
};
beforeEach(() => resetDatabase(getDb()));

describe("draft-only product acquisition", () => {
  it("requires manual verification and rejects unknown modes", () => {
    expect(() => saveSalesDraft({ ...input, confirmed: false })).toThrow();
    expect(() => saveSalesDraft({ ...input, mode: "invalid" })).toThrow();
    expect(() => saveSalesDraft({ ...input, evidence: "" })).toThrow();
    expect(listSalesDrafts()).toHaveLength(0);
  });
  it("stores one draft per canonical lead and mode without authorizing transport", () => {
    const a = saveSalesDraft(input);
    expect(saveSalesDraft(input).id).toBe(a.id);
    const b = saveSalesDraft({ ...input, mode: "printer_dealer" });
    expect(b.leadId).toBe(a.leadId);
    expect(listSalesDrafts()).toHaveLength(2);
    expect(a.body).toContain("walkthrough using a sample PDF");
    expect(a.body).toContain("confirms payment manually");
    expect(a.body).toContain("No installation is needed for the walkthrough");
    expect(a.body).not.toMatch(/https?:\/\/|\.exe\b|download/i);
    expect(b.body).toContain("referral partnership");
    expect(b.body).not.toContain("walkthrough");
    for (const draft of [a, b]) {
      expect(draft.subject).toContain("Print Fast pilot");
      expect(draft.body).toContain("Print Fast");
      expect(draft.body).not.toMatch(/Razorpay|lifetime|production.ready|₹/i);
    }
    expect(getLeadByPlaceId(input.placeId)?.qualification?.qualified).toBe(false);
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM outreach_sends").get()?.n).toBe(0);
  });
  it("shares opt-outs across sales modes and hides prior drafts", () => {
    const a = saveSalesDraft(input);
    saveSalesDraft({ ...input, mode: "printer_dealer" });
    suppressSalesDraft(a.id);
    expect(getOutreachOptOut(a.leadId)).not.toBeNull();
    expect(listSalesDrafts().every(d => d.suppressed && !d.body && !d.subject)).toBe(true);
    expect(() => saveSalesDraft(input)).toThrow("opted out");
  });

  it("saves without a provider key or request and deduplicates normalized repeat entry", async () => {
    const fetcher = vi.fn();
    vi.stubEnv("GOOGLE_MAPS_API_KEY", "");
    vi.stubGlobal("fetch", fetcher);
    try {
      const save = (fields: object) => POST(new Request("http://localhost/api/product-sales", {
        method: "POST", body: JSON.stringify({ action: "save_verified", ...manual, ...fields }),
      }));
      const response = await save({ candidate: { websiteUrl: "not verified" } });
      expect(response.status).toBe(200);
      const { draft, reused } = await response.json();
      expect(reused).toBe(false);
      const repeated = await save({ verifiedName: " EXAMPLE   PRINTING ", streetAddress: "12 main st", city: " pune " });
      expect(repeated.status).toBe(200);
      expect(await repeated.json()).toEqual({ draft, reused: true });
      const linked = await save({ placeId: input.placeId });
      expect(linked.status).toBe(200);
      expect(await linked.json()).toEqual({ draft, reused: true });
      expect(getLeadByPlaceId(input.placeId)).toBeNull();
      expect(draft.evidence).toContain("Source: Owner confirmed in person · Observed: 2026-01-04");
      expect(getLeadById(draft.leadId)).toMatchObject({ placeId: expect.stringMatching(/^sales-manual:v1:/), address: "12 Main St., Pune", website: null });
      expect(fetcher).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });

  it("rejects unknown, not-a-fit, and incomplete or invalid evidence", () => {
    for (const fields of [
      { relevance: "unknown" }, { relevance: "no_fit" }, { relevance: undefined },
      { confirmed: false }, { source: "" }, { city: "" }, { streetAddress: "Pune" },
      { observedOn: "2026-02-30" },
    ]) {
      expect(() => saveSalesDraft({ ...manual, ...fields }, true)).toThrow();
    }
    expect(listSalesDrafts()).toEqual([]);
  });

  it("shares a known place identity across intake sources and offers, respecting suppression", () => {
    const legacy = saveSalesDraft(input);
    const offer = saveSalesOffer({ name: "Referral", niche: "Printers", intent: "partner", note: "Example offer." });
    const selection = { offerId: offer.id, offerRevision: offer.revision };
    const linked = saveOfferDraft({ ...manual, ...selection, placeId: input.placeId }, true);
    expect(listSalesDrafts().find(d => d.id === linked.id)).toMatchObject({ leadId: legacy.leadId, mode: "printer_dealer" });
    expect(getLeadByPlaceId(input.placeId)?.address).toBe("");
    suppressSalesDraft(linked.id);
    expect(listSalesDrafts().every(d => d.suppressed && !d.body && !d.subject)).toBe(true);
    expect(() => saveSalesDraft({ ...manual, placeId: input.placeId }, true)).toThrow("opted out");
  });

  it("does not bypass a manual opt-out by switching offers or supplying a known ID", () => {
    const original = saveSalesDraft(manual, true);
    const offer = saveSalesOffer({ name: "New offer", niche: "Printers", intent: "direct", note: "Example offer." });
    const selection = { offerId: offer.id, offerRevision: offer.revision };
    suppressSalesDraft(original.id);
    expect(() => saveOfferDraft({ ...manual, ...selection }, true)).toThrow("opted out");
    expect(() => saveOfferDraft({ ...manual, ...selection, placeId: input.placeId }, true)).toThrow("opted out");
    expect(getLeadByPlaceId(input.placeId)).toBeNull();
  });
});
