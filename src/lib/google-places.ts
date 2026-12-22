const GOOGLE_PLACES_TEXT_SEARCH_URL =
  "https://places.googleapis.com/v1/places:searchText";

const PLACES_TIMEOUT_MS = 15 * 1000;

/** Places Text Search returns at most this many results per request. */
export const MAX_PLACES_PAGE = 20;
export const MAX_PLACES_RESULTS = 60;

/** Default to one billable request; the owner may explicitly enable up to three. */
function configuredPageLimit(): number {
  const value = process.env.GOOGLE_PLACES_MAX_PAGES?.trim() || "1";
  if (!/^[123]$/.test(value)) throw new Error("GOOGLE_PLACES_MAX_PAGES must be 1, 2, or 3.");
  return Number(value);
}

const REQUIRED_FIELDS = [
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.googleMapsUri",
  "places.websiteUri",
  "places.internationalPhoneNumber",
  "places.nationalPhoneNumber",
  "places.rating",
  "places.userRatingCount",
  "places.businessStatus",
  "places.primaryType",
  "places.types",
  "nextPageToken",
].join(",");

export interface Lead {
  placeId: string;
  businessName: string;
  address: string;
  googleMapsUrl: string;
  websiteUrl: string | undefined;
  internationalPhoneNumber: string | undefined;
  nationalPhoneNumber: string | undefined;
  rating: number | undefined;
  reviewCount: number | undefined;
  businessStatus: string | undefined;
  primaryType: string | undefined;
  types: string[] | undefined;
}

interface GooglePlacesResponse {
  nextPageToken?: string;
  places?: Array<{
    id?: string;
    displayName?: { text?: string };
    formattedAddress?: string;
    googleMapsUri?: string;
    websiteUri?: string;
    internationalPhoneNumber?: string;
    nationalPhoneNumber?: string;
    rating?: number;
    userRatingCount?: number;
    businessStatus?: string;
    primaryType?: string;
    types?: string[];
  }>;
}

export async function searchPlaces(
  niche: string,
  location: string,
  leadCount: number,
  options?: { discoveryPool?: number },
): Promise<Lead[]> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    throw new Error("GOOGLE_MAPS_API_KEY is not configured on the server.");
  }

  // The budget limits API requests, not just returned rows.
  const pageLimit = configuredPageLimit();
  const requested = options?.discoveryPool ?? leadCount;
  if (!Number.isFinite(requested) || requested < 1) {
    throw new Error("Discovery pool must be positive.");
  }
  const poolSize = Math.min(Math.floor(requested), MAX_PLACES_RESULTS, pageLimit * MAX_PLACES_PAGE);
  const leads: Lead[] = [];
  const seenIds = new Set<string>();
  const seenTokens = new Set<string>();
  let pageToken: string | undefined;

  for (let page = 0; page < pageLimit && leads.length < poolSize; page += 1) {
    const response = await fetch(GOOGLE_PLACES_TEXT_SEARCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": REQUIRED_FIELDS,
      },
      body: JSON.stringify({
        textQuery: `${niche} in ${location}`,
        pageSize: Math.min(MAX_PLACES_PAGE, poolSize),
        ...(pageToken ? { pageToken } : {}),
      }),
      signal: AbortSignal.timeout(PLACES_TIMEOUT_MS),
    });

    if (!response.ok) {
      // Do not log provider error bodies or tokens. Fail the search rather than
      // silently representing a failed later page as a complete result.
      console.error("[google-places] upstream error:", response.status);
      throw new Error("Google Places search failed.");
    }
    const data: GooglePlacesResponse = await response.json();
    for (const place of data.places ?? []) {
      const id = place.id?.trim();
      if (!id || seenIds.has(id)) continue;
      seenIds.add(id);
      leads.push({
        placeId: id,
        businessName: place.displayName?.text ?? "Unknown",
        address: place.formattedAddress ?? "",
        googleMapsUrl: place.googleMapsUri ?? "",
        websiteUrl: place.websiteUri,
        internationalPhoneNumber: place.internationalPhoneNumber,
        nationalPhoneNumber: place.nationalPhoneNumber,
        rating: place.rating,
        reviewCount: place.userRatingCount,
        businessStatus: place.businessStatus,
        primaryType: place.primaryType,
        types: place.types,
      });
      if (leads.length >= poolSize) break;
    }
    const next = data.nextPageToken;
    if (!next || seenTokens.has(next)) break;
    seenTokens.add(next);
    pageToken = next;
  }
  return leads;
}
