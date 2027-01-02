/**
 * Social Link Share Parser, Validator & Catalog Matcher (Instagram Reels/Posts, X/Twitter, YouTube).
 *
 * Policy & Platform Constraints:
 * - Does NOT use Agent Reach CLI (local desktop Chrome-cookie CLI; not viable in production).
 * - Does NOT call Instagram oEmbed to extract captions/authors/thumbnails (Meta removed those fields
 *   in Nov 2025 and prohibits non-embed usage).
 * - Does NOT scrape X/Twitter or Instagram pages.
 * - Handles the Android Share quirk where shared URLs arrive inside the `text` field instead of `url`.
 * - Enforces strict HTTPS URL allowlist, payload length caps, and non-movie Reel/Shorts rejection.
 * - Routes results into four explicit tiers:
 *   - "auto_add" (>= 0.80): verified movie match auto-added to My List with Undo toast banner
 *   - "confirm" (0.40..0.79): plausible movie candidate(s) requiring explicit user confirmation
 *   - "rejected_non_movie": non-movie Instagram Reel / YouTube Short / generic viral caption with no movie evidence
 *   - "pending": bare opaque link with zero text/caption clue saved to Pending Share Inbox
 */

import { phoneticCollapse } from "./smartSearch";
import {
  extractShareTitleHypotheses,
  extractYearFromText,
  isGenericCollisionTitle,
  normalizeShareTitle,
  selectBestTmdbSuggestion,
  sequelNumber,
  tokenizeShareTitle,
  tokensPhoneticallyClose,
  type CanonicalTmdbChoice,
  type ShareTitleHypothesis,
  type TmdbSuggestionLike,
} from "./shareIntelligence";
import { externalMovieFromCanonical } from "./externalMovies";
import { hydrateRecommendedMovie, parseMovieShareFromSearch } from "./movieShareLink";
import type { Movie } from "./types";

export const MAX_SHARE_PAYLOAD_CHARS = 1000;
const MAX_CINEQ_SELF_SHARE_CHARS = 2400;
export const AUTO_ADD_THRESHOLD = 0.8;
export const CONFIRM_THRESHOLD = 0.4;

export type SharePlatform =
  | "instagram"
  | "threads"
  | "facebook"
  | "x"
  | "youtube"
  | "tiktok"
  | "reddit"
  | "bluesky"
  | "letterboxd"
  | "imdb"
  | "tmdb"
  | "pinterest"
  | "cineq"
  | "ott";

export const ALLOWED_SHARE_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "instagr.am",
  "threads.net",
  "www.threads.net",
  "threads.com",
  "www.threads.com",
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
  "fb.watch",
  "fb.com",
  "www.fb.com",
  "x.com",
  "www.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
  "tiktok.com",
  "www.tiktok.com",
  "m.tiktok.com",
  "vm.tiktok.com",
  "vt.tiktok.com",
  "reddit.com",
  "www.reddit.com",
  "old.reddit.com",
  "m.reddit.com",
  "redd.it",
  "bsky.app",
  "www.bsky.app",
  "letterboxd.com",
  "www.letterboxd.com",
  "boxd.it",
  "imdb.com",
  "www.imdb.com",
  "m.imdb.com",
  "themoviedb.org",
  "www.themoviedb.org",
  "pinterest.com",
  "www.pinterest.com",
  "in.pinterest.com",
  "pin.it",
  // CineQ self-share links
  "home-theatre-ai.vercel.app",
  "anjanikumarkarlapati.github.io",
  "localhost",
  "127.0.0.1",
  // Public Indian & Global OTT movie links
  "netflix.com",
  "www.netflix.com",
  "jiohotstar.com",
  "www.jiohotstar.com",
  "hotstar.com",
  "www.hotstar.com",
  "primevideo.com",
  "www.primevideo.com",
  "amazon.in",
  "www.amazon.in",
  "aha.video",
  "www.aha.video",
  "zee5.com",
  "www.zee5.com",
  "sonyliv.com",
  "www.sonyliv.com",
  "sunnxt.com",
  "www.sunnxt.com",
  "tv.apple.com",
  "etvwin.com",
  "www.etvwin.com",
  "mubi.com",
  "www.mubi.com",
]);

const TRACKING_QUERY_PARAMS = new Set([
  "igsh",
  "igshid",
  "si",
  "s",
  "t",
  "fbclid",
  "tt_from",
  "is_from_webapp",
  "sender_device",
  "feature",
  "ref",
  "ref_src",
  "ref_url",
]);

export function canonicalizeShareUrl(input: URL | string): string {
  const u = typeof input === "string" ? new URL(input) : new URL(input.toString());
  const keysToDelete: string[] = [];
  u.searchParams.forEach((_, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith("utm_") || TRACKING_QUERY_PARAMS.has(lower)) {
      keysToDelete.push(key);
    }
  });
  for (const key of keysToDelete) {
    u.searchParams.delete(key);
  }
  u.hash = "";
  return u.toString();
}

export interface RawSharePayload {
  title?: string | null;
  text?: string | null;
  url?: string | null;
}

export interface ValidatedSharePayload {
  ok: boolean;
  error?: string;
  url: string;
  sourceHost: string;
  sourcePlatform: SharePlatform;
  isShortFormUrl: boolean;
  title: string;
  clueText: string;
  rawText: string;
}

export interface ShareMatchCandidate {
  movie: Movie;
  confidence: number;
  reason: string;
}

export interface ShareScoreStats {
  median: number;
  mad: number;
  topZ: number;
  margin: number;
  ambiguous: boolean;
  sampleSize: number;
}

export interface CanonicalTmdbMatch extends TmdbSuggestionLike {
  tmdbId: number;
  title: string;
  originalTitle?: string;
  year: string;
  originalLanguage?: string;
  posterPath?: string | null;
  overview?: string;
  genreIds?: number[];
  voteAverage?: number;
  voteCount?: number;
  popularity?: number;
  releaseDate?: string;
  matchConfidence: number;
}

export interface ShareMatchOptions {
  /** Clean title strings produced by the LLM/TMDB resolver. */
  hintTitles?: string[];
  /** Canonical TMDB suggestions ordered best-first. */
  tmdbHints?: Array<Partial<CanonicalTmdbMatch> & { tmdbId?: number; title: string; year?: string }>;
  /**
   * User-typed movie clue. Treated as an UNTRUSTED hint ranked after the link's own
   * content: a note-only match is capped at the confirm tier unless the link content
   * corroborates it. On a bare link (no caption text) the note is the user's content.
   */
  userNote?: string;
}

export interface ShareMatchResolution {
  tier: "auto_add" | "confirm" | "rejected_non_movie" | "pending";
  extractedQuery: string;
  bestConfidence: number;
  topMatch: ShareMatchCandidate | null;
  candidates: ShareMatchCandidate[];
  payload: ValidatedSharePayload;
  rejectionReason?: string;
  scoreStats?: ShareScoreStats;
  canonical?: CanonicalTmdbMatch | null;
}

const URL_EXTRACT_RE = /https?:\/\/[^\s"'<>()]+/gi;
const SHORT_FORM_URL_RE =
  /\/(reel|reels|share\/reel|share\/r|share\/v|shorts|tv|watch|post|status|video|t)\b/i;

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase();
}

export function classifySourcePlatform(hostname: string): SharePlatform | null {
  const host = normalizeHost(hostname);
  if (!ALLOWED_SHARE_HOSTS.has(host)) return null;
  if (host.includes("instagram.com") || host === "instagr.am") return "instagram";
  if (host.includes("threads.net") || host.includes("threads.com")) return "threads";
  if (host.includes("facebook.com") || host === "fb.watch" || host === "fb.com" || host === "www.fb.com") return "facebook";
  if (host.includes("x.com") || host.includes("twitter.com")) return "x";
  if (host.includes("youtube.com") || host.includes("youtube-nocookie.com") || host === "youtu.be") return "youtube";
  if (host.includes("tiktok.com")) return "tiktok";
  if (host.includes("reddit.com") || host === "redd.it") return "reddit";
  if (host.includes("bsky.app")) return "bluesky";
  if (host.includes("letterboxd.com") || host === "boxd.it") return "letterboxd";
  if (host.includes("imdb.com")) return "imdb";
  if (host.includes("themoviedb.org")) return "tmdb";
  if (host.includes("pinterest.com") || host === "pin.it") return "pinterest";
  if (
    host === "home-theatre-ai.vercel.app" ||
    host === "anjanikumarkarlapati.github.io" ||
    host === "localhost" ||
    host === "127.0.0.1"
  ) {
    return "cineq";
  }
  if (
    host.includes("netflix.com") ||
    host.includes("jiohotstar.com") ||
    host.includes("hotstar.com") ||
    host.includes("primevideo.com") ||
    host.includes("amazon.in") ||
    host.includes("aha.video") ||
    host.includes("zee5.com") ||
    host.includes("sonyliv.com") ||
    host.includes("sunnxt.com") ||
    host === "tv.apple.com" ||
    host.includes("etvwin.com") ||
    host.includes("mubi.com")
  ) {
    return "ott";
  }
  return null;
}

/**
 * Validates and normalizes an incoming share payload from PWA Web Share Target,
 * QR Remote, or in-app paste box.
 *
 * Explicitly handles the Android Web Share Target quirk where the shared URL
 * is delivered inside `text` rather than `url`.
 */
export function extractAndValidateSharePayload(raw: RawSharePayload): ValidatedSharePayload {
  const rawTitle = String(raw.title || "").trim();
  const rawText = String(raw.text || "").trim();
  const rawUrl = String(raw.url || "").trim();

  const totalLen = rawTitle.length + rawText.length + rawUrl.length;
  if (totalLen === 0) {
    return {
      ok: false,
      error: "Paste an Instagram Reel, post, X/Twitter, or YouTube link to share.",
      url: "",
      sourceHost: "",
      sourcePlatform: "instagram",
      isShortFormUrl: false,
      title: "",
      clueText: "",
      rawText: "",
    };
  }
  const looksLikeCineqSelfShare =
    /[?&]rec=[A-Za-z0-9_-]{16,}/i.test(rawUrl) || /[?&]rec=[A-Za-z0-9_-]{16,}/i.test(rawText);
  const maxAllowedChars = looksLikeCineqSelfShare
    ? MAX_CINEQ_SELF_SHARE_CHARS
    : MAX_SHARE_PAYLOAD_CHARS;
  if (totalLen > maxAllowedChars) {
    return {
      ok: false,
      error: `Shared content is too long (max ${maxAllowedChars} characters).`,
      url: "",
      sourceHost: "",
      sourcePlatform: "instagram",
      isShortFormUrl: false,
      title: "",
      clueText: "",
      rawText: "",
    };
  }

  // Gather candidate URLs: explicit `url` first, then URLs embedded in `text` (Android quirk) or `title`
  const foundUrls: string[] = [];
  if (rawUrl) foundUrls.push(rawUrl);
  for (const field of [rawText, rawTitle]) {
    const matches = field.match(URL_EXTRACT_RE);
    if (matches) {
      for (const m of matches) {
        foundUrls.push(m.replace(/[.,;!?)]+$/, ""));
      }
    }
  }

  if (foundUrls.length === 0) {
    return {
      ok: false,
      error: "No supported link found. Share an https:// link from Instagram, Threads, Facebook, X/Twitter, YouTube, TikTok, or Reddit.",
      url: "",
      sourceHost: "",
      sourcePlatform: "instagram",
      isShortFormUrl: false,
      title: rawTitle,
      clueText: rawText,
      rawText,
    };
  }

  let validParsed: URL | null = null;
  let sourcePlatform: SharePlatform | null = null;
  for (const cand of foundUrls) {
    try {
      const u = new URL(cand);
      if (u.protocol !== "https:") continue;
      const plat = classifySourcePlatform(u.hostname);
      if (plat) {
        validParsed = u;
        sourcePlatform = plat;
        break;
      }
    } catch {
      // try next candidate
    }
  }

  if (!validParsed || !sourcePlatform) {
    return {
      ok: false,
      error:
        "Only HTTPS links from Instagram, Threads, Facebook, X/Twitter, YouTube, TikTok, or Reddit are supported.",
      url: "",
      sourceHost: "",
      sourcePlatform: "instagram",
      isShortFormUrl: false,
      title: rawTitle,
      clueText: rawText,
      rawText,
    };
  }

  // Strip the URL(s) out of text & title to isolate user/caption clue text
  const stripUrls = (s: string) => s.replace(URL_EXTRACT_RE, " ").replace(/\s+/g, " ").trim();
  const cleanTitle = stripUrls(rawTitle);
  const cleanText = stripUrls(rawText);
  const clueText = [cleanTitle, cleanText].filter(Boolean).join(" ").trim();
  const normalizedUrl = canonicalizeShareUrl(validParsed);

  return {
    ok: true,
    url: normalizedUrl,
    sourceHost: normalizeHost(validParsed.hostname),
    sourcePlatform,
    isShortFormUrl:
      SHORT_FORM_URL_RE.test(validParsed.pathname) ||
      sourcePlatform === "tiktok" ||
      normalizeHost(validParsed.hostname) === "fb.watch" ||
      normalizeHost(validParsed.hostname) === "vm.tiktok.com" ||
      normalizeHost(validParsed.hostname) === "vt.tiktok.com",
    title: cleanTitle,
    clueText,
    rawText: [rawTitle, rawText].filter(Boolean).join(" ").trim().slice(0, 600),
  };
}

/**
 * Generic social media / Instagram Reel / YouTube Shorts boilerplate stripped before movie extraction.
 */
const NOISE_PHRASES_RE =
  /\b(check out|watch this|watch now|must watch|on instagram|on twitter|on youtube|instagram reel|instagram reels|reel by|reelsinstagram|instareels|instadaily|shared a reel|shared a post|movie recommendation|movie rec|movies to watch|telugu dubbed|malayalam dubbed|tamil dubbed|link in bio|full movie|trailer|teaser|clip|clips|edit|edits|status|status video|scene|whatsapp status|shorts|yt shorts|youtube shorts|fyp|foryou|foryoupage|explorepage|explore|viral|viral video|viral audio|trending|trending audio|original audio|reel|reels|pov|follow for more|like and share|like and subscribe|comment below|tag a friend|save this|cinema|film|movie|movies|crazy|this|that)\b/gi;

/**
 * Strong non-movie short-form content indicators (lifestyle, dance, cooking, fitness, memes, vlogs, sports, news).
 */
const NON_MOVIE_REEL_RE =
  /\b(grwm|ootd|get ready with me|outfit|fashion|makeup|skincare|haircare|unboxing|haul|recipe|recipes|cooking|kitchen|paneer|biryani|dessert|workout|gym|fitness|yoga|weight loss|dance trend|choreography|vlog|day in my life|mini vlog|morning routine|night routine|prank|pranks|meme|memes|relatable|motivational|motivation|podcast|travel vlog|trip vlog|itinerary|pet|puppy|kitten|cricket|ipl|match highlights|news update|breaking news|stock market|crypto|giveaway|paid partnership|dm for collab|diy|life hack|hacks|standup|comedy skit|viral dance|trending sound|aesthetic|asmr|mukbang)\b/i;

/**
 * Explicit movie/OTT context markers that confirm a caption is talking about cinema.
 */
const MOVIE_CONTEXT_SIGNALS_RE =
  /\b(movie|movies|film|films|cinema|watch|watching|streaming|netflix|prime video|amazon prime|prime|hotstar|jiohotstar|aha|zee5|sonyliv|sunnxt|ott|trailer|teaser|review|must watch|recommendation|rec|rating|imdb|director|directed by|starring|actor|actress|climax|twist|ending|dubbed|tollywood|bollywood|mollywood|kollywood|hollywood|thriller|rom-?com|blockbuster|masterpiece|underrated|theatre|theater|box office|sequel|scene|clip)\b/i;

/**
 * Detects whether a shared Reel/Short/social post is clearly non-movie viral/lifestyle noise
 * (e.g., dance trends, recipes, GRWM, memes, workouts, generic #fyp #reels boilerplate)
 * rather than a movie reference or bare link.
 */
export function assessNonMovieReelRisk(
  payload: ValidatedSharePayload,
  overrideQuery?: string
): { isNonMovie: boolean; reason?: string; hasMovieContext: boolean } {
  const combinedRaw = [payload.clueText, overrideQuery || ""].filter(Boolean).join(" ").trim();
  const hasExplicitUserClue = Boolean(overrideQuery && overrideQuery.trim().length >= 2);
  const hasMovieContext = MOVIE_CONTEXT_SIGNALS_RE.test(combinedRaw);

  if (!combinedRaw) {
    return { isNonMovie: false, hasMovieContext: false };
  }

  const hasNonMovieMarker = NON_MOVIE_REEL_RE.test(combinedRaw);
  const stripped = extractCandidateTextFromShare(payload, overrideQuery);

  // Case 1: Explicit non-movie lifestyle/viral/meme Reel or Short with zero movie context and no user override clue
  if (hasNonMovieMarker && !hasMovieContext && !hasExplicitUserClue) {
    return {
      isNonMovie: true,
      hasMovieContext: false,
      reason:
        "This looks like a non-movie Reel or social clip (lifestyle, meme, dance, or viral post). Add a specific movie title clue if it references a film.",
    };
  }

  // Case 2: Caption consisted solely of generic Reel/Shorts/viral boilerplate tags (#fyp #viral #reelsinstagram)
  if (!stripped && combinedRaw.length > 0 && !hasExplicitUserClue) {
    return {
      isNonMovie: true,
      hasMovieContext,
      reason:
        "Only generic Reel/social tags were found—no movie title detected. Enter the movie name in the clue box to add it to My List.",
    };
  }

  return { isNonMovie: false, hasMovieContext };
}

/**
 * Extracts a clean candidate movie query from shared text/title/hashtags.
 * Never invents titles for bare opaque Instagram Reel IDs (e.g., `/reel/C8x12ab/`).
 */
export function extractCandidateTextFromShare(
  payload: ValidatedSharePayload,
  overrideQuery?: string
): string {
  const combined = (overrideQuery?.trim() || payload.clueText).trim();
  if (!combined) return "";

  // Convert hashtags (#PremaluMovie -> PremaluMovie), strip @handles and emojis/punctuation
  const cleaned = combined
    .replace(/@[a-z0-9_.-]+/gi, " ")
    .replace(/#([a-z0-9_]+)/gi, " $1 ")
    .replace(NOISE_PHRASES_RE, " ")
    .replace(/[^\p{L}\p{N}\s:'&-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned.slice(0, 140);
}

/**
 * Word-boundary safe match to avoid false positives on short titles like "RRR", "KA", "24", "MAD".
 */
function hasWordBoundaryPhrase(haystack: string, needle: string): boolean {
  if (!needle || !haystack) return false;
  const nLen = needle.length;
  const hLen = haystack.length;
  let start = 0;
  while (start <= hLen - nLen) {
    const idx = haystack.indexOf(needle, start);
    if (idx === -1) return false;
    const beforeOk = idx === 0 || haystack.charCodeAt(idx - 1) <= 32;
    const afterIdx = idx + nLen;
    const afterOk = afterIdx === hLen || haystack.charCodeAt(afterIdx) <= 32;
    if (beforeOk && afterOk) return true;
    start = idx + 1;
  }
  return false;
}

interface PrecomputedMovieVariant {
  raw: string;
  norm: string;
  titleTokens: string[];
  titleTokenPhonetics: string[];
  isGeneric: boolean;
  titleSeq: number;
  phoneticTitle: string;
  singleTokenTitle: boolean;
  singleToken: string;
}

interface PrecomputedMovieMeta {
  variants: PrecomputedMovieVariant[];
  peopleTokens: string[];
  minTitleTokens: number;
  movieNorm: string;
  isMovieGeneric: boolean;
}

interface PreparedHypothesis {
  hyp: ShareTitleHypothesis;
  zoneNorm: string;
  zoneTokens: string[];
  zoneTokenSet: Set<string>;
  zoneSeq: number;
  phoneticZone: string;
  zonePhoneticTokens: string[];
  zonePhoneticSet: Set<string>;
  phoneticMatchMemo: Map<string, boolean>;
}

const movieMetaCache = new WeakMap<Movie, PrecomputedMovieMeta>();

function getMovieMeta(movie: Movie): PrecomputedMovieMeta {
  const cached = movieMetaCache.get(movie);
  if (cached) return cached;

  const variants: PrecomputedMovieVariant[] = [];
  const seen = new Set<string>();
  for (const raw of [movie.title, movie.original_title]) {
    const s = String(raw || "").trim();
    if (!s) continue;
    const norm = normalizeShareTitle(s);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    const titleTokens = tokenizeShareTitle(norm);
    if (titleTokens.length === 0) continue;
    variants.push({
      raw: s,
      norm,
      titleTokens,
      titleTokenPhonetics: titleTokens.map((tt) => phoneticCollapse(tt)),
      isGeneric: isGenericCollisionTitle(norm),
      titleSeq: sequelNumber(s),
      phoneticTitle: phoneticCollapse(norm),
      singleTokenTitle: titleTokens.length === 1,
      singleToken: titleTokens[0],
    });
  }

  const peopleBlob = normalizeShareTitle(`${movie.director || ""} ${movie.cast || ""}`);
  const peopleTokens = peopleBlob
    ? peopleBlob.split(" ").filter((t) => t.length >= 4)
    : [];

  let minTitleTokens = 99;
  for (const v of variants) {
    if (v.titleTokens.length > 0 && v.titleTokens.length < minTitleTokens) {
      minTitleTokens = v.titleTokens.length;
    }
  }

  const movieNorm = normalizeShareTitle(movie.title);
  const meta: PrecomputedMovieMeta = {
    variants,
    peopleTokens,
    minTitleTokens,
    movieNorm,
    isMovieGeneric: isGenericCollisionTitle(movieNorm),
  };
  movieMetaCache.set(movie, meta);
  return meta;
}

function hasPeopleCorroboration(peopleTokens: string[], fullClueTokens: string[]): boolean {
  if (peopleTokens.length === 0) return false;
  return fullClueTokens.some(
    (qt) =>
      qt.length >= 5 &&
      peopleTokens.some((pt) => qt === pt || tokensPhoneticallyClose(qt, pt))
  );
}

function computeScoreStats(candidates: ShareMatchCandidate[]): ShareScoreStats {
  const vals = candidates
    .map((c) => c.confidence)
    .filter((v) => Number.isFinite(v) && v > 0.2);
  if (vals.length === 0) {
    return { median: 0, mad: 0, topZ: 0, margin: 0, ambiguous: false, sampleSize: 0 };
  }
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  const deviations = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const dMid = Math.floor(deviations.length / 2);
  const rawMad =
    deviations.length % 2 === 0 ? (deviations[dMid - 1] + deviations[dMid]) / 2 : deviations[dMid];
  const mad = Math.max(0.01, rawMad);
  const top = sorted[sorted.length - 1];
  const second = sorted.length > 1 ? sorted[sorted.length - 2] : 0;
  const topZ = (0.6745 * (top - median)) / mad;
  const margin = top - second;
  const ambiguous =
    sorted.length >= 2 &&
    top >= AUTO_ADD_THRESHOLD &&
    (margin < 0.06 || (sorted.length >= 3 && topZ < 1.2 && margin < 0.12));
  return {
    median: Number(median.toFixed(3)),
    mad: Number(mad.toFixed(3)),
    topZ: Number(topZ.toFixed(3)),
    margin: Number(margin.toFixed(3)),
    ambiguous,
    sampleSize: vals.length,
  };
}

function hasPhoneticMatchInZone(prep: PreparedHypothesis, tt: string, ttPhon: string): boolean {
  const cached = prep.phoneticMatchMemo.get(tt);
  if (cached !== undefined) return cached;
  let matched = false;
  if (ttPhon.length >= 4 && prep.zonePhoneticSet.has(ttPhon)) {
    matched = true;
  } else if (ttPhon.length >= 5) {
    const tLen = ttPhon.length;
    for (let i = 0; i < prep.zoneTokens.length; i += 1) {
      const qPhon = prep.zonePhoneticTokens[i];
      if (qPhon.length >= 5 && Math.abs(qPhon.length - tLen) <= 2) {
        if (tokensPhoneticallyClose(prep.zoneTokens[i], tt)) {
          matched = true;
          break;
        }
      }
    }
  }
  prep.phoneticMatchMemo.set(tt, matched);
  return matched;
}

function scoreHypothesisAgainstMovie(
  movie: Movie,
  meta: PrecomputedMovieMeta,
  prep: PreparedHypothesis,
  ctx: {
    hasMovieContext: boolean;
    fullClueTokens: string[];
    targetYear: string | null;
    tmdbHints: Array<Partial<CanonicalTmdbMatch> & { tmdbId?: number; title: string; year?: string }>;
  }
): { confidence: number; reason: string } | null {
  const { hyp, zoneNorm, zoneTokens, zoneTokenSet, zoneSeq, phoneticZone, zonePhoneticTokens } = prep;
  const fullClueTokens = ctx.fullClueTokens;

  let best: { confidence: number; reason: string } | null = null;

  for (const variant of meta.variants) {
    const {
      norm: normTitle,
      titleTokens,
      isGeneric,
      titleSeq,
      phoneticTitle,
      singleTokenTitle,
      singleToken,
    } = variant;

    let raw = 0;
    let reason = "";

    // 1. Exact title/alias match
    if (zoneNorm === normTitle) {
      raw = 0.97;
      reason = "Exact title match";
    }
    // 2. Full title phrase inside the title zone
    else if (
      singleTokenTitle &&
      normTitle.length >= 3 &&
      hasWordBoundaryPhrase(zoneNorm, normTitle)
    ) {
      const pos = zoneTokens.indexOf(singleToken);
      const yearCorroborates = Boolean(
        ctx.targetYear && movie.year && String(movie.year) === ctx.targetYear
      );
      const allowed =
        hyp.cleanTitleOnly ||
        zoneTokens.length <= 3 ||
        yearCorroborates ||
        (ctx.hasMovieContext && pos >= 0 && pos <= 3);
      if (allowed && !(isGeneric && !hyp.cleanTitleOnly && pos > 0 && !yearCorroborates)) {
        raw = hyp.cleanTitleOnly ? 0.94 : zoneTokens.length <= 3 ? 0.90 : 0.86;
        reason = hyp.cleanTitleOnly ? "Title match" : "Title found in shared caption";
      }
    } else if (
      !singleTokenTitle &&
      normTitle.length >= 3 &&
      hasWordBoundaryPhrase(zoneNorm, normTitle)
    ) {
      raw = hyp.cleanTitleOnly
        ? 0.94
        : zoneTokens.length <= titleTokens.length + 2
          ? 0.90
          : 0.86;
      reason = hyp.cleanTitleOnly ? "Title match" : "Title found in shared caption";
    }
    // 3. Phonetic / transliteration full-phrase match
    else if (phoneticTitle.length >= 5) {
      const phoneticIdx = singleTokenTitle
        ? zonePhoneticTokens.indexOf(phoneticTitle)
        : -1;
      const matchedPhoneticToken = phoneticIdx >= 0 ? zoneTokens[phoneticIdx] : "";
      const singlePhoneticPhraseAllowed = singleTokenTitle
        ? phoneticZone === phoneticTitle ||
          (!hyp.cleanTitleOnly &&
            ctx.hasMovieContext &&
            zoneTokens.length <= 6 &&
            phoneticIdx >= 0 &&
            phoneticIdx <= 4 &&
            singleToken.length >= 6 &&
            matchedPhoneticToken.length >= 6)
        : phoneticZone === phoneticTitle ||
          hasWordBoundaryPhrase(phoneticZone, phoneticTitle);
      if (singlePhoneticPhraseAllowed && !(singleTokenTitle && isGeneric)) {
        if (singleTokenTitle) {
          raw = hyp.cleanTitleOnly ? 0.76 : 0.70;
        } else {
          raw = ctx.hasMovieContext || ctx.targetYear || hyp.cleanTitleOnly ? 0.84 : 0.78;
        }
        reason = "Phonetic title match";
      }
    }

    // 4. Token & phonetic-token overlap
    if (raw === 0) {
      let exactMatched = 0;
      let phoneticMatched = 0;
      for (let ti = 0; ti < titleTokens.length; ti += 1) {
        const tt = titleTokens[ti];
        if (zoneTokenSet.has(tt)) {
          exactMatched += 1;
        } else if (hasPhoneticMatchInZone(prep, tt, variant.titleTokenPhonetics[ti])) {
          phoneticMatched += 1;
        }
      }
      const total = exactMatched + phoneticMatched;
      const recall = total / titleTokens.length;
      const precision = total / Math.max(1, zoneTokens.length);
      const f1 = recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0;

      if (recall >= 0.8) {
        const singlePhoneticOnly = singleTokenTitle && exactMatched === 0;
        let allowed = true;
        if (singlePhoneticOnly) {
          const matchIdx = zoneTokens.findIndex((qt) => tokensPhoneticallyClose(qt, singleToken));
          const matchedToken = matchIdx >= 0 ? zoneTokens[matchIdx] : "";
          if (hyp.cleanTitleOnly) {
            allowed = zoneTokens.length <= 1;
          } else {
            allowed =
              (ctx.hasMovieContext &&
                matchIdx >= 0 &&
                matchIdx <= 4 &&
                zoneTokens.length <= 6 &&
                singleToken.length >= 6 &&
                matchedToken.length >= 6) ||
              (ctx.hasMovieContext &&
                Boolean(ctx.targetYear) &&
                fullClueTokens.length <= 9 &&
                singleToken.length >= 6);
          }
        } else if (singleTokenTitle) {
          const pos = zoneTokens.indexOf(singleToken);
          const yearCorroborates = Boolean(
            ctx.targetYear && movie.year && String(movie.year) === ctx.targetYear
          );
          if (!hyp.cleanTitleOnly) {
            allowed =
              zoneTokens.length <= 3 ||
              yearCorroborates ||
              (ctx.hasMovieContext && pos >= 0 && pos <= 3);
          }
        }
        if (
          allowed &&
          !(singleTokenTitle && isGeneric && !hyp.cleanTitleOnly && !ctx.hasMovieContext)
        ) {
          raw = 0.70 + 0.18 * f1;
          if (phoneticMatched > 0 && exactMatched === 0) raw -= 0.05;
          if (ctx.hasMovieContext) raw += 0.04;
          if (singleTokenTitle) raw = Math.min(raw, 0.78);
          reason =
            phoneticMatched > 0 ? "Close phonetic title match" : "Strong title keyword match";
        }
      } else if (recall >= 0.5 && total >= 2 && titleTokens.length >= 2) {
        raw = 0.50 + 0.20 * recall;
        reason = "Partial title match";
      } else if (singleTokenTitle && singleToken.length >= 5 && !isGeneric) {
        let allowed = false;
        if (hyp.cleanTitleOnly) {
          allowed = zoneTokens.length <= 1;
        } else if (zoneTokens.length <= 2 && ctx.hasMovieContext) {
          allowed = true;
        } else if (ctx.hasMovieContext && ctx.targetYear && fullClueTokens.length <= 8) {
          allowed = true;
        } else if (hyp.source === "headline" && zoneTokens.length === 1) {
          allowed = true;
        }
        if (allowed) {
          const hit = zoneTokens.some(
            (qt) =>
              qt.length >= 5 &&
              (tokensPhoneticallyClose(qt, singleToken) ||
                (Math.abs(qt.length - singleToken.length) <= 3 &&
                  (qt.startsWith(singleToken) || singleToken.startsWith(qt))))
          );
          if (hit) {
            raw = 0.64;
            reason = "Close title match";
          }
        }
      }
    }

    if (raw <= 0) continue;

    // Sequel guard: "Goodachari 2" must never match "Goodachari" (or vice versa).
    // Skip the variant entirely so cast/director corroboration cannot revive a prequel/sequel mismatch.
    if ((titleSeq > 0 || zoneSeq > 0) && titleSeq !== zoneSeq) {
      continue;
    }

    raw *= hyp.weight;
    raw = Math.max(0, Math.min(0.98, raw));
    if (!best || raw > best.confidence) best = { confidence: raw, reason };
  }

  if (!best || best.confidence <= 0.35) return null;
  let conf = best.confidence;
  let reason = best.reason;

  // Year corroboration / penalty
  if (ctx.targetYear && movie.year) {
    if (String(movie.year) === ctx.targetYear) {
      conf = Math.min(0.98, conf + 0.07);
      reason += ` (${movie.year})`;
    } else {
      conf = Math.max(0.3, conf - 0.10);
    }
  }

  // Cast/director corroboration (never enough on its own; title score must already exist)
  if (hasPeopleCorroboration(meta.peopleTokens, fullClueTokens) && conf >= 0.45) {
    conf = Math.min(0.97, conf + 0.05);
    reason += " · cast/director match";
  }

  // TMDB canonical verification
  let tmdbVerified = false;
  for (const hint of ctx.tmdbHints) {
    if (!hint || typeof hint.title !== "string" || !hint.title) continue;
    const hintId = Number(hint.tmdbId ?? hint.id ?? 0);
    const hintYear = hint.year
      ? String(hint.year)
      : String(hint.releaseDate || hint.release_date || "").slice(0, 4);
    const sameId = Number.isFinite(hintId) && hintId > 0 && hintId === movie.id;
    const sameTitle = normalizeShareTitle(hint.title) === meta.movieNorm;
    const yearCompatible = !hintYear || !movie.year || hintYear === String(movie.year);
    if (sameId || (sameTitle && yearCompatible)) {
      tmdbVerified = true;
      conf = Math.max(conf, 0.93);
      if (sameId) conf = Math.min(0.98, conf + 0.03);
      reason += " · TMDB verified";
      break;
    }
  }

  // Generic single-word collision guard (unless exact standalone hint / TMDB verified)
  const movieNorm = meta.movieNorm;
  const generic = meta.isMovieGeneric;
  if (generic && !tmdbVerified) {
    const yearCorroborates = Boolean(
      ctx.targetYear && movie.year && String(movie.year) === ctx.targetYear
    );
    const people = hasPeopleCorroboration(meta.peopleTokens, fullClueTokens);
    const exactStandaloneHint = hyp.cleanTitleOnly && zoneNorm === movieNorm;
    if (!exactStandaloneHint && !yearCorroborates && !people) {
      conf = Math.min(conf, 0.68);
    }
  }

  // Short-form Reel safety cap: no silent auto-add for single-word titles without corroboration
  const minTitleTokens = meta.minTitleTokens;
  if (
    minTitleTokens === 1 &&
    !tmdbVerified &&
    conf >= AUTO_ADD_THRESHOLD &&
    !(hyp.cleanTitleOnly && zoneNorm === movieNorm) &&
    !(ctx.targetYear && movie.year && String(movie.year) === ctx.targetYear) &&
    !hasPeopleCorroboration(meta.peopleTokens, fullClueTokens) &&
    !ctx.hasMovieContext
  ) {
    conf = Math.min(conf, 0.74);
  }

  return { confidence: Math.max(0, Math.min(0.98, conf)), reason };
}

/**
 * Matches a validated share payload against the local movie catalog and computes
 * calibrated confidence scores + threshold routing (`auto_add` / `confirm` / `rejected_non_movie` / `pending`).
 *
 * Ambiguity and outlier checks use robust median/MAD statistics over the candidate pool.
 */
export function matchSharePayloadToCatalog(
  payload: ValidatedSharePayload,
  catalog: Movie[],
  overrideQuery?: string,
  options?: ShareMatchOptions
): ShareMatchResolution {
  const hintTitles = (options?.hintTitles || [])
    .map((t) => String(t || "").trim())
    .filter(Boolean);
  const tmdbHints = options?.tmdbHints || [];
  const userNote = (options?.userNote || "").trim();
  const effectiveOverride = (overrideQuery || "").trim();
  const combinedSource = [effectiveOverride, payload.clueText, ...hintTitles, userNote]
    .filter(Boolean)
    .join(" ")
    .trim();
  const hasExplicitUserClue = Boolean(
    (effectiveOverride && effectiveOverride.length >= 2) || (userNote && userNote.length >= 2)
  );

  // Reject non-movie Instagram Reels / YouTube Shorts / pure viral boilerplate BEFORE catalog matching
  const nonMovieCheck = assessNonMovieReelRisk(
    payload,
    [effectiveOverride, ...hintTitles, userNote].filter(Boolean).join(" ") || undefined
  );
  if (nonMovieCheck.isNonMovie) {
    return {
      tier: "rejected_non_movie",
      extractedQuery: "",
      bestConfidence: 0,
      topMatch: null,
      candidates: [],
      payload,
      rejectionReason: nonMovieCheck.reason,
    };
  }

  // Bare opaque link with zero caption and zero clue/hint -> Pending Share Inbox (never fabricates a match)
  if (!combinedSource) {
    return {
      tier: "pending",
      extractedQuery: "",
      bestConfidence: 0,
      topMatch: null,
      candidates: [],
      payload,
    };
  }

  const extractedQuery =
    effectiveOverride || hintTitles[0] || userNote || extractCandidateTextFromShare(payload) || "";
  const hasExternalHints = Boolean(effectiveOverride) || hintTitles.length > 0;
  const hypotheses = extractShareTitleHypotheses(
    payload.clueText,
    effectiveOverride,
    hintTitles,
    userNote || undefined
  ).map((h) => {
    if (
      hasExternalHints &&
      (h.source === "caption" || h.source === "headline" || h.source === "hashtag")
    ) {
      return { ...h, weight: h.weight * 0.9 };
    }
    return h;
  });

  if (hypotheses.length === 0) {
    return {
      tier: payload.isShortFormUrl && !hasExplicitUserClue ? "rejected_non_movie" : "pending",
      extractedQuery: "",
      bestConfidence: 0,
      topMatch: null,
      candidates: [],
      payload,
      rejectionReason:
        payload.isShortFormUrl && !hasExplicitUserClue
          ? "No movie title was detected in this Reel/Short caption. Add a movie clue to match it."
          : undefined,
    };
  }

  const yearText = [effectiveOverride, payload.clueText, ...hintTitles].filter(Boolean).join(" ");
  const targetYear = extractYearFromText(yearText);
  const hasMovieContext = nonMovieCheck.hasMovieContext;
  const fullClueTokens = tokenizeShareTitle(
    [payload.clueText, effectiveOverride, ...hintTitles].filter(Boolean).join(" ")
  );

  const preparedHypotheses: PreparedHypothesis[] = [];
  for (const hyp of hypotheses) {
    const zoneNorm = normalizeShareTitle(hyp.zone);
    if (!zoneNorm || zoneNorm.length < 2) continue;
    const zoneTokens = tokenizeShareTitle(hyp.zone);
    if (zoneTokens.length === 0) continue;
    const zonePhoneticTokens = zoneTokens.map((qt) => phoneticCollapse(qt));
    preparedHypotheses.push({
      hyp,
      zoneNorm,
      zoneTokens,
      zoneTokenSet: new Set(zoneTokens),
      zoneSeq: sequelNumber(hyp.zone),
      phoneticZone: phoneticCollapse(zoneNorm),
      zonePhoneticTokens,
      zonePhoneticSet: new Set(zonePhoneticTokens),
      phoneticMatchMemo: new Map<string, boolean>(),
    });
  }

  const scoreCtx = {
    hasMovieContext,
    fullClueTokens,
    targetYear,
    tmdbHints,
  };

  const bestByMovie = new Map<number, ShareMatchCandidate>();
  for (const mv of catalog) {
    const meta = getMovieMeta(mv);
    const outcomes: Array<{
      outcome: { confidence: number; reason: string };
      source: ShareTitleHypothesis["source"];
    }> = [];
    for (const prep of preparedHypotheses) {
      const outcome = scoreHypothesisAgainstMovie(mv, meta, prep, scoreCtx);
      if (outcome) {
        outcomes.push({ outcome, source: prep.hyp.source });
      }
    }
    if (outcomes.length === 0) continue;

    // Link-content evidence outranks a user note on ties. A note-only match (the link's own
    // content never corroborated this movie) is capped at the confirm tier so a wrong clue
    // can never auto-add — except on a bare link, where the note IS the user's content.
    const isBareLink = !payload.clueText && !payload.title;
    const hasLinkCorroboration = outcomes.some(
      (o) => o.source !== "user_note" && o.outcome.confidence > 0.35
    );
    outcomes.sort(
      (a, b) =>
        b.outcome.confidence - a.outcome.confidence ||
        (a.source === "user_note" ? 1 : 0) - (b.source === "user_note" ? 1 : 0)
    );
    let bestOutcome = outcomes[0].outcome;
    if (outcomes[0].source === "user_note" && !isBareLink && !hasLinkCorroboration) {
      bestOutcome = {
        confidence: Math.min(bestOutcome.confidence, 0.74),
        reason: `${bestOutcome.reason} · user clue only`,
      };
    }

    const bestCand: ShareMatchCandidate = {
      movie: mv,
      confidence: Number(bestOutcome.confidence.toFixed(3)),
      reason: bestOutcome.reason,
    };
    bestByMovie.set(mv.id, bestCand);
  }

  const scored = Array.from(bestByMovie.values()).sort(
    (a, b) =>
      b.confidence - a.confidence ||
      (b.movie.bayesian_quality || 0) - (a.movie.bayesian_quality || 0) ||
      a.movie.id - b.movie.id
  );

  const topCandidates = scored.slice(0, 5);
  const topMatch = topCandidates[0] || null;
  const second = topCandidates[1] || null;
  let bestConfidence = topMatch ? topMatch.confidence : 0;

  const scoreStats = computeScoreStats(topCandidates);

  // Ambiguity/outlier guard: nearly-tied candidates or a barely-separated cluster must confirm.
  if (
    topMatch &&
    second &&
    bestConfidence >= AUTO_ADD_THRESHOLD &&
    (bestConfidence - second.confidence < 0.06 || scoreStats.ambiguous)
  ) {
    bestConfidence = 0.74;
    scoreStats.ambiguous = true;
  }

  // If a short-form Reel/Short had caption text (not bare) and matched ZERO movies with no movie context,
  // reject cleanly as non-movie content rather than polluting Pending Share Inbox.
  if (
    bestConfidence < CONFIRM_THRESHOLD &&
    payload.isShortFormUrl &&
    !hasExplicitUserClue &&
    !hasMovieContext &&
    hintTitles.length === 0
  ) {
    return {
      tier: "rejected_non_movie",
      extractedQuery,
      bestConfidence: Number(bestConfidence.toFixed(3)),
      topMatch: null,
      candidates: [],
      payload,
      scoreStats,
      rejectionReason:
        "No catalog movie reference was detected in this Reel/Short. If it is about a movie, paste the title in the optional movie clue box.",
    };
  }

  const tier: ShareMatchResolution["tier"] =
    bestConfidence >= AUTO_ADD_THRESHOLD
      ? "auto_add"
      : bestConfidence >= CONFIRM_THRESHOLD
        ? "confirm"
        : "pending";

  return {
    tier,
    extractedQuery,
    bestConfidence: Number(bestConfidence.toFixed(3)),
    topMatch,
    candidates: topCandidates,
    payload,
    scoreStats,
  };
}

export type VisionEvidenceType =
  | "literal_title_ocr"
  | "scene_and_costume"
  | "dialogue_or_song"
  | "single_actor_only"
  | "none";

export interface VisionMovieExtraction {
  movie_title: string;
  year: string;
  language: string;
  actors: string[];
  confidence: number;
  evidence: string;
  evidence_type?: VisionEvidenceType;
  visible_text_ocr?: string;
  scene_description?: string;
  dialogue_or_song_clues?: string;
  dual_model_consensus?: "agreed" | "disagreed" | "single_model";
}

export interface ConfidenceCombineInput {
  visionConfidence: number;
  catalogConfidence: number;
  hasYearMatch?: boolean;
  hasActorMatch?: boolean;
  hasTmdbMatch?: boolean;
  evidenceType?: VisionEvidenceType;
  dualModelConsensus?: "agreed" | "disagreed" | "single_model";
}

/**
 * Conservatively combines multimodal Vision confidence with local catalog/TMDB match confidence.
 *
 * Strict Zero-Wrong-Add Guarantees:
 * - High-confidence auto-add (>= 0.80) is ONLY allowed when BOTH visual extraction AND
 *   catalog matching strongly agree.
 * - `single_actor_only` guesses (an actor face without visible title text or scene proof)
 *   are HARD-CAPPED at 0.68 so Instagram/TikTok actor edits ALWAYS open the confirm modal.
 * - `dual_model_consensus === "disagreed"` is HARD-CAPPED at 0.66 (confirm only).
 */
export function combineResolutionConfidence(input: ConfidenceCombineInput): number {
  const v = Math.max(0, Math.min(1, Number.isFinite(input.visionConfidence) ? input.visionConfidence : 0));
  const c = Math.max(0, Math.min(1, Number.isFinite(input.catalogConfidence) ? input.catalogConfidence : 0));
  if (v <= 0 || c <= 0) return 0;

  if (input.evidenceType === "none") {
    return 0;
  }

  // Very weak vision signal stays in pending tier
  if (v < 0.35 || c < 0.35) {
    return Number(Math.min(0.38, v * 0.5 + c * 0.5).toFixed(3));
  }

  let combined = v * 0.52 + c * 0.48;

  // Hard cap: single-actor-only face recognition without title/scene proof can NEVER auto-add
  if (input.evidenceType === "single_actor_only") {
    return Number(Math.min(0.68, combined).toFixed(3));
  }

  // Hard cap: independent Gemini vs NVIDIA NIM disagreement can NEVER auto-add
  if (input.dualModelConsensus === "disagreed") {
    return Number(Math.min(0.66, combined).toFixed(3));
  }

  // Require BOTH vision and catalog to be strong before permitting auto-add (>= 0.80)
  const bothStrong = v >= 0.72 && c >= 0.75;
  if (!bothStrong) {
    combined = Math.min(combined, 0.76);
  } else {
    if (input.hasYearMatch) combined += 0.04;
    if (input.hasActorMatch) combined += 0.03;
    if (input.hasTmdbMatch) combined += 0.03;
    if (input.evidenceType === "literal_title_ocr") combined += 0.04;
    if (input.dualModelConsensus === "agreed") combined += 0.04;
  }

  return Number(Math.max(0, Math.min(0.97, combined)).toFixed(3));
}

function formatVisionEvidencePrefix(vision: VisionMovieExtraction, fallbackLabel: string): string {
  if (vision.evidence_type === "single_actor_only") {
    return "Actor match only — confirm";
  }
  if (vision.dual_model_consensus === "disagreed") {
    return "Models disagreed — confirm";
  }
  if (vision.evidence_type === "literal_title_ocr") {
    return vision.dual_model_consensus === "agreed" ? "Poster OCR + dual vision" : "Poster OCR";
  }
  if (vision.evidence_type === "dialogue_or_song") {
    return "Dialogue/song clue";
  }
  if (vision.evidence_type === "scene_and_costume") {
    return vision.dual_model_consensus === "agreed"
      ? "Scene verified (Gemini + NIM)"
      : fallbackLabel;
  }
  return fallbackLabel;
}

function movieMatchesVisionActors(movie: Movie, actors: string[]): boolean {
  if (!actors || actors.length === 0) return false;
  const hay = `${movie.cast || ""} ${movie.director || ""}`.toLowerCase();
  if (!hay.trim()) return false;
  return actors.some((actor) => {
    const clean = actor.trim().toLowerCase();
    return clean.length >= 4 && hay.includes(clean);
  });
}

/**
 * Matches a structured multimodal Vision extraction against the local catalog and applies
 * conservative combined confidence thresholds (auto_add >= 0.80, confirm 0.40..0.79, pending < 0.40).
 */
export function resolveVisionExtractionToCatalog(
  vision: VisionMovieExtraction,
  payload: ValidatedSharePayload,
  catalog: Movie[],
  options?: {
    sourceLabel?: string;
    tmdbMatchTitle?: string | null;
    tmdbMatchYear?: string | null;
  }
): ShareMatchResolution {
  const cleanTitle = (vision.movie_title || "").trim();
  const cleanYear = /^\d{4}$/.test((vision.year || "").trim()) ? vision.year.trim() : "";
  const cleanActors = Array.isArray(vision.actors)
    ? vision.actors.map((a) => String(a || "").trim()).filter((a) => a.length >= 3).slice(0, 3)
    : [];
  const sourceLabel = formatVisionEvidencePrefix(vision, options?.sourceLabel || "Image analysis");

  if (!cleanTitle || vision.evidence_type === "none") {
    return {
      tier: "pending",
      extractedQuery: "",
      bestConfidence: 0,
      topMatch: null,
      candidates: [],
      payload,
    };
  }

  const clueParts = [cleanTitle];
  if (cleanYear) clueParts.push(cleanYear);
  if (cleanTitle.length <= 4 && cleanActors.length > 0) {
    clueParts.push(cleanActors[0]);
  }
  const primaryClue = clueParts.join(" ").trim();

  // Pass through catalog matcher using explicit clue so short-form bare URL isn't blocked
  const rawMatch = matchSharePayloadToCatalog(payload, catalog, primaryClue);

  // Also check TMDB-normalized title if provided and different
  let candidatePool = rawMatch.candidates;
  const tmdbTitle = (options?.tmdbMatchTitle || "").trim();
  const tmdbYear = /^\d{4}$/.test((options?.tmdbMatchYear || "").trim())
    ? String(options?.tmdbMatchYear).trim()
    : "";
  if (tmdbTitle && tmdbTitle.toLowerCase() !== cleanTitle.toLowerCase()) {
    const tmdbMatch = matchSharePayloadToCatalog(
      payload,
      catalog,
      tmdbYear ? `${tmdbTitle} ${tmdbYear}` : tmdbTitle
    );
    const mergedById = new Map<number, ShareMatchCandidate>();
    for (const cand of [...rawMatch.candidates, ...tmdbMatch.candidates]) {
      const prev = mergedById.get(cand.movie.id);
      if (!prev || cand.confidence > prev.confidence) {
        mergedById.set(cand.movie.id, cand);
      }
    }
    candidatePool = Array.from(mergedById.values());
  }

  const rescored: ShareMatchCandidate[] = [];
  for (const cand of candidatePool) {
    const hasYearMatch = Boolean(
      (cleanYear && cand.movie.year === cleanYear) ||
      (tmdbYear && cand.movie.year === tmdbYear)
    );
    const hasActorMatch = movieMatchesVisionActors(cand.movie, cleanActors);
    const hasTmdbMatch = Boolean(
      tmdbTitle &&
      cand.movie.title.toLowerCase().trim() === tmdbTitle.toLowerCase().trim()
    );
    const combined = combineResolutionConfidence({
      visionConfidence: vision.confidence,
      catalogConfidence: cand.confidence,
      hasYearMatch,
      hasActorMatch,
      hasTmdbMatch,
      evidenceType: vision.evidence_type,
      dualModelConsensus: vision.dual_model_consensus,
    });
    if (combined < 0.25) continue;

    const evidenceNote = vision.evidence?.trim()
      ? `${sourceLabel}: ${vision.evidence.trim().slice(0, 72)}`
      : sourceLabel;

    rescored.push({
      movie: cand.movie,
      confidence: combined,
      reason: evidenceNote,
    });
  }

  rescored.sort(
    (a, b) =>
      b.confidence - a.confidence ||
      (b.movie.bayesian_quality || 0) - (a.movie.bayesian_quality || 0) ||
      a.movie.id - b.movie.id
  );

  const topCandidates = rescored.slice(0, 5);
  const topMatch = topCandidates[0] || null;
  const second = topCandidates[1] || null;
  let bestConfidence = topMatch ? topMatch.confidence : 0;

  // Ambiguity guard: close top-2 candidates must confirm rather than auto-add
  if (topMatch && second && bestConfidence >= AUTO_ADD_THRESHOLD && bestConfidence - second.confidence < 0.04) {
    bestConfidence = 0.74;
  }

  const tier: ShareMatchResolution["tier"] =
    bestConfidence >= AUTO_ADD_THRESHOLD
      ? "auto_add"
      : bestConfidence >= CONFIRM_THRESHOLD
        ? "confirm"
        : "pending";

  return {
    tier,
    extractedQuery: cleanTitle,
    bestConfidence: Number(bestConfidence.toFixed(3)),
    topMatch,
    candidates: topCandidates,
    payload,
  };
}

export interface ShareHistoryEntry {
  id: string;
  url: string;
  sourceHost: string;
  sourcePlatform: SharePlatform;
  movieId: number;
  movieTitle: string;
  movieYear: string;
  confidence: number;
  addedAt: number;
}

export function appendShareHistoryEntry(
  existing: ShareHistoryEntry[],
  entry: Omit<ShareHistoryEntry, "id">,
  maxEntries = 30
): ShareHistoryEntry[] {
  const deduped = existing.filter(
    (item) => !(item.url === entry.url && item.movieId === entry.movieId)
  );
  const id = `sh_${entry.addedAt.toString(36)}_${entry.movieId}`;
  return [{ ...entry, id }, ...deduped].slice(0, maxEntries);
}

export interface ResolveSharePipelineParams {
  raw: RawSharePayload;
  extraNote?: string;
  catalog: Movie[];
  moviesById: Map<number, Movie>;
  resolveEndpointUrl: string;
  matchEndpointUrl: string;
  isSignedIn: boolean;
  crossOrigin?: boolean;
  fetchImpl?: typeof fetch;
  fallbackCandidates?: (query: string) => Movie[];
}

export interface ResolveSharePipelineResult {
  ok: boolean;
  error?: string;
  validated?: ValidatedSharePayload;
  resolution?: ShareMatchResolution;
  serverResolvedReason?: string;
  serverResolvedMetaNote?: string;
  serverResolvedTitleCandidate?: string;
  serverExtractedTitles?: string[];
  canonical?: CanonicalTmdbMatch | null;
  externalMovie?: Movie | null;
}

export type ShareOutcome =
  | { action: "reject"; error: string }
  | { action: "add_external"; canonical: CanonicalTmdbMatch; movie: Movie }
  | { action: "add_catalog"; movie: Movie; candidate: ShareMatchCandidate }
  | { action: "confirm"; resolution: ShareMatchResolution }
  | { action: "pending"; candidateTitle?: string; reason?: string };

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    const s = String(v || "").trim();
    const norm = normalizeShareTitle(s);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(s);
  }
  return out;
}

function mergeCandidateLists(...lists: ShareMatchCandidate[][]): ShareMatchCandidate[] {
  const byId = new Map<number, ShareMatchCandidate>();
  for (const list of lists) {
    for (const cand of list || []) {
      const prev = byId.get(cand.movie.id);
      if (!prev || cand.confidence > prev.confidence) {
        byId.set(cand.movie.id, cand);
      }
    }
  }
  return Array.from(byId.values())
    .sort(
      (a, b) =>
        b.confidence - a.confidence ||
        (b.movie.bayesian_quality || 0) - (a.movie.bayesian_quality || 0) ||
        a.movie.id - b.movie.id
    )
    .slice(0, 5);
}

function rebuildResolution(
  payload: ValidatedSharePayload,
  extractedQuery: string,
  candidates: ShareMatchCandidate[],
  canonical: CanonicalTmdbMatch | null
): ShareMatchResolution {
  const topCandidates = candidates.slice(0, 5);
  const topMatch = topCandidates[0] || null;
  const second = topCandidates[1] || null;
  let bestConfidence = topMatch ? topMatch.confidence : 0;
  const scoreStats = computeScoreStats(topCandidates);
  if (
    topMatch &&
    second &&
    bestConfidence >= AUTO_ADD_THRESHOLD &&
    (bestConfidence - second.confidence < 0.06 || scoreStats.ambiguous)
  ) {
    bestConfidence = 0.74;
    scoreStats.ambiguous = true;
  }
  const tier: ShareMatchResolution["tier"] =
    bestConfidence >= AUTO_ADD_THRESHOLD
      ? "auto_add"
      : bestConfidence >= CONFIRM_THRESHOLD
        ? "confirm"
        : "pending";
  return {
    tier,
    extractedQuery,
    bestConfidence: Number(bestConfidence.toFixed(3)),
    topMatch,
    candidates: topCandidates,
    payload,
    scoreStats,
    canonical,
  };
}

function normalizeServerCanonical(raw: unknown): CanonicalTmdbMatch | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const tmdbId = Number(r.tmdbId ?? r.id);
  const title = typeof r.title === "string" ? r.title.trim() : "";
  if (!Number.isFinite(tmdbId) || tmdbId <= 0 || !title) return null;
  const rawYear =
    typeof r.year === "string" && /^\d{4}$/.test(r.year.trim())
      ? r.year.trim()
      : typeof r.releaseDate === "string"
        ? r.releaseDate.slice(0, 4)
        : "";
  return {
    tmdbId,
    title,
    originalTitle: typeof r.originalTitle === "string" ? r.originalTitle : undefined,
    year: rawYear,
    originalLanguage: typeof r.originalLanguage === "string" ? r.originalLanguage : undefined,
    posterPath: typeof r.posterPath === "string" ? r.posterPath : null,
    overview: typeof r.overview === "string" ? r.overview : undefined,
    genreIds: Array.isArray(r.genreIds)
      ? r.genreIds.filter((g): g is number => typeof g === "number")
      : [],
    voteAverage: typeof r.voteAverage === "number" ? r.voteAverage : undefined,
    voteCount: typeof r.voteCount === "number" ? r.voteCount : undefined,
    popularity: typeof r.popularity === "number" ? r.popularity : undefined,
    releaseDate: typeof r.releaseDate === "string" ? r.releaseDate : undefined,
    matchConfidence:
      typeof r.matchConfidence === "number" && Number.isFinite(r.matchConfidence)
        ? r.matchConfidence
        : 0.85,
  };
}

function findCanonicalCatalogMovie(
  canonical: CanonicalTmdbMatch,
  catalog: Movie[]
): Movie | null {
  const byId = catalog.find((m) => m.id === canonical.tmdbId);
  if (byId) return byId;

  const canonicalTitles = uniqueStrings([canonical.title, canonical.originalTitle]).map((t) =>
    normalizeShareTitle(t)
  );
  if (canonicalTitles.length === 0) return null;
  const titleMatches = catalog.filter((m) => {
    const variants = [normalizeShareTitle(m.title), normalizeShareTitle(m.original_title || "")];
    return variants.some((v) => v && canonicalTitles.includes(v));
  });
  if (titleMatches.length === 0) return null;
  if (canonical.year) {
    const yearMatches = titleMatches.filter((m) => String(m.year) === canonical.year);
    return yearMatches.length > 0 ? yearMatches[0] : null;
  }
  return titleMatches.length === 1 ? titleMatches[0] : null;
}

/**
 * End-to-end social share verification pipeline across all 7 platforms
 * (Instagram, Threads, Facebook, X/Twitter, YouTube, TikTok, Reddit):
 * 1) Validate HTTPS URL allowlist + extract Android text clues
 * 2) Local deterministic catalog match + non-movie Reel/Short rejection
 * 3) Server resolver (`/api/resolve-shared-link/`) with LLM title extraction + TMDB canonicalization
 * 4) Multi-signal catalog re-match (local + LLM hints + TMDB + vision) with outlier guards
 * 5) Gemini Decisions verification (`/api/share/match/`) over the enriched candidate pool
 * Falls back cleanly to local deterministic matching when network/server is unavailable.
 */
export async function resolveShareViaPipeline(
  params: ResolveSharePipelineParams
): Promise<ResolveSharePipelineResult> {
  const validated = extractAndValidateSharePayload(params.raw);
  if (!validated.ok) {
    return {
      ok: false,
      error: validated.error || "Unsupported link.",
    };
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const corsInit: Pick<RequestInit, "mode" | "credentials"> = params.crossOrigin
    ? { mode: "cors", credentials: "omit" }
    : {};
  const noteText = (params.extraNote || "").trim();

  const localRes = matchSharePayloadToCatalog(
    validated,
    params.catalog,
    validated.clueText || undefined,
    { userNote: noteText || undefined }
  );

  const localRejected = localRes.tier === "rejected_non_movie";

  let finalRes: ShareMatchResolution = localRes;
  let serverResolvedReason: string | undefined;
  let serverResolvedMetaNote: string | undefined;
  let serverResolvedTitleCandidate: string | undefined;
  let serverExtractedTitles: string[] = [];
  let canonical: CanonicalTmdbMatch | null = null;
  let externalMovie: Movie | null = null;
  let serverSignalConflict = false;

  // Deterministic 0ms resolution for CineQ self-share URLs (?movie= or ?rec=)
  if (validated.sourcePlatform === "cineq") {
    const rec = parseMovieShareFromSearch(validated.url);
    if (rec) {
      const hydrated = hydrateRecommendedMovie(rec, params.catalog);
      const matchCand: ShareMatchCandidate = {
        movie: hydrated.movie,
        confidence: 1.0,
        reason: `CineQ shared movie from ${rec.from}`,
      };
      return {
        ok: true,
        validated,
        resolution: {
          tier: "auto_add",
          extractedQuery: hydrated.movie.title,
          bestConfidence: 1.0,
          topMatch: matchCand,
          candidates: [matchCand],
          payload: validated,
        },
        externalMovie: hydrated.isExternal ? hydrated.movie : null,
      };
    }
  }

  // A safe local exact match needs no extra network/Gemini round-trips.
  const localStrong = localRes.tier === "auto_add" && localRes.bestConfidence >= 0.9;

  if (!localStrong) {
    try {
      const resolveRes = await fetchFn(params.resolveEndpointUrl, {
        method: "POST",
        ...corsInit,
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "HomeTheatreAI",
        },
        body: JSON.stringify({
          url: validated.url,
          text: validated.rawText,
          title: validated.title,
          note: noteText,
        }),
      });

      if (resolveRes.ok) {
        const resolved = (await resolveRes.json()) as {
          ok?: boolean;
          mode?: "text_signals" | "vision" | "pending";
          source?: string;
          missingGeminiKey?: boolean;
          extractedText?: string;
          vision?: VisionMovieExtraction | null;
          tmdbSuggestions?: Array<Record<string, unknown>>;
          extractedTitles?: string[];
          hybridRagHits?: Array<{
            tmdbId: number;
            title: string;
            year: string;
            rrfScore: number;
            actorMatch?: boolean;
            reason?: string;
          }>;
          llmExtraction?: {
            isMovieReference?: boolean;
            primaryTitle?: string;
            alternativeTitles?: string[];
            confidence?: number;
            year?: string;
          } | null;
          canonical?: Record<string, unknown> | null;
          signalConflict?: boolean;
          requiresConfirmation?: boolean;
          reason?: string;
        };

        const captionRejectedNoVision = Boolean(
          resolved.llmExtraction?.isMovieReference === false &&
            !resolved.vision?.movie_title &&
            !noteText
        );

        // NEVER fabricate a canonical match from unverified TMDB suggestions: a suggestion list
        // without a server-verified canonical contains lookalikes ("The Truth About G2") that
        // must not be auto-added. Suggestions stay hints-only via /api/share/match verification.
        canonical = captionRejectedNoVision ? null : normalizeServerCanonical(resolved.canonical);
        const visionNeedsConfirm = Boolean(
          resolved.requiresConfirmation ||
            resolved.signalConflict ||
            resolved.vision?.evidence_type === "single_actor_only" ||
            resolved.vision?.dual_model_consensus === "disagreed"
        );
        serverSignalConflict = visionNeedsConfirm;

        const heuristicTitles = captionRejectedNoVision
          ? []
          : resolved.extractedTitles && resolved.extractedTitles.length > 0
            ? resolved.extractedTitles
            : extractShareTitleHypotheses(resolved.extractedText || "")
                .filter((h) => h.cleanTitleOnly)
                .slice(0, 2)
                .map((h) => h.title);

        const allowLlmTitles = resolved.llmExtraction?.isMovieReference !== false;
        serverExtractedTitles = captionRejectedNoVision
          ? []
          : uniqueStrings([
              allowLlmTitles ? resolved.llmExtraction?.primaryTitle : undefined,
              ...(allowLlmTitles ? resolved.llmExtraction?.alternativeTitles || [] : []),
              ...heuristicTitles,
              canonical?.title,
              canonical?.originalTitle,
            ]).slice(0, 6);

        // Do NOT pass uncorroborated single-actor-only or conflicted canonicals as auto-boost TMDB hints
        const tmdbHints = canonical && !visionNeedsConfirm ? [canonical] : [];
        // The user note travels ONLY as options.userNote (untrusted, capped) — never as an
        // override query, which would let a wrong clue outrank link-content evidence.
        const hintText = serverExtractedTitles.join(" ").trim();
        const rematched = captionRejectedNoVision
          ? { ...localRes, candidates: [] }
          : matchSharePayloadToCatalog(
              validated,
              params.catalog,
              hintText || undefined,
              {
                hintTitles: serverExtractedTitles,
                tmdbHints,
                userNote: noteText || undefined,
              }
            );

        let merged = captionRejectedNoVision
          ? []
          : mergeCandidateLists(localRes.candidates, rematched.candidates);

        // Merge server Movie Hybrid RAG hits (pgvector + GIN FTS RRF) into candidate pool
        if (
          !captionRejectedNoVision &&
          Array.isArray(resolved.hybridRagHits) &&
          resolved.hybridRagHits.length > 0
        ) {
          const ragCandidates: ShareMatchCandidate[] = [];
          for (const hit of resolved.hybridRagHits.slice(0, 4)) {
            const mv = params.moviesById.get(hit.tmdbId);
            if (!mv) continue;
            // Hybrid RAG alone caps at confirm tier (0.72) unless corroborated by title/TMDB
            const ragConf = Math.min(0.72, Math.max(0.48, 0.56 + (hit.actorMatch ? 0.12 : 0)));
            ragCandidates.push({
              movie: mv,
              confidence: Number(ragConf.toFixed(3)),
              reason: hit.reason || "Hybrid RAG scene/plot match",
            });
          }
          if (ragCandidates.length > 0) {
            merged = mergeCandidateLists(merged, ragCandidates);
          }
        }

        if (resolved.mode === "vision" && resolved.vision) {
          const visionRes = resolveVisionExtractionToCatalog(
            resolved.vision,
            validated,
            params.catalog,
            {
              sourceLabel: "Thumbnail vision",
              tmdbMatchTitle: canonical?.title || null,
              tmdbMatchYear: canonical?.year || null,
            }
          );
          merged = mergeCandidateLists(merged, visionRes.candidates);
          if (resolved.vision.movie_title) {
            serverResolvedTitleCandidate = resolved.vision.movie_title;
            serverResolvedMetaNote = `Vision (${Math.round(resolved.vision.confidence * 100)}% · ${resolved.source || "thumbnail"}): ${resolved.vision.movie_title}${resolved.vision.year ? ` (${resolved.vision.year})` : ""}`;
          } else if (resolved.vision.evidence) {
            serverResolvedReason = `No movie confirmed in thumbnail (${resolved.vision.evidence}). Upload a screenshot or type a title.`;
          }
        }

        // Strict zero-wrong-add cap: if vision is actor-only or dual models disagreed, cap ALL candidates to confirm tier
        if (visionNeedsConfirm && merged.length > 0) {
          merged = merged.map((c) => ({
            ...c,
            confidence: Number(Math.min(c.confidence, 0.68).toFixed(3)),
            reason: c.reason.includes("confirm") ? c.reason : `${c.reason} · please confirm`,
          }));
        }

        // Canonical TMDB reconciliation with the local catalog.
        let externalStrong = false;
        if (canonical) {
          const catalogHit = findCanonicalCatalogMovie(canonical, params.catalog);
          const canonicalConf = canonical.matchConfidence || 0;
          if (catalogHit && canonicalConf >= 0.7 && !visionNeedsConfirm) {
            const verifiedConf = Number(Math.max(0.95, canonicalConf).toFixed(3));
            const promoted: ShareMatchCandidate = {
              movie: catalogHit,
              confidence: verifiedConf,
              reason: `TMDB verified: ${canonical.title}${canonical.year ? ` (${canonical.year})` : ""}`,
            };
            merged = mergeCandidateLists([promoted], merged);
          } else if (catalogHit && visionNeedsConfirm) {
            const confirmCandidate: ShareMatchCandidate = {
              movie: catalogHit,
              confidence: 0.68,
              reason:
                resolved.vision?.evidence_type === "single_actor_only"
                  ? `Actor match only — confirm: ${canonical.title}${canonical.year ? ` (${canonical.year})` : ""}`
                  : `Visual match — please confirm: ${canonical.title}${canonical.year ? ` (${canonical.year})` : ""}`,
            };
            merged = mergeCandidateLists([confirmCandidate], merged);
          } else if (!catalogHit && canonicalConf >= 0.8 && !visionNeedsConfirm) {
            // Correct movie identified outside the local catalog (e.g. upcoming 2026/2027 release).
            externalMovie = externalMovieFromCanonical(canonical, validated.url).movie;
            externalStrong = true;
            serverResolvedTitleCandidate = `${canonical.title}${canonical.year ? ` (${canonical.year})` : ""}`;
            serverResolvedMetaNote = `Identified via TMDB: ${canonical.title}${canonical.year ? ` (${canonical.year})` : ""} · ${Math.round(canonicalConf * 100)}% match`;
          }
        }

        const queryTitle = captionRejectedNoVision
          ? ""
          : canonical?.title ||
            serverExtractedTitles[0] ||
            noteText ||
            finalRes.extractedQuery ||
            "";

        if (externalStrong) {
          finalRes = {
            tier: "auto_add",
            extractedQuery: queryTitle,
            bestConfidence: Number((canonical?.matchConfidence || 0.85).toFixed(3)),
            topMatch: null,
            candidates: [],
            payload: validated,
            canonical,
          };
        } else {
          finalRes = rebuildResolution(validated, queryTitle, merged, canonical);
        }

        if (resolved.mode === "pending" && resolved.reason) {
          serverResolvedReason = resolved.reason;
          serverResolvedMetaNote = resolved.missingGeminiKey
            ? "Thumbnail vision unavailable (GEMINI_API_KEY not configured on server)."
            : resolved.reason.slice(0, 140);
        }
        if (!captionRejectedNoVision && !finalRes.extractedQuery && resolved.extractedText) {
          finalRes = { ...finalRes, extractedQuery: resolved.extractedText.slice(0, 80) };
        }
      }
    } catch {
      // Fall back cleanly to local deterministic match / Pending Share Inbox
    }
  }

  // Gemini Decisions verification over the enriched candidate pool (for all profiles).
  const hasClues = Boolean(
    validated.clueText || noteText || finalRes.extractedQuery || serverExtractedTitles.length > 0
  );
  const needsDecisions =
    !externalMovie &&
    hasClues &&
    finalRes.tier !== "rejected_non_movie" &&
    finalRes.bestConfidence < 0.95 &&
    (finalRes.candidates.length > 0 ||
      Boolean(params.fallbackCandidates && (noteText || validated.clueText || finalRes.extractedQuery)));

  if (needsDecisions) {
    try {
      const candidatePool =
        finalRes.candidates.length > 0
          ? finalRes.candidates.map((c) => c.movie)
          : params.fallbackCandidates
            ? params.fallbackCandidates(
                [noteText, ...serverExtractedTitles, validated.clueText || finalRes.extractedQuery]
                  .filter(Boolean)
                  .join(" ")
              )
            : [];

      const apiRes = await fetchFn(params.matchEndpointUrl, {
        method: "POST",
        ...corsInit,
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "HomeTheatreAI",
        },
        body: JSON.stringify({
          title: validated.title,
          text: validated.rawText || finalRes.extractedQuery,
          url: validated.url,
          note: noteText,
          hintTitles: serverExtractedTitles.slice(0, 6),
          candidates: candidatePool.slice(0, 10).map((m) => ({
            id: m.id,
            title: m.title,
            year: m.year,
            original_language: m.original_language || m.lang_code,
            genres: m.genres,
            director: m.director,
            cast: m.cast,
          })),
        }),
      });

      if (apiRes.ok) {
        const serverData = (await apiRes.json()) as {
          tier?: "auto_add" | "confirm" | "rejected_non_movie" | "pending";
          verifiedMatchId?: number | null;
          confidence?: number;
          extractedTitles?: string[];
          extractedClues?: string;
          canonical?: Record<string, unknown> | null;
          reason?: string;
        };
        const serverCanonical =
          normalizeServerCanonical(serverData.canonical) || canonical;

        if (serverCanonical && !canonical) {
          canonical = serverCanonical;
          finalRes = { ...finalRes, canonical };
        }

        if (serverData.tier === "rejected_non_movie") {
          return {
            ok: false,
            validated,
            resolution: {
              ...finalRes,
              tier: "rejected_non_movie",
              canonical: null,
            },
            error:
              serverData.reason ||
              "No movie reference detected in this shared post. Add a movie title clue if it references a film.",
          };
        }

        if (serverData.verifiedMatchId) {
          const hit = params.moviesById.get(serverData.verifiedMatchId);
          if (hit && typeof serverData.confidence === "number") {
            const yearsCompatible =
              !canonical?.year ||
              !hit.year ||
              Math.abs(Number(canonical.year) - Number(hit.year)) <= 1;
            const canonicalAgrees =
              !canonical ||
              canonical.tmdbId === serverData.verifiedMatchId ||
              (normalizeShareTitle(canonical.title) === normalizeShareTitle(hit.title) &&
                yearsCompatible);
            if (canonicalAgrees) {
              const boosted: ShareMatchCandidate = {
                movie: hit,
                confidence: Math.max(
                  serverData.confidence,
                  finalRes.candidates.find((c) => c.movie.id === hit.id)?.confidence || 0
                ),
                reason: "Verified via Gemini Decisions API",
              };
              const merged = mergeCandidateLists([boosted], finalRes.candidates);
              finalRes = rebuildResolution(
                validated,
                serverData.extractedTitles?.[0] ||
                  serverData.extractedClues ||
                  finalRes.extractedQuery,
                merged,
                canonical
              );
              if (finalRes.tier === "auto_add" && serverData.confidence >= AUTO_ADD_THRESHOLD) {
                finalRes = {
                  ...finalRes,
                  tier: "auto_add",
                  bestConfidence: Number(Math.max(serverData.confidence, AUTO_ADD_THRESHOLD).toFixed(3)),
                  topMatch: boosted,
                };
              }
            }
          }
        } else if (
          serverData.extractedTitles &&
          serverData.extractedTitles.length > 0 &&
          finalRes.candidates.length === 0 &&
          !externalMovie
        ) {
          const rematched = matchSharePayloadToCatalog(
            validated,
            params.catalog,
            undefined,
            { hintTitles: serverData.extractedTitles, tmdbHints: canonical ? [canonical] : [] }
          );
          if (
            rematched.tier !== "rejected_non_movie" &&
            rematched.bestConfidence > finalRes.bestConfidence
          ) {
            finalRes = rematched;
          }
        }
      }
    } catch {
      // Fall back cleanly to local deterministic match
    }
  }

  // Final canonical reconciliation: TMDB canonical may have arrived in the Decisions response
  // (e.g. /api/resolve-shared-link hit a transient TMDB hiccup but /api/share/match recovered it).
  if (!externalMovie && canonical) {
    const catalogHit = findCanonicalCatalogMovie(canonical, params.catalog);
    const canonicalConf = canonical.matchConfidence || 0;
    if (catalogHit && canonicalConf >= 0.7) {
      const currentTopId = finalRes.topMatch?.movie.id;
      if (currentTopId !== catalogHit.id) {
        const promoted: ShareMatchCandidate = {
          movie: catalogHit,
          confidence: Number(Math.max(0.95, canonicalConf).toFixed(3)),
          reason: `TMDB verified: ${canonical.title}${canonical.year ? ` (${canonical.year})` : ""}`,
        };
        const merged = mergeCandidateLists([promoted], finalRes.candidates);
        finalRes = rebuildResolution(
          validated,
          canonical.title || finalRes.extractedQuery,
          merged,
          canonical
        );
      }
    } else if (!catalogHit && canonicalConf >= 0.8 && !serverSignalConflict) {
      externalMovie = externalMovieFromCanonical(canonical, validated.url).movie;
      serverResolvedTitleCandidate = `${canonical.title}${canonical.year ? ` (${canonical.year})` : ""}`;
      serverResolvedMetaNote = `Identified via TMDB: ${canonical.title}${canonical.year ? ` (${canonical.year})` : ""} · ${Math.round(canonicalConf * 100)}% match`;
      finalRes = {
        tier: "auto_add",
        extractedQuery: canonical.title,
        bestConfidence: Number(canonicalConf.toFixed(3)),
        topMatch: null,
        candidates: [],
        payload: validated,
        canonical,
      };
    }
  }

  if (finalRes.tier === "rejected_non_movie" && !externalMovie) {
    return {
      ok: false,
      validated,
      resolution: finalRes,
      error:
        finalRes.rejectionReason ||
        (localRejected
          ? "No movie reference detected in this shared clip. Enter a movie title clue if it references a film."
          : "No movie reference detected in this shared post."),
    };
  }

  return {
    ok: true,
    validated,
    resolution: finalRes,
    serverResolvedReason,
    serverResolvedMetaNote,
    serverResolvedTitleCandidate,
    serverExtractedTitles,
    canonical,
    externalMovie,
  };
}

/**
 * Pure decision helper consumed by the home page: guarantees only auto_add (or a strong
 * canonical external TMDB match) ever touches My List; confirm-tier candidates open the
 * confirmation modal; everything else goes to the Pending Share Inbox.
 */
export function decideShareOutcome(result: ResolveSharePipelineResult): ShareOutcome {
  if (!result.ok || !result.resolution) {
    return {
      action: "reject",
      error: result.error || "Unsupported or unresolved share link.",
    };
  }
  const res = result.resolution;
  if (
    result.externalMovie &&
    result.canonical &&
    (result.canonical.matchConfidence || 0) >= 0.8
  ) {
    return {
      action: "add_external",
      canonical: result.canonical,
      movie: result.externalMovie,
    };
  }
  if (
    res.tier === "auto_add" &&
    res.topMatch &&
    res.bestConfidence >= AUTO_ADD_THRESHOLD &&
    res.topMatch.confidence >= AUTO_ADD_THRESHOLD
  ) {
    return { action: "add_catalog", movie: res.topMatch.movie, candidate: res.topMatch };
  }
  if (res.tier === "confirm" && res.candidates.length > 0) {
    return { action: "confirm", resolution: res };
  }
  return {
    action: "pending",
    candidateTitle:
      result.canonical?.title ||
      result.serverResolvedTitleCandidate ||
      res.extractedQuery ||
      undefined,
    reason: result.serverResolvedReason || result.serverResolvedMetaNote,
  };
}
