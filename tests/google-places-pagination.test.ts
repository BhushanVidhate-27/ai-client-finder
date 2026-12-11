import { afterEach, describe, expect, it, vi } from "vitest";
import { searchPlaces } from "@/lib/google-places";

const place = (id: string) => ({ id, displayName: { text: id } });
const batch = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => place("p" + (start + i)));
const page = (places: unknown[], nextPageToken?: string) =>
  new Response(JSON.stringify({ places, nextPageToken }), { status: 200 });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Google Places bounded pagination", () => {
  it("defaults to one request even when 50 leads are wanted", async () => {
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "");
    const fetcher = vi.fn().mockResolvedValue(page(batch(1, 20), "more"));
    vi.stubGlobal("fetch", fetcher);
    expect(await searchPlaces("print shop", "Pune", 50)).toHaveLength(20);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      textQuery: "print shop in Pune", pageSize: 20,
    });
  });

  it("returns 50 unique valid IDs across at most three pages", async () => {
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "3");
    const fetcher = vi.fn()
      .mockResolvedValueOnce(page(batch(1, 20), "second"))
      .mockResolvedValueOnce(page([place("p20"), {}, ...batch(21, 18)], "third"))
      .mockResolvedValueOnce(page(batch(39, 20), "fourth"));
    vi.stubGlobal("fetch", fetcher);
    const leads = await searchPlaces("print shop", "Pune", 50);
    expect(leads).toHaveLength(50);
    expect(new Set(leads.map(lead => lead.placeId)).size).toBe(50);
    expect(leads.at(-1)?.placeId).toBe("p50");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      textQuery: "print shop in Pune", pageSize: 20, pageToken: "second",
    });
    expect(fetcher.mock.calls[0][1].headers["X-Goog-FieldMask"]).toContain("nextPageToken");
  });

  it("stops on a repeated token and does not invent results", async () => {
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "3");
    const fetcher = vi.fn().mockResolvedValueOnce(page([place("p1")], "same"))
      .mockResolvedValueOnce(page([place("p1")], "same"));
    vi.stubGlobal("fetch", fetcher);
    expect(await searchPlaces("printer dealer", "Delhi", 50)).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not start extra requests for small pools", async () => {
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "3");
    const fetcher = vi.fn().mockResolvedValue(page(batch(1, 3), "unused"));
    vi.stubGlobal("fetch", fetcher);
    expect(await searchPlaces("printer dealer", "Delhi", 3)).toHaveLength(3);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("fails visibly on an upstream page error", async () => {
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "2");
    const fetcher = vi.fn().mockResolvedValueOnce(page(batch(1, 20), "next"))
      .mockResolvedValueOnce(new Response("", { status: 429 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(searchPlaces("print shop", "Pune", 50)).rejects.toThrow("Google Places search failed");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid cost configuration before making a request", async () => {
    vi.stubEnv("GOOGLE_PLACES_MAX_PAGES", "4");
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(searchPlaces("print shop", "Pune", 50)).rejects.toThrow("GOOGLE_PLACES_MAX_PAGES");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
