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
  return handleCorsPreflight(request, { credentials: true });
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
      ),
      { credentials: true }
    );
  }

  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  if (!resolved) {
    if (request.method === "GET") {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { authenticated: false, user: null },
          { status: 200, headers: SECURITY_HEADERS }
        ),
        { credentials: true }
      );
    }
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { authenticated: false, error: "Valid Google session token required." },
        { status: 401, headers: SECURITY_HEADERS }
      ),
      { credentials: true }
    );
  }

  try {
    const profileId = await ensureGoogleProfileRow(resolved.identity);
    const enrichedIdentity: VerifiedGoogleIdentity = {
      ...resolved.identity,
      email: profileId.includes("@") ? profileId : resolved.identity.email,
    };
    const isCrossOriginReq = (() => {
      const origin = request.headers.get("origin");
      if (!origin) return false;
      try {
        return new URL(origin).origin !== new URL(request.url).origin;
      } catch {
        return false;
      }
    })();
    const bridgeToken = await issueGoogleBridgeToken(enrichedIdentity);
    const shortBridgeToken = isCrossOriginReq
      ? await issueGoogleBridgeToken(enrichedIdentity, 900)
      : null;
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
        ...(shortBridgeToken ? { bridge_token: shortBridgeToken } : {}),
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
    if (bridgeToken) {
      attachGoogleBridgeCookie(res, bridgeToken);
    }
    return applyCorsHeaders(request, res, { credentials: true });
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
      ),
      { credentials: true }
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
      ),
      { credentials: true }
    );
  }
  const res = NextResponse.json({ ok: true }, { status: 200, headers: SECURITY_HEADERS });
  clearGoogleBridgeCookie(res);
  return applyCorsHeaders(request, res, { credentials: true });
}
