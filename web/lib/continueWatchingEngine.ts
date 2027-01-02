/**
 * Dedicated Continue Watching Engine.
 *
 * Fixes the classic bug where Continue Watching inherited `tasteModel.excludedIds`
 * (which contains `watchlist` and `ratings`), causing saved or rated movies launched on OTT
 * to immediately vanish from Continue Watching.
 *
 * Invariants:
 * - Excludes ONLY terminal states: `watched`, `dislikes`, `ignored`, explicit low `ratings <= 2`,
 *   or stale launches older than `maxAgeDays` (default 30 days).
 * - Keeps watchlisted and positively rated (>= 3★) launched movies visible until watched/dismissed.
 * - Preserves the exact OTT platform the user launched on (`entry.platform`) with Indian OTT fallback.
 * - Supports HLC-style deterministic timestamp merge across devices without reviving watched/dismissed items.
 */

import { matchPlatformFilter, normalizeOttKey } from "./ottPlatforms";
import { assessIndianOttAvailability, INDIAN_OTT_UNAVAILABLE_MSG } from "./outlierDetector";
import { RECSYS_CONTRACT } from "./recsysContract";
import { appendEventWithRingCap, newClientEventId } from "./profileStore";
import type { InProgressEntry, Movie, Profile, ProfileData, RankedCard } from "./types";

const DEFAULT_MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

export function buildContinueWatchingTerminalExcludedIds(profileData: ProfileData): Set<number> {
  const excluded = new Set<number>();
  for (const id of profileData.watched || []) excluded.add(id);
  for (const id of profileData.dislikes || []) excluded.add(id);
  for (const id of profileData.ignored || []) excluded.add(id);
  for (const id of profileData.abandoned || []) excluded.add(id);
  for (const [k, stars] of Object.entries(profileData.ratings || {})) {
    const id = Number(k);
    if (Number.isInteger(id) && id > 0 && Number(stars) <= 2) {
      excluded.add(id);
    }
  }
  return excluded;
}

export function mergeInProgressWithHlc(
  local: InProgressEntry[] = [],
  remote: InProgressEntry[] = [],
  terminalExcludedIds: Set<number> = new Set(),
  opts?: { nowMs?: number; maxAgeDays?: number; maxEntries?: number }
): InProgressEntry[] {
  const nowMs = opts?.nowMs ?? Date.now();
  const maxAgeMs = Math.max(1, opts?.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS) * DAY_MS;
  const maxEntries = Math.max(1, opts?.maxEntries ?? 24);
  const byMovie = new Map<number, InProgressEntry>();

  const ingest = (list: InProgressEntry[]) => {
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const movieId = Number(raw.movie_id);
      if (!Number.isInteger(movieId) || movieId <= 0) continue;
      if (terminalExcludedIds.has(movieId)) continue;
      const launchedAt = Number(raw.launched_at) || 0;
      if (launchedAt <= 0 || nowMs - launchedAt > maxAgeMs) continue;
      const platform = (raw.platform || "OTT").trim() || "OTT";
      const prev = byMovie.get(movieId);
      if (!prev || launchedAt > prev.launched_at) {
        byMovie.set(movieId, {
          movie_id: movieId,
          platform,
          launched_at: launchedAt,
        });
      } else if (launchedAt === prev.launched_at && prev.platform === "OTT" && platform !== "OTT") {
        byMovie.set(movieId, {
          movie_id: movieId,
          platform,
          launched_at: launchedAt,
        });
      }
    }
  };

  ingest(local);
  ingest(remote);

  return Array.from(byMovie.values())
    .sort((a, b) => b.launched_at - a.launched_at || a.movie_id - b.movie_id)
    .slice(0, maxEntries);
}

export function removeContinueWatchingEntry(
  profile: Profile,
  movieId: number,
  markWatched = false,
  nowMs: number = Date.now()
): Profile {
  const nextInProgress = (profile.data.inProgress || []).filter((e) => e.movie_id !== movieId);
  const watchedSet = new Set(profile.data.watched || []);
  if (markWatched) watchedSet.add(movieId);

  const { events } = appendEventWithRingCap(profile.data.events, {
    client_event_id: newClientEventId(),
    item_id: movieId,
    type: markWatched ? "watch" : "dismiss",
    meta: { source: "continue_watching" },
    ts: nowMs,
    synced: false,
  });

  return {
    ...profile,
    data: {
      ...profile.data,
      inProgress: nextInProgress,
      watched: Array.from(watchedSet),
      events,
    },
  };
}

export function buildContinueWatchingRail(
  catalog: Movie[],
  profileData: ProfileData,
  opts?: {
    activePlatform?: string;
    nowMs?: number;
    maxAgeDays?: number;
    limit?: number;
    minYear?: number;
  }
): RankedCard[] {
  const nowMs = opts?.nowMs ?? Date.now();
  const maxAgeDays = opts?.maxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  const maxAgeMs = Math.max(1, maxAgeDays) * DAY_MS;
  const limit = Math.max(1, opts?.limit ?? 12);
  const minYear = opts?.minYear ?? RECSYS_CONTRACT.min_release_year;

  const entries = profileData.inProgress || [];
  if (entries.length === 0) return [];

  const terminalExcluded = buildContinueWatchingTerminalExcludedIds(profileData);
  const byId = new Map<number, Movie>();
  for (let i = 0; i < catalog.length; i++) {
    byId.set(catalog[i].id, catalog[i]);
  }

  const ordered = mergeInProgressWithHlc(entries, [], terminalExcluded, {
    nowMs,
    maxAgeDays,
    maxEntries: limit * 2,
  });

  const activePlat = (opts?.activePlatform || "").trim().toLowerCase();
  const filterByPlat = activePlat.length > 0 && activePlat !== "all";

  const cards: RankedCard[] = [];
  for (let i = 0; i < ordered.length && cards.length < limit; i++) {
    const entry = ordered[i];
    const movie = byId.get(entry.movie_id);
    if (!movie) continue;
    const yr = Number(movie.year);
    if (!Number.isFinite(yr) || yr < minYear || !movie.is_released) continue;
    if (nowMs - entry.launched_at > maxAgeMs) continue;

    const ott = assessIndianOttAvailability(movie, opts?.activePlatform);
    const launchedPlatform = entry.platform && entry.platform !== "OTT" ? entry.platform : ott.primaryShortLabel;

    if (filterByPlat) {
      const targetKey = normalizeOttKey(opts?.activePlatform);
      const launchedKey = normalizeOttKey(launchedPlatform);
      const platMatches =
        (targetKey !== "other" && launchedKey === targetKey) ||
        matchPlatformFilter(movie.platforms || [], opts?.activePlatform || "");
      if (!platMatches) continue;
    }

    const resumeLabel = launchedPlatform
      ? `Resume on ${launchedPlatform}`
      : ott.availableInIndia && ott.primaryShortLabel
        ? `Resume on ${ott.primaryShortLabel}`
        : INDIAN_OTT_UNAVAILABLE_MSG;

    const ageDays = Math.max(0, (nowMs - entry.launched_at) / DAY_MS);
    const recencyScore = Math.max(0.1, Number((1 - ageDays / (maxAgeDays + 1) - i * 0.015).toFixed(4)));

    cards.push({
      movie,
      score: recencyScore,
      reason: resumeLabel,
      surface: "continue_watching",
      availableInIndia: ott.availableInIndia || Boolean(launchedPlatform),
      primaryOtt: launchedPlatform || ott.primaryShortLabel || null,
      availabilityMessage: ott.availabilityMessage,
    });
  }

  return cards;
}
