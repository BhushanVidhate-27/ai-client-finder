const GOOGLE_PLACES_TEXT_SEARCH_URL =
  "https://places.googleapis.com/v1/places:searchText";

const PLACES_TIMEOUT_MS = 15 * 1000;

/** Places Text Search returns at most this many results per request. */
export const MAX_PLACES_PAGE = 20;
export const MAX_PLACES_RESULTS = 60;

/** Default to one billable request; the owner may explicitly enable up to three. */
function configuredPageLimit(): number {
  const value = process.env.GOOGLE_PLACES_MAX_PAGES?.trim() || "1";
  if (!/^[123]$/.test(value)) throw new PlacesSearchError("Set GOOGLE_PLACES_MAX_PAGES to 1, 2, or 3 on the server.");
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
  const result = await searchPlacesWithCoverage(niche, location, leadCount, options);
  if (result.providerError) throw result.providerError;
  return result.leads;
}

export class PlacesSearchError extends Error {}

export async function searchPlacesWithCoverage(
  niche: string,
  location: string,
  leadCount: number,
  options?: { discoveryPool?: number },
): Promise<{ leads: Lead[]; partial: boolean; warning?: string; providerError?: PlacesSearchError }> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    throw new PlacesSearchError("Google Places is not configured. Set GOOGLE_MAPS_API_KEY on the server or enter a business manually.");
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
    let data: GooglePlacesResponse;
    try {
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
        console.error("[google-places] upstream error:", response.status);
        const advice = response.status === 429 ? "Check quota or try again later."
          : response.status === 401 || response.status === 403 ? "Check the server key, Places API access, and billing."
          : "Check provider availability or try again.";
        throw new PlacesSearchError(`Google Places search failed. ${advice} You can also enter a business manually.`);
      }
      data = await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          (data.places !== undefined && !Array.isArray(data.places)) ||
          (data.nextPageToken !== undefined && typeof data.nextPageToken !== "string")) {
        throw new Error("Invalid Places response");
      }
    } catch (error) {
      const providerError = error instanceof PlacesSearchError ? error :
        new PlacesSearchError("Google Places search failed. Check provider availability or try again, or enter a business manually.");
      if (page === 0) throw providerError;
      return { leads, partial: true, warning: providerError.message, providerError };
    }
    for (const place of data.places ?? []) {
      const id = typeof place?.id === "string" ? place.id.trim() : "";
      if (!id || seenIds.has(id)) continue;
      if (leads.length >= poolSize) {
        return { leads, partial: true, warning: "Stopped at the candidate limit. Narrow the search for a more targeted list." };
      }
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
    }
    const next = data.nextPageToken?.trim() ? data.nextPageToken : undefined;
    if (!next) return { leads, partial: false };
    if (seenTokens.has(next)) {
      return { leads, partial: true, warning: "Google Places repeated a page token. Try a more specific search or enter a business manually." };
    }
    if (leads.length >= poolSize || page + 1 >= pageLimit) {
      return { leads, partial: true, warning: "More provider results were available, but the candidate or request limit was reached. Narrow the search for a more targeted list." };
    }
    seenTokens.add(next);
    pageToken = next;
  }
  return { leads, partial: false };
}
