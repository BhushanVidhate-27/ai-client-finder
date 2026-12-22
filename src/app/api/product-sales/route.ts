import { NextResponse } from "next/server";
import { requireAuth, unauthorizedResponse, isSameOriginRequest } from "@/lib/auth/http";
import { searchPlacesWithCoverage, PlacesSearchError } from "@/lib/google-places";
import { getLeadByPlaceId } from "@/lib/data/leads";
import { getOutreachOptOut } from "@/lib/data/outreach";
import { isSalesMode, salesNiches, listSalesDrafts, saveSalesDraftWithStatus, suppressSalesDraft, readOfferDraft, SalesInputError } from "@/lib/data/product-sales";

import { listSalesOffers, OfferConflictError, OfferInputError, readCurrentOffer, saveOfferDraft, saveSalesOffer } from "@/lib/data/sales-offers";
import {
  listSalesTransactions, readSalesPipeline, recordSalesTransaction, SalesConflictError, setSalesStage,
} from "@/lib/data/sales-pipeline";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!await requireAuth(request)) return unauthorizedResponse();
  const params = new URL(request.url).searchParams;
  const headers = { "Cache-Control": "private, no-store" };
  if (params.has("history")) {
    try {
      return NextResponse.json({ transactions: listSalesTransactions(params.get("history")) }, { headers });
    } catch (error) {
      if (error instanceof SalesInputError) return NextResponse.json({ error: error.message }, { status: 400, headers });
      throw error;
    }
  }
  if (params.get("view") === "pipeline") return NextResponse.json(readSalesPipeline(), { headers });
  return NextResponse.json({ drafts: listSalesDrafts(), offers: listSalesOffers() }, {
    headers,
  });
}

export async function POST(request: Request) {
  if (!await requireAuth(request)) return unauthorizedResponse();
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  try {
    const input: unknown = await request.json();
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new SalesInputError("Invalid request.");
    }
    const body = input as Record<string, unknown>;
    if (body.action === "set_stage") {
      setSalesStage(body);
      return NextResponse.json({ pipeline: readSalesPipeline() });
    }
    if (body.action === "record_transaction") {
      const result = recordSalesTransaction(body);
      return NextResponse.json({
        ...result, pipeline: readSalesPipeline(), transactions: listSalesTransactions(body.draftId),
      });
    }
    const optionalPipeline = () => body.includePipeline === true ? { pipeline: readSalesPipeline() } : {};
    if (body.action === "save_offer") return NextResponse.json({ offer: saveSalesOffer(body) });
    if (body.action === "search") {
      const { mode, location, count } = body;
      const profile = body.offerId === undefined ? null : readCurrentOffer(body.offerId, body.offerRevision);
      if ((!profile && !isSalesMode(mode)) || typeof location !== "string" ||
          !location.trim() || location.length > 160 ||
          typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 60) {
        throw new SalesInputError("Select a sales mode, location and count between 1 and 60.");
      }
      const niche = profile?.niche ?? (isSalesMode(mode) ? salesNiches[mode] : null);
      if (!niche) throw new SalesInputError("Choose a sales mode or saved offer.");
      const { leads, partial, warning } = await searchPlacesWithCoverage(niche, location.trim(), count);
      const candidates = leads.filter(lead => {
        const existing = getLeadByPlaceId(lead.placeId);
        return lead.businessStatus !== "CLOSED_PERMANENTLY" &&
          lead.businessStatus !== "CLOSED_TEMPORARILY" &&
          (!existing || !getOutreachOptOut(existing.id));
      }).map(lead => ({ placeId: lead.placeId, name: lead.businessName, address: lead.address }));
      return NextResponse.json({ candidates, partial, warning });
    }
    if (body.action === "save" || body.action === "save_verified") {
      const structured = body.action === "save_verified";
      if (body.offerId === undefined) {
        const result = saveSalesDraftWithStatus(body, structured);
        return NextResponse.json({ ...(structured ? result : { draft: result.draft }), ...optionalPipeline() });
      }
      const result = saveOfferDraft(body, structured);
      return NextResponse.json({ draft: readOfferDraft(result.id), reused: result.reused, ...optionalPipeline() });
    }
    if (body.action === "suppress") {
      suppressSalesDraft(body.id);
      return NextResponse.json({ drafts: listSalesDrafts(), ...optionalPipeline() });
    }
    throw new SalesInputError("Unknown action.");
  } catch (error) {
    if (error instanceof PlacesSearchError) return NextResponse.json({ error: error.message }, { status: 502 });
    if (error instanceof OfferConflictError || error instanceof SalesConflictError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof SalesInputError || error instanceof OfferInputError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error instanceof SyntaxError ? "Invalid JSON." : error.message }, { status: 400 });
    }
    return NextResponse.json({ error: "Product sales action failed. Check provider configuration or logs." }, { status: 502 });
  }
}
