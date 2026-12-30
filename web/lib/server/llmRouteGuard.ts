/**
 * Shared security guard for all cost-bearing Next.js LLM routes:
 * - Enforces allowlisted browser `Origin` OR a verified Google session/bridge JWT
 *   (blocks anonymous origin-less curl/bot quota burn).
 * - Checks Content-Length AND actual raw body byte length BEFORE JSON/formData parsing.
 * - Enforces distributed per-IP RPM limit + global daily Guest LLM budget via
 *   Redis REST -> Neon Postgres L2 -> bounded L1 memory map.
 */

import { type NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "./cors";
import { distributedIncrementWindow } from "./distributedStore";
import {
  resolveRequestGoogleIdentity,
  resolveRequestLocalIdentity,
} from "./googleSessionBridge";
import {
  getClientIp,
  getEphemeralRateLimitBlock,
  setEphemeralRateLimitBlock,
} from "./rateLimit";

const DEFAULT_DAILY_GUEST_CAP = 300;
const DAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MINUTE_WINDOW_MS = 60 * 1000;

export interface LlmGuardOptions {
  routeKey: string;
  maxBodyBytes: number;
  rpmLimit: number;
  dailyGuestCap?: number;
}

export type LlmGuardResult =
  | {
      ok: true;
      rawBytes: ArrayBuffer;
      authenticated: boolean;
      clientIp: string;
      rateLimit: { limit: number; remaining: number };
    }
  | { ok: false; response: NextResponse };

function utcDayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function guardErrorResponse(
  request: Request,
  status: number,
  error: string,
  extraHeaders?: Record<string, string>
): NextResponse {
  return applyCorsHeaders(
    request,
    NextResponse.json(
      { error },
      {
        status,
        headers: {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          ...(extraHeaders || {}),
        },
      }
    ),
    { credentials: false }
  );
}

async function resolveAnyAuthenticatedSession(
  request: NextRequest,
  requireCsrfForCookie: boolean
): Promise<boolean> {
  const google = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie,
  }).catch(() => null);
  if (google) return true;
  const local = await resolveRequestLocalIdentity(request, {
    requireCsrfForCookie,
  }).catch(() => null);
  return Boolean(local);
}

export async function withLlmAuthAndLimits(
  request: NextRequest,
  opts: LlmGuardOptions
): Promise<LlmGuardResult> {
  // 1. Origin allowlist OR authenticated Google/local session JWT/cookie
  //    (blocks anonymous origin-less CLI quota burn while honoring signed-in same-origin cookies & @username accounts)
  let authenticated = false;
  const hasOriginHeader = Boolean(request.headers.get("origin"));

  if (hasOriginHeader) {
    if (!isAllowedOrigin(request, { requireOrigin: true })) {
      return { ok: false, response: rejectDisallowedOrigin(request) };
    }
    authenticated = await resolveAnyAuthenticatedSession(request, true);
  } else {
    authenticated = await resolveAnyAuthenticatedSession(request, true);
    if (!authenticated) {
      return { ok: false, response: rejectDisallowedOrigin(request) };
    }
  }

  // 2. Pre-parse Content-Length check BEFORE hitting distributed rate-limit store
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null && contentLength.trim() !== "") {
    const parsedLen = Number(contentLength.trim());
    if (!Number.isInteger(parsedLen) || parsedLen < 0) {
      return { ok: false, response: guardErrorResponse(request, 400, "Invalid Content-Length header.") };
    }
    if (parsedLen > opts.maxBodyBytes) {
      return { ok: false, response: guardErrorResponse(request, 413, "Request payload is too large.") };
    }
  }

  // 3. L1 ephemeral DoS shield + distributed per-IP RPM check + shared daily Guest LLM quota cap
  const clientIp = getClientIp(request.headers);
  const rpmKey = `rl:${opts.routeKey}:${clientIp}`;
  const blockedUntil = getEphemeralRateLimitBlock(rpmKey);
  if (blockedUntil !== null) {
    const retryAfterSec = Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000));
    return {
      ok: false,
      response: guardErrorResponse(
        request,
        429,
        `Rate limit reached. Please wait ${retryAfterSec}s before retrying.`,
        {
          "Retry-After": String(retryAfterSec),
          "X-RateLimit-Limit": String(opts.rpmLimit),
          "X-RateLimit-Remaining": "0",
        }
      ),
    };
  }

  const dailyCap =
    opts.dailyGuestCap ??
    (Number(process.env.LLM_DAILY_GUEST_BUDGET) > 0
      ? Math.floor(Number(process.env.LLM_DAILY_GUEST_BUDGET))
      : DEFAULT_DAILY_GUEST_CAP);

  const [rpm, daily] = await Promise.all([
    distributedIncrementWindow(rpmKey, MINUTE_WINDOW_MS),
    !authenticated
      ? distributedIncrementWindow(`guest_daily:${utcDayKey()}`, DAY_WINDOW_MS)
      : Promise.resolve(null),
  ]);

  const remaining = Math.max(0, opts.rpmLimit - rpm.count);
  if (rpm.count > opts.rpmLimit) {
    setEphemeralRateLimitBlock(rpmKey, rpm.resetAtMs);
    const retryAfterSec = Math.max(1, Math.ceil((rpm.resetAtMs - Date.now()) / 1000));
    return {
      ok: false,
      response: guardErrorResponse(
        request,
        429,
        `Rate limit reached. Please wait ${retryAfterSec}s before retrying.`,
        {
          "Retry-After": String(retryAfterSec),
          "X-RateLimit-Limit": String(opts.rpmLimit),
          "X-RateLimit-Remaining": "0",
        }
      ),
    };
  }

  if (daily && daily.count > dailyCap) {
    const retryAfterSec = Math.max(60, Math.ceil((daily.resetAtMs - Date.now()) / 1000));
    return {
      ok: false,
      response: guardErrorResponse(
        request,
        429,
        "Daily Guest AI budget reached. Sign in with Google or try again tomorrow.",
        {
          "Retry-After": String(retryAfterSec),
          "X-RateLimit-Limit": String(opts.rpmLimit),
          "X-RateLimit-Remaining": String(remaining),
        }
      ),
    };
  }

  // 4. Streamed ArrayBuffer byte-length verification
  let rawBytes: ArrayBuffer;
  try {
    rawBytes = await request.arrayBuffer();
  } catch {
    return { ok: false, response: guardErrorResponse(request, 400, "Could not read request body.") };
  }
  if (rawBytes.byteLength > opts.maxBodyBytes) {
    return { ok: false, response: guardErrorResponse(request, 413, "Request payload is too large.") };
  }

  return {
    ok: true,
    rawBytes,
    authenticated,
    clientIp,
    rateLimit: { limit: opts.rpmLimit, remaining },
  };
}

export function parseJsonBytes(rawBytes: ArrayBuffer): Record<string, unknown> | null {
  try {
    const text = new TextDecoder("utf-8").decode(rawBytes);
    if (!text.trim()) return null;
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
