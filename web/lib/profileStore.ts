import { RECSYS_CONTRACT } from "./recsysContract";
import type {
  CustomMovieItem,
  InProgressEntry,
  Profile,
  ProfileData,
  RatingEvent,
} from "./types";

const STORAGE_KEY = "ht_profiles_v2";
const SESSION_UNLOCKED_KEY = "ht_unlocked_profile_id";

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
    customItems: [],
    addons: [],
    events: [],
  };
}

export function createDefaultPrimaryProfile(): Profile {
  return {
    id: PRIMARY_PROFILE_ID,
    name: "Anjani",
    isPrimary: true,
    passwordHash: null,
    createdAt: 0,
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
  const ratingsRaw = window.localStorage.getItem(LEGACY_KEYS.ratings);
  const likesRaw = window.localStorage.getItem(LEGACY_KEYS.likes);
  const dislikesRaw = window.localStorage.getItem(LEGACY_KEYS.dislikes);
  const ignoredRaw = window.localStorage.getItem(LEGACY_KEYS.ignored);
  const watchedRaw = window.localStorage.getItem(LEGACY_KEYS.watched);
  const watchlistRaw = window.localStorage.getItem(LEGACY_KEYS.watchlist);
  const ratingTsRaw = window.localStorage.getItem(LEGACY_KEYS.ratingTs);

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
    const rec = raw as Record<string, unknown>;
    const id = Number(rec.id);
    const title = typeof rec.title === "string" ? rec.title.trim().slice(0, 120) : "";
    if (!Number.isInteger(id) || !title) continue;
    const starsNum = Number(rec.stars);
    out.push({
      id,
      title,
      year: typeof rec.year === "string" ? rec.year.trim().slice(0, 10) : String(Number(rec.year) || ""),
      genres: Array.isArray(rec.genres) ? rec.genres.slice(0, 10).map((g) => String(g).slice(0, 40)) : [],
      lang_code: typeof rec.lang_code === "string" ? rec.lang_code.trim().slice(0, 8) : "te",
      stars: Number.isFinite(starsNum) && starsNum >= 1 && starsNum <= 5 ? Math.round(starsNum) : undefined,
      note: typeof rec.note === "string" ? rec.note.slice(0, 240) : undefined,
      added_at: Number.isFinite(Number(rec.added_at)) ? Number(rec.added_at) : Date.now(),
    });
  }
  return out;
}

function sanitizeAddons(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .slice(0, 100)
    .filter((v) => typeof v === "string" || typeof v === "number")
    .map((v) => String(v).trim().slice(0, 80))
    .filter(Boolean);
}

function normalizeProfile(raw: Partial<Profile>): Profile {
  const rawId = String(raw.id || `p_${Date.now()}`).slice(0, 80);
  const id = rawId === "anjani" ? PRIMARY_PROFILE_ID : rawId;
  const isPrimary = id === PRIMARY_PROFILE_ID || Boolean(raw.isPrimary);
  const data = raw.data || createEmptyProfileData();
  const validHash =
    typeof raw.passwordHash === "string" &&
    (raw.passwordHash.startsWith("pbkdf2_sha256$") || raw.passwordHash.startsWith("$argon2"))
      ? raw.passwordHash
      : null;

  return {
    id,
    name: String(raw.name || (isPrimary ? "Anjani" : "Profile")).trim().slice(0, 40) || "Profile",
    isPrimary,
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
      customItems: sanitizeCustomItems(data.customItems),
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
  for (const item of [...(base.customItems || []), ...(incoming.customItems || [])]) {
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
    customItems: mergedCustom,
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

  const stored = safeParseJson<Partial<Profile>[] | null>(
    window.localStorage.getItem(STORAGE_KEY),
    null
  );
  if (Array.isArray(stored) && stored.length > 0) {
    const hadAnjani = stored.some((p) => p?.id === "anjani");
    const migrated = migrateAnjaniToPrimary(stored);
    if (hadAnjani) {
      saveProfiles(migrated);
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

export function saveProfiles(profiles: Profile[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles));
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

export function createProfile(name: string, passwordHash: string | null): Profile {
  const cleanName = name.trim().slice(0, 40) || "Guest";
  const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "guest";
  return {
    id: `${slug}-${Date.now().toString(36)}`,
    name: cleanName,
    isPrimary: false,
    passwordHash,
    createdAt: Date.now(),
    data: createEmptyProfileData(),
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
    id: -Math.floor(Date.now() % 1000000000),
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
