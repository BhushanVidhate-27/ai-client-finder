import { beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";
import { listSalesDrafts, readOfferDraft, suppressSalesDraft } from "@/lib/data/product-sales";
import { listSalesOffers, readCurrentOffer, saveOfferDraft, saveSalesOffer } from "@/lib/data/sales-offers";

const base = { name: "Example service", niche: "document printing shops", intent: "direct", note: "An example offer for operator review." };
const lead = { placeId: "synthetic-offer-shop", verifiedName: "Example Shop", evidence: "Synthetic source verified by the operator", confirmed: true };

beforeEach(() => resetDatabase(getDb()));

function asSelection(offer: {id: string; revision: number}) {
  return { offerId: offer.id, offerRevision: offer.revision };
}

describe("versioned product offers and drafts", () => {
  it("preserves old draft wording after a reusable offer is edited", () => {
    const original = saveSalesOffer(base);
    const first = saveOfferDraft({...lead, ...asSelection(original)});
    expect(first.reused).toBe(false);
    const edited = saveSalesOffer({...base, ...asSelection(original), note: "New owner wording"});
    expect(edited.id).toBe(original.id);
    expect(edited.revision).toBe(2);
    expect(listSalesOffers()).toEqual([edited]);
    expect(() => readCurrentOffer(original.id, 1)).toThrow("changed");
    const repeated = saveOfferDraft({...lead, ...asSelection(edited)});
    expect(repeated).toEqual({id:first.id, reused:true});
    expect(readOfferDraft(first.id)).toMatchObject({offerName: original.name, offerRevision:1});
    expect(readOfferDraft(first.id).body).toContain(base.note);
    expect(readOfferDraft(first.id).body).not.toContain(edited.note);
    expect(() => saveSalesOffer({...base,...asSelection(original)})).toThrow("changed");
  });

  it("shares one canonical business and one suppression across independent offers", () => {
    const primary = saveSalesOffer(base);
    const other = saveSalesOffer({...base, name: "Example partner offer", intent:"partner"});
    const x = saveOfferDraft({...lead, ...asSelection(primary)});
    const y = saveOfferDraft({...lead, ...asSelection(other)});
    const a = readOfferDraft(x.id), b = readOfferDraft(y.id);
    expect(a.id).not.toBe(b.id);
    expect(a.leadId).toBe(b.leadId);
    expect(b.body).toContain("possible partnership");
    suppressSalesDraft(y.id);
    expect(listSalesDrafts().every(d => d.suppressed && !d.body && !d.subject)).toBe(true);
    expect(() => saveOfferDraft({...lead, ...asSelection(primary)})).toThrow("opted out");
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM outreach_sends").get()?.n).toBe(0);
  });

  it("rejects invalid offers and requires independent business confirmation", () => {
    expect(() => saveSalesOffer({...base, name:" "})).toThrow("name");
    expect(() => saveSalesOffer({...base, note:"two\nlines"})).toThrow("description");
    const offer = saveSalesOffer(base);
    expect(() => saveOfferDraft({...lead, ...asSelection(offer), confirmed:false})).toThrow("verify");
    expect(listSalesDrafts()).toEqual([]);
  });
});
