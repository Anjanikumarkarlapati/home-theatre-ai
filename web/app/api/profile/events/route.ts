import { NextRequest, NextResponse } from "next/server";
import { neon } from "@neondatabase/serverless";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { enforceDistributedRateLimit } from "@/lib/server/distributedStore";
import {
  checkExpectedEmailGuard,
  checkExpectedLocalUserGuard,
  clearGoogleBridgeCookie,
  clearLocalSessionCookie,
  readBoundedJsonBody,
  resolveRequestGoogleIdentity,
  resolveRequestLocalIdentity,
} from "@/lib/server/googleSessionBridge";
import { ensureGoogleProfileRow } from "@/lib/server/profileStateService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_EVENT_TYPES = new Set([
  "rate",
  "like",
  "unlike",
  "dislike",
  "undislike",
  "watch",
  "unwatch",
  "ignore",
  "unignore",
  "dismiss",
  "watchlist_add",
  "watchlist_remove",
  "ott_launch",
  "search",
  "skip",
  "movie_open",
  "profile_info_update",
]);

const LEGACY_EVENT_TYPE_MAP: Record<string, string> = {
  watchlist: "watchlist_add",
  unwatchlist: "watchlist_remove",
};

const MAX_EVENTS_PER_BATCH = 200;
const MAX_META_BYTES = 4096;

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

interface SanitizedIncomingEvent {
  clientEventId: string;
  tmdbId: number;
  eventType: string;
  value: number | null;
  metaJson: string;
  eventTsIso: string;
}

function sanitizeIncomingEvents(rawEvents: unknown): {
  ok: true;
  events: SanitizedIncomingEvent[];
} | { ok: false; status: number; error: string } {
  if (!Array.isArray(rawEvents)) {
    return { ok: false, status: 400, error: "Expected an events array." };
  }
  const sliced = rawEvents.slice(0, MAX_EVENTS_PER_BATCH);
  const out: SanitizedIncomingEvent[] = [];
  const seen = new Set<string>();
  const nowMs = Date.now();

  for (let i = 0; i < sliced.length; i++) {
    const raw = sliced[i];
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const rawTypeRaw = String(rec.event_type ?? rec.type ?? "").trim().toLowerCase();
    const rawType = LEGACY_EVENT_TYPE_MAP[rawTypeRaw] ?? rawTypeRaw;
    if (!ALLOWED_EVENT_TYPES.has(rawType)) continue;

    const rawId = Number(rec.tmdb_id ?? rec.item_id ?? 0);
    const tmdbId = Number.isInteger(rawId) && rawId >= 0 && rawId <= 2_000_000_000 ? rawId : 0;

    const clientEventId = String(rec.client_event_id ?? "")
      .trim()
      .slice(0, 128);
    if (!clientEventId || seen.has(clientEventId)) continue;
    seen.add(clientEventId);

    const rawVal = rec.value;
    const numVal = typeof rawVal === "number" && Number.isFinite(rawVal) ? rawVal : null;

    const metaObj =
      rec.meta && typeof rec.meta === "object" && !Array.isArray(rec.meta)
        ? (rec.meta as Record<string, unknown>)
        : {};
    const metaJson = JSON.stringify(metaObj);
    if (Buffer.byteLength(metaJson, "utf8") > MAX_META_BYTES) {
      return { ok: false, status: 422, error: "Event metadata exceeds 4096 bytes." };
    }

    const rawTsVal = rec.occurred_at ?? rec.ts ?? rec.created_at ?? nowMs;
    let tsMs = nowMs;
    if (typeof rawTsVal === "string" && rawTsVal.trim()) {
      const asNum = Number(rawTsVal);
      if (Number.isFinite(asNum) && asNum > 0) {
        tsMs = asNum < 10_000_000_000 ? Math.round(asNum * 1000) : Math.round(asNum);
      } else {
        const parsedMs = Date.parse(rawTsVal);
        if (Number.isFinite(parsedMs) && parsedMs > 0) tsMs = Math.round(parsedMs);
      }
    } else if (typeof rawTsVal === "number" && Number.isFinite(rawTsVal) && rawTsVal > 0) {
      tsMs = rawTsVal < 10_000_000_000 ? Math.round(rawTsVal * 1000) : Math.round(rawTsVal);
    }

    out.push({
      clientEventId,
      tmdbId,
      eventType: rawType,
      value: numVal,
      metaJson,
      eventTsIso: new Date(tsMs).toISOString(),
    });
  }

  return { ok: true, events: out };
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "profile_events", 60, 60_000);
  const rlMeta = { limit: rate.limit, remaining: rate.remaining };
  if (!rate.allowed) {
    return errorResponse(
      request,
      429,
      "Rate limit reached. Please retry shortly.",
      { "Retry-After": String(rate.retryAfterSec) },
      rlMeta
    );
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

  const bounded = await readBoundedJsonBody(request, 256 * 1024);
  if (!bounded.ok) {
    return errorResponse(request, bounded.status, bounded.error, undefined, rlMeta);
  }

  const bodyObj =
    bounded.data && typeof bounded.data === "object"
      ? (bounded.data as Record<string, unknown>)
      : {};
  const sanitized = sanitizeIncomingEvents(bodyObj.events);
  if (!sanitized.ok) {
    return errorResponse(request, sanitized.status, sanitized.error, undefined, rlMeta);
  }

  if (sanitized.events.length === 0) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { ok: true, acked_ids: [], accepted: 0 },
        { status: 200, headers: SECURITY_HEADERS }
      ),
      { credentials: true, rateLimit: rlMeta }
    );
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return errorResponse(request, 503, "Database unavailable.", undefined, rlMeta);
  }

  try {
    const profileId = googleResolved
      ? await ensureGoogleProfileRow(googleResolved.identity)
      : localResolved!.identity.profileId;

    const sql = neon(databaseUrl);
    const clientIds = sanitized.events.map((e) => e.clientEventId);
    const tmdbIds = sanitized.events.map((e) => e.tmdbId);
    const types = sanitized.events.map((e) => e.eventType);
    const values = sanitized.events.map((e) => e.value);
    const metas = sanitized.events.map((e) => e.metaJson);
    const createdAts = sanitized.events.map((e) => e.eventTsIso);

    await sql`
      INSERT INTO public.user_events (
        profile_id, client_event_id, tmdb_id, event_type, value, meta, created_at
      )
      SELECT
        ${profileId},
        u.client_event_id,
        u.tmdb_id,
        u.event_type,
        u.value,
        u.meta,
        u.created_at
      FROM unnest(
        ${clientIds}::text[],
        ${tmdbIds}::int[],
        ${types}::text[],
        ${values}::double precision[],
        ${metas}::jsonb[],
        ${createdAts}::timestamptz[]
      ) AS u(client_event_id, tmdb_id, event_type, value, meta, created_at)
      ON CONFLICT (profile_id, client_event_id) WHERE client_event_id IS NOT NULL DO NOTHING
    `;

    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          ok: true,
          acked_ids: clientIds,
          accepted: clientIds.length,
        },
        { status: 200, headers: SECURITY_HEADERS }
      ),
      { credentials: true, rateLimit: rlMeta }
    );
  } catch {
    return errorResponse(request, 500, "Could not record profile events.", undefined, rlMeta);
  }
}
