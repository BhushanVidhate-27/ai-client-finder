import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/auth/login/route";
import { createSessionToken, verifySessionToken } from "@/lib/auth/session";
import { requireAuth } from "@/lib/auth/http";
import { reserveAdminLoginAttempt } from "@/lib/auth/admin-login-limiter";
import { safeReturnPath } from "@/lib/auth/return-path";
import { getDb } from "@/lib/data/db";
import { resetDatabase } from "@/lib/data/schema";

const secret = "synthetic-session-key-32-bytes-or-longer";
const payload = { username: "test-operator", password: "synthetic-admin-password" };
function login(body: unknown, origin = "http://localhost") {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { host: "localhost", origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
describe("admin sign-in hardening", () => {
  beforeEach(() => {
    vi.stubEnv("ADMIN_USERNAME", payload.username);
    vi.stubEnv("ADMIN_PASSWORD", payload.password);
    vi.stubEnv("SESSION_SECRET", secret);
    resetDatabase(getDb());
  });
  afterEach(() => vi.unstubAllEnvs());

  it("issues an HttpOnly cookie only when session signing is safely configured", async () => {
    vi.stubEnv("SESSION_SECRET", "short-test");
    expect((await POST(login(payload))).status).toBe(503);
    await expect(createSessionToken(payload.username)).rejects.toThrow("not configured");
    vi.stubEnv("SESSION_SECRET", secret);
    const response = await POST(login(payload));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain("HttpOnly");
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    expect(await requireAuth(new Request("http://localhost/product-sales", { headers: {cookie} }))).toBe(payload.username);
    vi.stubEnv("SESSION_SECRET", "rotated-synthetic-session-key-32-bytes");
    expect(await requireAuth(new Request("http://localhost/product-sales", { headers: {cookie} }))).toBeNull();
  });

  it("denies cross-origin, malformed and oversize bodies without accepting sign-in", async () => {
    expect((await POST(login(payload, "https://example.test"))).status).toBe(403);
    expect((await POST(login(null))).status).toBe(400);
    expect((await POST(login({...payload, ignored: "x".repeat(4096)}))).status).toBe(400);
    const badCookie = new Request("http://localhost/product-sales", {headers:{ cookie: "aicf_session=%" }});
    expect(await requireAuth(badCookie)).toBeNull();
    expect(await verifySessionToken(await createSessionToken(payload.username, 0))).toBeNull();
  });

  it("uses a shared durable login budget with a fresh window", async () => {
    for (let i=0; i<20; i++) expect(reserveAdminLoginAttempt(60_100).allowed).toBe(true);
    expect(reserveAdminLoginAttempt(60_100)).toEqual({ allowed:false, retryAfterSeconds:60 });
    expect(reserveAdminLoginAttempt(120_000)).toEqual({ allowed:true });
    expect(getDb().prepare("SELECT COUNT(*) AS n FROM admin_login_rate_limit").get()?.n).toBe(1);
  });

  it("returns 429 and Retry-After when the login budget is exhausted", async () => {
    for (let i=0; i<20; i++) expect(reserveAdminLoginAttempt().allowed).toBe(true);
    const denied = await POST(login(payload));
    expect(denied.status).toBe(429);
    expect(Number(denied.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(denied.headers.has("set-cookie")).toBe(false);
  });
});

describe("post-login return path", () => {
  it.each(["/campaigns", "/campaigns?city=New%20York&view=grid#results"])(
    "preserves the local destination %s",
    (path) => expect(safeReturnPath(path)).toBe(path),
  );

  it.each([null, "", "campaigns", "https://example.test/campaigns", "//example.test/campaigns"])(
    "falls back to home for %s",
    (path) => expect(safeReturnPath(path)).toBe("/"),
  );
});
