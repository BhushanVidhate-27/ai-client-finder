import { NextResponse } from "next/server";
import { isAdminCredentialsConfigured, isValidAdmin } from "@/lib/auth/credentials";
import { isSameOriginRequest } from "@/lib/auth/http";
import { reserveAdminLoginAttempt } from "@/lib/auth/admin-login-limiter";
import {
  createSessionToken,
  isSessionSigningConfigured,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
} from "@/lib/auth/session";

const MAX_LOGIN_BODY = 4096;

async function readLoginBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Missing body");
  try {
    let size = 0;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let value = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_LOGIN_BODY) {
        await reader.cancel();
        throw new Error("Body too large");
      }
      value += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(value + decoder.decode()) as unknown;
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  if (!isAdminCredentialsConfigured() || !isSessionSigningConfigured()) {
    return NextResponse.json({ error: "Sign-in is unavailable." }, { status: 503 });
  }
  let body: Record<string, unknown>;
  try {
    const parsed = await readLoginBody(request);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "Request body must be valid JSON." },
      { status: 400 },
    );
  }

  const username = typeof body.username === "string" ? body.username : "";
  const password = typeof body.password === "string" ? body.password : "";

  try {
    const limit = reserveAdminLoginAttempt();
    if (!limit.allowed) {
      return NextResponse.json({ error: "Too many sign-in attempts. Try again shortly." }, {
        status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) },
      });
    }
  } catch {
    return NextResponse.json({ error: "Sign-in is unavailable." }, { status: 503 });
  }

  if (!(await isValidAdmin(username, password))) {
    return NextResponse.json({ error: "Invalid credentials." }, { status: 401 });
  }

  const token = await createSessionToken(username);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  return response;
}