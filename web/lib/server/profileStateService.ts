/**
 * Server-side Neon Auth JWT verification & non-destructive Neon Postgres profile state service.
 *
 * Security invariants:
 * - Verifies Google/Neon Auth JWTs cryptographically via remote JWKS (asymmetric algs only).
 * - Never trusts client-supplied `profile_id`; always derives the canonical lowercase Google email
 *   primary key from the verified JWT (+ `neon_auth."user"` fallback when JWT omits `email`).
 * - Hard-blocks `^guest[-_]` IDs from ever reading or writing central Neon storage.
 * - Uses 100% parameterized SQL via `@neondatabase/serverless` tagged templates.
 * - Supports `syncMode: "merge"` (non-destructive initial login hydration) and
 *   `syncMode: "authoritative"` (authenticated user mutations, including deletions/un-watching).
 * - Never exposes DATABASE_URL, SQL details, stack traces, or tokens in responses or errors.
 */

import { createHash } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { bumpProfileSyncRev, readProfileSyncRev } from "./realtimeHub";

const GUEST_ID_RE = /^guest[-_]/i;
const MAX_COLLECTION_ITEMS = 500;
const ALLOWED_ALGS = ["RS256", "ES256", "EdDSA"];

export interface VerifiedGoogleIdentity {
  googleUserId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
}

export interface SanitizedInProgress {
  movie_id: number;
  platform: string;
  launched_at: number;
}

export interface SanitizedCustomItem {
  id: number;
  added_at: number;
  payload: Record<string, unknown>;
}

export interface SanitizedPendingShare {
  id: string;
  url: string;
  source_host: string;
  raw_text: string;
  title: string;
  extracted_candidate: string;
  note: string;
  created_at: number;
}

export type ProfileSyncMode = "merge" | "authoritative";

export interface SanitizedProfileStatePayload {
  syncMode: ProfileSyncMode;
  confirmMassClear: boolean;
  displayName?: string;
  ratings: Record<string, number>;
  ratingTs: Record<string, number>;
  likes: number[];
  dislikes: number[];
  ignored: number[];
  watched: number[];
  watchlist: number[];
  abandoned?: number[];
  ottImportMeta?: Record<string, unknown>;
  inProgress: SanitizedInProgress[];
  customItems: SanitizedCustomItem[];
  pendingShares: SanitizedPendingShare[];
  addons: string[];
}

export interface ProfileCollectionCounts {
  ratings: number;
  watchlist: number;
  watched: number;
  likes?: number;
  dislikes?: number;
  ignored?: number;
  inProgress?: number;
  customItems?: number;
  pendingShares?: number;
}

const MASS_WIPE_THRESHOLD = 3;

export const DURABLE_WIPE_GUARD_KEYS = ["ratings", "watchlist", "watched"] as const;

/**
 * Circuit breaker blocking silent mass wipes on durable user collections
 * (ratings, watchlist, watched) when server holds >= 3 items unless explicitly confirmed.
 * Transient queues (inProgress, pendingShares, likes/dislikes/ignored) may legitimately
 * clear to 0 without triggering HTTP 409.
 */
export function detectSuspiciousMassWipe(
  existing: ProfileCollectionCounts,
  incoming: ProfileCollectionCounts,
  confirmMassClear: boolean
): string | null {
  if (confirmMassClear) return null;
  for (const key of DURABLE_WIPE_GUARD_KEYS) {
    if ((existing[key] ?? 0) >= MASS_WIPE_THRESHOLD && (incoming[key] ?? 0) === 0) {
      return `Refusing to clear all ${key} (${existing[key]} -> 0) without explicit confirmation.`;
    }
  }
  return null;
}

export interface CentralProfileStateResponse extends Omit<SanitizedProfileStatePayload, "syncMode" | "confirmMassClear"> {
  profile_id: string;
  account_type: "google" | "household";
  storage_scope: "neon_central";
  last_synced_at: string | null;
  sync_rev?: number;
}

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function getNeonAuthBaseUrl(): string {
  const raw = (process.env.NEON_AUTH_URL || process.env.NEXT_PUBLIC_NEON_AUTH_URL || "")
    .trim()
    .replace(/\/+$/, "");
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) return "";
    if (parsed.protocol === "https:") return raw;
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
    ) {
      return raw;
    }
    return "";
  } catch {
    return "";
  }
}

export function getJwksUrl(): string {
  const explicit = (process.env.NEON_AUTH_JWKS_URL || "").trim().replace(/\/+$/, "");
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        return explicit;
      }
    } catch {
      return "";
    }
  }
  const base = getNeonAuthBaseUrl();
  return base ? `${base}/.well-known/jwks.json` : "";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeCanonicalGoogleEmail(raw?: string | null): string {
  const val = String(raw || "").trim().toLowerCase();
  if (val.length < 3 || val.length > 254) return "";
  if (GUEST_ID_RE.test(val)) return "";
  return EMAIL_RE.test(val) ? val : "";
}

export function deriveCanonicalGoogleProfileId(
  googleUserId: string,
  email?: string | null
): string {
  const canonicalEmail = normalizeCanonicalGoogleEmail(email);
  if (canonicalEmail) return canonicalEmail;

  const userIdAsEmail = normalizeCanonicalGoogleEmail(googleUserId);
  if (userIdAsEmail) return userIdAsEmail;

  const compact = googleUserId.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (compact.length >= 16) {
    return `g_${compact.slice(0, 16)}`;
  }
  const hash = createHash("sha256").update(googleUserId).digest("hex").slice(0, 16);
  return `g_${hash}`;
}

function getExpectedNeonAuthIssuers(): string[] | undefined {
  let base = getNeonAuthBaseUrl();
  if (!base) {
    const jwks = getJwksUrl();
    if (!jwks) return undefined;
    const marker = "/.well-known/jwks.json";
    if (jwks.toLowerCase().endsWith(marker)) {
      base = jwks.slice(0, -marker.length).replace(/\/+$/, "");
    } else {
      try {
        base = new URL(jwks).origin;
      } catch {
        return undefined;
      }
    }
  }
  try {
    const origin = new URL(base).origin;
    return base === origin ? [origin] : [base, origin];
  } catch {
    return [base];
  }
}

export async function verifyNeonAuthBearerToken(
  authHeader: string | null
): Promise<VerifiedGoogleIdentity | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token.length > 8192) return null;

  const jwksUrl = getJwksUrl();
  if (!jwksUrl) return null;

  let jwks = jwksCache.get(jwksUrl);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(jwksUrl));
    jwksCache.set(jwksUrl, jwks);
  }

  try {
    const expectedIssuers = getExpectedNeonAuthIssuers();
    const expectedAudience = (process.env.NEON_AUTH_AUDIENCE || "").trim();
    const { payload } = await jwtVerify(token, jwks, {
      algorithms: ALLOWED_ALGS,
      requiredClaims: ["sub", "exp"],
      ...(expectedIssuers ? { issuer: expectedIssuers } : {}),
      ...(expectedAudience ? { audience: expectedAudience } : {}),
    });
    const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
    if (!sub || GUEST_ID_RE.test(sub)) return null;

    const email = normalizeCanonicalGoogleEmail(typeof payload.email === "string" ? payload.email : "");
    if (email && payload.email_verified !== true) return null;
    const rawName = typeof payload.name === "string" ? payload.name.trim() : "";
    const displayName = (rawName || email.split("@")[0] || "Viewer").slice(0, 64);
    const rawPic = typeof payload.picture === "string" ? payload.picture.trim() : "";
    const avatarUrl = rawPic.startsWith("https://") ? rawPic.slice(0, 500) : null;

    return {
      googleUserId: sub,
      email,
      displayName,
      avatarUrl,
    };
  } catch {
    return null;
  }
}

function toPosInt(value: unknown): number | null {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(num) || num <= 0 || num > 2_000_000_000) return null;
  return num;
}

function toTimestampMs(value: unknown, fallbackMs: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallbackMs;
  // Normalize epoch seconds to ms if obviously in seconds (< year 2001 in ms)
  return num < 10_000_000_000 ? Math.round(num * 1000) : Math.round(num);
}

function sanitizeIdList(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of raw) {
    const id = toPosInt(item);
    if (id !== null && !seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length >= MAX_COLLECTION_ITEMS) break;
    }
  }
  return out;
}

export function sanitizeProfileStatePayload(rawBody: unknown): SanitizedProfileStatePayload {
  const body = rawBody && typeof rawBody === "object" ? (rawBody as Record<string, unknown>) : {};
  const nowMs = Date.now();

  const ratings: Record<string, number> = {};
  const ratingTs: Record<string, number> = {};
  if (body.ratings && typeof body.ratings === "object") {
    const rawTs = body.ratingTs && typeof body.ratingTs === "object"
      ? (body.ratingTs as Record<string, unknown>)
      : {};
    let count = 0;
    for (const [k, v] of Object.entries(body.ratings as Record<string, unknown>)) {
      const mid = toPosInt(k);
      const stars = typeof v === "number" ? v : Number(v);
      if (mid === null || !Number.isInteger(stars) || stars < 1 || stars > 5) continue;
      const key = String(mid);
      ratings[key] = stars;
      ratingTs[key] = toTimestampMs(rawTs[k], nowMs);
      count += 1;
      if (count >= MAX_COLLECTION_ITEMS) break;
    }
  }

  const inProgress: SanitizedInProgress[] = [];
  if (Array.isArray(body.inProgress)) {
    for (const entry of body.inProgress.slice(0, MAX_COLLECTION_ITEMS)) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const mid = toPosInt(rec.movie_id ?? rec.movieId ?? rec.id);
      if (mid === null) continue;
      const platform = String(rec.platform || "OTT").trim().slice(0, 64) || "OTT";
      inProgress.push({
        movie_id: mid,
        platform,
        launched_at: toTimestampMs(rec.launched_at ?? rec.launchedAt ?? rec.ts, nowMs),
      });
    }
  }

  const customItems: SanitizedCustomItem[] = [];
  if (Array.isArray(body.customItems)) {
    for (const entry of body.customItems.slice(0, MAX_COLLECTION_ITEMS)) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const mid = toPosInt(rec.id ?? rec.tmdb_id);
      if (mid === null) continue;
      customItems.push({
        id: mid,
        added_at: toTimestampMs(rec.added_at ?? rec.addedAt, nowMs),
        payload: rec,
      });
    }
  }

  const pendingShares: SanitizedPendingShare[] = [];
  if (Array.isArray(body.pendingShares)) {
    for (const entry of body.pendingShares.slice(0, MAX_COLLECTION_ITEMS)) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const url = typeof rec.url === "string" ? rec.url.trim().slice(0, 500) : "";
      if (!url.startsWith("https://")) continue;
      const id = String(rec.id || createHash("sha256").update(url).digest("hex").slice(0, 16))
        .trim()
        .slice(0, 64);
      const sourceHost = String(rec.source_host ?? rec.sourceHost ?? "social").trim().slice(0, 80) || "social";
      pendingShares.push({
        id,
        url,
        source_host: sourceHost,
        raw_text: String(rec.raw_text ?? rec.rawText ?? "").slice(0, 600),
        title: String(rec.title ?? "").slice(0, 200),
        extracted_candidate: String(rec.extracted_candidate ?? rec.extractedCandidate ?? "").slice(0, 200),
        note: String(rec.note ?? "").slice(0, 200),
        created_at: toTimestampMs(rec.created_at ?? rec.createdAt, nowMs),
      });
    }
  }

  const addons: string[] = [];
  if (Array.isArray(body.addons)) {
    const seen = new Set<string>();
    for (const rawAddon of body.addons) {
      const label = String(rawAddon || "").trim().slice(0, 80);
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      addons.push(label);
      if (addons.length >= 100) break;
    }
  }

  const syncMode: ProfileSyncMode =
    body.syncMode === "authoritative" ? "authoritative" : "merge";
  const confirmMassClear = body.confirmMassClear === true;
  const rawDisplayName =
    typeof body.displayName === "string"
      ? body.displayName.replace(/[\u0000-\u001F\u007F]/g, " ").trim().replace(/\s+/g, " ").slice(0, 40)
      : "";
  const displayName = rawDisplayName.length >= 2 ? rawDisplayName : undefined;

  const abandoned = sanitizeIdList(body.abandoned);
  let ottImportMeta: Record<string, unknown> | undefined;
  if (body.ottImportMeta && typeof body.ottImportMeta === "object" && !Array.isArray(body.ottImportMeta)) {
    const cleanMeta: Record<string, unknown> = {};
    let entries = 0;
    for (const [provider, val] of Object.entries(body.ottImportMeta as Record<string, unknown>)) {
      if (entries >= 12) break;
      const key = provider.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 32);
      if (!key || !val || typeof val !== "object" || Array.isArray(val)) continue;
      const rec = val as Record<string, unknown>;
      cleanMeta[key] = {
        lastImportedAt: toTimestampMs(rec.lastImportedAt, nowMs),
        matchedCount: Math.max(0, Math.min(5000, Math.floor(Number(rec.matchedCount) || 0))),
        sourceMode: String(rec.sourceMode || "export").slice(0, 24),
        ...(typeof rec.handle === "string" && rec.handle.trim()
          ? { handle: rec.handle.trim().slice(0, 64) }
          : {}),
      };
      entries += 1;
    }
    if (Object.keys(cleanMeta).length > 0) {
      ottImportMeta = cleanMeta;
    }
  }

  return {
    syncMode,
    confirmMassClear,
    ...(displayName ? { displayName } : {}),
    ratings,
    ratingTs,
    likes: sanitizeIdList(body.likes),
    dislikes: sanitizeIdList(body.dislikes),
    ignored: sanitizeIdList(body.ignored),
    watched: sanitizeIdList(body.watched),
    watchlist: sanitizeIdList(body.watchlist),
    ...(abandoned.length > 0 ? { abandoned } : {}),
    ...(ottImportMeta ? { ottImportMeta } : {}),
    inProgress,
    customItems,
    pendingShares,
    addons,
  };
}

function getSql() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw Object.assign(new Error("DATABASE_URL is not configured."), { status: 503 });
  }
  return neon(databaseUrl);
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return (parts[0]?.slice(0, 2) || "GV").toUpperCase();
}

export async function ensureGoogleProfileRow(identity: VerifiedGoogleIdentity): Promise<string> {
  const sql = getSql();
  let resolvedEmail = normalizeCanonicalGoogleEmail(identity.email);
  let resolvedName = identity.displayName;
  let resolvedAvatar = identity.avatarUrl;

  if (!resolvedEmail) {
    try {
      const authRows = (await sql`
        SELECT email, name, image, "emailVerified" AS email_verified
        FROM neon_auth."user"
        WHERE id::text = ${identity.googleUserId}
        LIMIT 1
      `) as Array<{
        email?: string | null;
        name?: string | null;
        image?: string | null;
        email_verified?: boolean | null;
      }>;
      if (authRows.length > 0) {
        if (authRows[0].email_verified === true) {
          resolvedEmail = normalizeCanonicalGoogleEmail(authRows[0].email);
        }
        if (!resolvedName || resolvedName === "Viewer") {
          const authName = String(authRows[0].name || "").trim();
          if (authName) resolvedName = authName.slice(0, 64);
        }
        if (!resolvedAvatar && typeof authRows[0].image === "string" && authRows[0].image.startsWith("https://")) {
          resolvedAvatar = authRows[0].image.trim().slice(0, 500);
        }
      }
    } catch {
      // neon_auth."user" may be unavailable in isolated test mocks; fall back safely
    }
  }

  const canonicalId = deriveCanonicalGoogleProfileId(identity.googleUserId, resolvedEmail);

  const existing = (resolvedEmail
    ? await sql`
        SELECT id, google_email
        FROM public.profiles
        WHERE id = ${resolvedEmail}
           OR lower(google_email) = ${resolvedEmail}
           OR google_user_id = ${identity.googleUserId}
        ORDER BY (id = ${resolvedEmail}) DESC, created_at ASC
        LIMIT 1
      `
    : await sql`
        SELECT id, google_email
        FROM public.profiles
        WHERE google_user_id = ${identity.googleUserId}
        LIMIT 1
      `) as Array<{ id: string; google_email?: string | null }>;

  if (existing.length > 0 && existing[0].id) {
    const foundId = String(existing[0].id);
    if (GUEST_ID_RE.test(foundId)) {
      throw Object.assign(new Error("Guest profiles cannot access central Neon storage."), { status: 403 });
    }
    if (resolvedEmail && foundId !== resolvedEmail) {
      await sql.transaction([
        sql`DELETE FROM public.profile_sessions WHERE profile_id = ${foundId}`,
        sql`
          UPDATE public.profiles
          SET id = ${resolvedEmail},
              google_email = ${resolvedEmail},
              google_user_id = ${identity.googleUserId},
              account_type = 'google',
              auth_provider = 'google',
              password_hash = NULL,
              password_updated_at = NULL,
              token_version = COALESCE(token_version, 1) + 1,
              avatar_url = COALESCE(${resolvedAvatar}, avatar_url),
              google_linked_at = COALESCE(google_linked_at, now()),
              last_synced_at = now(),
              updated_at = now()
          WHERE id = ${foundId}
        `,
      ]);
      return resolvedEmail;
    }
    await sql`
      UPDATE public.profiles
      SET google_user_id = COALESCE(${identity.googleUserId}, google_user_id),
          avatar_url = COALESCE(${resolvedAvatar}, avatar_url),
          last_synced_at = now(),
          updated_at = now()
      WHERE id = ${foundId}
    `;
    return foundId;
  }

  const initials = initialsOf(resolvedName);
  const inserted = (await sql`
    INSERT INTO public.profiles (
      id, display_name, avatar_initials, account_type, auth_provider,
      google_user_id, google_email, avatar_url, google_linked_at, last_synced_at
    )
    VALUES (
      ${canonicalId}, ${resolvedName}, ${initials}, 'google', 'google',
      ${identity.googleUserId}, ${resolvedEmail || null}, ${resolvedAvatar}, now(), now()
    )
    ON CONFLICT (id) DO UPDATE
    SET google_user_id = EXCLUDED.google_user_id,
        display_name = CASE
          WHEN COALESCE((public.profiles.custom_data->>'username_customized')::boolean, false) = true
            THEN public.profiles.display_name
          ELSE COALESCE(NULLIF(public.profiles.display_name, ''), EXCLUDED.display_name)
        END,
        avatar_url = COALESCE(EXCLUDED.avatar_url, public.profiles.avatar_url),
        last_synced_at = now(),
        updated_at = now()
    RETURNING id
  `) as Array<{ id: string }>;

  return String(inserted[0].id);
}

export async function readCentralProfileState(profileId: string): Promise<CentralProfileStateResponse> {
  if (GUEST_ID_RE.test(profileId)) {
    throw Object.assign(new Error("Guest profiles are device-local only."), { status: 403 });
  }
  const sql = getSql();

  const [profRows, ratingRows, listRows, progressRows, shareRows, customRows, addonRows] =
    await Promise.all([
      sql`SELECT id, COALESCE(account_type, 'google') AS account_type, last_synced_at, custom_data FROM public.profiles WHERE id = ${profileId} LIMIT 1`,
      sql`SELECT tmdb_id, stars, EXTRACT(EPOCH FROM COALESCE(rated_at, updated_at, now())) * 1000 AS ts_ms FROM public.profile_ratings WHERE profile_id = ${profileId}`,
      sql`SELECT tmdb_id, list_type FROM public.profile_movie_lists WHERE profile_id = ${profileId} AND list_type IN ('like', 'dislike', 'ignored', 'watched', 'watchlist')`,
      sql`SELECT tmdb_id, platform, EXTRACT(EPOCH FROM launched_at) * 1000 AS launched_ms FROM public.profile_in_progress WHERE profile_id = ${profileId} ORDER BY launched_at DESC`,
      sql`SELECT id, url, source_host, raw_text, title, extracted_candidate, note, EXTRACT(EPOCH FROM created_at) * 1000 AS created_ms FROM public.profile_pending_shares WHERE profile_id = ${profileId} ORDER BY created_at DESC`,
      sql`SELECT tmdb_id, payload, EXTRACT(EPOCH FROM added_at) * 1000 AS added_ms FROM public.custom_items WHERE profile_id = ${profileId} ORDER BY added_at DESC`,
      sql`SELECT addon_label FROM public.profile_addons WHERE profile_id = ${profileId} ORDER BY addon_label ASC`,
    ]);

  const prof = (profRows as Array<{
    id: string;
    account_type: string;
    last_synced_at: string | Date | null;
    custom_data?: Record<string, unknown> | null;
  }>)[0];
  if (!prof) {
    throw Object.assign(new Error("Profile not found."), { status: 404 });
  }

  const ratings: Record<string, number> = {};
  const ratingTs: Record<string, number> = {};
  for (const r of ratingRows as Array<{ tmdb_id: number; stars: number; ts_ms: number | string }>) {
    const key = String(r.tmdb_id);
    ratings[key] = Number(r.stars);
    ratingTs[key] = Math.round(Number(r.ts_ms) || Date.now());
  }

  const lists: Record<string, number[]> = {
    like: [],
    dislike: [],
    ignored: [],
    watched: [],
    watchlist: [],
  };
  for (const r of listRows as Array<{ tmdb_id: number; list_type: string }>) {
    if (lists[r.list_type]) lists[r.list_type].push(Number(r.tmdb_id));
  }

  const lastSynced =
    prof.last_synced_at instanceof Date
      ? prof.last_synced_at.toISOString()
      : prof.last_synced_at
        ? String(prof.last_synced_at)
        : null;

  const customData =
    prof.custom_data && typeof prof.custom_data === "object" && !Array.isArray(prof.custom_data)
      ? prof.custom_data
      : {};
  const storedAbandoned = sanitizeIdList(customData.abandoned);
  const storedOttMeta =
    customData.ott_import_meta &&
    typeof customData.ott_import_meta === "object" &&
    !Array.isArray(customData.ott_import_meta)
      ? (customData.ott_import_meta as Record<string, unknown>)
      : undefined;
  const dbRev = Number(customData.sync_rev) || 0;
  const hubRev = (await readProfileSyncRev(profileId).catch(() => ({ syncRev: 0 }))).syncRev;
  const syncRev = Math.max(dbRev, hubRev);

  return {
    profile_id: prof.id,
    account_type: prof.account_type === "household" ? "household" : "google",
    storage_scope: "neon_central",
    last_synced_at: lastSynced,
    sync_rev: syncRev,
    ratings,
    ratingTs,
    likes: lists.like,
    dislikes: lists.dislike,
    ignored: lists.ignored,
    watched: lists.watched,
    watchlist: lists.watchlist,
    ...(storedAbandoned.length > 0 ? { abandoned: storedAbandoned } : {}),
    ...(storedOttMeta && Object.keys(storedOttMeta).length > 0 ? { ottImportMeta: storedOttMeta } : {}),
    inProgress: (progressRows as Array<{ tmdb_id: number; platform: string; launched_ms: number | string }>).map(
      (r) => ({
        movie_id: Number(r.tmdb_id),
        platform: String(r.platform || "OTT"),
        launched_at: Math.round(Number(r.launched_ms) || Date.now()),
      })
    ),
    customItems: (customRows as Array<{ tmdb_id: number; payload: Record<string, unknown>; added_ms: number | string }>).map(
      (r) => {
        const flatPayload = r.payload && typeof r.payload === "object" ? r.payload : {};
        return {
          ...flatPayload,
          id: Number(r.tmdb_id),
          added_at: Math.round(Number(r.added_ms) || Date.now()),
          payload: flatPayload,
        };
      }
    ),
    pendingShares: (
      shareRows as Array<{
        id: string;
        url: string;
        source_host: string;
        raw_text: string;
        title: string;
        extracted_candidate: string;
        note: string;
        created_ms: number | string;
      }>
    ).map((r) => ({
      id: String(r.id),
      url: String(r.url),
      sourceHost: String(r.source_host || "social"),
      rawText: String(r.raw_text || ""),
      title: String(r.title || ""),
      extractedCandidate: String(r.extracted_candidate || ""),
      note: String(r.note || ""),
      createdAt: Math.round(Number(r.created_ms) || Date.now()),
      // Keep snake_case mirrors for backward compatibility with older clients during rollout.
      source_host: String(r.source_host || "social"),
      raw_text: String(r.raw_text || ""),
      extracted_candidate: String(r.extracted_candidate || ""),
      created_at: Math.round(Number(r.created_ms) || Date.now()),
    })),
    addons: (addonRows as Array<{ addon_label: string }>).map((r) => String(r.addon_label)),
  };
}

export async function mergeCentralProfileState(
  profileId: string,
  payload: SanitizedProfileStatePayload
): Promise<CentralProfileStateResponse> {
  if (GUEST_ID_RE.test(profileId)) {
    throw Object.assign(new Error("Guest profiles cannot write to Neon."), { status: 403 });
  }
  const sql = getSql();

  // 0. Guard BEFORE any write so a blocked authoritative mass-wipe returns 409 with zero mutations.
  if (payload.syncMode === "authoritative") {
    const countRows = await sql`
      SELECT
        (SELECT COUNT(*)::int FROM public.profile_ratings WHERE profile_id = ${profileId}) AS ratings,
        (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = ${profileId} AND list_type = 'watchlist') AS watchlist,
        (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = ${profileId} AND list_type = 'watched') AS watched,
        (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = ${profileId} AND list_type = 'like') AS likes,
        (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = ${profileId} AND list_type = 'dislike') AS dislikes,
        (SELECT COUNT(*)::int FROM public.profile_movie_lists WHERE profile_id = ${profileId} AND list_type = 'ignored') AS ignored,
        (SELECT COUNT(*)::int FROM public.profile_in_progress WHERE profile_id = ${profileId}) AS "inProgress",
        (SELECT COUNT(*)::int FROM public.custom_items WHERE profile_id = ${profileId}) AS "customItems",
        (SELECT COUNT(*)::int FROM public.profile_pending_shares WHERE profile_id = ${profileId}) AS "pendingShares"
    `;
    const crow = (countRows[0] || {}) as Partial<ProfileCollectionCounts>;
    const wipeError = detectSuspiciousMassWipe(
      {
        ratings: Number(crow.ratings) || 0,
        watchlist: Number(crow.watchlist) || 0,
        watched: Number(crow.watched) || 0,
        likes: Number(crow.likes) || 0,
        dislikes: Number(crow.dislikes) || 0,
        ignored: Number(crow.ignored) || 0,
        inProgress: Number(crow.inProgress) || 0,
        customItems: Number(crow.customItems) || 0,
        pendingShares: Number(crow.pendingShares) || 0,
      },
      {
        ratings: Object.keys(payload.ratings).length,
        watchlist: payload.watchlist.length,
        watched: payload.watched.length,
        likes: payload.likes.length,
        dislikes: payload.dislikes.length,
        ignored: payload.ignored.length,
        inProgress: payload.inProgress.length,
        customItems: payload.customItems.length,
        pendingShares: payload.pendingShares.length,
      },
      payload.confirmMassClear
    );
    if (wipeError) {
      throw Object.assign(new Error(wipeError), { status: 409 });
    }
  }

  // Build atomic single-transaction batched UNNEST mutations (zero N+1 round-trips, zero partial writes).
  const txQueries: Array<ReturnType<typeof sql>> = [];

  // 1. Batched non-destructive timestamp-guarded rating upserts
  const ratingEntries = Object.entries(payload.ratings);
  if (ratingEntries.length > 0) {
    const rIds: number[] = [];
    const rStars: number[] = [];
    const rIso: string[] = [];
    const nowMs = Date.now();
    for (const [tmdbKey, stars] of ratingEntries) {
      rIds.push(Number(tmdbKey));
      rStars.push(stars);
      rIso.push(new Date(payload.ratingTs[tmdbKey] || nowMs).toISOString());
    }
    txQueries.push(sql`
      INSERT INTO public.profile_ratings (profile_id, tmdb_id, media_type, stars, source, rated_at, updated_at)
      SELECT ${profileId}, u.tmdb_id, 'movie', u.stars, 'google_sync', u.rated_at, u.rated_at
      FROM unnest(${rIds}::int[], ${rStars}::smallint[], ${rIso}::timestamptz[]) AS u(tmdb_id, stars, rated_at)
      ON CONFLICT (profile_id, tmdb_id) DO UPDATE
      SET stars = EXCLUDED.stars,
          rated_at = GREATEST(public.profile_ratings.rated_at, EXCLUDED.rated_at),
          updated_at = now()
      WHERE EXCLUDED.rated_at >= public.profile_ratings.rated_at
    `);
  }

  // 2. Batched non-destructive union upserts for all 5 movie lists
  const listBatches: Array<[string, number[]]> = [
    ["like", payload.likes],
    ["dislike", payload.dislikes],
    ["ignored", payload.ignored],
    ["watched", payload.watched],
    ["watchlist", payload.watchlist],
  ];
  const allListIds: number[] = [];
  const allListTypes: string[] = [];
  for (const [listType, ids] of listBatches) {
    for (const tmdbId of ids) {
      allListIds.push(tmdbId);
      allListTypes.push(listType);
    }
  }
  if (allListIds.length > 0) {
    txQueries.push(sql`
      INSERT INTO public.profile_movie_lists (profile_id, tmdb_id, media_type, list_type)
      SELECT ${profileId}, u.tmdb_id, 'movie', u.list_type
      FROM unnest(${allListIds}::int[], ${allListTypes}::text[]) AS u(tmdb_id, list_type)
      ON CONFLICT (profile_id, tmdb_id, list_type) DO UPDATE SET updated_at = now()
    `);
  }

  // 3. Batched Continue Watching upserts
  if (payload.inProgress.length > 0) {
    const ipIds = payload.inProgress.map((item) => item.movie_id);
    const ipPlats = payload.inProgress.map((item) => item.platform);
    const ipIso = payload.inProgress.map((item) => new Date(item.launched_at).toISOString());
    txQueries.push(sql`
      INSERT INTO public.profile_in_progress (profile_id, tmdb_id, platform, launched_at)
      SELECT ${profileId}, u.tmdb_id, u.platform, u.launched_at
      FROM unnest(${ipIds}::int[], ${ipPlats}::text[], ${ipIso}::timestamptz[]) AS u(tmdb_id, platform, launched_at)
      ON CONFLICT (profile_id, tmdb_id) DO UPDATE
      SET platform = EXCLUDED.platform,
          launched_at = GREATEST(public.profile_in_progress.launched_at, EXCLUDED.launched_at),
          updated_at = now()
    `);
  }

  // 4. Batched Pending Share Inbox upserts
  if (payload.pendingShares.length > 0) {
    const shIds = payload.pendingShares.map((s) => s.id);
    const shUrls = payload.pendingShares.map((s) => s.url);
    const shHosts = payload.pendingShares.map((s) => s.source_host);
    const shRaw = payload.pendingShares.map((s) => s.raw_text);
    const shTitles = payload.pendingShares.map((s) => s.title);
    const shCand = payload.pendingShares.map((s) => s.extracted_candidate);
    const shNotes = payload.pendingShares.map((s) => s.note);
    const shIso = payload.pendingShares.map((s) => new Date(s.created_at).toISOString());
    txQueries.push(sql`
      INSERT INTO public.profile_pending_shares (
        id, profile_id, url, source_host, raw_text, title, extracted_candidate, note, created_at
      )
      SELECT u.id, ${profileId}, u.url, u.source_host, u.raw_text, u.title, u.extracted_candidate, u.note, u.created_at
      FROM unnest(
        ${shIds}::text[], ${shUrls}::text[], ${shHosts}::text[], ${shRaw}::text[],
        ${shTitles}::text[], ${shCand}::text[], ${shNotes}::text[], ${shIso}::timestamptz[]
      ) AS u(id, url, source_host, raw_text, title, extracted_candidate, note, created_at)
      ON CONFLICT (profile_id, url) DO UPDATE
      SET title = COALESCE(NULLIF(EXCLUDED.title, ''), public.profile_pending_shares.title),
          note = COALESCE(NULLIF(EXCLUDED.note, ''), public.profile_pending_shares.note),
          updated_at = now()
    `);
  }

  // 5. Batched custom items upserts
  if (payload.customItems.length > 0) {
    const cIds = payload.customItems.map((c) => c.id);
    const cPayloads = payload.customItems.map((c) => JSON.stringify(c.payload));
    const cIso = payload.customItems.map((c) => new Date(c.added_at).toISOString());
    txQueries.push(sql`
      INSERT INTO public.custom_items (tmdb_id, profile_id, payload, added_at)
      SELECT u.tmdb_id, ${profileId}, u.payload, u.added_at
      FROM unnest(${cIds}::int[], ${cPayloads}::jsonb[], ${cIso}::timestamptz[]) AS u(tmdb_id, payload, added_at)
      ON CONFLICT (profile_id, tmdb_id) DO UPDATE
      SET payload = EXCLUDED.payload,
          added_at = GREATEST(public.custom_items.added_at, EXCLUDED.added_at)
    `);
  }

  // 6. Batched addons upserts
  if (payload.addons.length > 0) {
    const addonKeys: string[] = [];
    const addonLabels: string[] = [];
    const seenKeys = new Set<string>();
    for (const addon of payload.addons) {
      const key =
        addon.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "addon";
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      addonKeys.push(key);
      addonLabels.push(addon);
    }
    if (addonKeys.length > 0) {
      txQueries.push(sql`
        INSERT INTO public.profile_addons (profile_id, addon_key, addon_label, addon_value)
        SELECT ${profileId}, u.addon_key, u.addon_label, ''
        FROM unnest(${addonKeys}::text[], ${addonLabels}::text[]) AS u(addon_key, addon_label)
        ON CONFLICT (profile_id, addon_key) DO UPDATE
        SET addon_label = EXCLUDED.addon_label,
            updated_at = now()
      `);
    }
  }

  // 7. Authoritative pruning inside the SAME atomic transaction (already guarded by mass-wipe breaker in step 0).
  if (payload.syncMode === "authoritative") {
    const ratedIds = Object.keys(payload.ratings)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0);
    if (ratedIds.length === 0) {
      txQueries.push(sql`DELETE FROM public.profile_ratings WHERE profile_id = ${profileId}`);
    } else {
      txQueries.push(sql`
        DELETE FROM public.profile_ratings
        WHERE profile_id = ${profileId} AND NOT (tmdb_id = ANY(${ratedIds}::int[]))
      `);
    }

    for (const [listType, ids] of listBatches) {
      if (ids.length === 0) {
        txQueries.push(sql`
          DELETE FROM public.profile_movie_lists
          WHERE profile_id = ${profileId} AND list_type = ${listType}
        `);
      } else {
        txQueries.push(sql`
          DELETE FROM public.profile_movie_lists
          WHERE profile_id = ${profileId}
            AND list_type = ${listType}
            AND NOT (tmdb_id = ANY(${ids}::int[]))
        `);
      }
    }

    const shareUrls = payload.pendingShares.map((s) => s.url).filter(Boolean);
    if (shareUrls.length === 0) {
      txQueries.push(sql`DELETE FROM public.profile_pending_shares WHERE profile_id = ${profileId}`);
    } else {
      txQueries.push(sql`
        DELETE FROM public.profile_pending_shares
        WHERE profile_id = ${profileId} AND NOT (url = ANY(${shareUrls}::text[]))
      `);
    }

    const inProgressIds = payload.inProgress
      .map((i) => Number(i.movie_id))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (inProgressIds.length === 0) {
      txQueries.push(sql`DELETE FROM public.profile_in_progress WHERE profile_id = ${profileId}`);
    } else {
      txQueries.push(sql`
        DELETE FROM public.profile_in_progress
        WHERE profile_id = ${profileId} AND NOT (tmdb_id = ANY(${inProgressIds}::int[]))
      `);
    }

    const customIds = payload.customItems
      .map((c) => Number(c.id))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (customIds.length === 0) {
      txQueries.push(sql`DELETE FROM public.custom_items WHERE profile_id = ${profileId}`);
    } else {
      txQueries.push(sql`
        DELETE FROM public.custom_items
        WHERE profile_id = ${profileId} AND NOT (tmdb_id = ANY(${customIds}::int[]))
      `);
    }
  }

  const extraPatch: Record<string, unknown> = {};
  if (payload.abandoned && payload.abandoned.length > 0) {
    extraPatch.abandoned = payload.abandoned;
  } else if (payload.syncMode === "authoritative") {
    extraPatch.abandoned = [];
  }
  if (payload.ottImportMeta && Object.keys(payload.ottImportMeta).length > 0) {
    extraPatch.ott_import_meta = payload.ottImportMeta;
  }
  const extraPatchJson = JSON.stringify(extraPatch);

  if (payload.displayName) {
    const newInitials = initialsOf(payload.displayName);
    txQueries.push(sql`
      UPDATE public.profiles
      SET display_name = ${payload.displayName},
          avatar_initials = ${newInitials},
          custom_data = jsonb_set(
            COALESCE(custom_data, '{}'::jsonb) || ${extraPatchJson}::jsonb || '{"username_customized":true}'::jsonb,
            '{sync_rev}',
            to_jsonb(COALESCE((custom_data->>'sync_rev')::bigint, 0) + 1)
          ),
          last_synced_at = now(),
          updated_at = now()
      WHERE id = ${profileId}
    `);
  } else {
    txQueries.push(sql`
      UPDATE public.profiles
      SET custom_data = jsonb_set(
            COALESCE(custom_data, '{}'::jsonb) || ${extraPatchJson}::jsonb,
            '{sync_rev}',
            to_jsonb(COALESCE((custom_data->>'sync_rev')::bigint, 0) + 1)
          ),
          last_synced_at = now(),
          updated_at = now()
      WHERE id = ${profileId}
    `);
  }

  await sql.transaction(txQueries);

  const nextState = await readCentralProfileState(profileId);
  await bumpProfileSyncRev(profileId, { explicitRev: nextState.sync_rev }).catch(() => {
    // Non-fatal real-time fan-out failure
  });
  return nextState;
}
