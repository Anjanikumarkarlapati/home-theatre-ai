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

import { damerauLevenshtein, phoneticCollapse } from "./smartSearch";
import type { Movie } from "./types";

export const MAX_SHARE_PAYLOAD_CHARS = 1000;
export const AUTO_ADD_THRESHOLD = 0.8;
export const CONFIRM_THRESHOLD = 0.4;

export type SharePlatform =
  | "instagram"
  | "threads"
  | "facebook"
  | "x"
  | "youtube"
  | "tiktok"
  | "reddit";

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

export interface ShareMatchResolution {
  tier: "auto_add" | "confirm" | "rejected_non_movie" | "pending";
  extractedQuery: string;
  bestConfidence: number;
  topMatch: ShareMatchCandidate | null;
  candidates: ShareMatchCandidate[];
  payload: ValidatedSharePayload;
  rejectionReason?: string;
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
  if (totalLen > MAX_SHARE_PAYLOAD_CHARS) {
    return {
      ok: false,
      error: `Shared content is too long (max ${MAX_SHARE_PAYLOAD_CHARS} characters).`,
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
 * High-frequency generic English words that also happen to be movie titles (e.g., "Love", "Life", "Home", "Animal", "Leo").
 * On short-form Reels/Shorts or noisy social captions, these MUST NOT trigger a false positive without corroboration.
 */
const GENERIC_COLLISION_TITLES = new Set([
  "love",
  "life",
  "home",
  "time",
  "day",
  "night",
  "world",
  "dream",
  "family",
  "friends",
  "happy",
  "smile",
  "dance",
  "music",
  "food",
  "king",
  "queen",
  "hero",
  "game",
  "fire",
  "water",
  "animal",
  "leo",
  "mad",
  "up",
  "it",
  "us",
  "her",
  "him",
  "one",
  "two",
  "man",
  "boy",
  "girl",
  "baby",
  "god",
  "war",
  "run",
  "hit",
  "bad",
  "good",
  "new",
  "old",
  "red",
  "blue",
  "black",
  "white",
  "gold",
  "star",
  "super",
  "mega",
  "real",
  "true",
  "free",
  "fast",
  "cool",
  "hot",
  "fun",
  "big",
  "little",
  "trend",
  "viral",
  "vibe",
  "mood",
  "story",
  "today",
]);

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

function normalizeTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(s: string): string[] {
  return normalizeTitle(s)
    .split(" ")
    .filter((w) => w.length >= 2);
}

/**
 * Word-boundary safe match to avoid false positives on short titles like "RRR", "KA", "24", "MAD".
 */
function hasWordBoundaryPhrase(haystack: string, needle: string): boolean {
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, "i");
  return re.test(haystack);
}

/**
 * Checks Indian phonetic/transliteration & Damerau-Levenshtein fuzzy similarity between two tokens
 * (e.g., "manjumel" <-> "manjummel", "drishiyam" <-> "drishyam", "premaluu" <-> "premalu").
 */
function tokensPhoneticallyClose(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const pa = phoneticCollapse(a);
  const pb = phoneticCollapse(b);
  if (pa.length >= 4 && pa === pb) return true;
  const minLen = Math.min(pa.length, pb.length);
  const maxLen = Math.max(pa.length, pb.length);
  if (minLen >= 5 && Math.abs(pa.length - pb.length) <= 2) {
    const dist = damerauLevenshtein(pa, pb);
    if (dist <= (maxLen >= 8 ? 2 : 1)) return true;
  }
  return false;
}

/**
 * Matches a validated share payload against the local movie catalog and computes
 * calibrated confidence scores + threshold routing (`auto_add` / `confirm` / `rejected_non_movie` / `pending`).
 */
export function matchSharePayloadToCatalog(
  payload: ValidatedSharePayload,
  catalog: Movie[],
  overrideQuery?: string
): ShareMatchResolution {
  const hasExplicitUserClue = Boolean(overrideQuery && overrideQuery.trim().length >= 2);
  const combinedSource = (overrideQuery?.trim() || payload.clueText).trim();

  // Bare opaque link with zero caption and zero clue -> Pending Share Inbox (never fabricates a match)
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

  // Reject non-movie Instagram Reels / YouTube Shorts / pure viral boilerplate BEFORE catalog matching
  const nonMovieCheck = assessNonMovieReelRisk(payload, overrideQuery);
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

  const extractedQuery = extractCandidateTextFromShare(payload, overrideQuery);
  const normQuery = normalizeTitle(extractedQuery);
  const phoneticQuery = phoneticCollapse(normQuery);
  const queryTokens = tokenize(extractedQuery);
  const yearMatch = combinedSource.match(/\b(20\d{2})\b/);
  const targetYear = yearMatch ? yearMatch[1] : null;
  const hasMovieContext = nonMovieCheck.hasMovieContext;

  if (!normQuery || queryTokens.length === 0) {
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

  const scored: ShareMatchCandidate[] = [];
  for (const mv of catalog) {
    const normTitle = normalizeTitle(mv.title);
    const normOrig = mv.original_title ? normalizeTitle(mv.original_title) : "";
    if (!normTitle) continue;

    const titleTokens = tokenize(mv.title);
    const phoneticTitle = phoneticCollapse(normTitle);
    const phoneticOrig = normOrig ? phoneticCollapse(normOrig) : "";
    const isGenericSingleWord =
      titleTokens.length === 1 &&
      (GENERIC_COLLISION_TITLES.has(normTitle) || normTitle.length <= 3);

    const peopleBlob = normalizeTitle(`${mv.director || ""} ${mv.cast || ""}`);
    const hasPeopleCorroboration = Boolean(
      peopleBlob &&
        queryTokens.some(
          (qt) =>
            qt.length >= 5 &&
            (hasWordBoundaryPhrase(peopleBlob, qt) ||
              peopleBlob.split(" ").some((pw) => pw.length >= 5 && tokensPhoneticallyClose(qt, pw)))
        )
    );
    const hasYearCorroboration = Boolean(targetYear && mv.year && mv.year === targetYear);

    // Generic-word / short-title collision guard:
    // On short-form Reels/Shorts (or noisy multi-word captions), a generic single-word title like
    // "Love", "Life", "Home", "Animal", "Leo", "MAD" requires explicit movie context, year/cast/director
    // corroboration, or an exact standalone user clue—otherwise skip to prevent false matches!
    if (
      isGenericSingleWord &&
      normQuery !== normTitle &&
      !hasYearCorroboration &&
      !hasPeopleCorroboration &&
      (!hasMovieContext || (payload.isShortFormUrl && !hasExplicitUserClue))
    ) {
      continue;
    }

    let conf = 0;
    let reason = "";

    // 1. Exact full title match
    if (normQuery === normTitle || (normOrig && normQuery === normOrig)) {
      conf = isGenericSingleWord && payload.isShortFormUrl && !hasExplicitUserClue && !hasMovieContext ? 0.62 : 0.96;
      reason = "Exact title match";
    }
    // 2. Full movie title appears with word boundaries inside the shared text
    else if (
      (normTitle.length >= 4 && hasWordBoundaryPhrase(normQuery, normTitle)) ||
      (normOrig.length >= 4 && hasWordBoundaryPhrase(normQuery, normOrig))
    ) {
      conf = normTitle.length >= 7 ? 0.88 : 0.82;
      if (isGenericSingleWord && !hasYearCorroboration && !hasPeopleCorroboration) {
        conf = Math.min(conf, 0.68);
      }
      reason = "Title found in shared caption";
    }
    // 3. Phonetic / transliteration full-phrase match (e.g., "Manjumel Boys" -> "Manjummel Boys", "Drishiyam" -> "Drishyam")
    else if (
      phoneticTitle.length >= 5 &&
      (phoneticQuery === phoneticTitle ||
        (phoneticOrig.length >= 5 && phoneticQuery === phoneticOrig) ||
        hasWordBoundaryPhrase(phoneticQuery, phoneticTitle) ||
        (phoneticOrig.length >= 5 && hasWordBoundaryPhrase(phoneticQuery, phoneticOrig)))
    ) {
      // Multi-word phonetic match with movie/year/cast signal can auto-add; single-word phonetic asks confirmation
      const isMultiWord = titleTokens.length >= 2;
      conf = isMultiWord ? (hasMovieContext || hasYearCorroboration ? 0.84 : 0.76) : 0.72;
      reason = "Phonetic title match";
    }
    // 4. Short iconic title (2-3 chars like RRR, MAD, 24) with exact word-boundary token + movie/cast/year context
    else if (
      normTitle.length >= 2 &&
      normTitle.length <= 3 &&
      hasWordBoundaryPhrase(normQuery, normTitle) &&
      (hasMovieContext || hasYearCorroboration || hasPeopleCorroboration || hasExplicitUserClue)
    ) {
      conf = queryTokens.length <= 3 ? 0.78 : 0.62;
      reason = "Short title mentioned in share text";
    }
    // 5. Token & phonetic-token overlap scoring
    else {
      if (titleTokens.length === 0) continue;
      let exactMatched = 0;
      let phoneticMatched = 0;
      for (const tt of titleTokens) {
        if (queryTokens.includes(tt)) {
          exactMatched += 1;
        } else if (queryTokens.some((qt) => tokensPhoneticallyClose(qt, tt))) {
          phoneticMatched += 1;
        }
      }
      const totalMatched = exactMatched + phoneticMatched;
      const titleRecall = totalMatched / titleTokens.length;
      const queryPrec = totalMatched / Math.max(1, queryTokens.length);

      if (titleRecall >= 0.8 && titleTokens.length >= 2) {
        const phoneticPenalty = phoneticMatched > 0 && exactMatched === 0 ? 0.06 : 0;
        conf = 0.74 + Math.min(0.14, queryPrec * 0.14) - phoneticPenalty;
        reason = phoneticMatched > 0 ? "Close phonetic title match" : "Strong title keyword match";
      } else if (titleRecall >= 0.5 && totalMatched >= 2) {
        conf = 0.52 + titleRecall * 0.18;
        reason = "Partial title match";
      } else if (
        titleTokens.length === 1 &&
        titleTokens[0].length >= 5 &&
        !isGenericSingleWord &&
        queryTokens.some(
          (qt) =>
            qt.length >= 5 &&
            (tokensPhoneticallyClose(qt, titleTokens[0]) ||
              (Math.abs(qt.length - titleTokens[0].length) <= 3 &&
                (qt.startsWith(titleTokens[0]) || titleTokens[0].startsWith(qt))))
        )
      ) {
        conf = 0.64;
        reason = "Close title match";
      }
    }

    if (conf <= 0.35) continue;

    // Year verification boost/penalty
    if (targetYear && mv.year) {
      if (mv.year === targetYear) {
        conf = Math.min(0.98, conf + 0.08);
        reason += ` (${mv.year})`;
      } else {
        conf = Math.max(0.3, conf - 0.14);
      }
    }

    // Cast / director corroboration boost
    if (hasPeopleCorroboration) {
      conf = Math.min(0.97, conf + 0.06);
      reason += " · cast/director match";
    }

    // Short-form Reel safety cap: without explicit movie context, year, cast/director, or user clue,
    // never silently auto-add a single-word title from a noisy Reel caption—ask the user to confirm.
    if (
      payload.isShortFormUrl &&
      !hasExplicitUserClue &&
      !hasMovieContext &&
      !hasYearCorroboration &&
      !hasPeopleCorroboration &&
      titleTokens.length === 1 &&
      conf >= AUTO_ADD_THRESHOLD
    ) {
      conf = 0.74;
    }

    scored.push({
      movie: mv,
      confidence: Number(conf.toFixed(3)),
      reason,
    });
  }

  scored.sort(
    (a, b) =>
      b.confidence - a.confidence ||
      (b.movie.bayesian_quality || 0) - (a.movie.bayesian_quality || 0) ||
      a.movie.id - b.movie.id
  );

  const topCandidates = scored.slice(0, 5);
  const topMatch = topCandidates[0] || null;
  const second = topCandidates[1] || null;
  let bestConfidence = topMatch ? topMatch.confidence : 0;

  // Ambiguity guard: if top two candidates are almost tied (within 0.04), drop below auto-add so user confirms
  if (topMatch && second && bestConfidence >= AUTO_ADD_THRESHOLD && bestConfidence - second.confidence < 0.04) {
    bestConfidence = 0.74;
  }

  // If a short-form Reel/Short had caption text (not bare) and matched ZERO movies with no movie context,
  // reject cleanly as non-movie content rather than polluting Pending Share Inbox.
  if (
    bestConfidence < CONFIRM_THRESHOLD &&
    payload.isShortFormUrl &&
    !hasExplicitUserClue &&
    !hasMovieContext
  ) {
    return {
      tier: "rejected_non_movie",
      extractedQuery,
      bestConfidence: Number(bestConfidence.toFixed(3)),
      topMatch: null,
      candidates: [],
      payload,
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
  };
}

export interface VisionMovieExtraction {
  movie_title: string;
  year: string;
  language: string;
  actors: string[];
  confidence: number;
  evidence: string;
}

export interface ConfidenceCombineInput {
  visionConfidence: number;
  catalogConfidence: number;
  hasYearMatch?: boolean;
  hasActorMatch?: boolean;
  hasTmdbMatch?: boolean;
}

/**
 * Conservatively combines Gemini Vision confidence with local catalog/TMDB match confidence.
 *
 * High-confidence auto-add (>= 0.80) is ONLY allowed when BOTH visual extraction AND
 * catalog matching strongly agree, preventing false auto-adds on ambiguous thumbnails.
 */
export function combineResolutionConfidence(input: ConfidenceCombineInput): number {
  const v = Math.max(0, Math.min(1, Number.isFinite(input.visionConfidence) ? input.visionConfidence : 0));
  const c = Math.max(0, Math.min(1, Number.isFinite(input.catalogConfidence) ? input.catalogConfidence : 0));
  if (v <= 0 || c <= 0) return 0;

  // Very weak vision signal stays in pending tier
  if (v < 0.35 || c < 0.35) {
    return Number(Math.min(0.38, v * 0.5 + c * 0.5).toFixed(3));
  }

  let combined = v * 0.52 + c * 0.48;

  // Require BOTH vision and catalog to be strong before permitting auto-add (>= 0.80)
  const bothStrong = v >= 0.72 && c >= 0.75;
  if (!bothStrong) {
    combined = Math.min(combined, 0.76);
  } else {
    if (input.hasYearMatch) combined += 0.04;
    if (input.hasActorMatch) combined += 0.03;
    if (input.hasTmdbMatch) combined += 0.03;
  }

  return Number(Math.max(0, Math.min(0.97, combined)).toFixed(3));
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
 * Matches a structured Gemini Vision extraction against the local catalog and applies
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
  const sourceLabel = options?.sourceLabel || "Image analysis";

  if (!cleanTitle) {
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
}

/**
 * End-to-end social share verification pipeline across all 6 platforms
 * (Instagram, Threads, Facebook, X/Twitter, YouTube, TikTok):
 * 1) Validate HTTPS URL allowlist + extract Android text clues
 * 2) Local deterministic catalog match + non-movie Reel/Short rejection
 * 3) Server resolver (`/api/resolve-shared-link/`) for bare/low-confidence links
 * 4) Gemini Decisions calibration (`/api/share/match/`) for signed-in profiles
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
    noteText ? `${validated.clueText} ${noteText}`.trim() : undefined
  );

  if (localRes.tier === "rejected_non_movie") {
    return {
      ok: false,
      validated,
      resolution: localRes,
      error:
        localRes.rejectionReason ||
        "No movie reference detected in this shared clip. Enter a movie title clue if it references a film.",
    };
  }

  let finalRes: ShareMatchResolution = localRes;
  let serverResolvedReason: string | undefined;
  let serverResolvedMetaNote: string | undefined;
  let serverResolvedTitleCandidate: string | undefined;

  if (
    finalRes.tier !== "auto_add" &&
    ((!validated.clueText && !noteText) || finalRes.tier === "pending" || finalRes.bestConfidence < 0.72)
  ) {
    try {
      const resolveRes = await fetchFn(params.resolveEndpointUrl, {
        method: "POST",
        ...corsInit,
        headers: { "Content-Type": "application/json" },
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
          tmdbSuggestions?: Array<{ title: string; year: string }>;
          reason?: string;
        };

        const primaryTmdb = resolved.tmdbSuggestions?.[0];

        if (resolved.mode === "text_signals" && resolved.extractedText) {
          const combinedText = [resolved.extractedText, noteText].filter(Boolean).join(" ").trim();
          let textRes = matchSharePayloadToCatalog(validated, params.catalog, combinedText);
          if (primaryTmdb?.title && textRes.bestConfidence < 0.8) {
            const tmdbTextRes = matchSharePayloadToCatalog(
              validated,
              params.catalog,
              [primaryTmdb.title, primaryTmdb.year].filter(Boolean).join(" ")
            );
            if (tmdbTextRes.tier !== "rejected_non_movie" && tmdbTextRes.bestConfidence > textRes.bestConfidence) {
              textRes = tmdbTextRes;
            }
          }
          if (textRes.tier === "rejected_non_movie") {
            return {
              ok: false,
              validated,
              resolution: textRes,
              error:
                textRes.rejectionReason ||
                "No movie reference detected in this shared clip. Enter a movie title clue if it references a film.",
            };
          }
          if (textRes.bestConfidence > finalRes.bestConfidence) {
            finalRes = textRes;
          }
          if (!finalRes.extractedQuery && resolved.extractedText) {
            serverResolvedTitleCandidate = primaryTmdb?.title || resolved.extractedText.slice(0, 80);
          }
        } else if (resolved.mode === "vision" && resolved.vision) {
          const visionRes = resolveVisionExtractionToCatalog(
            resolved.vision,
            validated,
            params.catalog,
            {
              sourceLabel: "Thumbnail vision",
              tmdbMatchTitle: primaryTmdb?.title || null,
              tmdbMatchYear: primaryTmdb?.year || null,
            }
          );
          if (visionRes.bestConfidence > finalRes.bestConfidence) {
            finalRes = visionRes;
          }
          if (resolved.vision.movie_title) {
            serverResolvedTitleCandidate = resolved.vision.movie_title;
            serverResolvedMetaNote = `Vision (${Math.round(resolved.vision.confidence * 100)}% · ${resolved.source || "thumbnail"}): ${resolved.vision.movie_title}${resolved.vision.year ? ` (${resolved.vision.year})` : ""}`;
          } else if (resolved.vision.evidence) {
            serverResolvedReason = `No movie confirmed in thumbnail (${resolved.vision.evidence}). Upload a screenshot or type a title.`;
          }
        } else if (resolved.mode === "pending" && resolved.reason) {
          serverResolvedReason = resolved.reason;
          serverResolvedMetaNote = resolved.missingGeminiKey
            ? "Thumbnail vision unavailable (GEMINI_API_KEY not configured on server)."
            : resolved.reason.slice(0, 140);
        }
      }
    } catch {
      // Fall back cleanly to local deterministic match / Pending Share Inbox
    }
  }

  if (
    params.isSignedIn &&
    (validated.clueText || noteText || finalRes.extractedQuery) &&
    finalRes.bestConfidence < 0.95
  ) {
    try {
      const candidatePool =
        finalRes.candidates.length > 0
          ? finalRes.candidates.map((c) => c.movie)
          : params.fallbackCandidates
            ? params.fallbackCandidates(noteText || validated.clueText || finalRes.extractedQuery)
            : [];

      const apiRes = await fetchFn(params.matchEndpointUrl, {
        method: "POST",
        ...corsInit,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: validated.title,
          text: validated.rawText || finalRes.extractedQuery,
          url: validated.url,
          note: noteText,
          candidates: candidatePool.slice(0, 6).map((m) => ({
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
          reason?: string;
        };
        if (serverData.tier === "rejected_non_movie") {
          return {
            ok: false,
            validated,
            resolution: finalRes,
            error:
              serverData.reason ||
              "No movie reference detected in this shared post. Add a movie title clue if it references a film.",
          };
        }
        if (serverData.verifiedMatchId) {
          const hit = params.moviesById.get(serverData.verifiedMatchId);
          if (hit && typeof serverData.confidence === "number") {
            const boostedCandidates: ShareMatchCandidate[] = [
              {
                movie: hit,
                confidence: serverData.confidence,
                reason: "Verified via Gemini Decisions API",
              },
              ...finalRes.candidates.filter((c) => c.movie.id !== hit.id),
            ].slice(0, 5);
            finalRes = {
              ...finalRes,
              tier: serverData.tier || finalRes.tier,
              bestConfidence: serverData.confidence,
              topMatch: boostedCandidates[0],
              candidates: boostedCandidates,
              extractedQuery:
                serverData.extractedTitles?.[0] ||
                serverData.extractedClues ||
                finalRes.extractedQuery,
            };
          }
        } else if (serverData.extractedTitles && serverData.extractedTitles.length > 0) {
          const rematched = matchSharePayloadToCatalog(
            validated,
            params.catalog,
            serverData.extractedTitles[0]
          );
          if (rematched.tier !== "rejected_non_movie" && rematched.bestConfidence > finalRes.bestConfidence) {
            finalRes = rematched;
          }
        }
      }
    } catch {
      // Fall back cleanly to local deterministic match
    }
  }

  return {
    ok: true,
    validated,
    resolution: finalRes,
    serverResolvedReason,
    serverResolvedMetaNote,
    serverResolvedTitleCandidate,
  };
}

