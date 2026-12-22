import { createHash, randomUUID } from "node:crypto";
import { getDb, withTransaction } from "@/lib/data/db";
import { upsertLeadFromDiscovery, getLeadByPlaceId } from "@/lib/data/leads";
import { getOutreachOptOut, recordOutreachOptOut } from "@/lib/data/outreach";

export type SalesMode = "print_shop" | "printer_dealer";
export const salesNiches: Record<SalesMode, string> = {
  print_shop: "photocopy and document printing shop",
  printer_dealer: "commercial printer and copier dealer",
};

export function isSalesMode(value: unknown): value is SalesMode {
  return value === "print_shop" || value === "printer_dealer";
}

export interface SalesDraft {
  id: string;
  leadId: string;
  mode: SalesMode;
  verifiedName: string;
  evidence: string;
  subject: string;
  body: string;
  createdAt: string;
  suppressed: boolean;
  offerName?: string;
  offerRevision?: number;
}

function mapDraft(row: Record<string, unknown>): SalesDraft {
  const leadId = String(row.lead_id);
  const suppressed = !!getOutreachOptOut(leadId);
  return {
    id: String(row.id), leadId, mode: row.mode as SalesMode,
    verifiedName: String(row.verified_name), evidence: String(row.evidence),
    subject: suppressed ? "" : String(row.subject),
    body: suppressed ? "" : String(row.body),
    createdAt: String(row.created_at), suppressed,
    offerName: row.offer_name ? String(row.offer_name) : undefined,
    offerRevision: row.offer_revision ? Number(row.offer_revision) : undefined,
  };
}

const OFFER_DRAFT_COLUMNS = `d.id, d.lead_id, CASE r.intent WHEN 'partner' THEN 'printer_dealer' ELSE 'print_shop' END AS mode,
  d.verified_name, d.evidence, d.subject, d.body, d.created_at, r.name AS offer_name, d.offer_revision`;
const OFFER_DRAFT_JOIN = `sales_offer_drafts d JOIN sales_offer_revisions r
  ON r.offer_id = d.offer_id AND r.revision = d.offer_revision`;

export function listSalesDrafts(): SalesDraft[] {
  return getDb().prepare(`
    SELECT id, lead_id, mode, verified_name, evidence, subject, body, created_at, NULL AS offer_name, NULL AS offer_revision
    FROM product_sales_drafts
    UNION ALL SELECT ${OFFER_DRAFT_COLUMNS} FROM ${OFFER_DRAFT_JOIN}
    ORDER BY created_at DESC LIMIT 200
  `).all().map(mapDraft);
}

export function readOfferDraft(id: string): SalesDraft {
  const row = getDb().prepare(`SELECT ${OFFER_DRAFT_COLUMNS} FROM ${OFFER_DRAFT_JOIN} WHERE d.id = ?`).get(id);
  if (!row) throw new SalesInputError("Draft not found.");
  return mapDraft(row);
}

export class SalesInputError extends Error {}

function checkedText(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new SalesInputError("Invalid " + label);
  }
  return value.trim();
}

const manualPrefix = "sales-manual:v1:";

function normalizeIdentity(value: string): string {
  return value.normalize("NFKC").toLowerCase().trim().replace(/[.,]+(?=\s|$)/g, "").replace(/\s+/g, " ");
}

export function prepareVerifiedSalesIntake(input: Record<string, unknown>) {
  if (input.relevance !== "fit" || input.confirmed !== true) {
    throw new SalesInputError("Select Relevant and confirm independent verification before saving. Unknown or Not a fit cannot create a draft.");
  }
  const name = checkedText(input.verifiedName, "verified business name", 160);
  const street = checkedText(input.streetAddress, "verified street address", 240);
  const city = checkedText(input.city, "verified city", 120);
  if (normalizeIdentity(street) === normalizeIdentity(city)) {
    throw new SalesInputError("Enter a street address distinct from the city.");
  }
  const source = checkedText(input.source, "independent verification source", 500);
  const observedOn = checkedText(input.observedOn, "observation date", 10);
  const observed = new Date(`${observedOn}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(observedOn) || !Number.isFinite(observed.getTime()) ||
      observed.toISOString().slice(0, 10) !== observedOn) {
    throw new SalesInputError("Enter a valid observation date.");
  }
  const manualKey = manualPrefix + createHash("sha256")
    .update(JSON.stringify([name, street, city].map(normalizeIdentity))).digest("hex");
  const knownId = input.placeId === undefined || input.placeId === "" ? undefined :
    checkedText(input.placeId, "known Google Place ID", 512);
  if (knownId && !/^[A-Za-z0-9_-]+$/.test(knownId)) {
    throw new SalesInputError("Enter the already-known Google Place ID, not a URL or a manual key.");
  }
  const address = `${street}, ${city}`;
  return {
    placeId: knownId ?? manualKey, manualKey, name, address,
    evidence: `${address} · Source: ${source} · Observed: ${observedOn} · Relevance: Relevant`,
  };
}

export function findUnsuppressedSalesLead(placeId: string, manualKey?: string) {
  const existing = getLeadByPlaceId(placeId);
  // Even if a known ID is now supplied, don't let it bypass a stop already
  // recorded under this exact verified manual identity. Do not merge records.
  const manual = manualKey && manualKey !== placeId ? getLeadByPlaceId(manualKey) : null;
  if ((existing && getOutreachOptOut(existing.id)) || (manual && getOutreachOptOut(manual.id))) {
    throw new SalesInputError("This business is opted out.");
  }
  if (existing && manual && existing.id !== manual.id) {
    throw new SalesInputError("The Places ID and manual address match separate records. Review the existing drafts before saving.");
  }
  return existing ?? manual;
}

export function saveSalesDraft(input: Record<string, unknown>, structured = false): SalesDraft {
  return saveSalesDraftWithStatus(input, structured).draft;
}

export function saveSalesDraftWithStatus(input: Record<string, unknown>, structured = false) {
  const { mode } = input;
  if (!isSalesMode(mode) || input.confirmed !== true) {
    throw new SalesInputError("Confirm relevance and the independent business source first.");
  }
  const verified = structured ? prepareVerifiedSalesIntake(input) : null;
  const placeId = verified?.placeId ?? checkedText(input.placeId, "place ID", 512);
  const name = verified?.name ?? checkedText(input.verifiedName, "verified business name", 160);
  const evidence = verified?.evidence ?? checkedText(input.evidence, "independent source or verification note", 1000);
  return withTransaction(() => {
    const existing = findUnsuppressedSalesLead(placeId, verified?.manualKey);
    // Preserve existing website qualification. Save only operator-verified identity
    // and the canonical place ID; do not persist the raw search response here.
    const lead = existing ?? upsertLeadFromDiscovery({
      placeId, businessName: name, address: verified?.address ?? "", googleMapsUrl: "",
      websiteUrl: undefined, internationalPhoneNumber: undefined, nationalPhoneNumber: undefined,
      rating: undefined, reviewCount: undefined, businessStatus: undefined,
      primaryType: undefined, types: undefined,
      qualification: { qualified: false, opportunityScore: 0, reason: "Product sales only; website fit not assessed.", websiteAssessment: "Not assessed", qualificationStatus: "unavailable" },
    }, { updateExisting: false }).lead;
    const subject = mode === "print_shop" ? "Print Fast pilot: QR print orders for your shop" : "Print Fast pilot: printer dealer partnership enquiry";
    const body = mode === "print_shop"
      ? "Hello " + name + ",\n\nI'm developing Print Fast, a pilot that lets customers submit print orders using a shop QR code. Would you be open to a 10-minute walkthrough using a sample PDF? I can show how a customer submits a file and print settings from their phone, and how the counter reviews the job and confirms payment manually. No installation is needed for the walkthrough.\n\nIf this isn't relevant, please let me know and I won't follow up."
      : "Hello " + name + ",\n\nI'm developing Print Fast, a QR print-order pilot for print shops. Would you be open to discussing a possible referral partnership for shops you already support? No commitment is required.\n\nIf this isn't relevant, please let me know and I won't follow up.";
    const db = getDb();
    const result = db.prepare("INSERT OR IGNORE INTO product_sales_drafts (id, lead_id, mode, verified_name, evidence, subject, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(randomUUID(), lead.id, mode, name, evidence, subject, body, new Date().toISOString());
    const draft = mapDraft(db.prepare("SELECT * FROM product_sales_drafts WHERE lead_id = ? AND mode = ?").get(lead.id, mode)!);
    return { draft, reused: result.changes === 0 };
  });
}

export function suppressSalesDraft(id: unknown): void {
  const draftId = checkedText(id, "draft ID", 100);
  const db = getDb();
  const row = db.prepare("SELECT lead_id FROM product_sales_drafts WHERE id = ?").get(draftId) ??
    db.prepare("SELECT lead_id FROM sales_offer_drafts WHERE id = ?").get(draftId);
  if (!row) throw new SalesInputError("Draft not found.");
  recordOutreachOptOut(String(row.lead_id), "Operator recorded do not contact", "product_sales");
}
