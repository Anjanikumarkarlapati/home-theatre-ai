import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";
import {
  attachGoogleBridgeCookie,
  attachLocalSessionCookie,
  BRIDGE_TTL_SEC,
  checkExpectedEmailGuard,
  checkExpectedLocalUserGuard,
  clearGoogleBridgeCookie,
  clearLocalSessionCookie,
  issueGoogleBridgeToken,
  issueLocalSessionToken,
  readBoundedJsonBody,
  resolveRequestGoogleIdentity,
  resolveRequestLocalIdentity,
  shouldRenewBridgeCookie,
} from "@/lib/server/googleSessionBridge";
import {
  ensureGoogleProfileRow,
  mergeCentralProfileState,
  readCentralProfileState,
  sanitizeProfileStatePayload,
} from "@/lib/server/profileStateService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Origin",
} as const;

function errorResponse(
  request: NextRequest,
  status: number,
  message: string,
  extraHeaders?: Record<string, string>,
  rateLimit?: { limit: number; remaining: number }
) {
  return applyCorsHeaders(
    request,
    NextResponse.json(
      { error: message },
      {
        status,
        headers: {
          ...SECURITY_HEADERS,
          ...(extraHeaders || {}),
        },
      }
    ),
    { credentials: true, rateLimit }
  );
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request, { credentials: true });
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "profile_state", 60, 60_000);
  const rlMeta = { limit: rate.limit, remaining: rate.remaining };
  if (!rate.allowed) {
    return errorResponse(request, 429, "Rate limit reached. Please retry shortly.", {
      "Retry-After": String(rate.retryAfterSec),
    }, rlMeta);
  }

  const googleResolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: false,
  });
  const localResolved = !googleResolved
    ? await resolveRequestLocalIdentity(request, { requireCsrfForCookie: false })
    : null;
  if (!googleResolved && !localResolved) {
    return errorResponse(request, 401, "Valid session token required.", undefined, rlMeta);
  }

  if (googleResolved) {
    const emailGuard = checkExpectedEmailGuard(request, googleResolved.identity.email);
    if (!emailGuard.ok) {
      const res = NextResponse.json(
        { error: "Account session mismatch. Please re-authenticate.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearGoogleBridgeCookie(res);
      return applyCorsHeaders(request, res, { credentials: true, rateLimit: rlMeta });
    }
  } else if (localResolved) {
    const userGuard = checkExpectedLocalUserGuard(request, localResolved.identity.username);
    if (!userGuard.ok) {
      const res = NextResponse.json(
        { error: "Local account session mismatch. Please sign in again.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearLocalSessionCookie(res);
      return applyCorsHeaders(request, res, { credentials: true, rateLimit: rlMeta });
    }
  }

  try {
    const profileId = googleResolved
      ? await ensureGoogleProfileRow(googleResolved.identity)
      : localResolved!.identity.profileId;
    const state = await readCentralProfileState(profileId);
    const res = NextResponse.json(state, { status: 200, headers: SECURITY_HEADERS });
    if (googleResolved && shouldRenewBridgeCookie(googleResolved.via, googleResolved.remainingSec)) {
      const bridgeToken = await issueGoogleBridgeToken(
        {
          ...googleResolved.identity,
          email: profileId.includes("@") ? profileId : googleResolved.identity.email,
        },
        BRIDGE_TTL_SEC,
        googleResolved.tokenVersion ?? 1
      );
      if (bridgeToken) attachGoogleBridgeCookie(res, bridgeToken);
    } else if (
      localResolved &&
      shouldRenewBridgeCookie(
        localResolved.via === "local_cookie" ? "bridge_cookie" : "local_bearer",
        localResolved.remainingSec
      )
    ) {
      const nextLocal = await issueLocalSessionToken(
        localResolved.identity.username,
        localResolved.identity.displayName,
        BRIDGE_TTL_SEC,
        localResolved.tokenVersion ?? 1
      );
      if (nextLocal) attachLocalSessionCookie(res, nextLocal);
    }
    return applyCorsHeaders(request, res, { credentials: true, rateLimit: rlMeta });
  } catch (err) {
    const status =
      typeof err === "object" && err !== null && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return errorResponse(
      request,
      status,
      status === 503 ? "Database unavailable." : status === 403 ? "Forbidden." : "Could not load profile state.",
      undefined,
      rlMeta
    );
  }
}

export async function PUT(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "profile_state", 60, 60_000);
  const rlMeta = { limit: rate.limit, remaining: rate.remaining };
  if (!rate.allowed) {
    return errorResponse(request, 429, "Rate limit reached. Please retry shortly.", {
      "Retry-After": String(rate.retryAfterSec),
    }, rlMeta);
  }

  const googleResolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  const localResolved = !googleResolved
    ? await resolveRequestLocalIdentity(request, { requireCsrfForCookie: true })
    : null;
  if (!googleResolved && !localResolved) {
    return errorResponse(request, 401, "Valid session token required.", undefined, rlMeta);
  }

  if (googleResolved) {
    const emailGuard = checkExpectedEmailGuard(request, googleResolved.identity.email);
    if (!emailGuard.ok) {
      const res = NextResponse.json(
        { error: "Account session mismatch. Please re-authenticate.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearGoogleBridgeCookie(res);
      return applyCorsHeaders(request, res, { credentials: true, rateLimit: rlMeta });
    }
  } else if (localResolved) {
    const userGuard = checkExpectedLocalUserGuard(request, localResolved.identity.username);
    if (!userGuard.ok) {
      const res = NextResponse.json(
        { error: "Local account session mismatch. Please sign in again.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearLocalSessionCookie(res);
      return applyCorsHeaders(request, res, { credentials: true, rateLimit: rlMeta });
    }
  }

  const bounded = await readBoundedJsonBody(request, 512 * 1024);
  if (!bounded.ok) {
    return errorResponse(
      request,
      bounded.status,
      bounded.status === 413 ? "Profile state payload is too large." : bounded.error,
      undefined,
      rlMeta
    );
  }
  const rawBody: unknown = bounded.data;

  try {
    const profileId = googleResolved
      ? await ensureGoogleProfileRow(googleResolved.identity)
      : localResolved!.identity.profileId;
    const sanitized = sanitizeProfileStatePayload(rawBody);
    const updated = await mergeCentralProfileState(profileId, sanitized);
    const res = NextResponse.json(updated, { status: 200, headers: SECURITY_HEADERS });
    if (googleResolved && shouldRenewBridgeCookie(googleResolved.via, googleResolved.remainingSec)) {
      const bridgeToken = await issueGoogleBridgeToken(
        {
          ...googleResolved.identity,
          email: profileId.includes("@") ? profileId : googleResolved.identity.email,
        },
        BRIDGE_TTL_SEC,
        googleResolved.tokenVersion ?? 1
      );
      if (bridgeToken) attachGoogleBridgeCookie(res, bridgeToken);
    } else if (
      localResolved &&
      shouldRenewBridgeCookie(
        localResolved.via === "local_cookie" ? "bridge_cookie" : "local_bearer",
        localResolved.remainingSec
      )
    ) {
      const nextLocal = await issueLocalSessionToken(
        localResolved.identity.username,
        sanitized.displayName || localResolved.identity.displayName,
        BRIDGE_TTL_SEC,
        localResolved.tokenVersion ?? 1
      );
      if (nextLocal) attachLocalSessionCookie(res, nextLocal);
    }
    return applyCorsHeaders(request, res, { credentials: true, rateLimit: rlMeta });
  } catch (err) {
    const status =
      typeof err === "object" && err !== null && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return errorResponse(
      request,
      status,
      status === 503
        ? "Database unavailable."
        : status === 403
          ? "Forbidden."
          : status === 409
            ? err instanceof Error
              ? err.message
              : "Blocked suspicious mass clear."
            : "Could not save profile state.",
      undefined,
      rlMeta
    );
  }
}
