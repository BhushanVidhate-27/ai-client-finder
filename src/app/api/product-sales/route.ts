import { NextResponse } from "next/server";
import { requireAuth, unauthorizedResponse, isSameOriginRequest } from "@/lib/auth/http";
import { searchPlaces } from "@/lib/google-places";
import { getLeadByPlaceId } from "@/lib/data/leads";
import { getOutreachOptOut } from "@/lib/data/outreach";
import { isSalesMode, salesNiches, listSalesDrafts, saveSalesDraft, suppressSalesDraft, SalesInputError } from "@/lib/data/product-sales";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  if (!await requireAuth(request)) return unauthorizedResponse();
  return NextResponse.json({ drafts: listSalesDrafts() });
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
    if (body.action === "search") {
      const { mode, location, count } = body;
      if (!isSalesMode(mode) || typeof location !== "string" ||
          !location.trim() || location.length > 160 ||
          typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 60) {
        throw new SalesInputError("Select a sales mode, location and count between 1 and 60.");
      }
      const leads = await searchPlaces(salesNiches[mode], location.trim(), count);
      const candidates = leads.filter(lead => {
        const existing = getLeadByPlaceId(lead.placeId);
        return lead.businessStatus !== "CLOSED_PERMANENTLY" &&
          lead.businessStatus !== "CLOSED_TEMPORARILY" &&
          (!existing || !getOutreachOptOut(existing.id));
      }).map(lead => ({ placeId: lead.placeId, name: lead.businessName, address: lead.address }));
      return NextResponse.json({ candidates });
    }
    if (body.action === "save") return NextResponse.json({ draft: saveSalesDraft(body) });
    if (body.action === "suppress") {
      suppressSalesDraft(body.id);
      return NextResponse.json({ drafts: listSalesDrafts() });
    }
    throw new SalesInputError("Unknown action.");
  } catch (error) {
    if (error instanceof SalesInputError || error instanceof SyntaxError) {
      return NextResponse.json({ error: error instanceof SalesInputError ? error.message : "Invalid JSON." }, { status: 400 });
    }
    return NextResponse.json({ error: "Product sales action failed. Check provider configuration or logs." }, { status: 502 });
  }
}
