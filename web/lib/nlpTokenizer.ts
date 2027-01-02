/**
 * Shared Typo- & Word-Order-Invariant NLP Tokenizer and Conditional `year >= 2000` Gate.
 *
 * Solves short-word transposition typos ("gril next dor" -> "The Girl Next Door",
 * "sundarniki ante" -> "Ante Sundaraniki", "bahuabli" -> "Baahubali") where 3-char trigrams
 * share 0 overlap, by combining:
 * - Character bigrams (2-grams)
 * - Consonant skeletons (vowel-stripped stems like "grl", "nxt", "dr", "sndrnk")
 * - Order-invariant bipartite Damerau-Levenshtein matching (handles adjacent transpositions at cost 1)
 *
 * Conditional Year Gate:
 * - Enforces `minYear = 2000` by default across Home, Search, Similar, and Actor Filmography.
 * - Unlocks `< 2000` ONLY when the user explicitly asks for a pre-2000 year/decade/phrase
 *   ("90s", "1994", "before 2000", "80s action", "classic 1970s") or explicitly sets `allowPre2000Override`.
 */

import { RECSYS_CONTRACT } from "./recsysContract";

const STOP_WORDS = new Set(["the", "a", "an", "of", "in", "on", "to", "for", "and", "or"]);

export function normalizeNlpText(raw: string): string {
  return (raw || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeNormalized(raw: string, opts?: { stripStopWords?: boolean }): string[] {
  const norm = normalizeNlpText(raw);
  if (!norm) return [];
  const rawTokens = norm.split(" ").filter(Boolean);
  if (!opts?.stripStopWords) return rawTokens;
  const filtered = rawTokens.filter((t) => !STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : rawTokens;
}

export function consonantSkeleton(token: string): string {
  const t = token.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (t.length <= 2) return t;
  const collapsed = t.replace(/(.)\1+/g, "$1");
  const stripped = collapsed[0] + collapsed.slice(1).replace(/[aeiouy]/g, "");
  return stripped.length >= 2 ? stripped : collapsed;
}

export function extractBigrams(text: string): string[] {
  const compact = normalizeNlpText(text).replace(/\s+/g, "");
  if (compact.length < 2) return compact ? [compact] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < compact.length - 1; i++) {
    const bg = compact.slice(i, i + 2);
    if (!seen.has(bg)) {
      seen.add(bg);
      out.push(bg);
    }
  }
  return out;
}

/**
 * Optimal String Alignment / Damerau-Levenshtein distance with adjacent transposition cost = 1.
 * Fast bounded exit when distance exceeds `maxDist`.
 */
export function damerauLevenshtein(a: string, b: string, maxDist = 3): number {
  const la = a.length;
  const lb = b.length;
  if (a === b) return 0;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (la === 0) return lb;
  if (lb === 0) return la;

  const d: number[][] = Array.from({ length: la + 1 }, () => new Array<number>(lb + 1).fill(0));
  for (let i = 0; i <= la; i++) d[i][0] = i;
  for (let j = 0; j <= lb; j++) d[0][j] = j;

  for (let i = 1; i <= la; i++) {
    let rowMin = maxDist + 1;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + 1);
      }
      d[i][j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
  }
  return d[la][lb];
}

function tokenSimilarity(qTok: string, tTok: string): number {
  if (!qTok || !tTok) return 0;
  if (qTok === tTok) return 1.0;
  if (tTok.startsWith(qTok) && qTok.length >= 2) return 0.92;
  if (qTok.startsWith(tTok) && tTok.length >= 3) return 0.86;

  const maxLen = Math.max(qTok.length, tTok.length);
  const allowedDist = maxLen <= 4 ? 1 : maxLen <= 7 ? 2 : 3;
  const dl = damerauLevenshtein(qTok, tTok, allowedDist);
  if (dl <= allowedDist) {
    return Math.max(0.58, 1 - dl / (maxLen + 0.5));
  }

  // Consonant skeleton match ("gril" -> "grl" === "girl" -> "grl", "nxt" === "next", "dor" === "door")
  const qSkel = consonantSkeleton(qTok);
  const tSkel = consonantSkeleton(tTok);
  if (qSkel.length >= 2 && qSkel === tSkel) return 0.88;
  if (qSkel.length >= 3 && tSkel.length >= 3 && damerauLevenshtein(qSkel, tSkel, 1) <= 1) {
    return 0.78;
  }

  // Bigram Dice coefficient fallback
  if (qTok.length >= 3 && tTok.length >= 3) {
    const qb = extractBigrams(qTok);
    const tb = new Set(extractBigrams(tTok));
    let inter = 0;
    for (const g of qb) if (tb.has(g)) inter += 1;
    const dice = (2 * inter) / (qb.length + tb.size);
    if (dice >= 0.55) return dice * 0.82;
  }
  return 0;
}

/**
 * Word-order-invariant bipartite fuzzy score in [0, 1] between query tokens and target tokens.
 * Handles transpositions, vowel drops, and shuffled words ("DOOR NEXT GIRL" -> "The Girl Next Door").
 */
export function orderInvariantFuzzyScore(
  queryTokens: string | string[],
  targetTokens: string | string[]
): number {
  const rawQ = typeof queryTokens === "string" ? tokenizeNormalized(queryTokens) : queryTokens;
  const rawT = typeof targetTokens === "string" ? tokenizeNormalized(targetTokens) : targetTokens;
  const qToks = rawQ.filter((t) => t.length > 0);
  const tToks = rawT.filter((t) => t.length > 0);
  if (qToks.length === 0 || tToks.length === 0) return 0;

  // Strip stop words if content tokens remain
  const qContent = qToks.filter((t) => !STOP_WORDS.has(t));
  const tContent = tToks.filter((t) => !STOP_WORDS.has(t));
  const effQ = qContent.length > 0 ? qContent : qToks;
  const effT = tContent.length > 0 ? tContent : tToks;

  // Greedy bipartite assignment (fast & exact for movie title lengths <= 10 tokens)
  const pairs: Array<{ qi: number; ti: number; sim: number }> = [];
  for (let qi = 0; qi < effQ.length; qi++) {
    for (let ti = 0; ti < effT.length; ti++) {
      const sim = tokenSimilarity(effQ[qi], effT[ti]);
      if (sim > 0) pairs.push({ qi, ti, sim });
    }
  }
  pairs.sort((a, b) => b.sim - a.sim);

  const usedQ = new Set<number>();
  const usedT = new Set<number>();
  let matchedSum = 0;
  let matchedCount = 0;
  for (const p of pairs) {
    if (usedQ.has(p.qi) || usedT.has(p.ti)) continue;
    usedQ.add(p.qi);
    usedT.add(p.ti);
    matchedSum += p.sim;
    matchedCount += 1;
  }

  if (matchedCount === 0) return 0;
  const queryCoverage = matchedSum / effQ.length;
  const targetCoverage = matchedSum / Math.max(effQ.length, effT.length);
  // Weighted F-score favoring full query coverage while rewarding tight title precision
  const score = queryCoverage * 0.78 + targetCoverage * 0.22;
  return Number(Math.max(0, Math.min(1, score)).toFixed(4));
}

export interface EffectiveMinYearResult {
  minYear: number;
  maxYear: number | null;
  explicitPre2000: boolean;
}

/**
 * Resolves the effective minimum release year for Search, Similar, and Actor Filmography.
 * Default is strictly `RECSYS_CONTRACT.min_release_year` (2000).
 * Pre-2000 films are unlocked ONLY when explicitly requested in query/NLU or via explicit override chip.
 */
export function resolveEffectiveMinYear(opts: {
  query?: string;
  nlu?: { year_min?: number | null; year_max?: number | null } | null;
  allowPre2000Override?: boolean;
}): EffectiveMinYearResult {
  const defaultMin = RECSYS_CONTRACT.min_release_year;
  const q = (opts.query || "").trim().toLowerCase();

  // 1. Explicit decade mentions before 2000: "90s", "1990s", "80s", "1980s", "70s", "1970s", "60s"
  const decadeMatch = q.match(/\b(?:19)?([5-9]0)s\b/);
  if (decadeMatch) {
    const decadeStart = 1900 + Number(decadeMatch[1]);
    return {
      minYear: decadeStart,
      maxYear: decadeStart + 9,
      explicitPre2000: true,
    };
  }

  // 2. Explicit 4-digit pre-2000 year (1920..1999)
  const yearRangeMatch = q.match(/\b(19[2-9]\d)\s*(?:-|to|–)\s*(19[2-9]\d|20\d\d)\b/);
  if (yearRangeMatch) {
    const y1 = Number(yearRangeMatch[1]);
    const y2 = Number(yearRangeMatch[2]);
    return {
      minYear: Math.min(y1, y2),
      maxYear: Math.max(y1, y2),
      explicitPre2000: true,
    };
  }

  const singlePre2000Match = q.match(/\b(19[2-9]\d)\b/);
  if (singlePre2000Match) {
    const y = Number(singlePre2000Match[1]);
    return {
      minYear: y,
      maxYear: y,
      explicitPre2000: true,
    };
  }

  // 3. Explicit pre-2000 natural language phrases
  if (/\b(before\s+2000|pre[\s-]*2000|old\s+classic|vintage|retro\s+90s|classic\s+era)\b/i.test(q)) {
    return {
      minYear: 1950,
      maxYear: 1999,
      explicitPre2000: true,
    };
  }

  // 4. Structured NLU constraint requesting < 2000
  if (
    opts.nlu &&
    typeof opts.nlu.year_min === "number" &&
    Number.isFinite(opts.nlu.year_min) &&
    opts.nlu.year_min >= 1900 &&
    opts.nlu.year_min < defaultMin
  ) {
    return {
      minYear: Math.round(opts.nlu.year_min),
      maxYear:
        typeof opts.nlu.year_max === "number" && Number.isFinite(opts.nlu.year_max)
          ? Math.round(opts.nlu.year_max)
          : null,
      explicitPre2000: true,
    };
  }

  // 5. Explicit UI toggle chip ("Include Pre-2000")
  if (opts.allowPre2000Override) {
    return {
      minYear: 1950,
      maxYear: null,
      explicitPre2000: true,
    };
  }

  return {
    minYear: defaultMin,
    maxYear: null,
    explicitPre2000: false,
  };
}
