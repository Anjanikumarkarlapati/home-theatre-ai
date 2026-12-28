/**
 * #1 Home Rail Engine — "Best Movies This Weekend (Released This Week)"
 *
 * Ranks fresh weekly releases across Telugu, Hindi, English, and All Languages:
 * - Reads daily CI/CD-generated `meta.weekend_releases[activeLang]` first
 * - Gracefully supplements from recent `release_date` / `ott_first_seen_at` when active OTT/mood filters narrow the set
 * - Applies personal Taste DNA + Indian OTT boost while strictly enforcing year >= 2000, is_released, and zero excluded/disliked leakage
 */

import { matchesLanguageSelection } from "./artworkSegregation";
import { getCatalogFastIndex } from "./catalogIndex";
import { matchPlatformFilter } from "./ottPlatforms";
import { RECSYS_CONTRACT } from "./recsysContract";
import { calibratedMmr, tasteDailyKey, tasteHomeScore } from "./tasteEngine";
import type { CatalogMeta, Movie, TasteModel } from "./types";

export interface WeekendReleasesRail {
  title: string;
  subtitle: string;
  weekLabel: string;
  movies: Movie[];
}

const LANG_TITLES: Record<"all" | "te" | "hi" | "en", string> = {
  all: "Best Movies This Weekend",
  te: "Best Telugu Movies This Weekend",
  hi: "Best Hindi Movies This Weekend",
  en: "Best English Movies This Weekend",
};

function parseIsoDayMs(raw?: string | null): number {
  if (!raw || typeof raw !== "string") return 0;
  const trimmed = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return 0;
  const ts = Date.parse(`${trimmed}T00:00:00Z`);
  return Number.isFinite(ts) ? ts : 0;
}

function formatFallbackWeekLabel(referenceIso?: string): string {
  const refMs = parseIsoDayMs(referenceIso) || Date.now();
  const end = new Date(refMs);
  const start = new Date(refMs - 6 * 24 * 60 * 60 * 1000);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const sMonth = months[start.getUTCMonth()];
  const eMonth = months[end.getUTCMonth()];
  const sDay = start.getUTCDate();
  const eDay = end.getUTCDate();
  const span = sMonth === eMonth ? `${sMonth} ${sDay}–${eDay}` : `${sMonth} ${sDay}–${eMonth} ${eDay}`;
  return `Released this week · ${span} · Updated daily`;
}

export function buildWeekendReleasesRail(
  catalog: Movie[],
  meta: CatalogMeta | null,
  model: TasteModel,
  opts: {
    activeLang: "all" | "te" | "hi" | "en";
    activePlatform?: string;
    activeMood?: string;
    dailyKey?: string;
    limit?: number;
  }
): WeekendReleasesRail {
  const activeLang = opts.activeLang;
  const activePlatform = opts.activePlatform ?? "ALL";
  const activeMood = opts.activeMood ?? "ALL";
  const dailyKey = opts.dailyKey ?? tasteDailyKey();
  const limit = opts.limit ?? 16;

  const title = LANG_TITLES[activeLang] || LANG_TITLES.all;
  const weekLabel = meta?.weekend_releases?.week_label || formatFallbackWeekLabel(meta?.build_day);
  const subtitle = weekLabel.includes("Released")
    ? weekLabel
    : `Released this week · ${weekLabel} · Updated daily`;

  if (catalog.length === 0) {
    return { title, subtitle, weekLabel, movies: [] };
  }

  const fastIdx = getCatalogFastIndex(catalog);
  const deduped = fastIdx.getDeduped(activeLang !== "all" ? activeLang : model.dominantLang);
  const refMs = parseIsoDayMs(meta?.build_day) || Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  const curatedIds = meta?.weekend_releases?.[activeLang] || [];
  const curatedRankMap = new Map<number, number>();
  curatedIds.forEach((id, idx) => curatedRankMap.set(id, idx));

  const scored: Array<{ movie: Movie; score: number }> = [];
  for (const mv of deduped) {
    const yr = Number(mv.year);
    if (!Number.isFinite(yr) || yr < RECSYS_CONTRACT.min_release_year || !mv.is_released) continue;
    if (model.excludedIds.has(mv.id) || model.negativeIds.has(mv.id)) continue;
    if (!matchesLanguageSelection(mv, activeLang)) continue;
    if (activePlatform !== "ALL" && !matchPlatformFilter(mv.platforms, activePlatform)) continue;
    if (
      activeMood !== "ALL" &&
      !mv.moods.some((m) => m.toLowerCase() === activeMood.toLowerCase())
    ) {
      continue;
    }

    const relMs = parseIsoDayMs(mv.release_date);
    const ottMs = parseIsoDayMs(mv.ott_first_seen_at);
    const newestMs = Math.max(relMs, ottMs);
    const ageDays = newestMs > 0 ? Math.max(0, (refMs - newestMs) / dayMs) : 9999;

    const curatedIdx = curatedRankMap.get(mv.id);
    const isCurated = curatedIdx !== undefined;
    const isThisWeek = ageDays <= 7;
    const isThisMonth = ageDays <= 35;
    const isRecentYear = yr >= new Date(refMs).getUTCFullYear() - 1;

    // Only keep curated weekly picks, fresh OTT/theatrical releases, or recent-year quality backfill
    if (!isCurated && !isThisWeek && !isThisMonth && !mv.is_new && !isRecentYear) {
      continue;
    }

    let freshnessTier = 0;
    if (isThisWeek) freshnessTier = 1.45;
    else if (ageDays <= 14) freshnessTier = 1.1;
    else if (isThisMonth) freshnessTier = 0.78;
    else if (mv.is_new) freshnessTier = 0.55;
    else freshnessTier = 0.18 + Math.max(0, 0.12 - ageDays / 4000);

    const curatedBoost = isCurated ? Math.max(0.25, 0.95 - curatedIdx * 0.03) : 0;
    const taste = tasteHomeScore(mv, model, dailyKey, {
      stats: fastIdx.qualityStats,
      preferredPlatform: activePlatform,
    });

    scored.push({
      movie: mv,
      score: freshnessTier + curatedBoost + taste * 0.85,
    });
  }

  const picked = calibratedMmr(scored, limit, {
    maxPerDirector: RECSYS_CONTRACT.surface_configs.home.max_per_director,
  });

  return { title, subtitle, weekLabel, movies: picked };
}
