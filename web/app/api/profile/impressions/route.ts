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

const MAX_IMPRESSIONS_PER_BATCH = 200;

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

interface SanitizedIncomingImpression {
  clientImpressionId: string;
  tmdbId: number;
  surface: string;
  position: number;
  dwellMs: number;
  clicked: boolean;
  shownAtIso: string;
  modelVersion: string;
  score: number | null;
  isExplore: boolean | null;
  propensity: number | null;
}

function parseTimestampIso(rawTsVal: unknown, fallbackMs: number): string {
  let tsMs = fallbackMs;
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
  return new Date(tsMs).toISOString();
}

function sanitizeIncomingImpressions(rawImpressions: unknown): {
  ok: true;
  impressions: SanitizedIncomingImpression[];
} | { ok: false; status: number; error: string } {
  if (!Array.isArray(rawImpressions)) {
    return { ok: false, status: 400, error: "Expected an impressions array." };
  }
  const sliced = rawImpressions.slice(0, MAX_IMPRESSIONS_PER_BATCH);
  const out: SanitizedIncomingImpression[] = [];
  const seen = new Set<string>();
  const nowMs = Date.now();

  for (let i = 0; i < sliced.length; i++) {
    const raw = sliced[i];
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const clientImpressionId = String(rec.client_impression_id ?? "")
      .trim()
      .slice(0, 128);
    if (!clientImpressionId || seen.has(clientImpressionId)) continue;

    const rawId = Number(rec.tmdb_id ?? rec.item_id ?? 0);
    if (!Number.isInteger(rawId) || rawId <= 0 || rawId > 2_000_000_000) continue;

    seen.add(clientImpressionId);
    const surface = String(rec.surface ?? "home").trim().slice(0, 64) || "home";
    const rawPos = Number(rec.position ?? 0);
    const position = Number.isInteger(rawPos) && rawPos >= 0 && rawPos <= 5000 ? rawPos : 0;
    const rawDwell = Number(rec.dwell_ms ?? 0);
    const dwellMs = Number.isFinite(rawDwell) && rawDwell >= 0 ? Math.min(3_600_000, Math.round(rawDwell)) : 0;
    const clicked = Boolean(rec.clicked);
    const modelVersion = String(rec.model_version ?? "client-taste-v1").trim().slice(0, 64) || "client-taste-v1";
    const score = typeof rec.score === "number" && Number.isFinite(rec.score) ? rec.score : null;
    const isExplore = typeof rec.is_explore === "boolean" ? rec.is_explore : null;
    const propensity =
      typeof rec.propensity === "number" && Number.isFinite(rec.propensity)
        ? Math.max(0, Math.min(1, rec.propensity))
        : null;

    out.push({
      clientImpressionId,
      tmdbId: rawId,
      surface,
      position,
      dwellMs,
      clicked,
      shownAtIso: parseTimestampIso(rec.shown_at ?? rec.ts ?? rec.created_at, nowMs),
      modelVersion,
      score,
      isExplore,
      propensity,
    });
  }

  return { ok: true, impressions: out };
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = await enforceDistributedRateLimit(request.headers, "profile_impressions", 60, 60_000);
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
  const sanitized = sanitizeIncomingImpressions(bodyObj.impressions);
  if (!sanitized.ok) {
    return errorResponse(request, sanitized.status, sanitized.error, undefined, rlMeta);
  }

  if (sanitized.impressions.length === 0) {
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
    const clientIds = sanitized.impressions.map((imp) => imp.clientImpressionId);
    const tmdbIds = sanitized.impressions.map((imp) => imp.tmdbId);
    const surfaces = sanitized.impressions.map((imp) => imp.surface);
    const positions = sanitized.impressions.map((imp) => imp.position);
    const dwellMss = sanitized.impressions.map((imp) => imp.dwellMs);
    const clickeds = sanitized.impressions.map((imp) => imp.clicked);
    const shownAts = sanitized.impressions.map((imp) => imp.shownAtIso);
    const modelVersions = sanitized.impressions.map((imp) => imp.modelVersion);
    const scores = sanitized.impressions.map((imp) => imp.score);
    const isExplores = sanitized.impressions.map((imp) => imp.isExplore);
    const propensities = sanitized.impressions.map((imp) => imp.propensity);

    await sql`
      INSERT INTO public.impressions (
        profile_id, client_impression_id, tmdb_id, surface, position,
        dwell_ms, clicked, shown_at, model_version, score, is_explore, propensity
      )
      SELECT
        ${profileId},
        u.client_impression_id,
        u.tmdb_id,
        u.surface,
        u.position,
        u.dwell_ms,
        u.clicked,
        u.shown_at,
        u.model_version,
        u.score,
        u.is_explore,
        u.propensity
      FROM unnest(
        ${clientIds}::text[],
        ${tmdbIds}::int[],
        ${surfaces}::text[],
        ${positions}::int[],
        ${dwellMss}::int[],
        ${clickeds}::boolean[],
        ${shownAts}::timestamptz[],
        ${modelVersions}::text[],
        ${scores}::double precision[],
        ${isExplores}::boolean[],
        ${propensities}::double precision[]
      ) AS u(
        client_impression_id, tmdb_id, surface, position,
        dwell_ms, clicked, shown_at, model_version, score, is_explore, propensity
      )
      ON CONFLICT (profile_id, client_impression_id) WHERE client_impression_id IS NOT NULL DO NOTHING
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
    return errorResponse(request, 500, "Could not record profile impressions.", undefined, rlMeta);
  }
}
