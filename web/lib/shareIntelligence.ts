/**
 * Share-title standardization + hypothesis generation for social links.
 *
 * Social captions and YouTube titles are noisy:
 *   "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman"
 *   "KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand | In cinemas 24.12.26"
 *
 * Naive token matching turns cast/crew names into false movie matches ("Kajal" -> "Kathal",
 * "Siddharth Anand" -> "Anand", "George Krish" -> "Krrish"). This module isolates the
 * title zone (leading headline before cast separators / descriptors) and normalizes
 * titles, sequels, and TMDB suggestions before any catalog matching happens.
 */

import { damerauLevenshtein, phoneticCollapse } from "./smartSearch";

export type ShareTitleSource = "override" | "hint" | "headline" | "caption" | "hashtag" | "user_note";

export interface ShareTitleHypothesis {
  title: string;
  zone: string;
  source: ShareTitleSource;
  cleanTitleOnly: boolean;
  weight: number;
}

export interface TmdbSuggestionLike {
  tmdbId?: number;
  id?: number;
  title: string;
  originalTitle?: string;
  original_title?: string;
  year?: string;
  releaseDate?: string;
  release_date?: string;
  originalLanguage?: string;
  original_language?: string;
  popularity?: number;
  voteCount?: number;
  vote_count?: number;
  voteAverage?: number;
  vote_average?: number;
  matchConfidence?: number;
}

export interface CanonicalTmdbChoice<T extends TmdbSuggestionLike = TmdbSuggestionLike> {
  suggestion: T;
  matchConfidence: number;
}

export const GENERIC_COLLISION_TITLES = new Set([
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
  "colors",
  "color",
  "channel",
  "episode",
  "promo",
  "serial",
  "show",
  "season",
]);

const NOISE_HASHTAGS = new Set([
  "reels",
  "reel",
  "reelsinstagram",
  "instareels",
  "instadaily",
  "fyp",
  "foryou",
  "foryoupage",
  "explore",
  "explorepage",
  "viral",
  "viralvideo",
  "trending",
  "trendingaudio",
  "shorts",
  "ytshorts",
  "youtubeshorts",
  "status",
  "whatsappstatus",
  "edit",
  "edits",
  "cinema",
  "movie",
  "movies",
  "film",
  "films",
  "tollywood",
  "bollywood",
  "kollywood",
  "mollywood",
  "ott",
  "netflix",
  "primevideo",
  "hotstar",
  "jiohotstar",
  "jiohoster",
  "jiocinema",
  "aha",
  "zee5",
  "sonyliv",
  "colors",
  "colorstv",
  "bigboss",
  "biggboss",
  "bigboss18",
  "biggboss18",
  "bigboss19",
  "biggboss19",
  "bigboss20",
  "biggboss20",
  "biggbossjiohoster",
  "bigbossjiohoster",
  "starplus",
  "sonytv",
  "zeetv",
  "sabtv",
  "mtv",
  "episode",
  "promo",
  "serial",
  "tvshow",
  "realityshow",
  "mustwatch",
  "recommendation",
  "movierecommendation",
]);

const BROADCAST_SPAM_HASHTAG_RE =
  /^(?:bigg?boss\d*(?:jio\w*)?|(?:colors|star|sony|zee|sab|jio)(?:tv|plus|cinema|hotstar|hoster)\d*)$/i;

const LEADING_NOISE_RE =
  /^(?:(?:watch|must\s+watch|check\s+out|just\s+watched|watching|movie\s+recommendation|recommendation|recommended|pov|this\s+is|so\s+good|best|new|full|official|hd|4k)\b[\s:,-]*)+/i;

const DESCRIPTOR_TAIL_RE =
  /\b(?:official|new|latest|full|hd|4k|1080p|720p|480p|movie|film|video|song|lyrical|lyrics|trailer|teaser|promo|clip|making|behind\s+the\s+scenes|first\s+look|motion\s+poster|glance|update|announcement|concept|reaction|review|explained|recap|scene|status|shorts?|reels?|glimpse|action|drama|comedy|romance|romantic|horror|thriller|suspense|survival|emotional|climax|blockbuster|masterpiece|in\s+(?:telugu|hindi|tamil|malayalam|kannada|english)|on\s+(?:netflix|prime|hotstar|jiohotstar|aha|zee5|sonyliv|disney|youtube))\b[\s\S]*$/i;

const STANDALONE_LANGUAGE_ONLY_RE =
  /^(?:official|new|latest|full|hd|4k|\s)*(?:telugu|hindi|tamil|malayalam|kannada|english)(?:\s+(?:trailer|teaser|movie|film|video|song|review|full|official|hd|4k))*\s*$/i;

const TRAILING_LANGUAGE_RE = /\s+(?:in\s+)?(?:telugu|hindi|tamil|malayalam|kannada|english)\b[\s\S]*$/i;

const SHOWCASE_SUFFIXES = new Set([
  "thunder",
  "glimpse",
  "glance",
  "vibe",
  "first",
  "look",
  "title",
  "track",
  "theme",
  "bgm",
  "promo",
  "teaser",
  "trailer",
]);

const ROMAN_NUMERALS: Record<string, number> = {
  i: 1,
  ii: 2,
  iii: 3,
  iv: 4,
  v: 5,
  vi: 6,
  vii: 7,
  viii: 8,
  ix: 9,
};

export function normalizeShareTitle(input: string): string {
  return String(input || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeShareTitle(input: string): string[] {
  return normalizeShareTitle(input)
    .split(" ")
    .filter((w) => w.length >= 2 || /\d/.test(w));
}

export function isGenericCollisionTitle(normalizedTitle: string): boolean {
  const tokens = normalizedTitle.split(" ").filter(Boolean);
  return (
    tokens.length === 1 &&
    (GENERIC_COLLISION_TITLES.has(normalizedTitle) || normalizedTitle.length <= 3)
  );
}

/**
 * Extracts a sequel / part number from a title ("Goodachari 2" -> 2, "Salaar: Part 1" -> 1).
 * Four-digit years (e.g. "Kalki 2898 AD") are deliberately ignored.
 */
export function sequelNumber(title: string): number {
  const rawLower = String(title || "").normalize("NFKC").toLowerCase().trim();
  const t = normalizeShareTitle(title);
  if (!t) return 0;

  const written = t.match(/\b(?:part|chapter|vol(?:ume)?|episode)\s*(\d{1,2}|ii|iii|iv|v|vi|vii|viii|ix)\b/);
  if (written) {
    const raw = written[1];
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      return n > 0 && n < 20 ? n : 0;
    }
    return ROMAN_NUMERALS[raw] || 0;
  }

  // Check colon syntax on rawLower BEFORE normalizeShareTitle strips ':' ("Stree 2: Sarkate Ka Aatank" -> 2).
  const beforeColon = rawLower.match(/(?:^|\s)(\d{1,2})\s*[:：]/);
  if (beforeColon) {
    const n = Number(beforeColon[1]);
    if (n > 0 && n < 20) return n;
  }

  const trailingDigits = t.match(/(?:^|\s)(\d{1,2})\s*$/);
  if (trailingDigits) {
    const n = Number(trailingDigits[1]);
    return n > 0 && n < 20 ? n : 0;
  }

  const midTitle = t.match(
    /(?:^|\s)(\d{1,2})\s+(?:the|part|chapter|conclusion|return|rise|begins|reloaded|final|last|first|reborn|reloaded)\b/
  );
  if (midTitle) {
    const n = Number(midTitle[1]);
    return n > 0 && n < 20 ? n : 0;
  }

  const trailingRoman = t.match(/(?:^|\s)(ii|iii|iv|v|vi|vii|viii|ix)\s*$/);
  if (trailingRoman) {
    return ROMAN_NUMERALS[trailingRoman[1]] || 0;
  }

  return 0;
}

export function extractYearFromText(text: string): string | null {
  const matches = String(text || "").match(/\b(19[5-9]\d|20[0-3]\d)\b/g);
  if (!matches || matches.length === 0) return null;
  // Prefer the last year if multiple (titles often repeat year once).
  const last = matches[matches.length - 1];
  return last;
}

function stripUrlsAndHandles(text: string): string {
  return String(text || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[a-z0-9_.-]+/gi, " ")
    .replace(/#([\p{L}\p{N}_]+)/gu, " $1 ")
    .replace(/[^\p{L}\p{N}\s:'&|.\-–—•·]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripParentheticals(text: string): string {
  return text
    .replace(/[\(\[][^)\]]*[\)\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanHeadlineSegment(segment: string): string {
  let s = String(segment || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[a-z0-9_.-]+/gi, " ")
    .replace(/#([\p{L}\p{N}_]+)/gu, " $1 ")
    .replace(/[|•·]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^\p{L}\p{N}\s:'&.\-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!s) return "";

  const original = s;
  s = s.replace(/^[\s\-–—:]+|[\s\-–—:]+$/g, "");
  s = stripParentheticals(s);
  s = s.replace(LEADING_NOISE_RE, "").trim();

  // Trailing year e.g. "Dada 2026" -> "Dada"; preserve year-titles ("1917", "Class of 1999").
  const withoutTrailingYear = s.replace(/\s+\b(?:19[5-9]\d|20[0-3]\d)\s*$/, "").trim();
  if (
    withoutTrailingYear &&
    !/\b(?:of|in|the|to|from|at|on|for|and|&)$/i.test(withoutTrailingYear)
  ) {
    s = withoutTrailingYear;
  }

  if (STANDALONE_LANGUAGE_ONLY_RE.test(s)) {
    return "";
  }

  // Cut from the first descriptor/genre/platform phrase to the end.
  const cut = s.replace(DESCRIPTOR_TAIL_RE, "").trim();
  if (cut) s = cut;
  else if (DESCRIPTOR_TAIL_RE.test(original)) {
    // The segment was *only* descriptors (e.g. "Official Telugu Trailer").
    return "";
  }

  // "Manjummel Boys in Telugu" -> "Manjummel Boys"; keep leading-language titles ("Hindi Medium", "English Vinglish").
  const strippedTrailingLang = s.replace(TRAILING_LANGUAGE_RE, "").trim();
  if (
    strippedTrailingLang &&
    strippedTrailingLang.length >= 2 &&
    /\bin\s+(?:telugu|hindi|tamil|malayalam|kannada|english)\b/i.test(s)
  ) {
    s = strippedTrailingLang;
  }

  s = s.replace(/^[\s\-–—:|]+|[\s\-–—:|]+$/g, "").replace(/\s+/g, " ").trim();
  return s;
}

export function splitShareSegments(text: string): string[] {
  const normalized = String(text || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\r/g, "\n");
  return normalized
    .split(/\s*[|•·\n]\s*|\s+[-–—]\s+/)
    .map((seg) => seg.trim())
    .filter(Boolean);
}

function buildTitleAliases(title: string): string[] {
  const out: string[] = [];
  const trimmed = title.trim();
  if (!trimmed) return out;

  // Split trailing digits glued to letters: "Goodachari2" -> "Goodachari 2"
  if (/[a-z]\d{1,2}$/i.test(trimmed)) {
    out.push(trimmed.replace(/([a-z])(\d{1,2})$/i, "$1 $2"));
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const last = normalizeShareTitle(tokens[tokens.length - 1]);
    if (SHOWCASE_SUFFIXES.has(last)) {
      const prefix = tokens.slice(0, -1).join(" ").trim();
      if (prefix && normalizeShareTitle(prefix).length >= 2) out.push(prefix);
    }
  }

  // Drop a leading article for a matching variant: "The King" -> "King"
  if (/^the\s+/i.test(trimmed)) {
    out.push(trimmed.replace(/^the\s+/i, "").trim());
  }

  return out.filter((a) => a && normalizeShareTitle(a) !== normalizeShareTitle(trimmed));
}

function pushHypothesis(
  list: ShareTitleHypothesis[],
  seen: Set<string>,
  rawTitle: string,
  rawZone: string,
  source: ShareTitleSource,
  cleanTitleOnly: boolean,
  weight: number
) {
  const title = rawTitle.replace(/\s+/g, " ").trim();
  const zone = rawZone.replace(/\s+/g, " ").trim();
  if (normalizeShareTitle(title).length < 2 || !zone) return;
  const key = `${source}|${normalizeShareTitle(title)}|${normalizeShareTitle(zone).slice(0, 80)}`;
  if (seen.has(key)) return;
  seen.add(key);
  list.push({ title, zone, source, cleanTitleOnly, weight });

  for (const alias of buildTitleAliases(title)) {
    const aliasKey = `${source}|${normalizeShareTitle(alias)}|${normalizeShareTitle(alias)}`;
    if (seen.has(aliasKey)) continue;
    seen.add(aliasKey);
    list.push({
      title: alias,
      zone: alias,
      source,
      cleanTitleOnly: true,
      weight: Math.max(0.85, weight - 0.02),
    });
  }
}

function pickTitleFromHint(hint: string): string {
  for (const seg of splitShareSegments(hint)) {
    const cleaned = cleanHeadlineSegment(seg);
    if (cleaned) return cleaned;
  }
  return cleanHeadlineSegment(hint) || hint;
}

/**
 * Produces ordered title hypotheses from explicit user/LLM hints and raw social text.
 * Headline hypotheses are restricted to the leading segment before `|` / `-` separators
 * so cast/crew names after separators never become title candidates.
 */
export function extractShareTitleHypotheses(
  clueText: string,
  overrideQuery?: string,
  extraHints?: string[],
  userNote?: string
): ShareTitleHypothesis[] {
  const out: ShareTitleHypothesis[] = [];
  const seen = new Set<string>();

  const override = String(overrideQuery || "").trim();
  if (override) {
    const cleaned = pickTitleFromHint(override);
    pushHypothesis(out, seen, cleaned, cleaned, "override", true, 1);
    // If the override contains a caption-like sentence, also test the first zone as caption.
    if (normalizeShareTitle(override) !== normalizeShareTitle(cleaned)) {
      const firstZone = override.includes("|") ? override.split("|")[0].trim() : override;
      pushHypothesis(out, seen, cleaned, firstZone, "caption", false, 0.95);
    }
  }

  for (const hint of extraHints || []) {
    const h = String(hint || "").trim();
    if (!h) continue;
    const cleaned = pickTitleFromHint(h);
    if (!cleaned) continue;
    pushHypothesis(out, seen, cleaned, cleaned, "hint", true, 1);
    if (normalizeShareTitle(h) !== normalizeShareTitle(cleaned)) {
      const firstZone = h.includes("|") ? h.split("|")[0].trim() : h;
      pushHypothesis(out, seen, cleaned, firstZone, "caption", false, 0.92);
    }
  }

  const clue = String(clueText || "").trim();
  if (clue) {
    const segments = splitShareSegments(clue);
    let sawNonEmptyHeadline = false;
    for (let i = 0; i < segments.length && i < 4; i += 1) {
      const seg = segments[i];
      const cleaned = cleanHeadlineSegment(seg);
      if (!cleaned) {
        // Descriptor-only leading segment: keep scanning so "Official Trailer | Dada | ..." works.
        continue;
      }
      if (i === 0 || !sawNonEmptyHeadline) {
        const isLeading = i === 0;
        pushHypothesis(
          out,
          seen,
          cleaned,
          cleaned,
          "headline",
          true,
          isLeading ? 0.99 : 0.94
        );
        sawNonEmptyHeadline = true;
      } else {
        break;
      }
      if (normalizeShareTitle(cleaned).length >= 4) break;
    }

    // User note: ranked AFTER the link's own headline so a wrong clue can never lead
    // TMDB resolution or outrank link-content evidence. Down-weighted (0.8).
    const note = String(userNote || "").trim();
    if (note) {
      const noteTitle = pickTitleFromHint(note);
      if (noteTitle) {
        pushHypothesis(out, seen, noteTitle, noteTitle, "user_note", true, 0.8);
      }
    }

    // When `|` separators exist, the text after the first pipe is cast/crew/platform noise.
    const captionZone = clue.includes("|") ? clue.split("|")[0].trim() : clue;
    const captionTitle = cleanHeadlineSegment(captionZone) || captionZone.slice(0, 140);
    pushHypothesis(out, seen, captionTitle, captionZone, "caption", false, 0.94);

    // Quoted title candidates: "Manjummel Boys"
    const quoteRe = /["“'‘]([^"”'’]{2,60})["”'’]/g;
    let qm: RegExpExecArray | null;
    while ((qm = quoteRe.exec(clue)) !== null) {
      const quoted = cleanHeadlineSegment(qm[1]);
      if (quoted && tokenizeShareTitle(quoted).length >= 1) {
        pushHypothesis(out, seen, quoted, quoted, "headline", true, 0.96);
      }
    }

    // Hashtag candidates: #Goodachari2 -> Goodachari 2, #DadaTrailer -> Dada
    const hashRe = /#([\p{L}\p{N}_]+)/gu;
    let hm: RegExpExecArray | null;
    while ((hm = hashRe.exec(clue)) !== null) {
      const rawTag = hm[1];
      const normalizedTag = normalizeShareTitle(rawTag);
      if (
        !normalizedTag ||
        NOISE_HASHTAGS.has(normalizedTag) ||
        BROADCAST_SPAM_HASHTAG_RE.test(rawTag)
      ) {
        continue;
      }
      // Split camel-case / glued words where possible: DadaTrailer -> Dada Trailer
      const spaced = rawTag
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/([a-zA-Z])(\d)/g, "$1 $2")
        .replace(/_/g, " ");
      const cleaned = cleanHeadlineSegment(spaced);
      if (
        cleaned &&
        !NOISE_HASHTAGS.has(normalizeShareTitle(cleaned)) &&
        !BROADCAST_SPAM_HASHTAG_RE.test(cleaned.replace(/\s+/g, ""))
      ) {
        pushHypothesis(out, seen, cleaned, cleaned, "hashtag", true, 0.88);
      }
    }
  }

  // Bare link + user note: the note is the only content — still user_note source (low weight),
  // so matching works but stays conservative.
  if (!clue) {
    const note = String(userNote || "").trim();
    if (note) {
      const noteTitle = pickTitleFromHint(note);
      if (noteTitle) {
        pushHypothesis(out, seen, noteTitle, noteTitle, "user_note", true, 0.8);
      }
    }
  }

  return out;
}

export function extractPrimaryTitleHeuristically(text: string): string {
  const hyps = extractShareTitleHypotheses(text);
  const headline = hyps.find((h) => h.source === "headline");
  if (headline) return headline.title;
  const caption = hyps.find((h) => h.source === "caption");
  if (caption) return caption.title;
  return String(text || "").trim().slice(0, 80);
}

function titleSimilarityForTmdb(queryTitle: string, queryYear: string | null, suggestion: TmdbSuggestionLike): number {
  const q = normalizeShareTitle(queryTitle);
  const candidates = [
    normalizeShareTitle(suggestion.title || ""),
    normalizeShareTitle(suggestion.originalTitle || suggestion.original_title || ""),
  ].filter(Boolean);
  if (!q || candidates.length === 0) return 0;

  let best = 0;
  for (const c of candidates) {
    if (q === c) {
      best = Math.max(best, 0.96);
    } else if (q.length >= 4 && (c.includes(q) || q.includes(c))) {
      // Prefix/substring containment with a reasonable length ratio.
      const ratio = Math.min(q.length, c.length) / Math.max(q.length, c.length);
      best = Math.max(best, ratio >= 0.6 ? 0.78 + ratio * 0.12 : 0.58);
    } else if (phoneticCollapse(q) === phoneticCollapse(c)) {
      best = Math.max(best, 0.86);
    } else {
      const qTokens = tokenizeShareTitle(q);
      const cTokens = tokenizeShareTitle(c);
      if (qTokens.length >= 2 && cTokens.length >= 2) {
        const matched = cTokens.filter((t) => qTokens.some((qt) => qt === t || (t.length >= 4 && tokensPhoneticallyClose(qt, t)))).length;
        const recall = matched / cTokens.length;
        const precision = matched / qTokens.length;
        if (recall >= 0.75 && precision >= 0.5) {
          best = Math.max(best, 0.62 + recall * 0.14 + precision * 0.08);
        }
      }
    }
  }

  if (best <= 0) return 0;

  // Sequel mismatch: "Goodachari 2" query should never select "Goodachari" (and vice versa).
  const qSeq = sequelNumber(queryTitle);
  const cSeq = Math.max(sequelNumber(suggestion.title || ""), sequelNumber(suggestion.originalTitle || suggestion.original_title || ""));
  if ((qSeq > 0 || cSeq > 0) && qSeq !== cSeq) {
    best *= 0.5;
  }

  const rel = suggestion.releaseDate || suggestion.release_date || "";
  const sYear = suggestion.year || (rel ? rel.slice(0, 4) : "");
  if (queryYear && sYear) {
    if (queryYear === sYear) best += 0.08;
    else best -= 0.12;
  }

  // Tiny popularity tie-breaker (does not let popularity override title semantics).
  const pop = Number(suggestion.popularity || 0);
  if (Number.isFinite(pop) && pop > 0) {
    best += Math.min(0.02, Math.log10(pop + 1) * 0.005);
  }

  return Math.max(0, Math.min(0.99, best));
}

/**
 * Selects the canonical TMDB suggestion for a cleaned title + optional year.
 * Uses the same sequel guard and year disambiguation as catalog matching.
 */
export function selectBestTmdbSuggestion<T extends TmdbSuggestionLike>(
  suggestions: T[],
  title: string,
  year?: string | null
): CanonicalTmdbChoice<T> | null {
  if (!Array.isArray(suggestions) || suggestions.length === 0 || !title.trim()) return null;
  const cleanYear = year && /^\d{4}$/.test(String(year).trim()) ? String(year).trim() : null;
  let best: CanonicalTmdbChoice<T> | null = null;
  for (const suggestion of suggestions) {
    if (!suggestion || typeof suggestion.title !== "string") continue;
    const score = titleSimilarityForTmdb(title, cleanYear, suggestion);
    if (!best || score > best.matchConfidence) {
      best = { suggestion, matchConfidence: Number(score.toFixed(3)) };
    }
  }
  if (!best || best.matchConfidence < 0.5) return null;
  return best;
}

export function tokensPhoneticallyClose(a: string, b: string): boolean {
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
