import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  attachGoogleBridgeCookie,
  clearGoogleBridgeCookie,
  issueGoogleBridgeToken,
  resolveRequestGoogleIdentity,
} from "@/lib/server/googleSessionBridge";
import {
  ensureGoogleProfileRow,
  type VerifiedGoogleIdentity,
} from "@/lib/server/profileStateService";
import { createRateLimiter, getClientIp } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bridgeRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
});

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Origin",
} as const;

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

async function handleSessionRequest(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = bridgeRateLimiter.check(getClientIp(request.headers));
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Rate limit reached. Please retry shortly." },
        {
          status: 429,
          headers: {
            ...SECURITY_HEADERS,
            "Retry-After": String(rate.retryAfterSec),
          },
        }
      )
    );
  }

  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: request.method === "POST",
  });
  if (!resolved) {
    if (request.method === "GET") {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { authenticated: false, user: null },
          { status: 200, headers: SECURITY_HEADERS }
        )
      );
    }
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { authenticated: false, error: "Valid Google session token required." },
        { status: 401, headers: SECURITY_HEADERS }
      )
    );
  }

  try {
    const profileId = await ensureGoogleProfileRow(resolved.identity);
    const enrichedIdentity: VerifiedGoogleIdentity = {
      ...resolved.identity,
      email: profileId.includes("@") ? profileId : resolved.identity.email,
    };
    const bridgeToken = await issueGoogleBridgeToken(enrichedIdentity);
    const res = NextResponse.json(
      {
        authenticated: true,
        profile_id: profileId,
        user: {
          id: enrichedIdentity.googleUserId,
          email: enrichedIdentity.email,
          name: enrichedIdentity.displayName,
          image: enrichedIdentity.avatarUrl,
        },
        bridge_token: bridgeToken,
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
    if (bridgeToken) {
      attachGoogleBridgeCookie(res, bridgeToken);
    }
    return applyCorsHeaders(request, res);
  } catch (err) {
    const status =
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          authenticated: false,
          error: status === 403 ? "Forbidden." : "Could not establish Google session.",
        },
        { status, headers: SECURITY_HEADERS }
      )
    );
  }
}

export async function GET(request: NextRequest) {
  return handleSessionRequest(request);
}

export async function POST(request: NextRequest) {
  return handleSessionRequest(request);
}

export function DELETE(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  if (request.headers.get("x-requested-with") !== "HomeTheatreAI") {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Missing CSRF header." },
        { status: 403, headers: SECURITY_HEADERS }
      )
    );
  }
  const res = NextResponse.json({ ok: true }, { status: 200, headers: SECURITY_HEADERS });
  clearGoogleBridgeCookie(res);
  return applyCorsHeaders(request, res);
}
