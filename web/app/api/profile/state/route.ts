import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { createRateLimiter, getClientIp } from "@/lib/server/rateLimit";
import {
  attachGoogleBridgeCookie,
  issueGoogleBridgeToken,
  resolveRequestGoogleIdentity,
} from "@/lib/server/googleSessionBridge";
import {
  ensureGoogleProfileRow,
  mergeCentralProfileState,
  readCentralProfileState,
  sanitizeProfileStatePayload,
} from "@/lib/server/profileStateService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const stateRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 60,
});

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
  const rate = stateRateLimiter.check(getClientIp(request.headers));
  if (!rate.allowed) {
    return errorResponse(request, 429, "Rate limit reached. Please retry shortly.", {
      "Retry-After": String(rate.retryAfterSec),
    });
  }

  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: false,
  });
  if (!resolved) {
    return errorResponse(request, 401, "Valid Google session token required.");
  }

  try {
    const profileId = await ensureGoogleProfileRow(resolved.identity);
    const state = await readCentralProfileState(profileId);
    const res = NextResponse.json(state, { status: 200, headers: SECURITY_HEADERS });
    if (resolved.via === "neon_jwt") {
      const bridgeToken = await issueGoogleBridgeToken({
        ...resolved.identity,
        email: profileId.includes("@") ? profileId : resolved.identity.email,
      });
      if (bridgeToken) attachGoogleBridgeCookie(res, bridgeToken);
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
  const rate = stateRateLimiter.check(getClientIp(request.headers));
  if (!rate.allowed) {
    return errorResponse(request, 429, "Rate limit reached. Please retry shortly.", {
      "Retry-After": String(rate.retryAfterSec),
    });
  }

  const resolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  if (!resolved) {
    return errorResponse(request, 401, "Valid Google session token required.");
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
    const profileId = await ensureGoogleProfileRow(resolved.identity);
    const sanitized = sanitizeProfileStatePayload(rawBody);
    const updated = await mergeCentralProfileState(profileId, sanitized);
    const res = NextResponse.json(updated, { status: 200, headers: SECURITY_HEADERS });
    if (resolved.via === "neon_jwt") {
      const bridgeToken = await issueGoogleBridgeToken({
        ...resolved.identity,
        email: profileId.includes("@") ? profileId : resolved.identity.email,
      });
      if (bridgeToken) attachGoogleBridgeCookie(res, bridgeToken);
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
