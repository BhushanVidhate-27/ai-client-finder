import { randomUUID } from "node:crypto";
import { getDb, withTransaction } from "@/lib/data/db";
import { upsertLeadFromDiscovery } from "@/lib/data/leads";
import { findUnsuppressedSalesLead, prepareVerifiedSalesIntake, SalesInputError } from "@/lib/data/product-sales";

export class OfferInputError extends Error {}
export class OfferConflictError extends Error {}

export interface SalesOffer {
  id: string;
  revision: number;
  name: string;
  niche: string;
  intent: "direct" | "partner";
  note: string;
}

const idPattern = /^[0-9a-f-]{36}$/;

function clean(value: unknown, max: number, field: string) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new OfferInputError(`Enter a valid ${field} (up to ${max} characters).`);
  }
  const text = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new OfferInputError(`Invalid ${field}.`);
  return text;
}

function map(row: Record<string, unknown>): SalesOffer {
  return {
    id: String(row.offer_id),
    revision: Number(row.revision),
    name: String(row.name),
    niche: String(row.search_niche),
    intent: row.intent === "partner" ? "partner" : "direct",
    note: String(row.offer_note),
  };
}

export function listSalesOffers(): SalesOffer[] {
  return getDb().prepare(`
    SELECT r.* FROM sales_offer_revisions r JOIN sales_offers p
      ON p.id = r.offer_id AND p.current_revision = r.revision
    ORDER BY p.created_at DESC
  `).all().map(map);
}

export function readCurrentOffer(id: unknown, revision: unknown): SalesOffer {
  if (typeof id !== "string" || !idPattern.test(id) ||
      typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    throw new OfferInputError("Choose a saved offer and revision.");
  }
  const row = getDb().prepare(`
    SELECT r.* FROM sales_offer_revisions r JOIN sales_offers p
      ON p.id = r.offer_id AND p.current_revision = r.revision
    WHERE p.id = ? AND p.current_revision = ?
  `).get(id, revision);
  if (!row) throw new OfferConflictError("This offer changed. Reload it before searching or drafting.");
  return map(row);
}

export function saveSalesOffer(input: Record<string, unknown>): SalesOffer {
  const name = clean(input.name, 100, "offer name");
  const niche = clean(input.niche, 160, "search niche");
  const note = clean(input.note, 500, "owner-written offer description");
  const { intent } = input;
  if (intent !== "direct" && intent !== "partner") throw new OfferInputError("Choose direct sales or partnership.");
  return withTransaction(() => {
    const db = getDb();
    const now = new Date().toISOString();
    const current = input.offerId === undefined ? null : readCurrentOffer(input.offerId, input.offerRevision);
    const id = current?.id ?? randomUUID();
    const revision = (current?.revision ?? 0) + 1;
    if (current) {
      const updated = db.prepare("UPDATE sales_offers SET current_revision = ? WHERE id = ? AND current_revision = ?")
        .run(revision, id, current.revision);
      if (Number(updated.changes) !== 1) throw new OfferConflictError("This offer just changed. Reload it first.");
    } else {
      db.prepare("INSERT INTO sales_offers(id, current_revision, created_at) VALUES (?, 1, ?)").run(id, now);
    }
    db.prepare(`INSERT INTO sales_offer_revisions
      (offer_id, revision, name, search_niche, intent, offer_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, revision, name, niche, intent, note, now);
    return { id, revision, name, niche, intent, note };
  });
}

export function saveOfferDraft(input: Record<string, unknown>, structured = false): { id: string; reused: boolean } {
  if (input.confirmed !== true) throw new OfferInputError("Independently verify business fit before saving.");
  const verified = structured ? prepareVerifiedSalesIntake(input) : null;
  const placeId = verified?.placeId ?? clean(input.placeId, 512, "place ID");
  const name = verified?.name ?? clean(input.verifiedName, 160, "verified business name");
  const evidence = verified?.evidence ?? clean(input.evidence, 1000, "verification source or note");
  return withTransaction(() => {
    const offer = readCurrentOffer(input.offerId, input.offerRevision);
    let existingLead;
    try {
      existingLead = findUnsuppressedSalesLead(placeId, verified?.manualKey);
    } catch (error) {
      if (error instanceof SalesInputError) throw new OfferInputError(error.message);
      throw error;
    }
    const lead = existingLead ?? upsertLeadFromDiscovery({
      placeId, businessName: name, address: verified?.address ?? "", googleMapsUrl: "",
      websiteUrl: undefined, internationalPhoneNumber: undefined, nationalPhoneNumber: undefined,
      rating: undefined, reviewCount: undefined, businessStatus: undefined, primaryType: undefined, types: undefined,
      qualification: { qualified: false, opportunityScore: 0, reason: "Product fit separately reviewed; website fit not assessed.", websiteAssessment: "Not assessed", qualificationStatus: "unavailable" },
    }, { updateExisting: false }).lead;
    const db = getDb();
    const subject = offer.intent === "partner" ? `Partnership enquiry: ${offer.name}` : `Quick introduction: ${offer.name}`;
    const nextStep = offer.intent === "partner" ? "Would you be open to discussing a possible partnership?" : "Would you be open to a short walkthrough?";
    const body = `Hello ${name},\n\n${offer.note}\n\n${nextStep}\n\nIf this isn't relevant, please let me know and I won't follow up.`;
    const result = db.prepare(`
      INSERT INTO sales_offer_drafts
        (id, offer_id, offer_revision, lead_id, verified_name, evidence, subject, body, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(offer_id, lead_id) DO NOTHING
    `).run(randomUUID(), offer.id, offer.revision, lead.id, name, evidence, subject, body, new Date().toISOString());
    const row = db.prepare("SELECT id FROM sales_offer_drafts WHERE offer_id = ? AND lead_id = ?").get(offer.id, lead.id);
    if (!row) throw new Error("Could not read the saved offer draft.");
    return { id: String(row.id), reused: Number(result.changes) === 0 };
  });
}
