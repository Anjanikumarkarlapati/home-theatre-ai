/**
 * Authenticated Idempotent Profile Delta Endpoint.
 *
 * Accepts compact incremental mutations (rating, like, dislike, watched, watchlist,
 * abandoned, ott_import) and broadcasts a monotonic `sync_rev` bump to all connected
 * devices via the real-time SSE hub.
 */

import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";
import {
  readBoundedJsonBody,
  resolveRequestGoogleIdentity,
  resolveRequestLocalIdentity,
} from "@/lib/server/googleSessionBridge";
import {
  ensureGoogleProfileRow,
  mergeCentralProfileState,
  sanitizeProfileStatePayload,
} from "@/lib/server/profileStateService";
import { bumpProfileSyncRev } from "@/lib/server/realtimeHub";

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

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "profile_deltas", 90, 60_000);
  const rlOpts = { credentials: true, rateLimit: { limit: rate.limit, remaining: rate.remaining } };
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Rate limit reached. Please retry shortly." },
        { status: 429, headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) } }
      ),
      rlOpts
    );
  }

  const googleResolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: true,
  });
  const localResolved = !googleResolved
    ? await resolveRequestLocalIdentity(request, { requireCsrfForCookie: true })
    : null;
  if (!googleResolved && !localResolved) {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Valid session required." }, { status: 401, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }

  const bounded = await readBoundedJsonBody(request, 256 * 1024);
  if (!bounded.ok || !bounded.data || typeof bounded.data !== "object" || Array.isArray(bounded.data)) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: bounded.ok ? "Invalid JSON body." : bounded.error },
        { status: bounded.ok ? 400 : bounded.status, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }

  const raw = bounded.data as Record<string, unknown>;
  const deviceId = typeof raw.deviceId === "string" ? raw.deviceId.trim().slice(0, 64) : undefined;

  let profileId: string;
  try {
    profileId = googleResolved
      ? await ensureGoogleProfileRow(googleResolved.identity)
      : localResolved!.identity.profileId;
  } catch {
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: "Could not resolve profile." }, { status: 503, headers: SECURITY_HEADERS }),
      rlOpts
    );
  }

  // Allow merging incremental state changes via the same atomic Neon merge service
  const sanitized = sanitizeProfileStatePayload({
    ...raw,
    syncMode: raw.syncMode === "authoritative" ? "authoritative" : "merge",
  });

  try {
    const updated = await mergeCentralProfileState(profileId, sanitized);
    const revSignal = await bumpProfileSyncRev(profileId, {
      sourceDevice: deviceId,
      explicitRev: updated.sync_rev,
    });
    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          ok: true,
          profile_id: profileId,
          sync_rev: revSignal.syncRev,
          updated_at: revSignal.updatedAt,
        },
        { status: 200, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  } catch (err) {
    // Even if DATABASE_URL isn't configured in a local preview, still bump distributed sync_rev
    const status =
      typeof err === "object" && err !== null && "status" in err && typeof (err as { status?: unknown }).status === "number"
        ? (err as { status: number }).status
        : 500;
    if (status === 409) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { error: err instanceof Error ? err.message : "Blocked suspicious mass clear." },
          { status: 409, headers: SECURITY_HEADERS }
        ),
        rlOpts
      );
    }
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: status === 503 ? "Database unavailable." : "Could not persist profile delta." },
        { status, headers: SECURITY_HEADERS }
      ),
      rlOpts
    );
  }
}
