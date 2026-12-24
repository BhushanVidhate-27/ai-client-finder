import { describe, expect, it, vi } from "vitest";
import { stagingOrigin, verifyStaging } from "../scripts/operator-edge-check.mjs";

const origin = "https://finder-staging.example.test";
const directions = { "cache-control": "private, no-store" };
const login = (location = "/login?next=%2Fhistory") =>
  new Response(null, { status: 307, headers: { ...directions, location } });
const deny = (content: unknown = { error: "Unauthorized" }, headers: Record<string,string> = {}) =>
  Response.json(content, { status: 401, headers: { ...directions, ...headers } });

describe("anonymous hosted staging gate", () => {
  it("requires explicit staging and rejects other origins and unexpected URL components", async () => {
    for (const candidate of ["https://finder.example.test", "http://finder-staging.example.test",
      "https://user:pass@finder-staging.example.test", origin + "/history", origin + "?q=1",
      "https://finder-staging.example.test:8443", "https://finder-staging.example.test:443", "https://127.0.0.1",
      "https://finder-staging.example.test\\evil", origin + "/#x"]) {
      const read = vi.fn();
      await expect(verifyStaging(candidate, read)).rejects.toThrow();
      expect(read).not.toHaveBeenCalled();
    }
    expect(stagingOrigin(origin)).toBe(origin);
  });

  it("reads only fixed routes; never forwards credentials or follows redirects", async () => {
    const read = vi.fn().mockResolvedValueOnce(login()).mockResolvedValueOnce(deny()).mockResolvedValueOnce(deny());
    expect((await verifyStaging(origin, read)).every(([, ok]) => ok)).toBe(true);
    expect(read.mock.calls.map(([url]) => url)).toEqual([
      origin + "/history", origin + "/api/product-sales", origin + "/api/admin/history/campaigns",
    ]);
    for (const [, options] of read.mock.calls) {
      expect(options).toMatchObject({ method: "GET", credentials: "omit", redirect: "manual" });
    }
  });

  it("blocks foreign redirects, cached responses, unexpected fields and cookies", async () => {
    const read = vi.fn().mockResolvedValueOnce(login("https://other.example.test/login?next=%2Fhistory"))
      .mockResolvedValueOnce(deny({ error: "Unauthorized", data: "fixture" }))
      .mockResolvedValueOnce(deny(undefined, { age: "12", "set-cookie": "fixture=example" }));
    expect((await verifyStaging(origin, read)).map(([, ok]) => ok)).toEqual([false, false, false]);
  });
});
