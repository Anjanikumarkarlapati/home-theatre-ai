import { describe, expect, it } from "vitest";
import {
  buildInteractiveConstraintChips,
  buildSuggestedFollowUps,
  formatActiveConstraintsSummary,
  mergeNluConstraints,
  removeConstraintChip,
  sanitizeNluConstraints,
} from "../lib/nlpTypes";
import { INDIAN_OTT_UNAVAILABLE_MSG } from "../lib/outlierDetector";
import {
  buildLocalGroundedNlgSummary,
  buildLocalNluConstraints,
  searchMoviesWithNearby,
} from "../lib/smartSearch";
import type { Movie } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    id: overrides.id,
    title: overrides.title,
    year: overrides.year ?? "2024",
    is_released: overrides.is_released ?? true,
    is_new: overrides.is_new ?? false,
    score: overrides.score ?? "8.1/10",
    score_num: overrides.score_num ?? 8.1,
    bayesian_quality: overrides.bayesian_quality ?? 0.81,
    vote_count: overrides.vote_count ?? 500,
    language: overrides.language ?? "Telugu",
    lang_code: overrides.lang_code ?? "te",
    genres: overrides.genres ?? ["Action"],
    moods: overrides.moods ?? ["intense"],
    categories: overrides.categories ?? ["action"],
    platforms: overrides.platforms ?? ["Netflix"],
    actions: overrides.actions ?? [
      { platform: "Netflix", launch_url: "https://www.netflix.com/title/1" },
    ],
    poster_url: overrides.poster_url ?? "https://image.tmdb.org/t/p/w500/p.jpg",
    backdrop_url: overrides.backdrop_url ?? "https://image.tmdb.org/t/p/w780/b.jpg",
    overview: overrides.overview ?? "A gripping film with standout craft.",
    why: overrides.why ?? "Acclaimed cinema",
    director: overrides.director ?? "Director One",
    cast: overrides.cast ?? "Actor Alpha, Actor Beta",
    runtime: overrides.runtime ?? 130,
    social: overrides.social ?? {},
    classifier: overrides.classifier ?? {},
  };
}

const CATALOG: Movie[] = [
  makeMovie({
    id: 101,
    title: "RRR",
    year: "2022",
    lang_code: "te",
    language: "Telugu",
    runtime: 182,
    director: "S. S. Rajamouli",
    cast: "N. T. Rama Rao Jr., Ram Charan, Alia Bhatt",
    genres: ["Action", "Drama"],
    moods: ["epic", "intense"],
    platforms: ["Netflix", "ZEE5"],
  }),
  makeMovie({
    id: 102,
    title: "Kill",
    year: "2024",
    lang_code: "hi",
    language: "Hindi",
    runtime: 105,
    director: "Nikhil Nagesh Bhat",
    cast: "Lakshya, Raghav Juyal",
    genres: ["Action", "Thriller"],
    moods: ["intense", "edge-of-seat"],
    platforms: ["JioHotstar"],
    actions: [{ platform: "JioHotstar", launch_url: "https://www.hotstar.com/in/kill" }],
  }),
  makeMovie({
    id: 103,
    title: "Mathu Vadalara",
    year: "2019",
    lang_code: "te",
    language: "Telugu",
    runtime: 112,
    director: "Ritesh Rana",
    cast: "Sri Simha, Satya",
    genres: ["Comedy", "Thriller"],
    moods: ["funny", "twist"],
    platforms: ["Prime Video"],
    actions: [{ platform: "Prime Video", launch_url: "https://www.primevideo.com/103" }],
  }),
  makeMovie({
    id: 104,
    title: "Jawan",
    year: "2023",
    lang_code: "hi",
    language: "Hindi",
    runtime: 169,
    director: "Atlee",
    cast: "Shah Rukh Khan, Nayanthara, Vijay Sethupathi",
    genres: ["Action", "Thriller"],
    moods: ["epic", "intense"],
    platforms: ["Netflix"],
    actions: [{ platform: "Netflix", launch_url: "https://www.netflix.com/title/104" }],
  }),
  makeMovie({
    id: 105,
    title: "Stree",
    year: "2018",
    lang_code: "hi",
    language: "Hindi",
    runtime: 128,
    director: "Amar Kaushik",
    cast: "Rajkummar Rao, Shraddha Kapoor",
    genres: ["Horror", "Comedy"],
    moods: ["spooky", "funny"],
    platforms: ["Netflix"],
    actions: [{ platform: "Netflix", launch_url: "https://www.netflix.com/title/105" }],
  }),
  makeMovie({
    id: 106,
    title: "Indie Festival Thriller",
    year: "2024",
    lang_code: "hi",
    language: "Hindi",
    runtime: 102,
    director: "Nikhil Nagesh Bhat",
    cast: "Lakshya, Indie Lead",
    genres: ["Action", "Thriller"],
    moods: ["intense"],
    platforms: [],
    actions: [],
  }),
];

describe("NLU constraint sanitization, multi-turn merging & smartSearch integration", () => {
  it("normalizes languages, Indian OTT aliases, and numeric bounds", () => {
    const parsed = sanitizeNluConstraints(
      {
        intent: "recommend",
        cleanedQuery: "telugu comedy",
        languages: ["Telugu", "hi"],
        ottPlatforms: ["Amazon Prime", "Disney+ Hotstar", "Netflix"],
        genres: ["Comedy"],
        moods: ["funny"],
        maxRuntimeMin: 118.4,
        minYear: 2018,
        maxYear: 2025,
        exclusions: ["horror"],
        mergeWithPrevious: false,
      },
      "telugu comedy"
    );

    expect(parsed.languages).toEqual(["te", "hi"]);
    expect(parsed.ottPlatforms).toEqual(["prime", "jiohotstar", "netflix"]);
    expect(parsed.maxRuntimeMin).toBe(118);
    expect(parsed.minYear).toBe(2018);
    expect(parsed.maxYear).toBe(2025);
    expect(parsed.exclusions).toEqual(["horror"]);
  });

  it("merges multi-turn follow-ups ('make it shorter', 'only on Netflix', 'switch to Hindi') without dropping active filters", () => {
    const turn1 = sanitizeNluConstraints(
      {
        intent: "recommend",
        cleanedQuery: "action thriller",
        languages: ["te"],
        genres: ["Action", "Thriller"],
        moods: ["intense"],
        ottPlatforms: ["prime"],
        mergeWithPrevious: false,
      },
      "intense Telugu action thriller on Prime"
    );

    const turn2 = sanitizeNluConstraints(
      {
        intent: "followup",
        cleanedQuery: "",
        maxRuntimeMin: 115,
        mergeWithPrevious: true,
      },
      "make it shorter"
    );
    const merged2 = mergeNluConstraints(turn1, turn2);
    expect(merged2.languages).toEqual(["te"]);
    expect(merged2.genres).toEqual(["Action", "Thriller"]);
    expect(merged2.ottPlatforms).toEqual(["prime"]);
    expect(merged2.maxRuntimeMin).toBe(115);

    const turn3 = sanitizeNluConstraints(
      {
        intent: "followup",
        cleanedQuery: "",
        languages: ["hi"],
        ottPlatforms: ["netflix"],
        exclusions: ["horror"],
        mergeWithPrevious: true,
      },
      "switch to Hindi on Netflix no horror"
    );
    const merged3 = mergeNluConstraints(merged2, turn3);
    expect(merged3.languages).toEqual(["hi"]);
    expect(merged3.ottPlatforms).toEqual(["netflix"]);
    expect(merged3.maxRuntimeMin).toBe(115);
    expect(merged3.genres).toEqual(["Action", "Thriller"]);
    expect(merged3.exclusions).toContain("horror");

    // A non-followup resets previous constraints
    const fresh = sanitizeNluConstraints(
      {
        intent: "search",
        cleanedQuery: "RRR",
        mergeWithPrevious: false,
      },
      "RRR"
    );
    const afterFresh = mergeNluConstraints(merged3, fresh);
    expect(afterFresh.languages).toEqual([]);
    expect(afterFresh.maxRuntimeMin).toBeNull();
  });

  it("applies NLU runtime, language, OTT, and exclusion filters in searchMoviesWithNearby", () => {
    const nlu = sanitizeNluConstraints(
      {
        intent: "filter",
        cleanedQuery: "hindi thriller",
        languages: ["hi"],
        genres: ["Thriller"],
        maxRuntimeMin: 120,
        ottPlatforms: ["jiohotstar"],
        exclusions: ["horror"],
        mergeWithPrevious: false,
      },
      "Hindi thriller under 2 hours on JioHotstar not horror"
    );

    const result = searchMoviesWithNearby(CATALOG, "Hindi thriller under 2 hours on JioHotstar", {
      nluConstraints: nlu,
    });
    const ids = result.directMatches.map((m) => m.movie.id);
    expect(ids).toContain(102); // Kill (105 min, Hindi, JioHotstar)
    expect(ids).not.toContain(104); // Jawan (169 min, Netflix)
    expect(ids).not.toContain(105); // Stree (Horror excluded)
  });

  it("supports cross-language similar-to referenceTitles ('like RRR in Hindi on Netflix')", () => {
    const nlu = sanitizeNluConstraints(
      {
        intent: "similar_to",
        cleanedQuery: "like RRR hindi netflix",
        languages: ["hi"],
        ottPlatforms: ["netflix"],
        referenceTitles: ["RRR"],
        exclusions: ["horror"],
        mergeWithPrevious: false,
      },
      "movies like RRR in Hindi on Netflix no horror"
    );

    const result = searchMoviesWithNearby(CATALOG, "movies like RRR in Hindi on Netflix no horror", {
      nluConstraints: nlu,
    });
    const allReturnedIds = [
      ...result.directMatches.map((d) => d.movie.id),
      ...result.nearbyMovies.map((n) => n.movie.id),
    ];
    expect(allReturnedIds).toContain(104); // Jawan (Hindi, Netflix, epic/intense Action)
    expect(allReturnedIds).not.toContain(105); // Stree (Horror excluded)
  });

  it("preserves exact Indian OTT unavailability string on movies without Indian OTT", () => {
    const res = searchMoviesWithNearby(CATALOG, "Indie Festival Thriller");
    expect(res.directMatches[0].movie.id).toBe(106);
    expect(res.directMatches[0].availableInIndia).toBe(false);
    expect(res.directMatches[0].availabilityMessage).toBe(INDIAN_OTT_UNAVAILABLE_MSG);
  });

  it("formats unboxed NLU summaries and contextual follow-up suggestions", () => {
    const nlu = sanitizeNluConstraints(
      {
        intent: "recommend",
        cleanedQuery: "telugu thriller",
        languages: ["te"],
        ottPlatforms: ["prime"],
        maxRuntimeMin: 120,
        genres: ["thriller"],
      },
      "telugu thriller"
    );
    const summary = formatActiveConstraintsSummary(nlu);
    expect(summary).toContain("Telugu");
    expect(summary).toContain("Prime Video");
    expect(summary).toContain("Under 120 min");

    const followUps = buildSuggestedFollowUps(nlu, "Mathu Vadalara");
    expect(followUps.length).toBeGreaterThan(0);
    expect(followUps).toContain("Only on Netflix");
    expect(followUps).toContain("Switch to Hindi");
  });

  it("parses plot tropes, plot exceptions, Indian cinema typos/nicknames, and removable NLU chips locally", () => {
    const comedyCatalog: Movie[] = [
      ...CATALOG,
      makeMovie({
        id: 201,
        title: "Aavesham",
        year: "2024",
        lang_code: "te",
        original_language: "ml",
        audio_languages: ["ml", "te"],
        is_dubbed: true,
        genres: ["Comedy", "Action"],
        moods: ["light", "feel-good"],
        director: "Jithu Madhavan",
        cast: "Fahadh Faasil, Hipzster",
        overview: "Three college students befriend a quirky local gangster in a hilarious lighthearted caper.",
        platforms: ["Prime Video"],
        actions: [{ platform: "Prime Video", launch_url: "https://www.primevideo.com/201" }],
      }),
      makeMovie({
        id: 202,
        title: "Heavy Trauma Dramedy",
        year: "2023",
        lang_code: "te",
        genres: ["Comedy", "Drama"],
        moods: ["dark"],
        overview: "A bleak comedy-drama centered on dark trauma, abuse, and heavy tragedy.",
        platforms: ["Netflix"],
        actions: [{ platform: "Netflix", launch_url: "https://www.netflix.com/title/202" }],
      }),
    ];

    // 1. Plot exception parsing & enforcement: "comedy without dark trauma" excludes dark trauma movie & Stree horror
    const localNlu = buildLocalNluConstraints("telugu comedy without dark trauma under 2 hours");
    expect(localNlu.languages).toContain("te");
    expect(localNlu.genres).toContain("comedy");
    expect(localNlu.plotExceptions).toContain("no_dark_trauma");
    expect(localNlu.maxRuntimeMin).toBe(120);

    const res = searchMoviesWithNearby(comedyCatalog, "telugu comedy without dark trauma under 2 hours", {
      nluConstraints: localNlu,
    });
    const ids = res.directMatches.map((m) => m.movie.id);
    expect(ids).not.toContain(202); // Heavy Trauma Dramedy excluded!
    expect(ids).not.toContain(105); // Horror excluded!

    // 2. Removable interactive chips work cleanly
    const chips = buildInteractiveConstraintChips(localNlu);
    const traumaChip = chips.find((c) => c.kind === "exception" && c.value === "no_dark_trauma");
    expect(traumaChip).toBeDefined();
    const afterRemoval = removeConstraintChip(localNlu, traumaChip!);
    expect(afterRemoval.plotExceptions).not.toContain("no_dark_trauma");

    // 3. Indian cinema nickname/typo alias: "fafa" -> Fahadh Faasil matches Aavesham
    const fafaNlu = buildLocalNluConstraints("fafa comedy");
    expect(fafaNlu.people).toContain("Fahadh Faasil");
    const fafaRes = searchMoviesWithNearby(comedyCatalog, "fafa comedy", { nluConstraints: fafaNlu });
    expect(fafaRes.directMatches[0]?.movie.id).toBe(201);

    // 4. Local grounded NLG summary cites exact catalog titles + Indian OTT availability
    const summary = buildLocalGroundedNlgSummary("fafa comedy", fafaRes, fafaNlu);
    expect(summary).toContain("Aavesham");
    expect(summary).toContain("Prime Video");
  });
});
