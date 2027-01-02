/**
 * Compliant Multi-Platform OTT Taste, Watchlist, Like, Dislike & Drop-Off Importer.
 *
 * Security & Compliance Boundary:
 * - Zero credential scraping, zero session theft, zero stored OTT passwords.
 * - Imports strictly from:
 *   1. Official user-exported files:
 *      - Netflix GDPR exports: `ViewingActivity.csv` (duration + abandoned <10m detection),
 *        `Ratings.csv` (Thumbs Up / Double Thumbs Up / Thumbs Down), `MyList.csv` (Watch Later),
 *        and legacy `NetflixViewingHistory.csv` ("Title,Date")
 *      - Amazon Prime Video privacy exports (CSV/JSON viewing history, watchlist, ratings)
 *      - JioHotstar / Disney+ Hotstar privacy exports (JSON watch history, watchlist, likes)
 *      - Apple TV+ privacy exports (CSV/JSON play history & Up Next watchlist)
 *      - IMDb ratings/watchlist CSV, Letterboxd ratings/watched/watchlist CSV, Trakt JSON
 *   2. Connected Tracker Sync (Trakt OAuth API & Letterboxd public diary RSS)
 *   3. User-Triggered Local Browser Companion Helper (`companion_json`)
 * - Automatically filters out TV series episodes, trailers, hooks, and teasers so
 *   movie taste models stay pure.
 */

import { getCatalogFastIndex, fastNormalize, fastPhonetic } from "./catalogIndex";
import { orderInvariantFuzzyScore } from "./nlpTokenizer";
import { appendEventWithRingCap } from "./profileStore";
import type { Movie, OttImportProviderSummary, Profile } from "./types";

export type HistoryImportFormat =
  | "auto"
  | "netflix_csv"
  | "netflix_viewing_activity_csv"
  | "netflix_ratings_csv"
  | "netflix_mylist_csv"
  | "prime_video_csv"
  | "prime_video_json"
  | "jiohotstar_json"
  | "apple_tv_csv"
  | "apple_tv_json"
  | "imdb_csv"
  | "letterboxd_csv"
  | "trakt_json"
  | "companion_json"
  | "text_lines";

export type ImportedSignalType =
  | "watched"
  | "liked"
  | "disliked"
  | "watchlist"
  | "abandoned";

export interface ParsedHistoryEntry {
  title: string;
  year?: number | null;
  stars?: number | null;
  watchedAt?: number | null;
  signal: ImportedSignalType;
  sourceFormat: Exclude<HistoryImportFormat, "auto">;
  provider?: string;
  tmdbId?: number | null;
  imdbId?: string | null;
  durationSec?: number | null;
}

export interface ImportHistoryReceipt {
  profile: Profile;
  parsedCount: number;
  matchedCount: number;
  skippedSeriesCount: number;
  unmatchedTitles: string[];
  addedWatched: number;
  addedLikes: number;
  addedDislikes: number;
  addedRatings: number;
  addedWatchlist: number;
  addedAbandoned: number;
  providerKey: string;
}

const TV_EPISODE_RE =
  /:\s*(season\s*\d+|series\s*\d+|part\s*\d+|limited\s+series|chapter\s*\d+|episode\s*\d+|book\s*\d+|volume\s*\d+)\b|\bS\d{1,2}E\d{1,2}\b|\bEp\.?\s*\d+\b/i;

const SUPPLEMENTAL_CLIP_RE =
  /\b(trailer|teaser|hook|recap|promo|preview|behind the scenes|featurette|clip)\b/i;

const TITLE_NOISE_SUFFIX_RE =
  /\s*(?:\((?:telugu|hindi|english|tamil|malayalam|kannada|dubbed|subbed|4k|uhd|hd|extended|director'?s?\s+cut|unrated|watched|seen|\d{4})\)|\[(?:telugu|hindi|english|dubbed|4k|hd|watched)\]|\s*[-–|]\s*(?:telugu|hindi|english|dubbed|watched)\s*$)/gi;

const IMPORT_TITLE_ALIASES: Array<[RegExp, string]> = [
  [/\bdrishiyam\b/gi, "drishyam"],
  [/\bbahuabli\b|\bbahubali\b/gi, "baahubali"],
  [/\bhi nana\b/gi, "hi nanna"],
  [/\bavesham\b/gi, "aavesham"],
  [/\bsalar\b/gi, "salaar"],
  [/\bmanjumel+\b|\bmanjummal\b/gi, "manjummel"],
  [/\bpremaluu+\b/gi, "premalu"],
  [/\bkantaraa\b/gi, "kantara"],
];

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

function parseDateMs(raw?: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseDurationToSeconds(raw?: string | null): number | null {
  if (!raw) return null;
  const clean = raw.trim();
  if (!clean) return null;
  // HH:MM:SS or MM:SS
  const parts = clean.split(":").map((p) => Number(p));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2 && parts.every((n) => Number.isFinite(n) && n >= 0)) {
    return parts[0] * 60 + parts[1];
  }
  const num = Number(clean);
  if (Number.isFinite(num) && num >= 0) return Math.round(num);
  return null;
}

function normalizeStarRating(rawVal: unknown, scaleMax: 5 | 10): number | null {
  const n = Number(rawVal);
  if (!Number.isFinite(n) || n <= 0) return null;
  const scaled = scaleMax === 10 ? n / 2 : n;
  return Math.max(1, Math.min(5, Math.round(scaled)));
}

function signalFromStars(stars: number | null): ImportedSignalType {
  if (stars === null) return "watched";
  if (stars >= 4) return "liked";
  if (stars <= 2) return "disliked";
  return "watched";
}

function cleanMovieTitle(rawTitle: string): string {
  let out = rawTitle
    .replace(TITLE_NOISE_SUFFIX_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  for (const [re, replacement] of IMPORT_TITLE_ALIASES) {
    out = out.replace(re, replacement);
  }
  return out.replace(/\s+/g, " ").trim();
}

export function isLikelyTvEpisodeTitle(title: string): boolean {
  const trimmed = title.trim();
  if (!trimmed) return true;
  if (TV_EPISODE_RE.test(trimmed)) return true;
  // Netflix format "Show Name: Episode Name" with >= 2 colons is almost always a TV episode
  const colonCount = (trimmed.match(/:/g) || []).length;
  if (colonCount >= 2) return true;
  return false;
}

function deterministicImportEventId(
  sourceFormat: string,
  movieId: number,
  signal: ImportedSignalType,
  ts: number
): string {
  const dayBucket = Math.floor(ts / (24 * 60 * 60 * 1000));
  const raw = `imp:${sourceFormat}:${movieId}:${signal}:${dayBucket}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `imp_${sourceFormat.slice(0, 12)}_${movieId}_${signal}_${(h >>> 0).toString(36)}`;
}

function providerFromFormat(fmt: Exclude<HistoryImportFormat, "auto">): string {
  if (fmt.startsWith("netflix")) return "netflix_export";
  if (fmt.startsWith("prime_video")) return "prime_export";
  if (fmt.startsWith("jiohotstar")) return "jiohotstar_export";
  if (fmt.startsWith("apple_tv")) return "appletv_export";
  if (fmt === "trakt_json") return "trakt";
  if (fmt === "letterboxd_csv") return "letterboxd";
  if (fmt === "imdb_csv") return "imdb_export";
  if (fmt === "companion_json") return "companion_helper";
  return "manual_import";
}

function parseJsonExport(
  parsed: unknown,
  formatHint: HistoryImportFormat
): ParsedHistoryEntry[] | null {
  if (!parsed || typeof parsed !== "object") return null;

  // 1A. CineQ Local Browser Companion Helper payload
  if (
    !Array.isArray(parsed) &&
    ((parsed as { source?: unknown }).source === "cineq_companion" ||
      formatHint === "companion_json")
  ) {
    const rec = parsed as Record<string, unknown>;
    const provider = String(rec.provider || "companion_helper").toLowerCase();
    const out: ParsedHistoryEntry[] = [];
    const pushBucket = (arr: unknown, signal: ImportedSignalType) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        if (typeof item === "string") {
          const title = cleanMovieTitle(item);
          if (!title || isLikelyTvEpisodeTitle(title)) continue;
          out.push({ title, signal, sourceFormat: "companion_json", provider });
          continue;
        }
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const title = cleanMovieTitle(String(obj.title || obj.name || ""));
        if (!title || isLikelyTvEpisodeTitle(title)) continue;
        const yearNum = Number(obj.year);
        const rawRating = obj.stars ?? obj.rating;
        const stars = rawRating !== undefined && rawRating !== null
          ? normalizeStarRating(rawRating, Number(rawRating) > 5 ? 10 : 5)
          : null;
        const tmdbNum = Number(obj.tmdbId ?? obj.tmdb_id);
        out.push({
          title,
          year: Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null,
          stars,
          watchedAt: parseDateMs(String(obj.watchedAt || obj.watched_at || obj.date || "")),
          signal: stars ? signalFromStars(stars) : signal,
          sourceFormat: "companion_json",
          provider,
          tmdbId: Number.isInteger(tmdbNum) && tmdbNum > 0 ? tmdbNum : null,
        });
      }
    };
    pushBucket(rec.liked ?? rec.likes, "liked");
    pushBucket(rec.disliked ?? rec.dislikes, "disliked");
    pushBucket(rec.watchlist ?? rec.watch_later ?? rec.myList, "watchlist");
    pushBucket(rec.watched ?? rec.history, "watched");
    pushBucket(rec.abandoned, "abandoned");
    pushBucket(rec.ratings, "watched");
    return out;
  }

  // 1B. JioHotstar / Apple TV+ / Prime Video structured JSON exports
  if (!Array.isArray(parsed)) {
    const rec = parsed as Record<string, unknown>;
    const watchHistoryArr =
      rec.watchHistory ??
      rec.watch_history ??
      rec.viewingHistory ??
      rec.playHistory ??
      rec.continueWatching;
    const watchlistArr =
      rec.watchlist ??
      rec.watchList ??
      rec.upNext ??
      rec.up_next ??
      rec.myList;
    const likedArr = rec.likes ?? rec.liked ?? rec.favorites;
    const dislikedArr = rec.dislikes ?? rec.disliked;

    if (
      Array.isArray(watchHistoryArr) ||
      Array.isArray(watchlistArr) ||
      Array.isArray(likedArr) ||
      Array.isArray(dislikedArr)
    ) {
      const detectedFmt: Exclude<HistoryImportFormat, "auto"> =
        formatHint === "prime_video_json"
          ? "prime_video_json"
          : formatHint === "apple_tv_json" || Array.isArray(rec.upNext) || Array.isArray(rec.playHistory)
            ? "apple_tv_json"
            : formatHint === "jiohotstar_json" || String(rec.platform || "").toLowerCase().includes("hotstar")
              ? "jiohotstar_json"
              : "prime_video_json";

      const out: ParsedHistoryEntry[] = [];
      const ingest = (arr: unknown, defaultSignal: ImportedSignalType) => {
        if (!Array.isArray(arr)) return;
        for (const rawItem of arr) {
          if (typeof rawItem === "string") {
            const t = cleanMovieTitle(rawItem);
            if (t && !isLikelyTvEpisodeTitle(t)) {
              out.push({ title: t, signal: defaultSignal, sourceFormat: detectedFmt });
            }
            continue;
          }
          if (!rawItem || typeof rawItem !== "object") continue;
          const obj = rawItem as Record<string, unknown>;
          const contentType = String(obj.contentType ?? obj.type ?? obj.mediaType ?? "").toLowerCase();
          if (contentType.includes("episode") || contentType.includes("series") || contentType.includes("show")) {
            continue;
          }
          const rawTitle = String(obj.title ?? obj.name ?? obj.contentTitle ?? obj.showTitle ?? "").trim();
          const title = cleanMovieTitle(rawTitle);
          if (!title || isLikelyTvEpisodeTitle(title)) continue;
          const yearNum = Number(obj.year ?? obj.releaseYear);
          const stars = obj.rating ? normalizeStarRating(obj.rating, Number(obj.rating) > 5 ? 10 : 5) : null;
          const watchedMs = parseDateMs(
            String(obj.watchedAt ?? obj.watched_at ?? obj.date ?? obj.timestamp ?? obj.addedAt ?? "")
          );
          const pct = Number(obj.completionPct ?? obj.progressPct ?? obj.percentWatched);
          const durationSec = parseDurationToSeconds(String(obj.duration ?? obj.watchDuration ?? ""));
          let sig = defaultSignal;
          if (stars !== null) sig = signalFromStars(stars);
          else if (defaultSignal === "watched" && Number.isFinite(pct) && pct > 0 && pct < 15) {
            sig = "abandoned";
          } else if (defaultSignal === "watched" && durationSec !== null && durationSec > 30 && durationSec < 600) {
            sig = "abandoned";
          }
          out.push({
            title,
            year: Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null,
            stars,
            watchedAt: watchedMs,
            signal: sig,
            sourceFormat: detectedFmt,
            durationSec,
          });
        }
      };

      ingest(likedArr, "liked");
      ingest(dislikedArr, "disliked");
      ingest(watchlistArr, "watchlist");
      ingest(watchHistoryArr, "watched");
      if (out.length > 0) return out;
    }
  }

  // 1C. Trakt JSON (history, ratings, watchlist, or combined { history, ratings, watchlist, movies })
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object"
      ? [
          ...((parsed as { movies?: unknown[] }).movies || []),
          ...((parsed as { history?: unknown[] }).history || []),
          ...((parsed as { ratings?: unknown[] }).ratings || []),
          ...((parsed as { watchlist?: unknown[] }).watchlist || []).map((w) =>
            w && typeof w === "object" ? { ...(w as Record<string, unknown>), __cineq_watchlist: true } : w
          ),
        ]
      : [];

  if (arr.length === 0 && formatHint !== "trakt_json") return null;

  const out: ParsedHistoryEntry[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const movieObj =
      rec.movie && typeof rec.movie === "object"
        ? (rec.movie as Record<string, unknown>)
        : rec;
    const title = cleanMovieTitle(String(movieObj.title || ""));
    if (!title || rec.type === "episode" || rec.episode) continue;
    const yearNum = Number(movieObj.year);
    const year = Number.isInteger(yearNum) && yearNum >= 1900 && yearNum <= 2100 ? yearNum : null;
    const idsObj =
      movieObj.ids && typeof movieObj.ids === "object"
        ? (movieObj.ids as Record<string, unknown>)
        : null;
    const tmdbNum = Number(idsObj?.tmdb ?? movieObj.tmdb_id ?? rec.tmdb_id);
    const imdbId = typeof idsObj?.imdb === "string" ? idsObj.imdb : null;
    const rating10 = rec.rating ?? movieObj.rating;
    const stars = normalizeStarRating(rating10, Number(rating10) > 5 ? 10 : 5);
    const watchedAt = parseDateMs(
      String(rec.watched_at || rec.rated_at || rec.listed_at || rec.last_watched_at || "")
    );
    const isWatchlist = rec.__cineq_watchlist === true || Boolean(rec.listed_at && !rec.watched_at && !rec.rated_at);
    out.push({
      title,
      year,
      stars,
      watchedAt,
      signal: isWatchlist ? "watchlist" : signalFromStars(stars),
      sourceFormat: "trakt_json",
      tmdbId: Number.isInteger(tmdbNum) && tmdbNum > 0 ? tmdbNum : null,
      imdbId,
    });
  }
  return out;
}

export function parseMultiPlatformWatchHistory(
  rawText: string,
  formatHint: HistoryImportFormat = "auto"
): ParsedHistoryEntry[] {
  const trimmed = (rawText || "").trim();
  if (!trimmed) return [];

  // 1. JSON formats (Companion Helper, Trakt, Prime Video JSON, JioHotstar JSON, Apple TV+ JSON)
  if (
    formatHint === "trakt_json" ||
    formatHint === "companion_json" ||
    formatHint === "prime_video_json" ||
    formatHint === "jiohotstar_json" ||
    formatHint === "apple_tv_json" ||
    (formatHint === "auto" && (trimmed.startsWith("[") || trimmed.startsWith("{")))
  ) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const jsonResult = parseJsonExport(parsed, formatHint);
      if (jsonResult && (jsonResult.length > 0 || formatHint !== "auto")) {
        return jsonResult;
      }
    } catch {
      if (formatHint !== "auto") return [];
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const headerFields = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/^"|"$/g, ""));

  // 2. Netflix GDPR Ratings.csv ("Profile Name", "Title Name", "Thumbs Value", "Event Utc Ts")
  const isNetflixRatings =
    formatHint === "netflix_ratings_csv" ||
    (formatHint === "auto" &&
      (headerFields.includes("thumbs value") || headerFields.includes("star value")) &&
      (headerFields.includes("title name") || headerFields.includes("title")));
  if (isNetflixRatings) {
    const titleIdx = headerFields.includes("title name")
      ? headerFields.indexOf("title name")
      : headerFields.indexOf("title");
    const thumbsIdx = headerFields.indexOf("thumbs value");
    const starIdx = headerFields.indexOf("star value");
    const dateIdx = headerFields.findIndex((h) => h.includes("utc") || h.includes("date") || h.includes("ts"));
    const out: ParsedHistoryEntry[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const rawTitle = (cols[titleIdx] || "").trim();
      if (!rawTitle || isLikelyTvEpisodeTitle(rawTitle)) continue;
      const title = cleanMovieTitle(rawTitle);
      if (!title) continue;
      const thumbsRaw = thumbsIdx >= 0 ? (cols[thumbsIdx] || "").trim().toLowerCase() : "";
      const starRaw = starIdx >= 0 ? cols[starIdx] : "";
      let stars: number | null = normalizeStarRating(starRaw, 5);
      let signal: ImportedSignalType = "watched";
      if (thumbsRaw === "3" || thumbsRaw.includes("two thumbs") || thumbsRaw.includes("double")) {
        stars = 5;
        signal = "liked";
      } else if (thumbsRaw === "2" || thumbsRaw.includes("thumbs up") || thumbsRaw === "up") {
        stars = 4;
        signal = "liked";
      } else if (thumbsRaw === "1" || thumbsRaw.includes("thumbs down") || thumbsRaw === "down") {
        stars = 1;
        signal = "disliked";
      } else if (stars !== null) {
        signal = signalFromStars(stars);
      }
      out.push({
        title,
        stars,
        watchedAt: dateIdx >= 0 ? parseDateMs(cols[dateIdx]) : null,
        signal,
        sourceFormat: "netflix_ratings_csv",
        provider: "netflix_export",
      });
    }
    return out;
  }

  // 3. Netflix GDPR MyList.csv ("Profile Name", "Title Name", "Country", "Utc Title Add Date")
  const isNetflixMyList =
    formatHint === "netflix_mylist_csv" ||
    (formatHint === "auto" &&
      headerFields.includes("title name") &&
      headerFields.some((h) => h.includes("add date") || h.includes("my list")));
  if (isNetflixMyList) {
    const titleIdx = headerFields.indexOf("title name");
    const dateIdx = headerFields.findIndex((h) => h.includes("date"));
    const out: ParsedHistoryEntry[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const rawTitle = (cols[titleIdx] || "").trim();
      if (!rawTitle || isLikelyTvEpisodeTitle(rawTitle)) continue;
      const title = cleanMovieTitle(rawTitle);
      if (!title) continue;
      out.push({
        title,
        watchedAt: dateIdx >= 0 ? parseDateMs(cols[dateIdx]) : null,
        signal: "watchlist",
        sourceFormat: "netflix_mylist_csv",
        provider: "netflix_export",
      });
    }
    return out;
  }

  // 4. Netflix GDPR ViewingActivity.csv ("Profile Name", "Start Time", "Duration", "Attributes", "Title", "Supplemental Video Type", ...)
  const isNetflixViewingActivity =
    formatHint === "netflix_viewing_activity_csv" ||
    (formatHint === "auto" &&
      headerFields.includes("start time") &&
      headerFields.includes("duration") &&
      headerFields.includes("title"));
  if (isNetflixViewingActivity) {
    const titleIdx = headerFields.indexOf("title");
    const startIdx = headerFields.indexOf("start time");
    const durIdx = headerFields.indexOf("duration");
    const suppIdx = headerFields.indexOf("supplemental video type");
    const bestByTitle = new Map<string, ParsedHistoryEntry>();
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const supp = suppIdx >= 0 ? (cols[suppIdx] || "").trim() : "";
      if (supp && SUPPLEMENTAL_CLIP_RE.test(supp)) continue;
      const rawTitle = (cols[titleIdx] || "").trim();
      if (!rawTitle || isLikelyTvEpisodeTitle(rawTitle) || SUPPLEMENTAL_CLIP_RE.test(rawTitle)) continue;
      const title = cleanMovieTitle(rawTitle);
      const key = fastNormalize(title);
      if (!key) continue;
      const durationSec = parseDurationToSeconds(cols[durIdx]);
      // Ignore accidental < 45s preview autoplay; treat 45s..9m59s as abandoned drop-off; >= 10m as watched
      if (durationSec !== null && durationSec < 45) continue;
      const signal: ImportedSignalType =
        durationSec !== null && durationSec < 600 ? "abandoned" : "watched";
      const watchedAt = parseDateMs(cols[startIdx]);
      const existing = bestByTitle.get(key);
      // Accumulate total duration across re-watches / pauses so finishing a movie later upgrades abandoned -> watched
      if (existing) {
        const totalDur = (existing.durationSec || 0) + (durationSec || 0);
        existing.durationSec = totalDur;
        existing.signal = totalDur >= 600 ? "watched" : "abandoned";
        if (watchedAt && (!existing.watchedAt || watchedAt > existing.watchedAt)) {
          existing.watchedAt = watchedAt;
        }
      } else {
        bestByTitle.set(key, {
          title,
          watchedAt,
          durationSec,
          signal,
          sourceFormat: "netflix_viewing_activity_csv",
          provider: "netflix_export",
        });
      }
    }
    return Array.from(bestByTitle.values());
  }

  // 5. Amazon Prime Video CSV ("Playback Start Datetime (UTC)", "Title", "Content Type", "Watch Duration" / Watchlist CSV)
  const isPrimeCsv =
    formatHint === "prime_video_csv" ||
    (formatHint === "auto" &&
      (headerFields.some((h) => h.includes("playback start") || h.includes("prime video") || h.includes("asin")) ||
        (headerFields.includes("title") && headerFields.includes("content type"))));
  if (isPrimeCsv) {
    const titleIdx = headerFields.findIndex((h) => h === "title" || h.includes("title name") || h.includes("video title"));
    const typeIdx = headerFields.findIndex((h) => h.includes("content type") || h === "type");
    const dateIdx = headerFields.findIndex((h) => h.includes("date") || h.includes("time"));
    const durIdx = headerFields.findIndex((h) => h.includes("duration") || h.includes("milliseconds"));
    const listIdx = headerFields.findIndex((h) => h.includes("list") || h.includes("status"));
    const out: ParsedHistoryEntry[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      if (titleIdx < 0) continue;
      const cType = typeIdx >= 0 ? (cols[typeIdx] || "").toLowerCase() : "";
      if (cType && (cType.includes("episode") || cType.includes("series") || cType.includes("season") || cType.includes("trailer"))) {
        continue;
      }
      const rawTitle = (cols[titleIdx] || "").trim();
      if (!rawTitle || isLikelyTvEpisodeTitle(rawTitle)) continue;
      const title = cleanMovieTitle(rawTitle);
      if (!title) continue;
      const statusStr = listIdx >= 0 ? (cols[listIdx] || "").toLowerCase() : "";
      const isWatchlist = statusStr.includes("watchlist") || statusStr.includes("watch later");
      let durSec = durIdx >= 0 ? parseDurationToSeconds(cols[durIdx]) : null;
      if (durIdx >= 0 && headerFields[durIdx]?.includes("milliseconds") && durSec !== null) {
        durSec = Math.round(durSec / 1000);
      }
      const signal: ImportedSignalType = isWatchlist
        ? "watchlist"
        : durSec !== null && durSec > 30 && durSec < 600
          ? "abandoned"
          : "watched";
      out.push({
        title,
        watchedAt: dateIdx >= 0 ? parseDateMs(cols[dateIdx]) : null,
        durationSec: durSec,
        signal,
        sourceFormat: "prime_video_csv",
        provider: "prime_export",
      });
    }
    return out;
  }

  // 6. Apple TV+ Privacy Export CSV ("Content Title", "Media Type", "Play Duration", "Up Next" / "Event Received Timestamp")
  const isAppleTvCsv =
    formatHint === "apple_tv_csv" ||
    (formatHint === "auto" &&
      (headerFields.includes("content title") || headerFields.includes("apple tv") || headerFields.includes("play duration")));
  if (isAppleTvCsv) {
    const titleIdx = headerFields.findIndex((h) => h.includes("title"));
    const typeIdx = headerFields.findIndex((h) => h.includes("media type") || h.includes("content type"));
    const dateIdx = headerFields.findIndex((h) => h.includes("timestamp") || h.includes("date"));
    const durIdx = headerFields.findIndex((h) => h.includes("duration"));
    const isUpNextFile = headerFields.some((h) => h.includes("up next") || h.includes("added"));
    const out: ParsedHistoryEntry[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      if (titleIdx < 0) continue;
      const mType = typeIdx >= 0 ? (cols[typeIdx] || "").toLowerCase() : "";
      if (mType && (mType.includes("tv") || mType.includes("episode") || mType.includes("show"))) continue;
      const rawTitle = (cols[titleIdx] || "").trim();
      if (!rawTitle || isLikelyTvEpisodeTitle(rawTitle)) continue;
      const title = cleanMovieTitle(rawTitle);
      if (!title) continue;
      const durSec = durIdx >= 0 ? parseDurationToSeconds(cols[durIdx]) : null;
      const signal: ImportedSignalType = isUpNextFile
        ? "watchlist"
        : durSec !== null && durSec > 30 && durSec < 600
          ? "abandoned"
          : "watched";
      out.push({
        title,
        watchedAt: dateIdx >= 0 ? parseDateMs(cols[dateIdx]) : null,
        durationSec: durSec,
        signal,
        sourceFormat: "apple_tv_csv",
        provider: "appletv_export",
      });
    }
    return out;
  }

  // 7. IMDb CSV ("Your Rating", "Title", "Year", "Title Type")
  const isImdb =
    formatHint === "imdb_csv" ||
    (formatHint === "auto" &&
      headerFields.includes("title") &&
      (headerFields.includes("your rating") || headerFields.includes("const")));
  if (isImdb) {
    const titleIdx = headerFields.indexOf("title");
    const ratingIdx = headerFields.indexOf("your rating");
    const yearIdx = headerFields.indexOf("year");
    const typeIdx = headerFields.indexOf("title type");
    const dateIdx = headerFields.indexOf("date rated");
    const constIdx = headerFields.indexOf("const");
    const isWatchlistFile = ratingIdx < 0 && headerFields.includes("created");
    const out: ParsedHistoryEntry[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const title = cleanMovieTitle(cols[titleIdx] || "");
      if (!title) continue;
      const tType = typeIdx >= 0 ? (cols[typeIdx] || "").toLowerCase().replace(/\s+/g, "") : "";
      if (tType && (tType.includes("tvseries") || tType.includes("tvepisode") || tType.includes("tvmini"))) {
        continue;
      }
      const stars = ratingIdx >= 0 ? normalizeStarRating(cols[ratingIdx], 10) : null;
      const yearNum = yearIdx >= 0 ? Number(cols[yearIdx]) : NaN;
      out.push({
        title,
        year: Number.isInteger(yearNum) && yearNum >= 1900 ? yearNum : null,
        stars,
        watchedAt: dateIdx >= 0 ? parseDateMs(cols[dateIdx]) : null,
        signal: isWatchlistFile && stars === null ? "watchlist" : signalFromStars(stars),
        sourceFormat: "imdb_csv",
        imdbId: constIdx >= 0 && cols[constIdx]?.startsWith("tt") ? cols[constIdx] : null,
      });
    }
    return out;
  }

  // 8. Letterboxd & CineQ Round-Trip CSV ("Date", "Name", "Year", "Rating", optional "Status", "OTT", "TmdbId")
  const isLetterboxd =
    formatHint === "letterboxd_csv" ||
    (formatHint === "auto" && headerFields.includes("name") && headerFields.includes("year"));
  if (isLetterboxd) {
    const nameIdx = headerFields.indexOf("name");
    const yearIdx = headerFields.indexOf("year");
    const ratingIdx = headerFields.indexOf("rating");
    const dateIdx = headerFields.indexOf("date");
    const statusIdx = headerFields.indexOf("status");
    const ottIdx = headerFields.indexOf("ott");
    const tmdbIdx = headerFields.findIndex((h) => h === "tmdbid" || h === "tmdb_id");
    const isWatchlistFile =
      ratingIdx < 0 &&
      statusIdx < 0 &&
      headerFields.includes("letterboxd uri") &&
      !headerFields.includes("watched date");
    const out: ParsedHistoryEntry[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const rawName = (cols[nameIdx] || "").replace(/^'(?=[=+\-@])/, "");
      const title = cleanMovieTitle(rawName);
      if (!title) continue;
      const stars = ratingIdx >= 0 ? normalizeStarRating(cols[ratingIdx], 5) : null;
      const yearNum = yearIdx >= 0 ? Number(cols[yearIdx]) : NaN;
      const tmdbNum = tmdbIdx >= 0 ? Number(cols[tmdbIdx]) : NaN;
      const statusRaw = statusIdx >= 0 ? (cols[statusIdx] || "").trim().toLowerCase() : "";
      const ottRaw = ottIdx >= 0 ? (cols[ottIdx] || "").trim().toLowerCase() : "";

      let signal: ImportedSignalType;
      if (statusRaw === "watchlist" || statusRaw === "watch later") {
        signal = "watchlist";
      } else if (statusRaw === "liked") {
        signal = "liked";
      } else if (statusRaw === "disliked") {
        signal = "disliked";
      } else if (statusRaw === "dropped" || statusRaw === "abandoned") {
        signal = "abandoned";
      } else if (statusRaw === "watched") {
        signal = stars !== null ? signalFromStars(stars) : "watched";
      } else {
        signal = isWatchlistFile ? "watchlist" : signalFromStars(stars);
      }

      out.push({
        title,
        year: Number.isInteger(yearNum) && yearNum >= 1900 ? yearNum : null,
        stars,
        watchedAt: dateIdx >= 0 ? parseDateMs(cols[dateIdx]) : null,
        signal,
        sourceFormat: "letterboxd_csv",
        ...(ottRaw ? { provider: `${ottRaw.replace(/\s+/g, "")}_csv` } : {}),
        ...(Number.isInteger(tmdbNum) && tmdbNum > 0 ? { tmdbId: tmdbNum } : {}),
      });
    }
    return out;
  }

  // 9. Legacy Netflix CSV ("Title", "Date")
  const isNetflix =
    formatHint === "netflix_csv" ||
    (formatHint === "auto" && headerFields[0] === "title" && headerFields[1] === "date");
  if (isNetflix) {
    const out: ParsedHistoryEntry[] = [];
    const seen = new Set<string>();
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const rawTitle = (cols[0] || "").trim();
      if (!rawTitle || isLikelyTvEpisodeTitle(rawTitle)) continue;
      const title = cleanMovieTitle(rawTitle);
      const key = fastNormalize(title);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        title,
        year: null,
        stars: null,
        watchedAt: parseDateMs(cols[1]),
        signal: "watched",
        sourceFormat: "netflix_csv",
        provider: "netflix_export",
      });
    }
    return out;
  }

  // 10. Plain text lines ("RRR (2022) 5/5", "Jersey - liked", "Bholaa - disliked", "Kalki - watch later")
  const out: ParsedHistoryEntry[] = [];
  for (const line of lines) {
    if (isLikelyTvEpisodeTitle(line)) continue;
    let working = line.replace(/^[-*•\d.)\s]+/, "").trim();
    if (!working) continue;

    let stars: number | null = null;
    let explicitSignal: ImportedSignalType | null = null;

    if (/\b(watch\s*later|watchlist|my\s*list|to\s*watch|up\s*next)\b/i.test(working)) {
      explicitSignal = "watchlist";
      working = working.replace(/[-–:|,]*\s*\b(watch\s*later|watchlist|my\s*list|to\s*watch|up\s*next)\b/gi, "").trim();
    } else if (/\b(abandoned|dropped|stopped\s*watching)\b/i.test(working)) {
      explicitSignal = "abandoned";
      working = working.replace(/[-–:|,]*\s*\b(abandoned|dropped|stopped\s*watching)\b/gi, "").trim();
    } else if (/\b(disliked|hated|skip|bad|thumbs\s*down)\b/i.test(working)) {
      explicitSignal = "disliked";
      stars = 2;
      working = working.replace(/[-–:|,]*\s*\b(disliked|hated|skip|bad|thumbs\s*down)\b/gi, "").trim();
    } else if (/\b(liked|loved|favorite|favourite|thumbs\s*up)\b/i.test(working)) {
      explicitSignal = "liked";
      stars = 5;
      working = working.replace(/[-–:|,]*\s*\b(liked|loved|favorite|favourite|thumbs\s*up)\b/gi, "").trim();
    }

    const starMatch = working.match(/\b(\d(?:\.\d)?)\s*(?:\/\s*(5|10)|stars?|★)/i);
    if (starMatch) {
      const rawScore = Number(starMatch[1]);
      const denom = starMatch[2] === "10" || rawScore > 5 ? 10 : 5;
      stars = normalizeStarRating(rawScore, denom);
      working = working.replace(starMatch[0], "").trim();
    }

    let year: number | null = null;
    const yearMatch = working.match(/\((\d{4})\)/);
    if (yearMatch) {
      year = Number(yearMatch[1]);
      working = working.replace(yearMatch[0], "").trim();
    }

    const cleanTitle = cleanMovieTitle(working.replace(/[-–:|,\s]+$/, "").trim());
    if (!cleanTitle) continue;
    out.push({
      title: cleanTitle,
      year,
      stars,
      watchedAt: null,
      signal: explicitSignal || signalFromStars(stars),
      sourceFormat: "text_lines",
    });
  }
  return out;
}

export function applyImportedHistoryToProfile(
  profile: Profile,
  entries: ParsedHistoryEntry[],
  catalog: Movie[],
  nowMs: number = Date.now()
): ImportHistoryReceipt {
  const fastIdx = getCatalogFastIndex(catalog);
  const byNormTitle = new Map<string, Movie[]>();
  const byPrefixTitle = new Map<string, Movie[]>();
  const byPhoneticTitle = new Map<string, Movie[]>();

  const pushMap = (map: Map<string, Movie[]>, key: string, mv: Movie) => {
    if (!key) return;
    const arr = map.get(key);
    if (!arr) {
      map.set(key, [mv]);
    } else if (!arr.includes(mv)) {
      arr.push(mv);
    }
  };

  for (const entry of fastIdx.entries) {
    const keys = [entry.titleNorm];
    if (entry.origNorm && entry.origNorm !== entry.titleNorm) {
      keys.push(entry.origNorm);
    }
    const stripped = fastNormalize(cleanMovieTitle(entry.movie.title));
    if (stripped && !keys.includes(stripped)) keys.push(stripped);
    for (const key of keys) {
      pushMap(byNormTitle, key, entry.movie);
    }

    // Index base title before colon/dash subtitle (e.g., "Baahubali 2: The Conclusion" -> "baahubali 2")
    const colonIdx = entry.movie.title.indexOf(":");
    if (colonIdx >= 4) {
      const prefixKey = fastNormalize(entry.movie.title.slice(0, colonIdx));
      if (prefixKey.length >= 4) pushMap(byPrefixTitle, prefixKey, entry.movie);
    }
    if (entry.titlePhonetic && entry.titlePhonetic.length >= 5) {
      pushMap(byPhoneticTitle, entry.titlePhonetic, entry.movie);
    }
  }

  const nextRatings = { ...profile.data.ratings };
  const nextRatingTs = { ...profile.data.ratingTs };
  const watchedSet = new Set(profile.data.watched);
  const likesSet = new Set(profile.data.likes);
  const dislikesSet = new Set(profile.data.dislikes);
  const watchlistSet = new Set(profile.data.watchlist || []);
  const abandonedSet = new Set(profile.data.abandoned || []);
  const existingEventIds = new Set(
    (profile.data.events || []).map((e) => e.client_event_id).filter(Boolean) as string[]
  );
  let nextEvents = [...profile.data.events];

  let matchedCount = 0;
  let addedWatched = 0;
  let addedLikes = 0;
  let addedDislikes = 0;
  let addedRatings = 0;
  let addedWatchlist = 0;
  let addedAbandoned = 0;
  const unmatchedTitles: string[] = [];

  for (const item of entries) {
    let match: Movie | undefined;

    // 1. Exact TMDB ID match (Trakt / Companion)
    if (item.tmdbId && item.tmdbId > 0) {
      match = fastIdx.byId.get(item.tmdbId);
    }

    const pickBestCandidate = (candidates: Movie[]): Movie | undefined => {
      if (candidates.length === 0) return undefined;
      if (candidates.length === 1) return candidates[0];
      if (item.year) {
        const yearMatch = candidates.find((m) => Math.abs(Number(m.year) - item.year!) <= 1);
        if (yearMatch) return yearMatch;
      }
      return candidates[0];
    };

    // 2. Exact normalized title / original title / cleaned alias match
    const normTitle = fastNormalize(cleanMovieTitle(item.title));
    if (!match && normTitle) {
      match = pickBestCandidate(byNormTitle.get(normTitle) || []);
    }

    // 2b. Subtitle-stripped base title match (e.g. "Baahubali 2" -> "Baahubali 2: The Conclusion")
    if (!match && normTitle.length >= 4) {
      const prefixCands = byPrefixTitle.get(normTitle) || [];
      if (prefixCands.length > 0) {
        match = pickBestCandidate(prefixCands);
      }
    }

    // 2c. Phonetic Indian-transliteration match (e.g. "Bahubali" -> "Baahubali", "Drishiyam" -> "Drishyam")
    if (!match && normTitle.length >= 5) {
      const phon = fastPhonetic(normTitle);
      if (phon.length >= 5) {
        const phonCands = byPhoneticTitle.get(phon) || [];
        if (phonCands.length > 0) {
          match = pickBestCandidate(phonCands);
        }
      }
    }

    // 3. Fuzzy order-invariant fallback for transliterations / minor subtitle differences
    if (!match && normTitle.length >= 4) {
      const candidateIndices = fastIdx.queryCandidateIndices(normTitle, "");
      const pool =
        candidateIndices.size > 0
          ? Array.from(candidateIndices, (idx) => fastIdx.entries[idx]).filter(Boolean)
          : [];
      let bestFuzzy = 0;
      let bestMovie: Movie | undefined;
      for (const cand of pool) {
        if (item.year && cand.yearNum > 0 && Math.abs(cand.yearNum - item.year) > 2) continue;
        const score = orderInvariantFuzzyScore(normTitle, cand.movie.title);
        if (score >= 0.86 && score > bestFuzzy) {
          bestFuzzy = score;
          bestMovie = cand.movie;
        }
      }
      match = bestMovie;
    }

    if (!match) {
      if (unmatchedTitles.length < 25) unmatchedTitles.push(item.title);
      continue;
    }

    matchedCount += 1;
    const ts = item.watchedAt || nowMs;

    if (item.signal === "watchlist") {
      if (!watchlistSet.has(match.id) && !dislikesSet.has(match.id)) {
        watchlistSet.add(match.id);
        addedWatchlist += 1;
      }
    } else if (item.signal === "abandoned") {
      // Soft negative: do NOT mark as liked or full watched if abandoned early
      if (!likesSet.has(match.id) && !abandonedSet.has(match.id)) {
        abandonedSet.add(match.id);
        addedAbandoned += 1;
      }
    } else {
      abandonedSet.delete(match.id);
      watchlistSet.delete(match.id);
      if (!watchedSet.has(match.id)) {
        watchedSet.add(match.id);
        addedWatched += 1;
      }
    }

    if (item.stars !== null && item.stars !== undefined) {
      const key = String(match.id);
      if (nextRatings[key] !== item.stars) {
        nextRatings[key] = item.stars;
        nextRatingTs[key] = ts;
        addedRatings += 1;
      }
    }

    if (item.signal === "liked") {
      dislikesSet.delete(match.id);
      abandonedSet.delete(match.id);
      if (!likesSet.has(match.id)) {
        likesSet.add(match.id);
        addedLikes += 1;
      }
    } else if (item.signal === "disliked") {
      likesSet.delete(match.id);
      watchlistSet.delete(match.id);
      if (!dislikesSet.has(match.id)) {
        dislikesSet.add(match.id);
        addedDislikes += 1;
      }
    }

    const evId = deterministicImportEventId(item.sourceFormat, match.id, item.signal, ts);
    if (!existingEventIds.has(evId)) {
      existingEventIds.add(evId);
      const eventType =
        item.signal === "liked"
          ? "like"
          : item.signal === "disliked"
            ? "dislike"
            : item.signal === "watchlist"
              ? "watchlist"
              : item.signal === "abandoned"
                ? "skip"
                : "watch";
      nextEvents = appendEventWithRingCap(nextEvents, {
        client_event_id: evId,
        item_id: match.id,
        type: eventType,
        value: item.stars ?? undefined,
        meta: {
          source: `import_${item.sourceFormat}`,
          ...(item.provider ? { provider: item.provider } : {}),
          ...(item.signal === "abandoned" ? { abandoned: true } : {}),
        },
        ts,
        synced: false,
      }).events;
    }
  }

  const primaryFormat = entries[0]?.sourceFormat || "text_lines";
  const providerKey = entries[0]?.provider || providerFromFormat(primaryFormat);
  const prevMeta = profile.data.ottImportMeta || {};
  const summary: OttImportProviderSummary = {
    lastImportedAt: nowMs,
    matched: matchedCount,
    watched: addedWatched,
    likes: addedLikes,
    dislikes: addedDislikes,
    watchlist: addedWatchlist,
    abandoned: addedAbandoned,
  };

  const nextProfile: Profile = {
    ...profile,
    data: {
      ...profile.data,
      ratings: nextRatings,
      ratingTs: nextRatingTs,
      watched: Array.from(watchedSet),
      likes: Array.from(likesSet),
      dislikes: Array.from(dislikesSet),
      watchlist: Array.from(watchlistSet),
      abandoned: Array.from(abandonedSet),
      events: nextEvents,
      ottImportMeta: {
        ...prevMeta,
        [providerKey]: summary,
      },
    },
  };

  return {
    profile: nextProfile,
    parsedCount: entries.length,
    matchedCount,
    skippedSeriesCount: 0,
    unmatchedTitles,
    addedWatched,
    addedLikes,
    addedDislikes,
    addedRatings,
    addedWatchlist,
    addedAbandoned,
    providerKey,
  };
}

export type CompanionPlatformKey = "netflix" | "prime" | "jiohotstar" | "appletv";

/**
 * Generates a read-only, zero-credential local browser helper script that the user
 * can run explicitly while signed into their own OTT tab (Netflix, Prime Video,
 * JioHotstar, or Apple TV+) to copy visible My List / Watch History titles as JSON
 * for pasting into CineQ's OTT Import Hub. Never reads cookies, tokens, or passwords.
 */
export function buildLocalCompanionHelperScript(platform: CompanionPlatformKey): string {
  const selectorsByPlatform: Record<CompanionPlatformKey, { provider: string; watchlistSel: string; watchedSel: string }> = {
    netflix: {
      provider: "netflix_export",
      watchlistSel: '.title-card a[aria-label], [data-uia="title-card"] a[aria-label], .fallback-text',
      watchedSel: '.retableRow .title a, .viewing-activity-footer ~ * a',
    },
    prime: {
      provider: "prime_export",
      watchlistSel: '[data-testid="card"] a[aria-label], article[data-card-title], [data-automation-id="title"]',
      watchedSel: '[data-testid="activity-history"] a, .tst-title-card a[aria-label]',
    },
    jiohotstar: {
      provider: "jiohotstar_export",
      watchlistSel: 'a[aria-label], img[alt], [data-testid="tray-card"] [title]',
      watchedSel: '[data-testid="continue-watching"] img[alt], [data-testid="tray-card"] img[alt]',
    },
    appletv: {
      provider: "appletv_export",
      watchlistSel: '.canvas-lockup a[aria-label], [data-testid="up-next"] [aria-label], .lockup__title',
      watchedSel: '.shelf-grid__body a[aria-label], .lockup__title',
    },
  };
  const cfg = selectorsByPlatform[platform];
  return `(function(){const pick=(sel)=>Array.from(document.querySelectorAll(sel)).map(el=>(el.getAttribute('data-card-title')||el.getAttribute('aria-label')||el.getAttribute('alt')||el.textContent||'').trim()).filter(t=>t.length>=2&&t.length<=120);const uniq=(arr)=>Array.from(new Set(arr));const watchlist=uniq(pick(${JSON.stringify(cfg.watchlistSel)})).slice(0,250);const watched=uniq(pick(${JSON.stringify(cfg.watchedSel)})).slice(0,250);const payload={source:'cineq_companion',provider:${JSON.stringify(cfg.provider)},exportedAt:new Date().toISOString(),watchlist,watched};const json=JSON.stringify(payload,null,2);if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(json).then(()=>console.log('CineQ Export Copied ('+watchlist.length+' watchlist, '+watched.length+' watched). Paste into CineQ OTT Import Hub.')).catch(()=>console.log(json));}else{console.log(json);}})();`;
}
