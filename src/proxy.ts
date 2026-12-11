import { NextResponse, type NextProxy } from "next/server";
import { verifySessionToken, SESSION_COOKIE_NAME } from "@/lib/auth/session";

export const config = {
  matcher:
    "/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml|.*\\..*).*)",
};

const PUBLIC_PATHS = new Set([
  "/login",
  "/api/auth/login",
  "/api/auth/logout",
]);

function privateResponse(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const proxy: NextProxy = async (request) => {
  const { pathname } = request.nextUrl;
  // Exact machine-only endpoint authenticates its own bearer credential.
  if (pathname === "/api/internal/followups" && request.method === "POST") {
    return privateResponse(NextResponse.next());
  }
  const isPublicPath = PUBLIC_PATHS.has(pathname);

  if (
    !isPublicPath &&
    pathname.startsWith("/api/") &&
    !["GET", "HEAD", "OPTIONS"].includes(request.method)
  ) {
    const origin = request.headers.get("origin");
    if (!origin) {
      return privateResponse(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    }
    const host = request.headers.get("host");
    try {
      if (new URL(origin).host !== host) {
        return privateResponse(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
      }
    } catch {
      return privateResponse(NextResponse.json({ error: "Forbidden" }, { status: 403 }));
    }
  }

  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const user = token ? await verifySessionToken(token) : null;

  if (isPublicPath) {
    return privateResponse(NextResponse.next());
  }

  if (pathname.startsWith("/api/")) {
    if (!user) {
      return privateResponse(NextResponse.json({ error: "Unauthorized" }, { status: 401 }));
    }
    return privateResponse(NextResponse.next());
  }

  if (!user) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return privateResponse(NextResponse.redirect(loginUrl));
  }

  return privateResponse(NextResponse.next());
};
