import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TRAKT_STATE_COOKIE = "ht_trakt_oauth_state";

function resolveAppOrigin(request: NextRequest): string {
  const configured = (process.env.APP_URL || process.env.NEXT_PUBLIC_VERCEL_API_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  return new URL(request.url).origin;
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request, { credentials: true });
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }

  const rate = await enforceDistributedRateLimit(request.headers, "trakt_oauth_url", 15, 60_000);
  const rlOpts = { credentials: true, rateLimit: { limit: rate.limit, remaining: rate.remaining } };
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Too many Trakt sync attempts. Please wait a moment." },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rate.retryAfterSec) } }
      ),
      rlOpts
    );
  }

  const clientId = (process.env.TRAKT_CLIENT_ID || "").trim();
  if (!clientId) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          configured: false,
          error:
            "Trakt OAuth is not configured on this server yet. Add TRAKT_CLIENT_ID and TRAKT_CLIENT_SECRET to enable one-click Trakt sync, or drop a Trakt JSON export file.",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      ),
      rlOpts
    );
  }

  const appOrigin = resolveAppOrigin(request);
  const redirectUri = `${appOrigin}/api/auth/trakt/callback`;
  const state = crypto.randomBytes(24).toString("base64url");

  const authorizeUrl = new URL("https://trakt.tv/oauth/authorize");
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("client_id", clientId);
  authorizeUrl.searchParams.set("redirect_uri", redirectUri);
  authorizeUrl.searchParams.set("state", state);

  const isHttps = appOrigin.startsWith("https://") || process.env.NODE_ENV === "production";
  const res = NextResponse.json(
    {
      configured: true,
      url: authorizeUrl.toString(),
      redirectUri,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );

  res.cookies.set(TRAKT_STATE_COOKIE, state, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? "none" : "lax",
    path: "/api/auth/trakt",
    maxAge: 600,
  });

  return applyCorsHeaders(request, res, rlOpts);
}
