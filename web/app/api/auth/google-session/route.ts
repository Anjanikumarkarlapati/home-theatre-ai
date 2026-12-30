import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  attachGoogleBridgeCookie,
  BRIDGE_TTL_SEC,
  bumpProfileTokenVersion,
  checkExpectedEmailGuard,
  clearGoogleBridgeCookie,
  CROSS_ORIGIN_BEARER_TTL_SEC,
  getProfileTokenVersion,
  issueGoogleBridgeToken,
  resolveRequestGoogleIdentity,
} from "@/lib/server/googleSessionBridge";
import {
  ensureGoogleProfileRow,
  type VerifiedGoogleIdentity,
} from "@/lib/server/profileStateService";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  const rate = await enforceDistributedRateLimit(request.headers, "google_session", 60, 60_000);
  const rlOpts = { credentials: true, rateLimit: { limit: rate.limit, remaining: rate.remaining } };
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
      rlOpts
    );
  }

  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  if (resolved) {
    const emailGuard = checkExpectedEmailGuard(request, resolved.identity.email);
    if (!emailGuard.ok) {
      const res = NextResponse.json(
        { authenticated: false, code: "IDENTITY_MISMATCH", error: "Account session mismatch." },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearGoogleBridgeCookie(res);
      return applyCorsHeaders(request, res, rlOpts);
    }
  }
  if (!resolved) {
    if (request.method === "GET") {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { authenticated: false, user: null },
          { status: 200, headers: SECURITY_HEADERS }
        ),
        rlOpts
      );
    }
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { authenticated: false, error: "Valid Google session token required." },
        { status: 401, headers: SECURITY_HEADERS }
      ),
      rlOpts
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
    const tokenVersion = (await getProfileTokenVersion(profileId)) ?? 1;
    const bridgeToken = await issueGoogleBridgeToken(
      enrichedIdentity,
      BRIDGE_TTL_SEC,
      tokenVersion
    );
    if (!bridgeToken) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { authenticated: false, error: "Session bridge secret not configured." },
          { status: 500, headers: SECURITY_HEADERS }
        ),
        rlOpts
      );
    }
    const shortBridgeToken = isCrossOriginReq
      ? await issueGoogleBridgeToken(enrichedIdentity, CROSS_ORIGIN_BEARER_TTL_SEC, tokenVersion)
      : null;
    if (isCrossOriginReq && !shortBridgeToken) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { authenticated: false, error: "Session bridge secret not configured." },
          { status: 500, headers: SECURITY_HEADERS }
        ),
        rlOpts
      );
    }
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
    attachGoogleBridgeCookie(res, bridgeToken);
    return applyCorsHeaders(request, res, rlOpts);
  } catch (err) {
    const rawStatus =
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    const status = rawStatus >= 400 && rawStatus <= 599 ? Math.floor(rawStatus) : 500;
    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          authenticated: false,
          error: status === 403 ? "Forbidden." : "Could not establish Google session.",
        },
        { status, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }
}

export async function GET(request: NextRequest) {
  return handleSessionRequest(request);
}

export async function POST(request: NextRequest) {
  return handleSessionRequest(request);
}

export async function DELETE(request: NextRequest) {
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
  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  if (resolved?.identity?.email) {
    await bumpProfileTokenVersion(resolved.identity.email);
  }
  const res = NextResponse.json({ ok: true }, { status: 200, headers: SECURITY_HEADERS });
  clearGoogleBridgeCookie(res);
  return applyCorsHeaders(request, res, { credentials: true });
}
