import { describe, expect, it } from "vitest";
import {
  buildHumanSearchReply,
  buildRailEditorialCopy,
  buildUserStudySummary,
  detectMoodOrOccasion,
  extractUserTasteAnchor,
  filterOutDislikedMovies,
  formatNaturalList,
  getLanguageDisplayName,
  humanizeStreamingReply,
  normalizeLanguageCode,
} from "@/lib/nlg";
import { buildNlgMovieContexts } from "@/lib/nlpClient";
import { INDIAN_OTT_UNAVAILABLE_MSG } from "@/lib/outlierDetector";
import { createEmptyNluConstraints, type NlgMovieContext, type NlgUserSignals } from "@/lib/nlpTypes";
import type { SmartSearchResult } from "@/lib/smartSearch";
import type { Movie } from "@/lib/types";

const SAMPLE_MATCH: NlgMovieContext = {
  id: 101,
  title: "Hi Nanna",
  year: 2023,
  lang: "te",
  runtime: 155,
  genres: ["Drama", "Romance"],
  moods: ["warm", "emotional"],
  director: "Shouryuv",
  cast: ["Nani", "Mrunal Thakur"],
  availableInIndia: true,
  primaryOtt: "Netflix",
  indianOtts: ["Netflix"],
  availabilityMessage: "Available on Netflix",
  matchReason: "Warm Telugu family drama",
  matchSource: "direct",
};

const SECOND_MATCH: NlgMovieContext = {
  id: 102,
  title: "12th Fail",
  year: 2023,
  lang: "hi",
  runtime: 147,
  genres: ["Drama"],
  moods: ["inspiring"],
  director: "Vidhu Vinod Chopra",
  cast: ["Vikrant Massey"],
  availableInIndia: true,
  primaryOtt: "JioHotstar",
  indianOtts: ["JioHotstar"],
  availabilityMessage: "Available on JioHotstar",
  matchReason: "Real-life comeback drama",
  matchSource: "direct",
};

const DISLIKED_MATCH: NlgMovieContext = {
  id: 999,
  title: "Bad Flick",
  year: 2021,
  lang: "te",
  runtime: 130,
  genres: ["Action"],
  moods: ["intense"],
  director: "Someone",
  cast: ["Actor A"],
  availableInIndia: true,
  primaryOtt: "Aha",
  indianOtts: ["Aha"],
  availabilityMessage: "Available on Aha",
  matchReason: "Same language",
  matchSource: "direct",
};

const UNAVAILABLE_MATCH: NlgMovieContext = {
  id: 505,
  title: "Rare Indie",
  year: 2022,
  lang: "en",
  runtime: 102,
  genres: ["Drama"],
  moods: ["cozy"],
  director: "Director X",
  cast: ["Actor B"],
  availableInIndia: false,
  primaryOtt: null,
  indianOtts: [],
  availabilityMessage: INDIAN_OTT_UNAVAILABLE_MSG,
  matchReason: "Matches cozy drama mood",
  matchSource: "direct",
};

const BASE_SIGNALS: NlgUserSignals = {
  recentSearches: ["late night comedy", "telugu feel good"],
  likedTitles: ["Jersey"],
  ratedHighTitles: ["Sita Ramam"],
  watchedTitles: ["RRR"],
  dislikedTitles: ["Bad Flick"],
  dislikedIds: [999],
  preferredLanguages: ["te", "hi"],
  preferredPlatform: "Netflix",
  dominantGenre: "Drama",
  dominantMood: "warm",
};

describe("NLG language token safety (word boundaries)", () => {
  it("matches short language codes strictly on word boundaries", () => {
    expect(normalizeLanguageCode("te")).toBe("te");
    expect(normalizeLanguageCode("telugu thriller")).toBe("te");
    expect(normalizeLanguageCode("hi")).toBe("hi");
    expect(normalizeLanguageCode("ml")).toBe("ml");
    expect(normalizeLanguageCode("kn")).toBe("kn");
    expect(normalizeLanguageCode("ta")).toBe("ta");
    expect(normalizeLanguageCode("en")).toBe("en");

    // Must NOT match substrings inside ordinary words
    expect(normalizeLanguageCode("white lotus")).toBeNull();
    expect(normalizeLanguageCode("this weekend")).toBeNull();
    expect(normalizeLanguageCode("drama film")).toBeNull();
    expect(normalizeLanguageCode("known classic")).toBeNull();
    expect(normalizeLanguageCode("palm tree")).toBeNull();
  });

  it("formats display names and natural lists cleanly", () => {
    expect(getLanguageDisplayName("te")).toBe("Telugu");
    expect(getLanguageDisplayName("hi")).toBe("Hindi");
    expect(formatNaturalList(["Telugu"])).toBe("Telugu");
    expect(formatNaturalList(["Telugu", "Hindi"])).toBe("Telugu and Hindi");
    expect(formatNaturalList(["Telugu", "Hindi", "English"])).toBe("Telugu, Hindi, and English");
  });

  it("detects human viewing occasions", () => {
    expect(detectMoodOrOccasion("feel good bedtime movie")).toBe("bedtime");
    expect(detectMoodOrOccasion("family movie for sankranti")).toBe("family night");
    expect(detectMoodOrOccasion("inspiring comeback story")).toBe("comeback");
  });
});

describe("buildHumanSearchReply", () => {
  it("writes warm, human-grounded replies without robotic boilerplate", () => {
    const nlu = {
      ...createEmptyNluConstraints("warm family movie"),
      languages: ["te" as const],
      plotExceptions: ["no_dark_trauma"],
    };
    const reply = buildHumanSearchReply({
      query: "warm family movie",
      nlu,
      matches: [SAMPLE_MATCH, SECOND_MATCH],
      userSignals: BASE_SIGNALS,
    });

    expect(reply).toContain("Hi Nanna");
    expect(reply).toContain("Netflix");
    expect(reply).toContain("12th Fail");
    expect(reply).toContain("Sita Ramam");
    expect(reply).toContain("family night");
    expect(reply).toContain("without heavy trauma");
    expect(reply).not.toMatch(/based on your query|as an ai|here are the results|i found \d+/i);
    expect(reply).not.toContain("**");
    expect(reply).not.toContain("Bad Flick");
  });

  it("never leaks disliked movies even if passed in matches", () => {
    const reply = buildHumanSearchReply({
      query: "telugu movie tonight",
      matches: [DISLIKED_MATCH, SAMPLE_MATCH],
      userSignals: BASE_SIGNALS,
    });

    expect(reply).not.toContain("Bad Flick");
    expect(reply).toContain("Hi Nanna");
  });

  it("preserves exact Indian OTT unavailability sentence when match is unavailable", () => {
    const reply = buildHumanSearchReply({
      query: "cozy indie drama",
      matches: [UNAVAILABLE_MATCH],
      userSignals: null,
    });

    expect(reply).toContain("Rare Indie");
    expect(reply).toContain(INDIAN_OTT_UNAVAILABLE_MSG);
  });

  it("references recent searches when shifting moods and handles empty matches warmly", () => {
    const reply = buildHumanSearchReply({
      query: "something inspiring",
      matches: [SECOND_MATCH],
      userSignals: { ...BASE_SIGNALS, recentSearches: ["mystery thriller"] },
    });
    expect(reply).toContain('Shifting from "mystery thriller"');

    const emptyReply = buildHumanSearchReply({
      query: "impossible ultra short noir",
      nlu: { ...createEmptyNluConstraints("impossible"), maxRuntimeMin: 60 },
      matches: [],
      userSignals: BASE_SIGNALS,
    });
    expect(emptyReply).toContain("Telugu and Hindi");
    expect(emptyReply).toContain("widening the runtime limit");
    expect(emptyReply).toContain("Sita Ramam");
    expect(emptyReply).not.toContain("Bad Flick");
  });
});

describe("buildUserStudySummary & taste anchor", () => {
  it("summarizes learned user taste warmly and excludes disliked items", () => {
    const summary = buildUserStudySummary({
      ...BASE_SIGNALS,
      likedTitles: ["Bad Flick", "Jersey"],
      ratedHighTitles: ["Bad Flick"],
    });

    expect(extractUserTasteAnchor({ ...BASE_SIGNALS, ratedHighTitles: ["Bad Flick"] })).toBe("Jersey");
    expect(summary).toContain("Jersey");
    expect(summary).toContain("Telugu and Hindi");
    expect(summary).toContain("Netflix");
    expect(summary).toContain("keeping your skips out of sight");
    expect(summary).not.toContain("Bad Flick");
  });

  it("handles missing signals gracefully", () => {
    const summary = buildUserStudySummary(null);
    expect(summary).toContain("still getting to know your movie mood");
  });
});

describe("buildRailEditorialCopy & humanizeStreamingReply", () => {
  it("produces warm copy for Indian Festivals and COMEBACK rails", () => {
    const fest = buildRailEditorialCopy({
      kind: "festival",
      festivalName: "Sankranti",
      languages: ["te", "hi"],
    });
    expect(fest.title).toBe("Sankranti Picks");
    expect(fest.subtitle).toContain("Telugu and Hindi");

    const comeback = buildRailEditorialCopy({
      kind: "comeback",
      languages: ["hi", "en"],
      anchorTitles: ["12th Fail"],
      movieCount: 6,
    });
    expect(comeback.title).toBe("COMEBACK");
    expect(comeback.subtitle).toContain("Hindi and English");
    expect(comeback.subtitle).toContain("12th Fail");
  });

  it("strips robotic prefixes, markdown, and falls back if disliked item leaks", () => {
    const cleaned = humanizeStreamingReply(
      "Based on your query, **Hi Nanna** is a warm pick on Netflix.",
      { query: "warm telugu drama", matches: [SAMPLE_MATCH], userSignals: BASE_SIGNALS }
    );
    expect(cleaned).toBe("Hi Nanna is a warm pick on Netflix.");

    const leaked = humanizeStreamingReply(
      "You should watch Bad Flick on Aha tonight.",
      { query: "telugu drama", matches: [SAMPLE_MATCH], userSignals: BASE_SIGNALS }
    );
    expect(leaked).not.toContain("Bad Flick");
    expect(leaked).toContain("Hi Nanna");
  });

  it("filterOutDislikedMovies and buildNlgMovieContexts exclude disliked movies", () => {
    const filtered = filterOutDislikedMovies(
      [
        { id: 999, title: "Bad Flick" },
        { id: 101, title: "Hi Nanna" },
        { id: 202, title: "Not a Bad Flicker" },
      ],
      BASE_SIGNALS
    );
    expect(filtered.map((x) => x.id)).toEqual([101, 202]);

    const fakeMovie = (id: number, title: string, lang: string): Movie => ({
      id,
      title,
      year: "2023",
      is_released: true,
      score: "8.2",
      bayesian_quality: 8.0,
      lang_code: lang,
      language: lang === "te" ? "Telugu" : "Hindi",
      genres: ["Drama"],
      moods: ["warm"],
      categories: [],
      platforms: ["Netflix"],
      actions: [{ platform: "Netflix", launch_url: "https://netflix.com", is_direct: true }],
      social: {},
      classifier: {},
    });

    const searchResult: SmartSearchResult = {
      query: "drama",
      normalizedQuery: "drama",
      parsedIntent: {
        years: [],
        langs: [],
        ottKeys: [],
        moods: [],
        genres: ["drama"],
        plotTropes: [],
        plotExceptions: [],
        exclusions: [],
        people: [],
        maxRuntimeMin: null,
        minYear: null,
        maxYear: null,
        isLikeQuery: false,
        cleanText: "drama",
      },
      totalDirectCount: 2,
      directMatches: [
        { movie: fakeMovie(999, "Bad Flick", "te"), score: 10, matchType: "exact", matchReason: "match", availableInIndia: true, primaryOtt: "Aha", availabilityMessage: "" },
        { movie: fakeMovie(101, "Hi Nanna", "te"), score: 9, matchType: "exact", matchReason: "match", availableInIndia: true, primaryOtt: "Netflix", availabilityMessage: "" },
      ],
      nearbyMovies: [],
      didYouMean: null,
    };

    const { matches } = buildNlgMovieContexts(searchResult, "ALL", BASE_SIGNALS);
    expect(matches.map((m) => m.id)).toEqual([101]);
  });
});
