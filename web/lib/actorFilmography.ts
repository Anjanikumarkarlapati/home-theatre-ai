/**
 * Complete Zero-Omission Actor Filmography Divided by Genre.
 *
 * Product invariants:
 * - Scans 100% of every movie's full `cast` string (never truncated to top 6 or capped at 8 results).
 * - Applies conditional `resolveEffectiveMinYear` (`year >= 2000` by default; `< 2000` unlocked on explicit opt-in).
 * - Partitions movies across canonical genre buckets (Comedy, Action, Thriller, Drama,
 *   Sci-Fi & Fantasy, Romance, Crime & Mystery, Family & Animation, Other) with zero omissions.
 * - Merges local catalog metadata (verified Indian OTT actions & ratings) with optional remote TMDB credits.
 */

import { getCatalogFastIndex, fastNormalize, splitPeopleFast } from "./catalogIndex";
import { orderInvariantFuzzyScore, resolveEffectiveMinYear } from "./nlpTokenizer";
import type { Movie } from "./types";

export interface ActorGenreBucket {
  key: string;
  label: string;
  movies: Movie[];
}

export interface ActorFilmographyResult {
  actorName: string;
  minYear: number;
  allowPre2000: boolean;
  totalCount: number;
  byGenre: ActorGenreBucket[];
  allMovies: Movie[];
  pre2000HiddenCount: number;
}

const CANONICAL_GENRE_BUCKETS: ReadonlyArray<{
  key: string;
  label: string;
  match: ReadonlySet<string>;
}> = [
  { key: "action", label: "Action", match: new Set(["action", "adventure", "war"]) },
  { key: "comedy", label: "Comedy", match: new Set(["comedy"]) },
  { key: "thriller", label: "Thriller", match: new Set(["thriller", "horror"]) },
  { key: "drama", label: "Drama", match: new Set(["drama", "history", "biography", "sports"]) },
  {
    key: "scifi_fantasy",
    label: "Sci-Fi & Fantasy",
    match: new Set(["sci-fi", "science fiction", "fantasy"]),
  },
  { key: "romance", label: "Romance", match: new Set(["romance", "music", "musical"]) },
  { key: "crime_mystery", label: "Crime & Mystery", match: new Set(["crime", "mystery"]) },
  {
    key: "family_animation",
    label: "Family & Animation",
    match: new Set(["family", "animation"]),
  },
];

function movieYearNum(movie: Movie): number {
  const yr = Number(movie.year || String(movie.release_date || "").slice(0, 4));
  return Number.isFinite(yr) && yr > 1800 ? yr : 0;
}

function movieScoreNum(movie: Movie): number {
  if (typeof movie.score_num === "number" && Number.isFinite(movie.score_num)) {
    return movie.score_num;
  }
  const parsed = Number.parseFloat(movie.score || "");
  return Number.isFinite(parsed) ? parsed : (movie.bayesian_quality || 0) * 10;
}

function matchesActorName(candidateActor: string, targetNorm: string): boolean {
  const candNorm = fastNormalize(candidateActor);
  if (!candNorm || !targetNorm) return false;
  if (candNorm === targetNorm) return true;
  // Exact full-name token containment (e.g. "prabhas" in "prabhas raju" or "nani" exact token)
  const candWords = candNorm.split(" ").filter(Boolean);
  const targetWords = targetNorm.split(" ").filter(Boolean);
  if (targetWords.length === 1) {
    if (candWords.includes(targetWords[0])) return true;
    return targetWords[0].length >= 5 && orderInvariantFuzzyScore(targetWords, candWords) >= 0.86;
  }
  if (candNorm.includes(targetNorm) || targetNorm.includes(candNorm)) return true;
  return orderInvariantFuzzyScore(targetWords, candWords) >= 0.82;
}

function classifyGenreBuckets(movie: Movie): Array<{ key: string; label: string }> {
  const genresLower = (movie.genres || []).map((g) => g.trim().toLowerCase()).filter(Boolean);
  const matched: Array<{ key: string; label: string }> = [];
  for (const bucket of CANONICAL_GENRE_BUCKETS) {
    if (genresLower.some((g) => bucket.match.has(g))) {
      matched.push({ key: bucket.key, label: bucket.label });
    }
  }
  if (matched.length === 0) {
    matched.push({ key: "other", label: "Other Cinema" });
  }
  return matched;
}

function sortFilmographyMovies(movies: Movie[]): Movie[] {
  return [...movies].sort((a, b) => {
    const yd = movieYearNum(b) - movieYearNum(a);
    if (yd !== 0) return yd;
    const sd = movieScoreNum(b) - movieScoreNum(a);
    if (Math.abs(sd) > 0.01) return sd;
    return a.id - b.id;
  });
}

function buildBuckets(
  actorName: string,
  movies: Movie[],
  minYear: number,
  allowPre2000: boolean,
  pre2000HiddenCount: number
): ActorFilmographyResult {
  const sortedAll = sortFilmographyMovies(movies);
  const bucketMap = new Map<string, ActorGenreBucket>();

  for (const mv of sortedAll) {
    const buckets = classifyGenreBuckets(mv);
    for (const b of buckets) {
      let existing = bucketMap.get(b.key);
      if (!existing) {
        existing = { key: b.key, label: b.label, movies: [] };
        bucketMap.set(b.key, existing);
      }
      existing.movies.push(mv);
    }
  }

  const orderedBuckets: ActorGenreBucket[] = [];
  for (const def of CANONICAL_GENRE_BUCKETS) {
    const b = bucketMap.get(def.key);
    if (b && b.movies.length > 0) orderedBuckets.push(b);
  }
  const other = bucketMap.get("other");
  if (other && other.movies.length > 0) orderedBuckets.push(other);

  return {
    actorName,
    minYear,
    allowPre2000,
    totalCount: sortedAll.length,
    byGenre: orderedBuckets,
    allMovies: sortedAll,
    pre2000HiddenCount,
  };
}

/**
 * Detects whether a search query is looking up an actor present in the catalog.
 * Returns the canonical display name when matched (and avoids hijacking exact movie title queries).
 */
export function detectActorQueryInCatalog(
  query: string,
  catalog: Movie[]
): { actorName: string; matchCount: number } | null {
  const qNorm = fastNormalize(query);
  if (qNorm.length < 3) return null;
  const fastIdx = getCatalogFastIndex(catalog);

  // If the query is an exact movie title, let title search lead instead of hijacking as an actor
  for (const entry of fastIdx.entries) {
    if (entry.titleNorm === qNorm || (entry.origNorm && entry.origNorm === qNorm)) {
      return null;
    }
  }

  const counts = new Map<string, { display: string; count: number; exact: boolean }>();
  for (const entry of fastIdx.entries) {
    for (const castItem of entry.castNorms) {
      if (!castItem.norm) continue;
      const isExact = castItem.norm === qNorm;
      const isMatch = isExact || matchesActorName(castItem.raw, qNorm);
      if (!isMatch) continue;
      const prev = counts.get(castItem.norm);
      if (prev) {
        prev.count += 1;
        prev.exact = prev.exact || isExact;
      } else {
        counts.set(castItem.norm, { display: castItem.raw, count: 1, exact: isExact });
      }
    }
  }

  if (counts.size === 0) return null;
  const ranked = Array.from(counts.values()).sort(
    (a, b) => Number(b.exact) - Number(a.exact) || b.count - a.count
  );
  const best = ranked[0];
  if (!best || (!best.exact && best.count < 2 && qNorm.split(" ").length < 2)) {
    return null;
  }
  return { actorName: best.display, matchCount: best.count };
}

/**
 * Builds the complete, zero-omission filmography for an actor from the local catalog,
 * partitioned across canonical genre buckets.
 */
export function buildLocalActorFilmographyByGenre(
  actorName: string,
  catalog: Movie[],
  opts?: { allowPre2000?: boolean; query?: string }
): ActorFilmographyResult {
  const targetNorm = fastNormalize(actorName);
  const yearRes = resolveEffectiveMinYear({
    query: opts?.query,
    allowPre2000Override: opts?.allowPre2000,
  });
  const minYear = yearRes.minYear;
  const allowPre2000 = yearRes.explicitPre2000 || Boolean(opts?.allowPre2000);

  if (!targetNorm) {
    return {
      actorName: actorName.trim(),
      minYear,
      allowPre2000,
      totalCount: 0,
      byGenre: [],
      allMovies: [],
      pre2000HiddenCount: 0,
    };
  }

  const fastIdx = getCatalogFastIndex(catalog);
  const seenIds = new Set<number>();
  const seenTitleYears = new Set<string>();
  const matched: Movie[] = [];
  let pre2000HiddenCount = 0;
  let canonicalDisplay = actorName.trim();

  for (const entry of fastIdx.entries) {
    const movie = entry.movie;
    if (movie.is_released === false) continue;

    // Scan 100% of full cast (zero truncation!)
    const fullCast = entry.castList.length > 0 ? entry.castList : splitPeopleFast(movie.cast);
    let actorHit: string | null = null;
    for (let i = 0; i < fullCast.length; i++) {
      if (matchesActorName(fullCast[i], targetNorm)) {
        actorHit = fullCast[i];
        break;
      }
    }
    if (!actorHit) continue;
    if (fastNormalize(actorHit) === targetNorm) {
      canonicalDisplay = actorHit;
    }

    if (seenIds.has(movie.id)) continue;
    const yr = movieYearNum(movie);
    const titleKey = `${fastNormalize(movie.title)}|${yr}`;
    if (seenTitleYears.has(titleKey)) continue;

    if (yr > 0 && yr < minYear) {
      pre2000HiddenCount += 1;
      continue;
    }

    seenIds.add(movie.id);
    seenTitleYears.add(titleKey);
    matched.push(movie);
  }

  return buildBuckets(canonicalDisplay, matched, minYear, allowPre2000, pre2000HiddenCount);
}

/**
 * Merges local catalog filmography with remote TMDB person movie credits without losing
 * local verified Indian OTT links or omitting any remote films.
 */
export function mergeLocalAndRemoteActorFilmography(
  local: ActorFilmographyResult,
  remoteMovies: Movie[],
  opts?: { allowPre2000?: boolean; query?: string }
): ActorFilmographyResult {
  const yearRes = resolveEffectiveMinYear({
    query: opts?.query,
    allowPre2000Override: opts?.allowPre2000 ?? local.allowPre2000,
  });
  const minYear = yearRes.minYear;
  const allowPre2000 = yearRes.explicitPre2000 || Boolean(opts?.allowPre2000 ?? local.allowPre2000);

  const byId = new Map<number, Movie>();
  const byTitleYear = new Set<string>();
  let pre2000HiddenCount = local.pre2000HiddenCount;

  for (const mv of local.allMovies) {
    const yr = movieYearNum(mv);
    if (yr > 0 && yr < minYear) {
      pre2000HiddenCount += 1;
      continue;
    }
    byId.set(mv.id, mv);
    byTitleYear.add(`${fastNormalize(mv.title)}|${yr}`);
  }

  for (const rm of remoteMovies) {
    if (!rm || rm.is_released === false) continue;
    const yr = movieYearNum(rm);
    if (yr > 0 && yr < minYear) {
      pre2000HiddenCount += 1;
      continue;
    }
    if (byId.has(rm.id)) continue;
    const titleKey = `${fastNormalize(rm.title)}|${yr}`;
    if (byTitleYear.has(titleKey)) continue;
    byId.set(rm.id, rm);
    byTitleYear.add(titleKey);
  }

  return buildBuckets(
    local.actorName,
    Array.from(byId.values()),
    minYear,
    allowPre2000,
    pre2000HiddenCount
  );
}
