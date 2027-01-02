import { INDIAN_OTT_UNAVAILABLE_MSG } from "./outlierDetector";
import { normalizeNlpText, orderInvariantFuzzyScore } from "./nlpTokenizer";
import type { NlgMovieContext, NlgUserSignals, NluConstraints } from "./nlpTypes";

export interface HumanSearchReplyInput {
  query: string;
  nlu?: NluConstraints | null;
  matches: NlgMovieContext[];
  nearbyMatches?: NlgMovieContext[];
  userSignals?: NlgUserSignals | null;
  turnCount?: number;
}

export interface RailEditorialCopyInput {
  kind: "festival" | "comeback" | "taste" | "search";
  title?: string;
  festivalName?: string;
  languages?: string[];
  anchorTitles?: string[];
  userSignals?: NlgUserSignals | null;
  movieCount?: number;
}

export interface RailEditorialCopy {
  title: string;
  subtitle: string;
}

const LANGUAGE_DISPLAY: Record<string, string> = {
  te: "Telugu",
  hi: "Hindi",
  ta: "Tamil",
  ml: "Malayalam",
  kn: "Kannada",
  en: "English",
  bn: "Bengali",
  mr: "Marathi",
  pa: "Punjabi",
  gu: "Gujarati",
};

// Word-boundary regexes for short language tokens and full language names.
const LANGUAGE_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ["te", /(?<!\w)(?:te|tel|telugu|tollywood)(?!\w)/i],
  ["hi", /(?<!\w)(?:hi|hin|hindi|bollywood)(?!\w)/i],
  ["ta", /(?<!\w)(?:ta|tam|tamil|kollywood)(?!\w)/i],
  ["ml", /(?<!\w)(?:ml|mal|malayalam|mollywood)(?!\w)/i],
  ["kn", /(?<!\w)(?:kn|kan|kannada|sandalwood)(?!\w)/i],
  ["en", /(?<!\w)(?:en|eng|english|hollywood)(?!\w)/i],
  ["bn", /(?<!\w)(?:bn|ben|bengali)(?!\w)/i],
  ["mr", /(?<!\w)(?:mr|mar|marathi)(?!\w)/i],
  ["pa", /(?<!\w)(?:pa|pan|punjabi)(?!\w)/i],
  ["gu", /(?<!\w)(?:gu|guj|gujarati)(?!\w)/i],
];

const ROBOTIC_PREFIXES: RegExp[] = [
  /^(?:sure[!,.]?\s*)?(?:based on your (?:query|search|request|preferences)[,:]?\s*)/i,
  /^(?:here (?:are|is) (?:a few|some|the)?\s*(?:great |top |matching )?(?:recommendations?|results?|movies?|picks?)(?: for you)?[:,-]?\s*)/i,
  /^(?:as an ai(?: language model)?[,:]?\s*)/i,
  /^(?:i found \d+ (?:matching )?(?:movies?|titles?|results?)(?: in (?:the|our) catalog)?[:.,]?\s*)/i,
  /^(?:according to (?:the|our) (?:catalog|database)[,:]?\s*)/i,
];

const OCCASION_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ["bedtime", /(?<!\w)(?:bedtime|sleepy|wind[\s-]?down|before bed|calm)(?!\w)/i],
  ["late-night", /(?<!\w)(?:late[\s-]?night|midnight|tonight)(?!\w)/i],
  ["family night", /(?<!\w)(?:family|parents|kids|living[\s-]?room)(?!\w)/i],
  ["girls' night", /(?<!\w)(?:girls['’]?\s*night|besties)(?!\w)/i],
  ["date night", /(?<!\w)(?:date[\s-]?night|romantic|partner)(?!\w)/i],
  ["friends hangout", /(?<!\w)(?:friends|group|gang|party|weekend)(?!\w)/i],
  ["rainy day", /(?<!\w)(?:rainy|monsoon|cozy)(?!\w)/i],
  ["comeback", /(?<!\w)(?:comeback|second chance|inspiring|motivation|motivational|underdog)(?!\w)/i],
  ["festive", /(?<!\w)(?:festival|festive|sankranti|pongal|diwali|dussehra|ugadi|onam|holi|eid|christmas)(?!\w)/i],
];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildTitleBoundaryRegex(title: string): RegExp {
  return new RegExp(`(?<!\\w)${escapeRegex(title.trim())}(?!\\w)`, "i");
}

function cleanPlainText(raw: string): string {
  return raw
    .replace(/\*\*/g, "")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#+\s+/gm, "")
    .replace(/^[-*]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeLanguageCode(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  for (const [code, pattern] of LANGUAGE_PATTERNS) {
    if (pattern.test(trimmed)) return code;
  }
  return null;
}

export function getLanguageDisplayName(codeOrName: string): string {
  const code = normalizeLanguageCode(codeOrName);
  if (code && LANGUAGE_DISPLAY[code]) return LANGUAGE_DISPLAY[code];
  const clean = codeOrName.trim();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : "Cinema";
}

export function formatNaturalList(items: string[], maxItems = 3): string {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of items) {
    const t = item.trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    clean.push(t);
    if (clean.length >= maxItems) break;
  }
  if (clean.length === 0) return "";
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(", ")}, and ${clean[clean.length - 1]}`;
}

export function detectMoodOrOccasion(query: string, explicit?: string | null): string | null {
  if (explicit && explicit.trim()) return explicit.trim().toLowerCase();
  const q = query.trim();
  if (!q) return null;
  for (const [label, pattern] of OCCASION_PATTERNS) {
    if (pattern.test(q)) return label;
  }
  return null;
}

function getDislikedTitleRegexes(signals?: NlgUserSignals | null): RegExp[] {
  if (!signals?.dislikedTitles?.length) return [];
  return signals.dislikedTitles
    .map((t) => t.trim())
    .filter((t) => t.length >= 2)
    .map(buildTitleBoundaryRegex);
}

function isDislikedEntry(
  item: { id?: number; title?: string },
  dislikedIdSet: Set<number>,
  dislikedTitleRegexes: RegExp[]
): boolean {
  if (typeof item.id === "number" && item.id > 0 && dislikedIdSet.has(item.id)) {
    return true;
  }
  const title = item.title?.trim();
  if (!title) return false;
  return dislikedTitleRegexes.some((re) => re.test(title));
}

/**
 * Removes any movie matching the user's disliked IDs or titles (word-boundary safe).
 */
export function filterOutDislikedMovies<T extends { id?: number; title?: string }>(
  items: T[],
  signals?: NlgUserSignals | null
): T[] {
  if (!items.length || !signals) return items;
  const dislikedIdSet = new Set(signals.dislikedIds ?? []);
  const dislikedTitleRegexes = getDislikedTitleRegexes(signals);
  if (dislikedIdSet.size === 0 && dislikedTitleRegexes.length === 0) return items;
  return items.filter((item) => !isDislikedEntry(item, dislikedIdSet, dislikedTitleRegexes));
}

/**
 * Extracts a safe positive anchor title (high-rated, liked, or watched) that is not disliked.
 */
export function extractUserTasteAnchor(signals?: NlgUserSignals | null): string | null {
  if (!signals) return null;
  const dislikedTitleRegexes = getDislikedTitleRegexes(signals);
  const candidates = [
    ...(signals.ratedHighTitles ?? []),
    ...(signals.likedTitles ?? []),
    ...(signals.watchedTitles ?? []),
  ];
  for (const raw of candidates) {
    const clean = raw.trim();
    if (!clean) continue;
    if (dislikedTitleRegexes.some((re) => re.test(clean))) continue;
    return clean;
  }
  return null;
}

function resolvePreferredLanguages(
  nlu?: NluConstraints | null,
  signals?: NlgUserSignals | null
): string[] {
  const fromNlu = (nlu?.languages ?? []).map(getLanguageDisplayName);
  const fromSignals = (signals?.preferredLanguages ?? []).map(getLanguageDisplayName);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const lang of [...fromNlu, ...fromSignals]) {
    const key = lang.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(lang);
  }
  return out.slice(0, 3);
}

function describeRecentSearchContext(
  currentQuery: string,
  signals?: NlgUserSignals | null
): string | null {
  const recents = signals?.recentSearches ?? [];
  const normCurrent = currentQuery.trim().toLowerCase();
  for (const prev of recents) {
    const clean = prev.trim();
    if (clean.length < 3) continue;
    if (clean.toLowerCase() === normCurrent) continue;
    if (normCurrent.includes(clean.toLowerCase())) continue;
    return clean;
  }
  return null;
}

function formatOttMention(movie: NlgMovieContext): string {
  if (movie.availableInIndia && movie.primaryOtt) {
    return `streaming on ${movie.primaryOtt}`;
  }
  if (!movie.availableInIndia) {
    return INDIAN_OTT_UNAVAILABLE_MSG;
  }
  return "ready to explore";
}

function formatMovieHighlight(movie: NlgMovieContext): string {
  const parts: string[] = [];
  const langLabel = movie.lang ? getLanguageDisplayName(movie.lang) : "";
  if (movie.year && Number(movie.year) >= 1950) {
    parts.push(`${movie.year}`);
  }
  if (langLabel && langLabel !== "Cinema") {
    parts.push(langLabel);
  }
  if (typeof movie.runtime === "number" && movie.runtime >= 30) {
    parts.push(`${movie.runtime} min`);
  }
  const meta = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  return `${movie.title}${meta}`;
}

function describePlotConstraint(nlu?: NluConstraints | null): string | null {
  if (!nlu) return null;
  if (nlu.plotExceptions?.includes("no_dark_trauma")) {
    return "keeping things light without heavy trauma";
  }
  if (nlu.plotExceptions?.includes("no_sad_ending")) {
    return "skipping heavy tragedy";
  }
  if (nlu.plotExceptions?.includes("no_horror")) {
    return "leaving horror out";
  }
  if (nlu.plotExceptions?.includes("no_gore")) {
    return "keeping it free of heavy gore";
  }
  if (nlu.plotTropes?.includes("twist")) {
    return "with a satisfying twist";
  }
  if (nlu.maxRuntimeMin && nlu.maxRuntimeMin <= 125) {
    return `trimmed under ${nlu.maxRuntimeMin} minutes`;
  }
  return null;
}

export function suggestCorrectedQueryFromTitles(
  query: string,
  candidateTitles: string[]
): string | null {
  const qNorm = normalizeNlpText(query);
  if (qNorm.length < 3) return null;
  let bestTitle: string | null = null;
  let bestScore = 0;
  for (const title of candidateTitles) {
    const tNorm = normalizeNlpText(title);
    if (!tNorm || tNorm === qNorm) continue;
    const score = orderInvariantFuzzyScore(qNorm, tNorm);
    if (score >= 0.72 && score > bestScore) {
      bestScore = score;
      bestTitle = title;
    }
  }
  return bestTitle;
}

/**
 * Generates a warm, observant, human-movie-friend search reply strictly grounded
 * in the provided catalog matches and learned user signals. Never leaks disliked titles.
 */
export function buildHumanSearchReply(input: HumanSearchReplyInput): string {
  const query = input.query.trim();
  const safeDirect = filterOutDislikedMovies(input.matches, input.userSignals);
  const safeNearby = filterOutDislikedMovies(input.nearbyMatches ?? [], input.userSignals);
  const allSafe = [...safeDirect, ...safeNearby];

  const preferredLangs = resolvePreferredLanguages(input.nlu, input.userSignals);
  const anchorTitle = extractUserTasteAnchor(input.userSignals);
  const occasion = detectMoodOrOccasion(query, input.userSignals?.moodOrOccasion);
  const prevSearch = describeRecentSearchContext(query, input.userSignals);
  const plotNote = describePlotConstraint(input.nlu);

  if (allSafe.length === 0) {
    const langHint = preferredLangs.length > 0 ? ` in ${formatNaturalList(preferredLangs, 2)}` : "";
    const relaxedHint = input.nlu?.ottPlatforms?.length
      ? "loosening the streaming app filter"
      : input.nlu?.maxRuntimeMin
        ? "widening the runtime limit"
        : "trying a broader mood or title";
    const personalNote = anchorTitle
      ? ` Since you liked ${anchorTitle}, I can also pivot to something with a similar vibe.`
      : "";
    return `I looked closely${langHint} for "${query}" and nothing fits cleanly right now. Try ${relaxedHint} and I will pull up a sharper shortlist.${personalNote}`;
  }

  const top = allSafe[0];
  const second = allSafe[1] ?? null;

  const openerBits: string[] = [];
  if (input.turnCount && input.turnCount > 1) {
    openerBits.push("Got it, tightening the list");
  } else if (prevSearch && occasion) {
    openerBits.push(`Shifting from "${prevSearch}" into a ${occasion} watch`);
  } else if (occasion) {
    openerBits.push(`For a ${occasion} watch`);
  } else if (prevSearch) {
    openerBits.push(`Shifting from "${prevSearch}"`);
  } else if (preferredLangs.length > 0) {
    openerBits.push(`Knowing you lean toward ${formatNaturalList(preferredLangs, 2)}`);
  } else {
    openerBits.push("Here is where I would start tonight");
  }

  const topLead = `${openerBits.join(" ")}, start with ${formatMovieHighlight(top)}`;
  const ottClause = top.availableInIndia
    ? ` (${formatOttMention(top)})`
    : `. ${INDIAN_OTT_UNAVAILABLE_MSG}`;

  let firstSentence = top.availableInIndia
    ? `${topLead}${ottClause}`
    : `${topLead}${ottClause}`;

  if (top.availableInIndia && plotNote) {
    firstSentence += `, ${plotNote}`;
  }
  if (!firstSentence.endsWith(".")) firstSentence += ".";

  const secondBits: string[] = [];
  if (second) {
    const secondOtt = second.availableInIndia && second.primaryOtt
      ? ` on ${second.primaryOtt}`
      : "";
    secondBits.push(`If you want a backup, ${second.title}${secondOtt} pairs well with that mood`);
  } else if (top.matchReason) {
    secondBits.push(`It stands out here because ${top.matchReason.charAt(0).toLowerCase() + top.matchReason.slice(1)}`);
  }

  if (anchorTitle && !allSafe.some((m) => buildTitleBoundaryRegex(anchorTitle).test(m.title))) {
    if (secondBits.length > 0) {
      secondBits.push(`and it should click given how much you liked ${anchorTitle}`);
    } else {
      secondBits.push(`It feels like a natural next pick after ${anchorTitle}`);
    }
  } else if (!second && preferredLangs.length > 0 && input.nlu?.languages?.length === 0) {
    secondBits.push(`keeping your ${formatNaturalList(preferredLangs, 2)} taste in mind`);
  }

  const hasUnavailableSecond = Boolean(second && !second.availableInIndia);
  let reply = firstSentence;
  if (secondBits.length > 0) {
    let secondSentence = secondBits.join(", ");
    secondSentence = secondSentence.charAt(0).toUpperCase() + secondSentence.slice(1);
    if (!secondSentence.endsWith(".")) secondSentence += ".";
    reply = `${firstSentence} ${secondSentence}`;
  }
  if (hasUnavailableSecond && !reply.includes(INDIAN_OTT_UNAVAILABLE_MSG)) {
    reply = `${reply} ${INDIAN_OTT_UNAVAILABLE_MSG}`;
  }

  return cleanPlainText(reply);
}

/**
 * Generates a warm, observant 1-2 sentence summary of what the app has learned from the user.
 */
export function buildUserStudySummary(
  signals: NlgUserSignals | null | undefined,
  options?: { maxMovies?: number }
): string {
  if (!signals) {
    return "I am still getting to know your movie mood. Rate a couple of picks or search a vibe and I will start tailoring things like a friend who remembers what you love.";
  }

  const maxMovies = Math.max(1, Math.min(options?.maxMovies ?? 2, 3));
  const dislikedTitleRegexes = getDislikedTitleRegexes(signals);
  const filterSafe = (arr?: string[]) =>
    (arr ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !dislikedTitleRegexes.some((re) => re.test(s)));

  const positiveTitles = Array.from(
    new Set([
      ...filterSafe(signals.ratedHighTitles),
      ...filterSafe(signals.likedTitles),
      ...filterSafe(signals.watchedTitles),
    ])
  ).slice(0, maxMovies);

  const langs = (signals.preferredLanguages ?? []).map(getLanguageDisplayName);
  const langText = formatNaturalList(langs, 3);
  const genre = signals.dominantGenre?.trim();
  const mood = signals.dominantMood?.trim();
  const platform = signals.preferredPlatform && signals.preferredPlatform !== "ALL"
    ? signals.preferredPlatform.trim()
    : null;
  const recentSearch = (signals.recentSearches ?? []).find((q) => q.trim().length >= 2)?.trim();

  const clauses: string[] = [];
  if (positiveTitles.length > 0) {
    clauses.push(`Since you enjoyed ${formatNaturalList(positiveTitles, maxMovies)}`);
  } else if (genre && mood) {
    clauses.push(`From your pull toward ${mood.toLowerCase()} ${genre.toLowerCase()} stories`);
  } else if (genre) {
    clauses.push(`With your taste leaning toward ${genre.toLowerCase()} picks`);
  }

  if (langText) {
    clauses.push(
      clauses.length > 0
        ? `I am prioritizing ${langText} cinema`
        : `I am keeping your shelf tuned to ${langText} cinema`
    );
  } else if (clauses.length > 0) {
    clauses.push("I am prioritizing stories that carry that same warmth and pacing");
  }

  let firstSentence =
    clauses.length > 0
      ? `${clauses.join(", ")}.`
      : "I am still learning your favorites, so I am mixing crowd-pleasers across moods until you rate a few.";

  const followBits: string[] = [];
  if (platform) followBits.push(`leaning toward ${platform}`);
  if (recentSearch) followBits.push(`and remembering your recent "${recentSearch}" search`);
  if ((signals.dislikedTitles?.length ?? 0) > 0 || (signals.dislikedIds?.length ?? 0) > 0) {
    followBits.push("while keeping your skips out of sight");
  }

  if (followBits.length > 0) {
    const joined = followBits.join(" ");
    firstSentence += ` I am ${joined.charAt(0).toLowerCase() + joined.slice(1)}.`;
  }

  return cleanPlainText(firstSentence);
}

/**
 * Reusable human-like editorial header and subtitle builder for Home rails
 * (Indian Festivals, COMEBACK, personalized taste shelves, etc.).
 */
export function buildRailEditorialCopy(input: RailEditorialCopyInput): RailEditorialCopy {
  const rawLangs = input.languages?.length
    ? input.languages
    : input.userSignals?.preferredLanguages ?? [];
  const langNames = rawLangs.map(getLanguageDisplayName);
  const langList = formatNaturalList(langNames, 3);
  const anchorTitle =
    input.anchorTitles?.find((t) => t.trim().length > 0)?.trim() ??
    extractUserTasteAnchor(input.userSignals);

  if (input.kind === "festival") {
    const fest = input.festivalName?.trim() || "Indian Festivals";
    const title = input.title?.trim() || `${fest} Picks`;
    const subtitle = langList
      ? `Festive favorites picked for your ${langList} watchlist, full of warmth, music, and living-room energy.`
      : `Celebrate ${fest} with crowd-pleasing cinema that brings family, color, and celebration to the screen.`;
    return { title, subtitle };
  }

  if (input.kind === "comeback") {
    const title = input.title?.trim() || "COMEBACK";
    const countPhrase =
      input.movieCount && input.movieCount >= 2 ? `${input.movieCount} stories of ` : "";
    const langClause = langList ? ` across ${langList}` : "";
    const anchorClause = anchorTitle ? ` Handpicked with your ${anchorTitle} taste in mind.` : "";
    const subtitle = `For the nights you need a second wind: ${countPhrase}grit, fresh starts, and rising against the odds${langClause}.${anchorClause}`;
    return { title, subtitle };
  }

  if (input.kind === "taste") {
    const title = input.title?.trim() || "Picked for Your Mood";
    const subtitle = anchorTitle
      ? `Curated around ${anchorTitle}${langList ? ` and your ${langList} favorites` : ""}.`
      : buildUserStudySummary(input.userSignals, { maxMovies: 2 });
    return { title, subtitle };
  }

  return {
    title: input.title?.trim() || "Your Movie Picks",
    subtitle: langList
      ? `Warm, handpicked recommendations tailored for ${langList} viewers.`
      : "Warm, handpicked recommendations tailored to what you are in the mood for.",
  };
}

export interface InteractiveCategoryCopyInput {
  id: string;
  lang?: string;
  fallbackTitle: string;
  fallbackEyebrow: string;
  fallbackSubtitle: string;
  anchorTitle?: string | null;
  dailyKey?: string;
}

export interface InteractiveCategoryCopy {
  title: string;
  eyebrow: string;
  subtitle: string;
}

const INTERACTIVE_CATEGORY_PROMPTS: Record<
  string,
  Array<{ title: string; eyebrow: string; subtitle: string }>
> = {
  comedy: [
    {
      title: "Want to have some fun? Watch with me.",
      eyebrow: "Let's Laugh · Zero Heavy Stuff",
      subtitle: "Smart banter and feel-good laughs — I skipped all the dark trauma and horror for you",
    },
    {
      title: "Need a good laugh tonight? Come on in.",
      eyebrow: "Good Vibes Only",
      subtitle: "Easy, genuinely funny picks that keep the room smiling from start to finish",
    },
  ],
  thriller: [
    {
      title: "Think you can spot the twist? Try me.",
      eyebrow: "Mystery Night · Plot First",
      subtitle: "Clever investigations, wild turns, and real suspense — no mindless gore",
    },
    {
      title: "Ready to play detective tonight?",
      eyebrow: "Edge of Seat",
      subtitle: "Pick one of these and let's see if you guess the ending before the credits",
    },
  ],
  girls_night: [
    {
      title: "Grab your crew — let's make tonight fun.",
      eyebrow: "Friends & Feel-Good",
      subtitle: "Warm rom-coms, chaotic friendships, and zero stress — just hit play together",
    },
    {
      title: "In the mood for feel-good chaos?",
      eyebrow: "Comfort + Laughs",
      subtitle: "Upbeat stories full of heart, music, and easy laughs you'll talk about after",
    },
  ],
  romance: [
    {
      title: "Feel like falling for a good story?",
      eyebrow: "Heart & Chemistry",
      subtitle: "Sweet love stories and unforgettable sparks when you want something warm",
    },
    {
      title: "Want butterflies tonight? Watch these.",
      eyebrow: "Love Stories",
      subtitle: "Modern romances that stay with you long after the last scene",
    },
  ],
  bedtime: [
    {
      title: "Winding down? Let's keep it cozy.",
      eyebrow: "Soft Landing · Before Sleep",
      subtitle: "Gentle, comforting watches to end your night happy — zero scares or stress",
    },
    {
      title: "Tired brain? I've got your easy watch.",
      eyebrow: "Calm & Warm",
      subtitle: "Low-stress feel-good picks so you can just relax and drift off smiling",
    },
  ],
  classics_2000s: [
    {
      title: "Missing the 2000s magic? Rewatch with me.",
      eyebrow: "Pure Nostalgia · 2000–2012",
      subtitle: "The crowd-pleasers we all grew up quoting — they still hit just as hard",
    },
    {
      title: "Take a trip back with me tonight.",
      eyebrow: "Timeless Favorites",
      subtitle: "Classic 2000s gems that never get old on a second or tenth watch",
    },
  ],
  drama: [
    {
      title: "Want something real that sticks with you?",
      eyebrow: "Stories That Hit Home",
      subtitle: "Powerful performances and gripping drama when you're up for a deeper watch",
    },
  ],
  scifi: [
    {
      title: "Ready to escape to another world tonight?",
      eyebrow: "Big Ideas · Big Screen",
      subtitle: "Mind-expanding sci-fi and wild adventures worth watching with the lights low",
    },
  ],
};

function stablePromptPick<T>(items: T[], seed: string): T {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return items[hash % items.length];
}

/**
 * Turns stiff, database-style Home category headers (e.g. "Comedy", "Thrillers with Plot")
 * into warm, interactive prompts that sound like a friend inviting you to watch.
 */
export function buildInteractiveCategoryCopy(
  input: InteractiveCategoryCopyInput
): InteractiveCategoryCopy {
  const idLower = input.id.toLowerCase();
  const bucket = idLower.includes("comedy")
    ? "comedy"
    : idLower.includes("thriller")
      ? "thriller"
      : idLower.includes("girls-night")
        ? "girls_night"
        : idLower.includes("romance")
          ? "romance"
          : idLower.includes("bedtime")
            ? "bedtime"
            : idLower.includes("2000s")
              ? "classics_2000s"
              : idLower.includes("crime-drama")
                ? "drama"
                : idLower.includes("scifi")
                  ? "scifi"
                  : null;

  const variants = bucket ? INTERACTIVE_CATEGORY_PROMPTS[bucket] : null;
  if (!variants || variants.length === 0) {
    return {
      title: input.fallbackTitle,
      eyebrow: input.fallbackEyebrow,
      subtitle: input.fallbackSubtitle,
    };
  }

  const picked = stablePromptPick(variants, `${input.id}|${input.dailyKey ?? ""}`);
  const normLang = normalizeLanguageCode(input.lang);
  const langLabel =
    normLang && normLang !== "all" ? getLanguageDisplayName(normLang) : null;
  const eyebrow = langLabel ? `${picked.eyebrow} · ${langLabel}` : picked.eyebrow;
  const anchor = input.anchorTitle?.trim();
  const subtitle = anchor
    ? `${picked.subtitle} — start with "${anchor}".`
    : `${picked.subtitle}.`;

  return {
    title: picked.title,
    eyebrow,
    subtitle,
  };
}

/**
 * Lightly cleans a streamed LLM reply: removes markdown/robotic prefixes, prevents
 * leaking disliked movie titles, and falls back to buildHumanSearchReply if empty.
 */
export function humanizeStreamingReply(
  rawReply: string,
  input: HumanSearchReplyInput
): string {
  let text = cleanPlainText(rawReply);
  if (!text) return buildHumanSearchReply(input);

  for (const prefix of ROBOTIC_PREFIXES) {
    text = text.replace(prefix, "");
  }
  text = text.trim();
  if (!text) return buildHumanSearchReply(input);

  // If the LLM leaked any disliked title verbatim, fall back to our safe grounded reply.
  const dislikedRegexes = getDislikedTitleRegexes(input.userSignals);
  if (dislikedRegexes.some((re) => re.test(text))) {
    return buildHumanSearchReply(input);
  }

  // Ensure exact Indian OTT unavailability sentence is preserved when top match is unavailable.
  const safeDirect = filterOutDislikedMovies(input.matches, input.userSignals);
  if (
    safeDirect.length > 0 &&
    !safeDirect[0].availableInIndia &&
    !text.includes(INDIAN_OTT_UNAVAILABLE_MSG)
  ) {
    text = `${text}${text.endsWith(".") ? "" : "."} ${INDIAN_OTT_UNAVAILABLE_MSG}`;
  }

  return text;
}
