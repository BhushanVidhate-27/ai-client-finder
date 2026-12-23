import { NextResponse } from "next/server";
import { verifySessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";

export async function readSessionFromRequest(
  request: Request,
): Promise<string | null> {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const match = new RegExp(`(?:^|;\\s*)${SESSION_COOKIE_NAME}=([^;]+)`).exec(
    cookieHeader,
  );
  if (!match) return null;
  try {
    const token = decodeURIComponent(match[1]);
    return token ? await verifySessionToken(token) : null;
  } catch {
    return null;
  }
}

export async function requireAuth(
  request: Request,
): Promise<string | null> {
  return readSessionFromRequest(request);
}

/**
 * Same-origin (CSRF) check for mutating requests. Mirrors the proxy's
 * enforcement so high-stakes routes stay protected even when invoked directly
 * (e.g. tests, or if proxy config changes). A request without a matching
 * Origin header is rejected.
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const host = request.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function unauthorizedResponse(): NextResponse {
  return NextResponse.json(
    { error: "Unauthorized" },
    { status: 401, headers: { "Cache-Control": "private, no-store" } },
  );
}

/**
 * JSON response that is never cacheable by any shared or browser cache.
 * The proxy already stamps `private, no-store` on responses it matches, but
 * handlers must not depend on it (asset paths with dots bypass the proxy
 * matcher, and proxy config may change), so every data-bearing response
 * carries the header itself.
 */
export function noStoreJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(
    body,
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
}
