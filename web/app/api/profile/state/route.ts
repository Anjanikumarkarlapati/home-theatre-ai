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
  checkExpectedEmailGuard,
  checkExpectedLocalUserGuard,
  clearGoogleBridgeCookie,
  clearLocalSessionCookie,
  issueGoogleBridgeToken,
  issueLocalSessionToken,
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
  extraHeaders?: Record<string, string>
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
    { credentials: true }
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
  if (!rate.allowed) {
    return errorResponse(request, 429, "Rate limit reached. Please retry shortly.", {
      "Retry-After": String(rate.retryAfterSec),
    });
  }

  const googleResolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: false,
  });
  const localResolved = !googleResolved
    ? await resolveRequestLocalIdentity(request, { requireCsrfForCookie: false })
    : null;
  if (!googleResolved && !localResolved) {
    return errorResponse(request, 401, "Valid session token required.");
  }

  if (googleResolved) {
    const emailGuard = checkExpectedEmailGuard(request, googleResolved.identity.email);
    if (!emailGuard.ok) {
      const res = NextResponse.json(
        { error: "Account session mismatch. Please re-authenticate.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearGoogleBridgeCookie(res);
      return applyCorsHeaders(request, res, { credentials: true });
    }
  } else if (localResolved) {
    const userGuard = checkExpectedLocalUserGuard(request, localResolved.identity.username);
    if (!userGuard.ok) {
      const res = NextResponse.json(
        { error: "Local account session mismatch. Please sign in again.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearLocalSessionCookie(res);
      return applyCorsHeaders(request, res, { credentials: true });
    }
  }

  try {
    const profileId = googleResolved
      ? await ensureGoogleProfileRow(googleResolved.identity)
      : localResolved!.identity.profileId;
    const state = await readCentralProfileState(profileId);
    const res = NextResponse.json(state, { status: 200, headers: SECURITY_HEADERS });
    if (googleResolved && shouldRenewBridgeCookie(googleResolved.via, googleResolved.remainingSec)) {
      const bridgeToken = await issueGoogleBridgeToken({
        ...googleResolved.identity,
        email: profileId.includes("@") ? profileId : googleResolved.identity.email,
      });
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
        localResolved.identity.displayName
      );
      if (nextLocal) attachLocalSessionCookie(res, nextLocal);
    }
    return applyCorsHeaders(request, res, { credentials: true });
  } catch (err) {
    const status =
      typeof err === "object" && err !== null && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    return errorResponse(
      request,
      status,
      status === 503 ? "Database unavailable." : status === 403 ? "Forbidden." : "Could not load profile state."
    );
  }
}

export async function PUT(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "profile_state", 60, 60_000);
  if (!rate.allowed) {
    return errorResponse(request, 429, "Rate limit reached. Please retry shortly.", {
      "Retry-After": String(rate.retryAfterSec),
    });
  }

  const googleResolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  const localResolved = !googleResolved
    ? await resolveRequestLocalIdentity(request, { requireCsrfForCookie: true })
    : null;
  if (!googleResolved && !localResolved) {
    return errorResponse(request, 401, "Valid session token required.");
  }

  if (googleResolved) {
    const emailGuard = checkExpectedEmailGuard(request, googleResolved.identity.email);
    if (!emailGuard.ok) {
      const res = NextResponse.json(
        { error: "Account session mismatch. Please re-authenticate.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearGoogleBridgeCookie(res);
      return applyCorsHeaders(request, res, { credentials: true });
    }
  } else if (localResolved) {
    const userGuard = checkExpectedLocalUserGuard(request, localResolved.identity.username);
    if (!userGuard.ok) {
      const res = NextResponse.json(
        { error: "Local account session mismatch. Please sign in again.", code: "IDENTITY_MISMATCH" },
        { status: 409, headers: SECURITY_HEADERS }
      );
      clearLocalSessionCookie(res);
      return applyCorsHeaders(request, res, { credentials: true });
    }
  }

  let rawBody: unknown;
  try {
    const text = await request.text();
    if (text.length > 512 * 1024) {
      return errorResponse(request, 413, "Profile state payload is too large.");
    }
    rawBody = text ? JSON.parse(text) : {};
  } catch {
    return errorResponse(request, 400, "Invalid JSON payload.");
  }

  try {
    const profileId = googleResolved
      ? await ensureGoogleProfileRow(googleResolved.identity)
      : localResolved!.identity.profileId;
    const sanitized = sanitizeProfileStatePayload(rawBody);
    const updated = await mergeCentralProfileState(profileId, sanitized);
    const res = NextResponse.json(updated, { status: 200, headers: SECURITY_HEADERS });
    if (googleResolved && shouldRenewBridgeCookie(googleResolved.via, googleResolved.remainingSec)) {
      const bridgeToken = await issueGoogleBridgeToken({
        ...googleResolved.identity,
        email: profileId.includes("@") ? profileId : googleResolved.identity.email,
      });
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
        sanitized.displayName || localResolved.identity.displayName
      );
      if (nextLocal) attachLocalSessionCookie(res, nextLocal);
    }
    return applyCorsHeaders(request, res, { credentials: true });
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
            : "Could not save profile state."
    );
  }
}
