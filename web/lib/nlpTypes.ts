import type { KnownOttKey } from "./ottPlatforms";

export type NluIntentKind = "search" | "recommend" | "similar_to" | "filter" | "followup";

export interface NluConstraints {
  intent: NluIntentKind;
  cleanedQuery: string;
  languages: Array<"te" | "hi" | "en">;
  ottPlatforms: KnownOttKey[];
  genres: string[];
  moods: string[];
  plotTropes: string[];
  plotExceptions: string[];
  maxRuntimeMin: number | null;
  minYear: number | null;
  maxYear: number | null;
  referenceTitles: string[];
  people: string[];
  exclusions: string[];
  mergeWithPrevious: boolean;
  confidence: number;
}

export interface NluConstraintChip {
  id: string;
  kind:
    | "language"
    | "ott"
    | "runtime"
    | "year"
    | "genre"
    | "mood"
    | "trope"
    | "exception"
    | "exclusion"
    | "person"
    | "reference";
  value: string;
  label: string;
}

export interface ConversationTurn {
  query: string;
  nlu: NluConstraints;
  replySummary: string;
}

export interface NlgUserSignals {
  displayName?: string | null;
  recentSearches?: string[];
  likedTitles?: string[];
  watchedTitles?: string[];
  ratedHighTitles?: string[];
  dislikedTitles?: string[];
  dislikedIds?: number[];
  preferredLanguages?: string[];
  preferredPlatform?: string | null;
  dominantGenre?: string | null;
  dominantMood?: string | null;
  moodOrOccasion?: string | null;
}

export interface NlgMovieContext {
  id: number;
  title: string;
  year: number | string;
  lang: string;
  runtime: number | null;
  genres: string[];
  moods: string[];
  director: string;
  cast: string[];
  availableInIndia: boolean;
  primaryOtt: string | null;
  indianOtts: string[];
  availabilityMessage: string;
  matchReason: string;
  matchSource: "direct" | "nearby";
}

export interface TranscribeApiResponse {
  transcript: string;
  latencyMs: number;
  model: string;
}

export interface NluApiResponse {
  nlu: NluConstraints;
  mergedConstraints: NluConstraints;
  latencyMs: number;
  model: string;
}

export interface TtsApiResponse {
  audioBase64: string;
  mimeType: string;
  latencyMs: number;
  model: string;
}

const KNOWN_OTT_DISPLAY: Record<KnownOttKey, string> = {
  netflix: "Netflix",
  prime: "Prime Video",
  jiohotstar: "JioHotstar",
  aha: "Aha",
  zee5: "ZEE5",
  sonyliv: "SonyLIV",
  sunnxt: "Sun NXT",
  appletv: "Apple TV+",
  lionsgate: "Lionsgate Play",
  mubi: "MUBI",
  vimovies: "Vi Movies & TV",
  etvwin: "ETV Win",
  manoramamax: "ManoramaMAX",
  mxplayer: "MX Player",
  googleplay: "Google Play",
  youtube: "YouTube",
};

const KNOWN_OTT_SET = new Set<string>(Object.keys(KNOWN_OTT_DISPLAY));

const LANG_LABEL: Record<"te" | "hi" | "en", string> = {
  te: "Telugu",
  hi: "Hindi",
  en: "English",
};

const PLOT_TROPE_LABELS: Record<string, string> = {
  twist: "Plot Twist",
  whodunit: "Whodunit",
  heist: "Heist",
  courtroom: "Courtroom",
  time_loop: "Time Loop",
  mind_bending: "Mind-Bending",
  feel_good: "Feel-Good",
  girls_night: "Girls' Night Out",
  cozy: "Cozy",
  slow_burn: "Slow Burn",
  revenge: "Revenge",
  survival: "Survival",
  family_drama: "Family Drama",
};

const PLOT_EXCEPTION_LABELS: Record<string, string> = {
  no_dark_trauma: "No Dark Trauma",
  no_horror: "No Horror",
  no_sad_ending: "No Heavy Tragedy",
  no_gore: "No Gore",
  no_slapstick: "No Slapstick",
  no_crime: "No Crime",
};

export function formatPlotTropeLabel(code: string): string {
  const key = code.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (PLOT_TROPE_LABELS[key]) return PLOT_TROPE_LABELS[key];
  return code
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatPlotExceptionLabel(code: string): string {
  const key = code.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (PLOT_EXCEPTION_LABELS[key]) return PLOT_EXCEPTION_LABELS[key];
  const clean = code.trim().replace(/^no[_\s-]+/i, "").replace(/[_-]+/g, " ");
  return `No ${clean.charAt(0).toUpperCase() + clean.slice(1)}`;
}

export function createEmptyNluConstraints(query = ""): NluConstraints {
  return {
    intent: "search",
    cleanedQuery: query.trim(),
    languages: [],
    ottPlatforms: [],
    genres: [],
    moods: [],
    plotTropes: [],
    plotExceptions: [],
    maxRuntimeMin: null,
    minYear: null,
    maxYear: null,
    referenceTitles: [],
    people: [],
    exclusions: [],
    mergeWithPrevious: false,
    confidence: 0,
  };
}

function dedupeStrings(values: unknown, maxItems = 8, maxLen = 60): string[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of values) {
    if (typeof item !== "string") continue;
    const clean = item.trim().slice(0, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function sanitizeNluConstraints(raw: unknown, fallbackQuery: string): NluConstraints {
  if (!raw || typeof raw !== "object") {
    return createEmptyNluConstraints(fallbackQuery);
  }
  const obj = raw as Record<string, unknown>;
  const rawIntent = typeof obj.intent === "string" ? obj.intent.trim().toLowerCase() : "search";
  const intent: NluIntentKind =
    rawIntent === "recommend" ||
    rawIntent === "similar_to" ||
    rawIntent === "filter" ||
    rawIntent === "followup"
      ? rawIntent
      : "search";

  const languages: Array<"te" | "hi" | "en"> = [];
  if (Array.isArray(obj.languages)) {
    for (const l of obj.languages) {
      if (typeof l !== "string") continue;
      const code = l.trim().toLowerCase();
      const mapped =
        code === "te" || code === "telugu"
          ? "te"
          : code === "hi" || code === "hindi"
            ? "hi"
            : code === "en" || code === "english"
              ? "en"
              : null;
      if (mapped && !languages.includes(mapped)) {
        languages.push(mapped);
      }
    }
  }

  const ottPlatforms: KnownOttKey[] = [];
  if (Array.isArray(obj.ottPlatforms ?? obj.ott_platforms)) {
    const arr = (obj.ottPlatforms ?? obj.ott_platforms) as unknown[];
    for (const p of arr) {
      if (typeof p !== "string") continue;
      const key = p
        .trim()
        .toLowerCase()
        .replace(/[\s+_-]+/g, "");
      const mapped =
        key === "primevideo" || key === "amazonprime" || key === "amazon"
          ? "prime"
          : key === "hotstar" || key === "disneyhotstar" || key === "jiocinema"
            ? "jiohotstar"
            : key === "appletvplus"
              ? "appletv"
              : KNOWN_OTT_SET.has(key)
                ? (key as KnownOttKey)
                : null;
      if (mapped && !ottPlatforms.includes(mapped)) {
        ottPlatforms.push(mapped);
      }
    }
  }

  const rawMaxRuntime = obj.maxRuntimeMin ?? obj.max_runtime_min;
  const maxRuntimeMin =
    typeof rawMaxRuntime === "number" &&
    Number.isFinite(rawMaxRuntime) &&
    rawMaxRuntime >= 30 &&
    rawMaxRuntime <= 360
      ? Math.round(rawMaxRuntime)
      : null;

  const rawMinYear = obj.minYear ?? obj.min_year;
  const minYear =
    typeof rawMinYear === "number" &&
    Number.isFinite(rawMinYear) &&
    rawMinYear >= 1950 &&
    rawMinYear <= 2030
      ? Math.round(rawMinYear)
      : null;

  const rawMaxYear = obj.maxYear ?? obj.max_year;
  const maxYear =
    typeof rawMaxYear === "number" &&
    Number.isFinite(rawMaxYear) &&
    rawMaxYear >= 1950 &&
    rawMaxYear <= 2030
      ? Math.round(rawMaxYear)
      : null;

  const cleanedRaw =
    typeof obj.cleanedQuery === "string"
      ? obj.cleanedQuery
      : typeof obj.cleaned_query === "string"
        ? obj.cleaned_query
        : fallbackQuery;

  const rawConf = typeof obj.confidence === "number" && Number.isFinite(obj.confidence) ? obj.confidence : 0.8;

  return {
    intent,
    cleanedQuery: cleanedRaw.trim().slice(0, 200),
    languages,
    ottPlatforms,
    genres: dedupeStrings(obj.genres, 6, 40),
    moods: dedupeStrings(obj.moods, 6, 40),
    plotTropes: dedupeStrings(obj.plotTropes ?? obj.plot_tropes, 6, 40),
    plotExceptions: dedupeStrings(obj.plotExceptions ?? obj.plot_exceptions, 6, 40),
    maxRuntimeMin,
    minYear,
    maxYear,
    referenceTitles: dedupeStrings(obj.referenceTitles ?? obj.reference_titles, 4, 100),
    people: dedupeStrings(obj.people, 5, 80),
    exclusions: dedupeStrings(obj.exclusions, 6, 40),
    mergeWithPrevious: Boolean(obj.mergeWithPrevious ?? obj.merge_with_previous ?? intent === "followup"),
    confidence: Math.max(0, Math.min(1, rawConf)),
  };
}

/**
 * Merges a multi-turn follow-up NLU parse onto the active session constraints.
 * Explicit new values override matching dimensions (e.g. "in Hindi instead" replaces languages,
 * "make it shorter" sets/tightens maxRuntimeMin), while untouched dimensions carry forward.
 */
export function mergeNluConstraints(
  previous: NluConstraints | null,
  next: NluConstraints
): NluConstraints {
  if (!previous || !next.mergeWithPrevious) {
    return next;
  }

  const mergedGenres = next.genres.length > 0 ? next.genres : previous.genres;
  const mergedMoods = next.moods.length > 0 ? next.moods : previous.moods;
  const mergedLanguages = next.languages.length > 0 ? next.languages : previous.languages;
  const mergedOtts = next.ottPlatforms.length > 0 ? next.ottPlatforms : previous.ottPlatforms;
  const mergedPeople = next.people.length > 0 ? next.people : previous.people;
  const mergedRefs = next.referenceTitles.length > 0 ? next.referenceTitles : previous.referenceTitles;

  const mergedTropes = dedupeStrings([...previous.plotTropes, ...next.plotTropes], 6, 40);
  const mergedPlotExceptions = dedupeStrings([...previous.plotExceptions, ...next.plotExceptions], 6, 40);
  const mergedExclusions = dedupeStrings([...previous.exclusions, ...next.exclusions], 8, 40);

  const cleanedQuery = next.cleanedQuery.trim()
    ? previous.cleanedQuery.trim() &&
      !next.cleanedQuery.toLowerCase().includes(previous.cleanedQuery.toLowerCase()) &&
      next.intent === "followup" &&
      next.people.length === 0 &&
      next.referenceTitles.length === 0
      ? `${previous.cleanedQuery} ${next.cleanedQuery}`.trim().slice(0, 200)
      : next.cleanedQuery.trim()
    : previous.cleanedQuery;

  return {
    intent: next.intent === "followup" ? previous.intent : next.intent,
    cleanedQuery,
    languages: mergedLanguages,
    ottPlatforms: mergedOtts,
    genres: mergedGenres,
    moods: mergedMoods,
    plotTropes: mergedTropes,
    plotExceptions: mergedPlotExceptions,
    maxRuntimeMin: next.maxRuntimeMin ?? previous.maxRuntimeMin,
    minYear: next.minYear ?? previous.minYear,
    maxYear: next.maxYear ?? previous.maxYear,
    referenceTitles: mergedRefs,
    people: mergedPeople,
    exclusions: mergedExclusions,
    mergeWithPrevious: true,
    confidence: next.confidence,
  };
}

/**
 * Builds structured interactive filter chips from NLU constraints so users can see
 * and remove individual parsed dimensions directly beneath the search bar.
 */
export function buildInteractiveConstraintChips(nlu: NluConstraints | null): NluConstraintChip[] {
  if (!nlu) return [];
  const chips: NluConstraintChip[] = [];

  for (const l of nlu.languages) {
    chips.push({ id: `lang:${l}`, kind: "language", value: l, label: LANG_LABEL[l] });
  }
  for (const p of nlu.ottPlatforms) {
    chips.push({ id: `ott:${p}`, kind: "ott", value: p, label: KNOWN_OTT_DISPLAY[p] });
  }
  if (nlu.maxRuntimeMin) {
    chips.push({
      id: `runtime:${nlu.maxRuntimeMin}`,
      kind: "runtime",
      value: String(nlu.maxRuntimeMin),
      label: `Under ${nlu.maxRuntimeMin} min`,
    });
  }
  if (nlu.minYear && nlu.maxYear && nlu.minYear !== nlu.maxYear) {
    chips.push({
      id: `year:${nlu.minYear}-${nlu.maxYear}`,
      kind: "year",
      value: `${nlu.minYear}-${nlu.maxYear}`,
      label: `${nlu.minYear}–${nlu.maxYear}`,
    });
  } else if (nlu.minYear) {
    chips.push({
      id: `year:${nlu.minYear}+`,
      kind: "year",
      value: String(nlu.minYear),
      label: `${nlu.minYear}+`,
    });
  } else if (nlu.maxYear) {
    chips.push({
      id: `year:<=${nlu.maxYear}`,
      kind: "year",
      value: String(nlu.maxYear),
      label: `Up to ${nlu.maxYear}`,
    });
  }
  for (const ref of nlu.referenceTitles.slice(0, 2)) {
    chips.push({ id: `ref:${ref.toLowerCase()}`, kind: "reference", value: ref, label: `Like ${ref}` });
  }
  for (const person of nlu.people.slice(0, 2)) {
    chips.push({ id: `person:${person.toLowerCase()}`, kind: "person", value: person, label: person });
  }
  for (const g of nlu.genres.slice(0, 2)) {
    chips.push({
      id: `genre:${g.toLowerCase()}`,
      kind: "genre",
      value: g,
      label: g.charAt(0).toUpperCase() + g.slice(1),
    });
  }
  for (const t of nlu.plotTropes.slice(0, 3)) {
    chips.push({
      id: `trope:${t.toLowerCase()}`,
      kind: "trope",
      value: t,
      label: formatPlotTropeLabel(t),
    });
  }
  for (const m of nlu.moods.slice(0, 2)) {
    const label = m.charAt(0).toUpperCase() + m.slice(1);
    if (!chips.some((c) => c.label.toLowerCase() === label.toLowerCase())) {
      chips.push({ id: `mood:${m.toLowerCase()}`, kind: "mood", value: m, label });
    }
  }
  for (const ex of nlu.plotExceptions.slice(0, 3)) {
    chips.push({
      id: `exception:${ex.toLowerCase()}`,
      kind: "exception",
      value: ex,
      label: formatPlotExceptionLabel(ex),
    });
  }
  for (const ex of nlu.exclusions.slice(0, 2)) {
    const label = `No ${ex}`;
    if (!chips.some((c) => c.label.toLowerCase() === label.toLowerCase())) {
      chips.push({ id: `excl:${ex.toLowerCase()}`, kind: "exclusion", value: ex, label });
    }
  }

  return chips.slice(0, 10);
}

/**
 * Returns a new NluConstraints object with a single interactive filter chip removed.
 */
export function removeConstraintChip(nlu: NluConstraints, chip: NluConstraintChip): NluConstraints {
  switch (chip.kind) {
    case "language":
      return { ...nlu, languages: nlu.languages.filter((l) => l !== chip.value) };
    case "ott":
      return { ...nlu, ottPlatforms: nlu.ottPlatforms.filter((o) => o !== chip.value) };
    case "runtime":
      return { ...nlu, maxRuntimeMin: null };
    case "year":
      return { ...nlu, minYear: null, maxYear: null };
    case "genre":
      return { ...nlu, genres: nlu.genres.filter((g) => g.toLowerCase() !== chip.value.toLowerCase()) };
    case "mood":
      return { ...nlu, moods: nlu.moods.filter((m) => m.toLowerCase() !== chip.value.toLowerCase()) };
    case "trope":
      return { ...nlu, plotTropes: nlu.plotTropes.filter((t) => t.toLowerCase() !== chip.value.toLowerCase()) };
    case "exception":
      return {
        ...nlu,
        plotExceptions: nlu.plotExceptions.filter((e) => e.toLowerCase() !== chip.value.toLowerCase()),
      };
    case "exclusion":
      return {
        ...nlu,
        exclusions: nlu.exclusions.filter((e) => e.toLowerCase() !== chip.value.toLowerCase()),
      };
    case "person":
      return { ...nlu, people: nlu.people.filter((p) => p.toLowerCase() !== chip.value.toLowerCase()) };
    case "reference":
      return {
        ...nlu,
        referenceTitles: nlu.referenceTitles.filter((r) => r.toLowerCase() !== chip.value.toLowerCase()),
      };
    default:
      return nlu;
  }
}

/**
 * Returns clean unboxed typographic labels (joined by middot separators in UI).
 */
export function formatActiveConstraintsSummary(nlu: NluConstraints | null): string[] {
  return buildInteractiveConstraintChips(nlu)
    .map((c) => c.label)
    .slice(0, 8);
}

export function buildSuggestedFollowUps(
  nlu: NluConstraints | null,
  topTitle?: string
): string[] {
  const suggestions: string[] = [];
  if (!nlu?.maxRuntimeMin || nlu.maxRuntimeMin > 120) {
    suggestions.push("Under 2 hours");
  }
  if (
    nlu?.genres.some((g) => g.toLowerCase() === "comedy") &&
    !nlu.plotExceptions.includes("no_dark_trauma")
  ) {
    suggestions.push("No dark trauma");
  } else if (
    nlu?.genres.some((g) => g.toLowerCase() === "thriller") &&
    !nlu.plotTropes.includes("twist")
  ) {
    suggestions.push("With plot twist");
  } else if (!nlu?.plotExceptions.includes("no_horror")) {
    suggestions.push("No horror or gore");
  }
  if (!nlu?.ottPlatforms.includes("netflix")) {
    suggestions.push("Only on Netflix");
  } else if (!nlu?.ottPlatforms.includes("prime")) {
    suggestions.push("Only on Prime Video");
  }
  if (!nlu?.languages.includes("te")) {
    suggestions.push("Switch to Telugu");
  } else if (!nlu?.languages.includes("hi")) {
    suggestions.push("Switch to Hindi");
  }
  if (topTitle && !nlu?.referenceTitles.some((t) => t.toLowerCase() === topTitle.toLowerCase())) {
    suggestions.push(`More like ${topTitle}`);
  }
  return suggestions.slice(0, 4);
}
