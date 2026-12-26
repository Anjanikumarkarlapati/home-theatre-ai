import { resolveMovieFranchise } from "@/lib/franchiseGraph";
import type { Movie } from "@/lib/types";

export type SimilarMatchMode =
  | "all"
  | "franchise"
  | "genre"
  | "cast"
  | "director"
  | "vibe"
  | "era"
  | "timeline";

export interface SimilarMovieMatch {
  movie: Movie;
  score: number;
  reason: string;
}

export const SIMILAR_MATCH_OPTIONS: Array<{
  key: SimilarMatchMode;
  label: string;
  description: string;
}> = [
  { key: "all", label: "All Similar", description: "Balanced 6-axis match" },
  { key: "genre", label: "Same Genre", description: "Shared genre DNA" },
  { key: "cast", label: "Same Cast", description: "Shared actors" },
  { key: "director", label: "Same Director", description: "Same filmmaker" },
  { key: "vibe", label: "Same Vibe", description: "Tone & mood match" },
  { key: "era", label: "Same Era", description: "Same decade & craft" },
  { key: "timeline", label: "Same Timeline", description: "Close years or story period" },
];

const DARK_TONE_RE = /\b(dark|gritty|noir|crime|serial killer|vengeance|corrupt|brooding|shadow|psycholog\w*|mystery|thriller|brutal|assassin|mafia|gangster)\b/i;
const LIGHT_TONE_RE = /\b(feel-good|lighthearted|slapstick|rom-?com|breezy|quirky|wholesome|cute|kids|musical|holiday|wedding)\b/i;
const TIMELINE_TAGS: Array<{ key: string; label: string; re: RegExp }> = [
  { key: "period", label: "Period Drama", re: /\b(period|historical|history|ancient|empire|kingdom|colonial)\b/i },
  { key: "mytho", label: "Mythological", re: /\b(mytholog\w*|devotional|epic|legend|god|divine)\b/i },
  { key: "war", label: "Wartime", re: /\b(world war|wartime|soldier|battlefield|military)\b/i },
  { key: "scifi_future", label: "Sci-Fi Future", re: /\b(dystop\w*|cyberpunk|future|space|post-?apocalyp\w*|sci-?fi)\b/i },
  { key: "retro", label: "Retro Era", re: /\b(1970s|1980s|1990s|retro|vintage)\b/i },
];

function splitPeople(raw?: string): string[] {
  if (!raw || typeof raw !== "string") return [];
  return raw
    .split(/[,/&]| and /i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
}

function norm(value: string): string {
  return value.trim().toLowerCase();
}

function textBlob(m: Movie): string {
  return [m.title, m.overview, m.why, ...(m.moods || []), ...(m.genres || []), ...(m.keywords || [])]
    .filter(Boolean)
    .join(" ");
}

function classifyPolarity(m: Movie): "dark" | "light" | "neutral" {
  const gs = new Set((m.genres || []).map(norm));
  const ms = new Set((m.moods || []).map(norm));
  const blob = textBlob(m);
  if (
    ms.has("dark") ||
    ms.has("gritty") ||
    (gs.has("crime") && (gs.has("mystery") || gs.has("thriller"))) ||
    (DARK_TONE_RE.test(blob) && !LIGHT_TONE_RE.test(blob))
  ) {
    return "dark";
  }
  if (
    (gs.has("comedy") || gs.has("family") || ms.has("feel-good") || ms.has("light")) &&
    !gs.has("crime") &&
    !gs.has("horror")
  ) {
    return "light";
  }
  return "neutral";
}

function timelineTags(m: Movie): Set<string> {
  const blob = textBlob(m);
  const out = new Set<string>();
  for (const tag of TIMELINE_TAGS) {
    if (tag.re.test(blob)) out.add(tag.key);
  }
  return out;
}

export function searchAnchorMovies(query: string, catalog: Movie[], limit = 8): Movie[] {
  const q = norm(query);
  if (!q) {
    return [...catalog]
      .filter((m) => m.is_released)
      .sort((a, b) => (b.bayesian_quality || 0) - (a.bayesian_quality || 0))
      .slice(0, limit);
  }
  const scored: Array<{ movie: Movie; rank: number }> = [];
  for (const movie of catalog) {
    const title = norm(movie.title || "");
    const orig = norm(movie.original_title || "");
    const cast = norm(movie.cast || "");
    const dir = norm(movie.director || "");
    let rank = 0;
    if (title === q || orig === q) rank = 100;
    else if (title.startsWith(q) || orig.startsWith(q)) rank = 80;
    else if (title.includes(q) || orig.includes(q)) rank = 60;
    else if (dir.includes(q)) rank = 45;
    else if (cast.includes(q)) rank = 40;
    if (rank > 0) {
      scored.push({ movie, rank: rank + (movie.bayesian_quality || 0) * 5 });
    }
  }
  return scored
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit)
    .map((item) => item.movie);
}

export function rankSimilarMovies(
  anchor: Movie,
  catalog: Movie[],
  mode: SimilarMatchMode,
  excludedIds?: Set<number>,
  limit = 24
): SimilarMovieMatch[] {
  if (mode === "franchise") {
    const fr = resolveMovieFranchise(anchor, catalog);
    if (!fr) return [];
    return fr.movies
      .filter((m) => !(excludedIds && excludedIds.has(m.id)))
      .slice(0, limit)
      .map((movie) => ({
        movie,
        score: 100,
        reason: fr.franchiseLabel,
      }));
  }

  const anchorGenresArr = (anchor.genres || []).map(norm).filter(Boolean);
  const anchorGenres = new Set(anchorGenresArr);
  const anchorPrimaryGenre = anchorGenresArr[0] || "";
  const anchorIsAnimated = anchorGenres.has("animation");
  const anchorMoods = new Set((anchor.moods || []).map(norm).filter(Boolean));
  const anchorPolarity = classifyPolarity(anchor);
  const anchorTimeline = timelineTags(anchor);
  const anchorCastList = splitPeople(anchor.cast);
  const anchorCastRank = new Map(anchorCastList.map((name, idx) => [norm(name), idx]));
  const anchorDirsList = splitPeople(anchor.director);
  const anchorDirsSet = new Set(anchorDirsList.map(norm));
  const anchorYear = Number(anchor.year) || 0;
  const anchorDecade = anchorYear > 0 ? Math.floor(anchorYear / 10) : 0;
  const anchorLang = norm(anchor.lang_code || "");
  const franchisePeerIds = new Set(
    (resolveMovieFranchise(anchor, catalog)?.movies || []).map((m) => m.id)
  );

  const results: SimilarMovieMatch[] = [];

  for (const movie of catalog) {
    if (movie.id === anchor.id) continue;
    if (excludedIds && excludedIds.has(movie.id)) continue;

    const mGenres = (movie.genres || []).map(norm).filter(Boolean);
    const mIsAnimated = mGenres.includes("animation");
    const mIsFamily = mGenres.includes("family");
    const sharedGenres = (movie.genres || []).filter((g) => anchorGenres.has(norm(g)));
    const primaryGenreMatch = Boolean(anchorPrimaryGenre) && mGenres.includes(anchorPrimaryGenre);
    const sharedMoods = (movie.moods || []).filter((m) => anchorMoods.has(norm(m)));
    const mPolarity = classifyPolarity(movie);
    const mCast = splitPeople(movie.cast);
    const sharedCast = mCast.filter((c) => anchorCastRank.has(norm(c)));
    const leadCastOverlap = sharedCast.some((c) => (anchorCastRank.get(norm(c)) ?? 99) <= 1);
    const sharedDirs = splitPeople(movie.director).filter((d) => anchorDirsSet.has(norm(d)));
    const sameLang = Boolean(anchorLang) && norm(movie.lang_code || "") === anchorLang;
    const movieYear = Number(movie.year) || 0;
    const movieDecade = movieYear > 0 ? Math.floor(movieYear / 10) : 0;
    const yearGap = anchorYear > 0 && movieYear > 0 ? Math.abs(movieYear - anchorYear) : 99;
    const mTimeline = timelineTags(movie);
    const sharedTimeline = Array.from(anchorTimeline).filter((t) => mTimeline.has(t));
    const inSameFranchise = franchisePeerIds.has(movie.id);
    const quality = Number(movie.bayesian_quality) || 0;

    // Live-action dark crime/thriller must not recommend animated kids/family titles in non-franchise modes.
    const mediumToneMismatchPenalty =
      !anchorIsAnimated && anchorPolarity === "dark" && (mIsAnimated || mIsFamily) && !inSameFranchise
        ? -12
        : 0;
    const oppositePolarityPenalty =
      anchorPolarity === "dark" && mPolarity === "light" && !inSameFranchise
        ? -8
        : anchorPolarity === "light" && mPolarity === "dark" && !inSameFranchise
          ? -6
          : 0;

    let score = 0;
    let reason = "";

    switch (mode) {
      case "genre": {
        if (sharedGenres.length === 0) continue;
        score =
          sharedGenres.length * 3.2 +
          (primaryGenreMatch ? 2.5 : 0) +
          (sameLang ? 1.2 : 0) +
          quality +
          mediumToneMismatchPenalty;
        reason = sharedGenres.slice(0, 2).join(" · ");
        break;
      }
      case "cast": {
        if (sharedCast.length === 0) continue;
        score =
          sharedCast.length * 4.5 +
          (leadCastOverlap ? 2.5 : 0) +
          sharedGenres.length * 0.8 +
          quality;
        reason = `With ${sharedCast.slice(0, 2).join(", ")}`;
        break;
      }
      case "director": {
        if (sharedDirs.length === 0) continue;
        score = sharedDirs.length * 7.5 + sharedGenres.length * 0.8 + quality;
        reason = `Dir. ${sharedDirs[0]}`;
        break;
      }
      case "vibe": {
        if (sharedMoods.length === 0 && mPolarity !== anchorPolarity) continue;
        const polarityBonus = mPolarity === anchorPolarity && anchorPolarity !== "neutral" ? 3.5 : 0;
        score =
          sharedMoods.length * 3.2 +
          polarityBonus +
          (sameLang ? 1.0 : 0) +
          quality +
          mediumToneMismatchPenalty +
          oppositePolarityPenalty;
        reason =
          sharedMoods.length > 0
            ? sharedMoods.slice(0, 2).join(" · ")
            : `${anchorPolarity === "dark" ? "Dark & Gritty" : "Warm & Light"} vibe`;
        break;
      }
      case "era": {
        if (!sameLang || !anchorDecade || movieDecade !== anchorDecade || yearGap > 4) continue;
        score = (5 - yearGap) * 2 + sharedGenres.length * 1.5 + quality;
        reason = `${(movie.lang_code || "").toUpperCase()} · ${movie.year}`;
        break;
      }
      case "timeline": {
        const closeYears = yearGap <= 3;
        if (!closeYears && sharedTimeline.length === 0) continue;
        score =
          (closeYears ? (4 - yearGap) * 2.2 : 0) +
          sharedTimeline.length * 3.5 +
          (sameLang ? 1.2 : 0) +
          sharedGenres.length * 1.1 +
          quality;
        reason =
          sharedTimeline.length > 0
            ? TIMELINE_TAGS.find((t) => t.key === sharedTimeline[0])?.label || `${movie.year}`
            : `Released ${movie.year}`;
        break;
      }
      case "all":
      default: {
        if (
          !inSameFranchise &&
          sharedDirs.length === 0 &&
          sharedCast.length === 0 &&
          sharedGenres.length === 0 &&
          sharedMoods.length === 0
        ) {
          continue;
        }
        const polarityBonus = mPolarity === anchorPolarity && anchorPolarity !== "neutral" ? 2.8 : 0;
        score =
          (inSameFranchise && !mIsAnimated ? 8.5 : inSameFranchise ? 2.0 : 0) +
          sharedDirs.length * 6.5 +
          sharedCast.length * 3.8 +
          (leadCastOverlap ? 2.2 : 0) +
          sharedGenres.length * 2.2 +
          (primaryGenreMatch ? 1.8 : 0) +
          sharedMoods.length * 2.4 +
          polarityBonus +
          (sameLang ? 1.5 : 0) +
          (yearGap <= 3 ? 0.8 : 0) +
          sharedTimeline.length * 1.2 +
          quality * 0.9 +
          mediumToneMismatchPenalty +
          oppositePolarityPenalty;

        if (inSameFranchise) reason = "Same Franchise";
        else if (sharedDirs.length > 0) reason = `Dir. ${sharedDirs[0]}`;
        else if (sharedCast.length > 0) reason = `With ${sharedCast[0]}`;
        else if (sharedMoods.length > 0) reason = sharedMoods.slice(0, 2).join(" · ");
        else if (sharedGenres.length > 0) reason = sharedGenres.slice(0, 2).join(" · ");
        break;
      }
    }

    if (score <= 0 && mode !== "cast" && mode !== "director") continue;
    results.push({ movie, score, reason });
  }

  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}
