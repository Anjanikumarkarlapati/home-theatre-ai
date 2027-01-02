import { RECSYS_CONTRACT } from "./recsysContract";
import type {
  CustomMovieItem,
  InProgressEntry,
  PendingShareItem,
  Profile,
  ProfileData,
  RatingEvent,
} from "./types";

const STORAGE_KEY = "ht_profiles_v2";
const GOOGLE_OFFLINE_CACHE_KEY = "ht_google_profile_cache_v1";
const REMEMBERED_GOOGLE_PROFILE_KEY = "ht_remembered_google_profile_id";
const SESSION_UNLOCKED_KEY = "ht_unlocked_profile_id";

export type ProfileStorageMode = "neon_central" | "device_local";

const LEGACY_KEYS = {
  ratings: "ht_ratings_v1",
  ratingTs: "ht_rating_ts_v1",
  likes: "ht_likes_v1",
  dislikes: "ht_dislikes_v1",
  ignored: "ht_ignored_v1",
  watched: "ht_watched_v1",
  watchlist: "ht_watchlist_v1",
} as const;

export const PRIMARY_PROFILE_ID = RECSYS_CONTRACT.primary_profile_id;

export function newClientEventId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `evt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createEmptyProfileData(): ProfileData {
  return {
    ratings: {},
    ratingTs: {},
    likes: [],
    dislikes: [],
    ignored: [],
    watched: [],
    watchlist: [],
    inProgress: [],
    abandoned: [],
    ottImportMeta: {},
    syncRev: 0,
    customItems: [],
    pendingShares: [],
    addons: [],
    events: [],
  };
}

export function createDefaultPrimaryProfile(): Profile {
  return {
    id: PRIMARY_PROFILE_ID,
    name: "Anjani",
    isPrimary: true,
    accountType: "guest",
    passwordHash: null,
    createdAt: 0,
    data: createEmptyProfileData(),
  };
}

const PROFILE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmailKey(value: unknown): string {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw.length < 3 || raw.length > 254 || /^guest[-_]/i.test(raw)) return "";
  return PROFILE_EMAIL_RE.test(raw) ? raw : "";
}

export function isGoogleProfile(profile: Profile | null | undefined): boolean {
  if (!profile) return false;
  return (
    profile.accountType === "google" ||
    profile.id.startsWith("google-") ||
    profile.id.startsWith("g_") ||
    Boolean(normalizeEmailKey(profile.id))
  );
}

export function isLocalAccountProfile(profile: Profile | null | undefined): boolean {
  if (!profile) return false;
  if (isGoogleProfile(profile)) return false;
  return (
    profile.id.startsWith("local_") ||
    profile.id.startsWith("local:") ||
    Boolean(profile.localUsername && profile.localUsername.trim().length > 0)
  );
}

export function isCentralSyncProfile(profile: Profile | null | undefined): boolean {
  if (!profile || isGuestProfile(profile)) return false;
  return isGoogleProfile(profile) || isLocalAccountProfile(profile);
}

/**
 * Determines whether a profile is operating as a Guest session (browser-local,
 * no Google sign-in and no password protection).
 * Opening unlocked "Anjani" or clicking "Continue as Guest" returns true so
 * Guest-scoped settings are enforced.
 */
export function isGuestProfile(profile: Profile | null | undefined): boolean {
  if (!profile) return true;
  if (isGoogleProfile(profile)) return false;
  if (isLocalAccountProfile(profile)) return false;
  if (profile.accountType === "guest") return !profile.passwordHash;
  if (profile.passwordHash) return false;
  if (profile.accountType === "household") return false;
  return true;
}

/**
 * Authoritative persistence boundary:
 * - Google & Local Username accounts -> central Neon PostgreSQL database ("neon_central")
 * - Guest accounts -> strictly device-local localStorage ("device_local")
 */
export function getProfileStorageMode(profile: Profile | null | undefined): ProfileStorageMode {
  if (!profile || isGuestProfile(profile)) return "device_local";
  if (isCentralSyncProfile(profile)) return "neon_central";
  // Legacy household/PIN profiles stay strictly device_local on Vercel/Pages unless an external FastAPI URL is configured.
  const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
  return /^https?:\/\//i.test(apiBase) ? "neon_central" : "device_local";
}

export function createGuestProfile(name = "Guest"): Profile {
  return {
    id: `guest-${Date.now().toString(36)}`,
    name: name.trim().slice(0, 40) || "Guest",
    isPrimary: false,
    accountType: "guest",
    passwordHash: null,
    createdAt: Date.now(),
    data: createEmptyProfileData(),
  };
}

export function resetProfileData(profile: Profile): Profile {
  return {
    ...profile,
    data: createEmptyProfileData(),
  };
}

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeGetLocalItem(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function uniqPositiveInts(arr: unknown): number[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const item of arr) {
    const n = Number(item);
    if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function normalizeInProgress(arr: unknown): InProgressEntry[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<number>();
  const out: InProgressEntry[] = [];
  for (const raw of arr) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Partial<InProgressEntry>;
    const movieId = Number(rec.movie_id);
    if (!Number.isInteger(movieId) || movieId <= 0 || seen.has(movieId)) continue;
    seen.add(movieId);
    out.push({
      movie_id: movieId,
      platform: typeof rec.platform === "string" && rec.platform.trim() ? rec.platform.trim() : "OTT",
      launched_at: Number(rec.launched_at) || Date.now(),
    });
  }
  return out.sort((a, b) => b.launched_at - a.launched_at);
}

/**
 * Unsynced-preserving ring buffer:
 * - Never drops `synced !== true` events until `hardCap` is exceeded.
 * - Between `softCap` and `hardCap`, evicts oldest `synced === true` events first.
 */
export function appendEventWithRingCap(
  events: RatingEvent[],
  next: RatingEvent,
  softCap: number = RECSYS_CONTRACT.local_event_ring_capacity,
  hardCap: number = RECSYS_CONTRACT.local_event_ring_hard_cap
): { events: RatingEvent[]; droppedUnsynced: number } {
  const stamped: RatingEvent = {
    ...next,
    client_event_id: next.client_event_id || newClientEventId(),
    synced: next.synced ?? false,
  };
  const buf = [...events, stamped];
  let droppedUnsynced = 0;

  if (buf.length > softCap) {
    // Evict oldest synced events first
    const kept: RatingEvent[] = [];
    let excess = buf.length - softCap;
    for (const ev of buf) {
      if (excess > 0 && ev.synced === true) {
        excess -= 1;
        continue;
      }
      kept.push(ev);
    }
    buf.length = 0;
    buf.push(...kept);
  }

  if (buf.length > hardCap) {
    const overflow = buf.length - hardCap;
    const evicted = buf.splice(0, overflow);
    for (const ev of evicted) {
      if (ev.synced !== true) droppedUnsynced += 1;
    }
  }

  return { events: buf, droppedUnsynced };
}

function migrateLegacyData(): ProfileData | null {
  if (typeof window === "undefined") return null;
  const ratingsRaw = safeGetLocalItem(LEGACY_KEYS.ratings);
  const likesRaw = safeGetLocalItem(LEGACY_KEYS.likes);
  const dislikesRaw = safeGetLocalItem(LEGACY_KEYS.dislikes);
  const ignoredRaw = safeGetLocalItem(LEGACY_KEYS.ignored);
  const watchedRaw = safeGetLocalItem(LEGACY_KEYS.watched);
  const watchlistRaw = safeGetLocalItem(LEGACY_KEYS.watchlist);
  const ratingTsRaw = safeGetLocalItem(LEGACY_KEYS.ratingTs);

  if (!ratingsRaw && !likesRaw && !dislikesRaw && !watchedRaw && !ignoredRaw && !watchlistRaw) {
    return null;
  }

  const ratingsObj = safeParseJson<Record<string, unknown>>(ratingsRaw, {});
  const ratings: Record<string, number> = {};
  for (const [k, v] of Object.entries(ratingsObj)) {
    const stars = Number(v);
    if (/^\d+$/.test(k) && Number.isFinite(stars) && stars >= 1 && stars <= 5) {
      ratings[k] = Math.round(stars);
    }
  }
  const tsObj = safeParseJson<Record<string, unknown>>(ratingTsRaw, {});
  const ratingTs: Record<string, number> = {};
  for (const [k, v] of Object.entries(tsObj)) {
    const t = Number(v);
    if (/^\d+$/.test(k) && Number.isFinite(t) && t > 0) ratingTs[k] = t;
  }

  return {
    ratings,
    ratingTs,
    likes: uniqPositiveInts(safeParseJson(likesRaw, [])),
    dislikes: uniqPositiveInts(safeParseJson(dislikesRaw, [])),
    ignored: uniqPositiveInts(safeParseJson(ignoredRaw, [])),
    watched: uniqPositiveInts(safeParseJson(watchedRaw, [])),
    watchlist: uniqPositiveInts(safeParseJson(watchlistRaw, [])),
    inProgress: [],
    customItems: [],
    addons: [],
    events: [],
  };
}

function sanitizeCustomItems(arr: unknown): CustomMovieItem[] {
  if (!Array.isArray(arr)) return [];
  const out: CustomMovieItem[] = [];
  for (const raw of arr.slice(0, 500)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const outer = raw as Record<string, unknown>;
    const nested =
      outer.payload && typeof outer.payload === "object" && !Array.isArray(outer.payload)
        ? (outer.payload as Record<string, unknown>)
        : null;
    const rec: Record<string, unknown> = nested ? { ...nested, ...outer } : outer;
    const id = Number(rec.id);
    const title = typeof rec.title === "string" ? rec.title.trim().slice(0, 120) : "";
    if (!Number.isInteger(id) || !title) continue;
    const starsNum = Number(rec.stars);
    const scoreNum = Number(rec.score_num);
    const voteCount = Number(rec.vote_count);
    const releaseDate = typeof rec.release_date === "string" ? rec.release_date.trim().slice(0, 10) : undefined;
    const posterUrl =
      typeof rec.poster_url === "string" && /^https:\/\//i.test(rec.poster_url.trim())
        ? rec.poster_url.trim().slice(0, 500)
        : undefined;
    const addedFromUrl =
      typeof rec.added_from_url === "string" && /^https:\/\//i.test(rec.added_from_url.trim())
        ? rec.added_from_url.trim().slice(0, 500)
        : undefined;
    out.push({
      id,
      title,
      year: typeof rec.year === "string" ? rec.year.trim().slice(0, 10) : String(Number(rec.year) || ""),
      genres: Array.isArray(rec.genres) ? rec.genres.slice(0, 10).map((g) => String(g).slice(0, 40)) : [],
      lang_code: typeof rec.lang_code === "string" ? rec.lang_code.trim().slice(0, 8) : "te",
      stars: Number.isFinite(starsNum) && starsNum >= 1 && starsNum <= 5 ? Math.round(starsNum) : undefined,
      note: typeof rec.note === "string" ? rec.note.slice(0, 240) : undefined,
      added_at: Number.isFinite(Number(rec.added_at)) ? Number(rec.added_at) : Date.now(),
      original_title:
        typeof rec.original_title === "string" ? rec.original_title.trim().slice(0, 160) : undefined,
      original_language:
        typeof rec.original_language === "string" ? rec.original_language.trim().slice(0, 12) : undefined,
      overview: typeof rec.overview === "string" ? rec.overview.trim().slice(0, 800) : undefined,
      poster_url: posterUrl,
      score: typeof rec.score === "string" ? rec.score.trim().slice(0, 16) : undefined,
      score_num: Number.isFinite(scoreNum) && scoreNum >= 0 && scoreNum <= 10 ? scoreNum : undefined,
      vote_count: Number.isFinite(voteCount) && voteCount >= 0 ? Math.round(voteCount) : undefined,
      release_date: releaseDate || undefined,
      is_released: typeof rec.is_released === "boolean" ? rec.is_released : undefined,
      source: typeof rec.source === "string" ? rec.source.trim().slice(0, 40) : undefined,
      added_from_url: addedFromUrl,
    });
  }
  return out;
}

/**
 * Inserts or refreshes a resolved external (TMDB) movie record in the profile's custom items.
 * Used so a share link for a movie not yet in the local catalog can still be saved to My List
 * and rendered after reload / cloud sync.
 */
export function upsertCustomMovieItem(profile: Profile, item: CustomMovieItem): Profile {
  const existing = profile.data.customItems || [];
  const nextItem: CustomMovieItem = {
    ...item,
    added_at: Number.isFinite(item.added_at) ? item.added_at : Date.now(),
  };
  const deduped = existing.filter((c) => c.id !== nextItem.id);
  return {
    ...profile,
    data: {
      ...profile.data,
      customItems: [nextItem, ...deduped].slice(0, 200),
    },
  };
}

function sanitizeAddons(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .slice(0, 100)
    .filter((v) => typeof v === "string" || typeof v === "number")
    .map((v) => String(v).trim().slice(0, 80))
    .filter(Boolean);
}

function sanitizePendingShares(arr: unknown): PendingShareItem[] {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: PendingShareItem[] = [];
  for (const raw of arr.slice(0, 100)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim().slice(0, 64) : "";
    const url = typeof rec.url === "string" ? rec.url.trim().slice(0, 500) : "";
    if (!id || !url || seen.has(id)) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:") continue;
    } catch {
      continue;
    }
    seen.add(id);
    const rawHost = rec.sourceHost ?? rec.source_host;
    const rawTextVal = rec.rawText ?? rec.raw_text;
    const extractedVal = rec.extractedCandidate ?? rec.extracted_candidate;
    const createdVal = Number(rec.createdAt ?? rec.created_at);
    out.push({
      id,
      url,
      sourceHost:
        typeof rawHost === "string" && rawHost.trim()
          ? rawHost.trim().slice(0, 80)
          : "social",
      rawText: typeof rawTextVal === "string" ? rawTextVal.slice(0, 600) : undefined,
      title: typeof rec.title === "string" ? rec.title.slice(0, 200) : undefined,
      extractedCandidate:
        typeof extractedVal === "string" ? extractedVal.slice(0, 160) : undefined,
      createdAt: Number.isFinite(createdVal) && createdVal > 0 ? createdVal : Date.now(),
      note: typeof rec.note === "string" ? rec.note.slice(0, 240) : undefined,
    });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

function normalizeProfile(raw: Partial<Profile>): Profile {
  const rawId = String(raw.id || `p_${Date.now()}`).trim().slice(0, 254);
  const rawEmail = normalizeEmailKey(raw.email);
  const idAsEmail = normalizeEmailKey(rawId);
  const isGoogleRaw =
    raw.accountType === "google" ||
    rawId.startsWith("google-") ||
    rawId.startsWith("g_") ||
    Boolean(idAsEmail);

  const canonicalGoogleEmail = isGoogleRaw ? rawEmail || idAsEmail : "";
  const id =
    rawId === "anjani"
      ? PRIMARY_PROFILE_ID
      : isGoogleRaw && canonicalGoogleEmail
        ? canonicalGoogleEmail
        : rawId;
  const isPrimary = !isGoogleRaw && (id === PRIMARY_PROFILE_ID || Boolean(raw.isPrimary));
  const data = raw.data || createEmptyProfileData();
  const validHash =
    !isGoogleRaw &&
    typeof raw.passwordHash === "string" &&
    (raw.passwordHash.startsWith("pbkdf2_sha256$") || raw.passwordHash.startsWith("$argon2"))
      ? raw.passwordHash
      : null;

  const accountType: Profile["accountType"] = isGoogleRaw
    ? "google"
    : raw.accountType === "household" || Boolean(validHash)
      ? "household"
      : "guest";

  const email = isGoogleRaw
    ? canonicalGoogleEmail || rawEmail || null
    : typeof raw.email === "string" && raw.email.trim()
      ? raw.email.trim().slice(0, 254)
      : null;

  const avatarUrl =
    typeof raw.avatarUrl === "string" &&
    (raw.avatarUrl.startsWith("https://") || raw.avatarUrl.startsWith("http://localhost"))
      ? raw.avatarUrl.trim().slice(0, 500)
      : null;

  return {
    id,
    name: String(raw.name || (isPrimary ? "Anjani" : "Profile")).trim().slice(0, 40) || "Profile",
    isPrimary,
    accountType,
    email,
    avatarUrl,
    passwordHash: validHash,
    createdAt: Number(raw.createdAt) || Date.now(),
    data: {
      ratings: typeof data.ratings === "object" && data.ratings ? { ...data.ratings } : {},
      ratingTs: typeof data.ratingTs === "object" && data.ratingTs ? { ...data.ratingTs } : {},
      likes: uniqPositiveInts(data.likes),
      dislikes: uniqPositiveInts(data.dislikes),
      ignored: uniqPositiveInts(data.ignored),
      watched: uniqPositiveInts(data.watched),
      watchlist: uniqPositiveInts(data.watchlist),
      inProgress: normalizeInProgress(data.inProgress),
      abandoned: uniqPositiveInts(data.abandoned),
      ottImportMeta:
        data.ottImportMeta && typeof data.ottImportMeta === "object" && !Array.isArray(data.ottImportMeta)
          ? { ...data.ottImportMeta }
          : {},
      syncRev: Number.isFinite(Number(data.syncRev)) && Number(data.syncRev) >= 0 ? Math.floor(Number(data.syncRev)) : 0,
      customItems: sanitizeCustomItems(data.customItems),
      pendingShares: sanitizePendingShares(data.pendingShares),
      addons: sanitizeAddons(data.addons),
      events: Array.isArray(data.events)
        ? data.events.filter((ev) => Boolean(ev) && typeof ev === "object" && !Array.isArray(ev))
        : [],
    },
  };
}

export function mergeProfileData(base: ProfileData, incoming: ProfileData): ProfileData {
  const ratings = { ...base.ratings };
  const ratingTs = { ...base.ratingTs };
  for (const [k, stars] of Object.entries(incoming.ratings || {})) {
    const incTs = incoming.ratingTs?.[k] || 0;
    const baseTs = ratingTs[k] || 0;
    if (!(k in ratings) || incTs >= baseTs) {
      ratings[k] = stars;
      if (incTs > 0) ratingTs[k] = incTs;
    }
  }
  const seenEvents = new Set<string>();
  const mergedEvents: RatingEvent[] = [];
  for (const ev of [...(base.events || []), ...(incoming.events || [])]) {
    const key = ev.client_event_id || `${ev.item_id}:${ev.type}:${ev.ts}:${ev.value ?? ""}`;
    if (seenEvents.has(key)) continue;
    seenEvents.add(key);
    mergedEvents.push(ev);
  }
  const seenCustom = new Set<number>();
  const mergedCustom: CustomMovieItem[] = [];
  for (const item of sanitizeCustomItems([...(base.customItems || []), ...(incoming.customItems || [])])) {
    if (seenCustom.has(item.id)) continue;
    seenCustom.add(item.id);
    mergedCustom.push(item);
  }
  return {
    ratings,
    ratingTs,
    likes: uniqPositiveInts([...(base.likes || []), ...(incoming.likes || [])]),
    dislikes: uniqPositiveInts([...(base.dislikes || []), ...(incoming.dislikes || [])]),
    ignored: uniqPositiveInts([...(base.ignored || []), ...(incoming.ignored || [])]),
    watched: uniqPositiveInts([...(base.watched || []), ...(incoming.watched || [])]),
    watchlist: uniqPositiveInts([...(base.watchlist || []), ...(incoming.watchlist || [])]),
    inProgress: normalizeInProgress([...(base.inProgress || []), ...(incoming.inProgress || [])]),
    abandoned: uniqPositiveInts([...(base.abandoned || []), ...(incoming.abandoned || [])]),
    ottImportMeta: {
      ...(base.ottImportMeta || {}),
      ...(incoming.ottImportMeta || {}),
    },
    syncRev: Math.max(Number(base.syncRev) || 0, Number(incoming.syncRev) || 0),
    customItems: mergedCustom,
    pendingShares: sanitizePendingShares([
      ...(base.pendingShares || []),
      ...(incoming.pendingShares || []),
    ]),
    addons: Array.from(new Set([...(base.addons || []), ...(incoming.addons || [])])),
    events: mergedEvents,
  };
}

/**
 * Deterministically migrate legacy `"anjani"` profile records to `"primary"` without
 * creating duplicate primary entries or losing ratings/history.
 */
export function migrateAnjaniToPrimary(rawProfiles: Partial<Profile>[]): Profile[] {
  const normalized = rawProfiles.map(normalizeProfile);
  const primaryCandidates: Profile[] = [];
  const others: Profile[] = [];
  const seenOther = new Set<string>();

  for (const p of normalized) {
    if (p.id === PRIMARY_PROFILE_ID) {
      primaryCandidates.push(p);
    } else if (!seenOther.has(p.id)) {
      seenOther.add(p.id);
      others.push({ ...p, isPrimary: false });
    } else {
      const idx = others.findIndex((o) => o.id === p.id);
      if (idx >= 0) {
        others[idx] = {
          ...others[idx],
          name: others[idx].name || p.name,
          avatarUrl: others[idx].avatarUrl || p.avatarUrl,
          email: others[idx].email || p.email,
          data: mergeProfileData(others[idx].data, p.data),
        };
      }
    }
  }

  let primary: Profile;
  if (primaryCandidates.length === 0) {
    primary = createDefaultPrimaryProfile();
  } else {
    primary = { ...primaryCandidates[0], id: PRIMARY_PROFILE_ID, isPrimary: true };
    for (let i = 1; i < primaryCandidates.length; i++) {
      const next = primaryCandidates[i];
      primary = {
        ...primary,
        name: primary.name || next.name,
        passwordHash: primary.passwordHash || next.passwordHash,
        createdAt: Math.min(primary.createdAt || Date.now(), next.createdAt || Date.now()),
        data: mergeProfileData(primary.data, next.data),
      };
    }
  }

  return [primary, ...others];
}

export function applyRemoteProfileState(
  profile: Profile,
  remote: Partial<ProfileData>
): Profile {
  const unsyncedEvents = (profile.data.events || []).filter((ev) => ev.synced !== true);
  const ratings: Record<string, number> = {};
  if (remote.ratings && typeof remote.ratings === "object") {
    for (const [k, v] of Object.entries(remote.ratings)) {
      const stars = Number(v);
      if (/^\d+$/.test(k) && Number.isFinite(stars) && stars >= 1 && stars <= 5) {
        ratings[k] = Math.round(stars);
      }
    }
  }
  const ratingTs: Record<string, number> = {};
  if (remote.ratingTs && typeof remote.ratingTs === "object") {
    for (const [k, v] of Object.entries(remote.ratingTs)) {
      const ts = Number(v);
      if (/^\d+$/.test(k) && Number.isFinite(ts) && ts > 0) ratingTs[k] = ts;
    }
  }
  return {
    ...profile,
    data: {
      ratings,
      ratingTs,
      likes: uniqPositiveInts(remote.likes),
      dislikes: uniqPositiveInts(remote.dislikes),
      ignored: uniqPositiveInts(remote.ignored),
      watched: uniqPositiveInts(remote.watched),
      watchlist: uniqPositiveInts(remote.watchlist),
      inProgress: normalizeInProgress(remote.inProgress),
      abandoned: uniqPositiveInts(remote.abandoned ?? profile.data.abandoned),
      ottImportMeta:
        remote.ottImportMeta && typeof remote.ottImportMeta === "object"
          ? { ...(profile.data.ottImportMeta || {}), ...remote.ottImportMeta }
          : profile.data.ottImportMeta || {},
      syncRev: Math.max(
        Number(profile.data.syncRev) || 0,
        Number.isFinite(Number(remote.syncRev)) ? Math.floor(Number(remote.syncRev)) : 0
      ),
      customItems: sanitizeCustomItems(remote.customItems),
      pendingShares: sanitizePendingShares(remote.pendingShares),
      addons: sanitizeAddons(remote.addons),
      events: unsyncedEvents,
    },
  };
}

export function clearGoogleOfflineCache(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(GOOGLE_OFFLINE_CACHE_KEY);
    window.localStorage.removeItem(REMEMBERED_GOOGLE_PROFILE_KEY);
  } catch {
    // ignore storage errors
  }
}

export function loadProfiles(): Profile[] {
  if (typeof window === "undefined") {
    return [createDefaultPrimaryProfile()];
  }

  // Rewrite legacy unlocked session key from "anjani" -> "primary"
  try {
    if (window.sessionStorage.getItem(SESSION_UNLOCKED_KEY) === "anjani") {
      window.sessionStorage.setItem(SESSION_UNLOCKED_KEY, PRIMARY_PROFILE_ID);
    }
  } catch {
    // ignore storage errors
  }

  const storedLocal = safeParseJson<Partial<Profile>[] | null>(
    safeGetLocalItem(STORAGE_KEY),
    null
  );
  const storedGoogleCache = safeParseJson<Partial<Profile>[] | null>(
    safeGetLocalItem(GOOGLE_OFFLINE_CACHE_KEY),
    null
  );

  const combinedRaw: Partial<Profile>[] = [];
  if (Array.isArray(storedLocal)) combinedRaw.push(...storedLocal);
  if (Array.isArray(storedGoogleCache)) combinedRaw.push(...storedGoogleCache);

  if (combinedRaw.length > 0) {
    const hadAnjani = combinedRaw.some((p) => p?.id === "anjani");
    const hadLegacyGoogleInLocal =
      Array.isArray(storedLocal) &&
      storedLocal.some(
        (p) =>
          p?.accountType === "google" ||
          String(p?.id || "").startsWith("google-") ||
          String(p?.id || "").startsWith("g_") ||
          Boolean(normalizeEmailKey(p?.id))
      );
    const migrated = migrateAnjaniToPrimary(combinedRaw);
    const hadLegacyGoogleId = combinedRaw.some((rawP) => {
      if (!rawP || typeof rawP !== "object") return false;
      const norm = normalizeProfile(rawP);
      return isGoogleProfile(norm) && String(rawP.id || "").trim() !== norm.id;
    });
    if (hadAnjani || hadLegacyGoogleInLocal || hadLegacyGoogleId) {
      saveProfiles(migrated);
      try {
        const curUnlocked = window.sessionStorage.getItem(SESSION_UNLOCKED_KEY);
        if (curUnlocked) {
          const matchedRaw = combinedRaw.find((r) => String(r?.id || "").trim() === curUnlocked);
          if (matchedRaw) {
            const normUnlocked = normalizeProfile(matchedRaw);
            if (normUnlocked.id !== curUnlocked) {
              window.sessionStorage.setItem(SESSION_UNLOCKED_KEY, normUnlocked.id);
            }
          }
        }
      } catch {
        // ignore storage errors
      }
    }
    return migrated;
  }

  const primary = createDefaultPrimaryProfile();
  const legacy = migrateLegacyData();
  if (legacy) primary.data = legacy;
  const initial = [primary];
  saveProfiles(initial);
  return initial;
}

/**
 * Persist device-local profiles (Guest / local) strictly to `ht_profiles_v2`,
 * while isolating any active Google profile offline fallback cache under
 * `ht_google_profile_cache_v1` (cleared on sign-out without touching Guest data).
 */
export function saveProfiles(profiles: Profile[]): void {
  if (typeof window === "undefined") return;
  try {
    const localDeviceProfiles = profiles.filter((p) => !isGoogleProfile(p));
    const googleProfiles = profiles.filter((p) => isGoogleProfile(p));

    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(localDeviceProfiles));
    if (googleProfiles.length > 0) {
      window.localStorage.setItem(GOOGLE_OFFLINE_CACHE_KEY, JSON.stringify(googleProfiles));
    } else {
      window.localStorage.removeItem(GOOGLE_OFFLINE_CACHE_KEY);
    }
  } catch {
    // ignore quota errors gracefully
  }
}

export function getUnlockedProfileId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_UNLOCKED_KEY);
    if (raw === "anjani") {
      window.sessionStorage.setItem(SESSION_UNLOCKED_KEY, PRIMARY_PROFILE_ID);
      return PRIMARY_PROFILE_ID;
    }
    return raw;
  } catch {
    return null;
  }
}

export function setUnlockedProfileId(profileId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (profileId) {
      const canonical = profileId === "anjani" ? PRIMARY_PROFILE_ID : profileId;
      window.sessionStorage.setItem(SESSION_UNLOCKED_KEY, canonical);
    } else {
      window.sessionStorage.removeItem(SESSION_UNLOCKED_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Persists only the non-secret signed-in Google profile identifier so returning
 * tabs, reloads, and browser restarts bypass the login gate automatically until
 * the user explicitly signs out or switches accounts. Never stores any JWT/token.
 */
export function getRememberedGoogleProfileId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(REMEMBERED_GOOGLE_PROFILE_KEY);
    const trimmed = raw ? raw.trim() : "";
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function setRememberedGoogleProfileId(profileId: string | null): void {
  if (typeof window === "undefined") return;
  try {
    const trimmed = profileId ? profileId.trim() : "";
    if (trimmed) {
      window.localStorage.setItem(REMEMBERED_GOOGLE_PROFILE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(REMEMBERED_GOOGLE_PROFILE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

/**
 * Resolves the active profile synchronously on boot:
 * 1. Current tab's unlocked sessionStorage profile (respects explicit Guest/Household choice).
 * 2. Remembered signed-in Google profile across restarts/new tabs.
 * 3. Cached signed-in Google profile from `ht_google_profile_cache_v1` (cleared on Sign Out).
 */
export function resolveInitialUnlockedProfileId(profiles: Profile[]): string | null {
  if (!Array.isArray(profiles) || profiles.length === 0) return null;

  const tabUnlocked = getUnlockedProfileId();
  if (tabUnlocked && profiles.some((p) => p.id === tabUnlocked)) {
    return tabUnlocked;
  }

  const rememberedId = getRememberedGoogleProfileId();
  if (rememberedId) {
    const rememberedGoogle = profiles.find(
      (p) =>
        isGoogleProfile(p) &&
        (p.id === rememberedId ||
          (p.email && p.email.trim().toLowerCase() === rememberedId.toLowerCase()))
    );
    if (rememberedGoogle) {
      setUnlockedProfileId(rememberedGoogle.id);
      return rememberedGoogle.id;
    }
  }

  const cachedGoogle = profiles.find((p) => isGoogleProfile(p));
  if (cachedGoogle) {
    setRememberedGoogleProfileId(cachedGoogle.id);
    setUnlockedProfileId(cachedGoogle.id);
    return cachedGoogle.id;
  }

  return null;
}

export function createProfile(name: string, passwordHash: string | null): Profile {
  const cleanName = name.trim().slice(0, 40) || "Guest";
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "guest";
  return {
    id: `${slug}-${Date.now().toString(36)}`,
    name: cleanName,
    isPrimary: false,
    accountType: passwordHash ? "household" : "guest",
    passwordHash,
    createdAt: Date.now(),
    data: createEmptyProfileData(),
  };
}

export function updateProfileDisplayName(profile: Profile, nextName: string): Profile {
  const clean = nextName
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 40);
  if (clean.length < 2) return profile;
  return {
    ...profile,
    name: clean,
  };
}

export interface GuestImportReceipt {
  profiles: Profile[];
  importedRatings: number;
  importedWatchlist: number;
  importedWatched: number;
  totalImported: number;
}

export function importGuestIntoAccountWithReceipt(
  profiles: Profile[],
  guestId: string,
  targetId: string
): GuestImportReceipt {
  const guest = profiles.find((p) => p.id === guestId);
  const target = profiles.find((p) => p.id === targetId);
  if (!guest || !target || guest.id === target.id) {
    return { profiles, importedRatings: 0, importedWatchlist: 0, importedWatched: 0, totalImported: 0 };
  }

  const targetRatings = target.data.ratings || {};
  const targetWatchlist = new Set(target.data.watchlist || []);
  const targetWatched = new Set(target.data.watched || []);

  const importedRatings = Object.keys(guest.data.ratings || {}).filter(
    (k) => targetRatings[k] === undefined || (guest.data.ratingTs?.[k] || 0) > (target.data.ratingTs?.[k] || 0)
  ).length;
  const importedWatchlist = (guest.data.watchlist || []).filter((id) => !targetWatchlist.has(id)).length;
  const importedWatched = (guest.data.watched || []).filter((id) => !targetWatched.has(id)).length;

  const mergedData = mergeProfileData(target.data, guest.data);
  const nextTarget: Profile = {
    ...target,
    data: mergedData,
  };
  const nextProfiles = profiles.map((p) => (p.id === target.id ? nextTarget : p));

  return {
    profiles: nextProfiles,
    importedRatings,
    importedWatchlist,
    importedWatched,
    totalImported: importedRatings + importedWatchlist + importedWatched,
  };
}

export function updateProfileRating(
  profile: Profile,
  movieId: number,
  stars: number,
  nowMs: number = Date.now()
): Profile {
  const key = String(movieId);
  const nextRatings = { ...profile.data.ratings };
  const nextTs = { ...profile.data.ratingTs };
  const likes = new Set(profile.data.likes);
  const dislikes = new Set(profile.data.dislikes);

  if (stars >= 1 && stars <= 5) {
    const rounded = Math.round(stars);
    nextRatings[key] = rounded;
    nextTs[key] = nowMs;
    if (rounded >= 4) {
      likes.add(movieId);
      dislikes.delete(movieId);
    } else if (rounded <= 2) {
      dislikes.add(movieId);
      likes.delete(movieId);
    } else {
      likes.delete(movieId);
      dislikes.delete(movieId);
    }
  } else {
    delete nextRatings[key];
    delete nextTs[key];
    likes.delete(movieId);
    dislikes.delete(movieId);
  }

  const event: RatingEvent = {
    client_event_id: newClientEventId(),
    item_id: movieId,
    type: "rate",
    value: stars >= 1 && stars <= 5 ? Math.round(stars) : 0,
    ts: nowMs,
    synced: false,
  };

  const { events } = appendEventWithRingCap(profile.data.events, event);

  return {
    ...profile,
    data: {
      ...profile.data,
      ratings: nextRatings,
      ratingTs: nextTs,
      likes: Array.from(likes),
      dislikes: Array.from(dislikes),
      events,
    },
  };
}

export function recordInProgress(
  profile: Profile,
  movieId: number,
  platform: string,
  nowMs: number = Date.now()
): Profile {
  const existing = profile.data.inProgress || [];
  const nextInProgress: InProgressEntry[] = [
    { movie_id: movieId, platform: platform || "OTT", launched_at: nowMs },
    ...existing.filter((e) => e.movie_id !== movieId),
  ].slice(0, 20);

  const event: RatingEvent = {
    client_event_id: newClientEventId(),
    item_id: movieId,
    type: "ott_launch",
    meta: { platform: platform || "OTT" },
    ts: nowMs,
    synced: false,
  };
  const { events } = appendEventWithRingCap(profile.data.events, event);

  return {
    ...profile,
    data: {
      ...profile.data,
      inProgress: nextInProgress,
      events,
    },
  };
}

export function toggleProfileListId(
  profile: Profile,
  field: "likes" | "dislikes" | "ignored" | "watched" | "watchlist",
  movieId: number,
  nowMs: number = Date.now()
): Profile {
  const set = new Set(profile.data[field]);
  const adding = !set.has(movieId);
  if (adding) set.add(movieId);
  else set.delete(movieId);

  const updates: Partial<ProfileData> = { [field]: Array.from(set) };
  if (adding && field === "dislikes") {
    updates.likes = profile.data.likes.filter((id) => id !== movieId);
  } else if (adding && field === "likes") {
    updates.dislikes = profile.data.dislikes.filter((id) => id !== movieId);
  }

  // Clear Continue Watching when user marks watched, ignored/dismissed, or disliked
  if (adding && (field === "watched" || field === "ignored" || field === "dislikes")) {
    updates.inProgress = (profile.data.inProgress || []).filter((e) => e.movie_id !== movieId);
  }

  const eventMap: Record<typeof field, RatingEvent["type"] | null> = {
    likes: adding ? "like" : "unlike",
    dislikes: adding ? "dislike" : null,
    ignored: adding ? "dismiss" : "unignore",
    watched: adding ? "watch" : "unwatch",
    watchlist: adding ? "watchlist" : "unwatchlist",
  };
  const evType = eventMap[field];
  const nextEvents = evType
    ? appendEventWithRingCap(profile.data.events, {
        client_event_id: newClientEventId(),
        item_id: movieId,
        type: evType,
        ts: nowMs,
        synced: false,
      }).events
    : profile.data.events;

  return {
    ...profile,
    data: {
      ...profile.data,
      ...updates,
      events: nextEvents,
    },
  };
}

export function recordMovieOpen(
  profile: Profile,
  movieId: number,
  surface: string = "catalog",
  nowMs: number = Date.now()
): Profile {
  const recent = profile.data.events[profile.data.events.length - 1];
  if (
    recent &&
    recent.type === "movie_open" &&
    recent.item_id === movieId &&
    nowMs - recent.ts < 30_000
  ) {
    return profile;
  }
  const { events } = appendEventWithRingCap(profile.data.events, {
    client_event_id: newClientEventId(),
    item_id: movieId,
    type: "movie_open",
    meta: { surface },
    ts: nowMs,
    synced: false,
  });
  return {
    ...profile,
    data: {
      ...profile.data,
      events,
    },
  };
}

export function recordSearchEvent(
  profile: Profile,
  query: string,
  nowMs: number = Date.now()
): Profile {
  const cleaned = query.trim().slice(0, 120);
  if (cleaned.length < 2) return profile;
  const recent = profile.data.events[profile.data.events.length - 1];
  if (
    recent &&
    recent.type === "search" &&
    String(recent.meta?.query || "").toLowerCase() === cleaned.toLowerCase() &&
    nowMs - recent.ts < 60_000
  ) {
    return profile;
  }
  const { events } = appendEventWithRingCap(profile.data.events, {
    client_event_id: newClientEventId(),
    item_id: 0,
    type: "search",
    meta: { query: cleaned },
    ts: nowMs,
    synced: false,
  });
  return {
    ...profile,
    data: {
      ...profile.data,
      events,
    },
  };
}

export function addCustomItem(
  profile: Profile,
  item: Omit<CustomMovieItem, "id" | "added_at">
): Profile {
  const newItem: CustomMovieItem = {
    ...item,
    // Positive reserved int32 space (1.9B..1.99B) so FastAPI gt=0 and Neon sync accept manual custom items.
    id: 1_900_000_000 + (Math.floor(Date.now()) % 99_999_999),
    added_at: Date.now(),
  };
  return {
    ...profile,
    data: {
      ...profile.data,
      customItems: [newItem, ...profile.data.customItems],
    },
  };
}

export function ensureWatchlistContains(
  profile: Profile,
  movieId: number,
  nowMs: number = Date.now(),
  meta?: Record<string, unknown>
): { profile: Profile; added: boolean } {
  if (profile.data.watchlist.includes(movieId)) {
    return { profile, added: false };
  }
  const nextWatchlist = [movieId, ...profile.data.watchlist];
  const { events } = appendEventWithRingCap(profile.data.events, {
    client_event_id: newClientEventId(),
    item_id: movieId,
    type: "watchlist",
    meta,
    ts: nowMs,
    synced: false,
  });
  return {
    added: true,
    profile: {
      ...profile,
      data: {
        ...profile.data,
        watchlist: nextWatchlist,
        events,
      },
    },
  };
}

export function addPendingShare(
  profile: Profile,
  item: Omit<PendingShareItem, "id" | "createdAt">,
  nowMs: number = Date.now()
): Profile {
  const existing = profile.data.pendingShares || [];
  const normalizedUrl = item.url.trim();
  const deduped = existing.filter((p) => p.url !== normalizedUrl);
  const nextItem: PendingShareItem = {
    ...item,
    id: `share-${nowMs.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    url: normalizedUrl,
    createdAt: nowMs,
  };
  return {
    ...profile,
    data: {
      ...profile.data,
      pendingShares: [nextItem, ...deduped].slice(0, 100),
    },
  };
}

export function removePendingShare(profile: Profile, shareId: string): Profile {
  const existing = profile.data.pendingShares || [];
  return {
    ...profile,
    data: {
      ...profile.data,
      pendingShares: existing.filter((p) => p.id !== shareId),
    },
  };
}

export function resolvePendingShareToWatchlist(
  profile: Profile,
  shareId: string,
  movieId: number,
  nowMs: number = Date.now()
): Profile {
  const cleaned = removePendingShare(profile, shareId);
  return ensureWatchlistContains(cleaned, movieId, nowMs, { source: "pending_share" }).profile;
}

export function exportProfileJson(profile: Profile): string {
  // Never export raw secrets; passwordHash is omitted from portable backups.
  const payload = {
    schema: "home-theatre-ai-profile-v2",
    exported_at: new Date().toISOString(),
    name: profile.name,
    data: profile.data,
  };
  return JSON.stringify(payload, null, 2);
}

export function importProfileJson(raw: string): Partial<ProfileData> | null {
  const parsed = safeParseJson<Record<string, unknown> | null>(raw, null);
  if (!parsed) return null;
  const src = (typeof parsed.data === "object" && parsed.data ? parsed.data : parsed) as Record<
    string,
    unknown
  >;
  const ratings: Record<string, number> = {};
  if (typeof src.ratings === "object" && src.ratings) {
    for (const [k, v] of Object.entries(src.ratings as Record<string, unknown>)) {
      const stars = Number(v);
      if (/^\d+$/.test(k) && Number.isFinite(stars) && stars >= 1 && stars <= 5) {
        ratings[k] = Math.round(stars);
      }
    }
  }
  const ratingTs: Record<string, number> = {};
  if (typeof src.ratingTs === "object" && src.ratingTs) {
    for (const [k, v] of Object.entries(src.ratingTs as Record<string, unknown>)) {
      const t = Number(v);
      if (/^\d+$/.test(k) && Number.isFinite(t) && t > 0) ratingTs[k] = t;
    }
  }
  return {
    ratings,
    ratingTs,
    likes: uniqPositiveInts(src.likes),
    dislikes: uniqPositiveInts(src.dislikes),
    ignored: uniqPositiveInts(src.ignored),
    watched: uniqPositiveInts(src.watched),
    watchlist: uniqPositiveInts(src.watchlist),
    inProgress: normalizeInProgress(src.inProgress),
    abandoned: uniqPositiveInts(src.abandoned),
    ottImportMeta:
      src.ottImportMeta && typeof src.ottImportMeta === "object" && !Array.isArray(src.ottImportMeta)
        ? (src.ottImportMeta as ProfileData["ottImportMeta"])
        : {},
    customItems: sanitizeCustomItems(src.customItems),
    addons: sanitizeAddons(src.addons),
  };
}

/**
 * Parse basic IMDb/Letterboxd CSV rows (Title, Year, Rating/Your Rating).
 */
export function parseRatingsCsv(
  csvText: string
): Array<{ title: string; year: string; stars: number }> {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];

  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitRow(lines[0]).map((h) => h.toLowerCase());
  const titleIdx = headers.findIndex((h) => h === "title" || h === "name");
  const yearIdx = headers.findIndex((h) => h === "year");
  const ratingIdx = headers.findIndex((h) => h.includes("rating"));
  if (titleIdx === -1) return [];

  const results: Array<{ title: string; year: string; stars: number }> = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitRow(lines[i]);
    const title = cols[titleIdx] || "";
    if (!title) continue;
    const year = yearIdx >= 0 ? cols[yearIdx] || "" : "";
    const rawRating = ratingIdx >= 0 ? Number(cols[ratingIdx]) : 0;
    // IMDb uses 1-10; Letterboxd uses 0.5-5.0
    let stars = 0;
    if (Number.isFinite(rawRating) && rawRating > 0) {
      stars = rawRating > 5 ? Math.round(rawRating / 2) : Math.round(rawRating);
      stars = Math.max(1, Math.min(5, stars));
    }
    results.push({ title, year, stars });
  }
  return results;
}
