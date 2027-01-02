import { describe, expect, it } from "vitest";
import { HOME_RAIL_ORDER_CONFIG, splitReelAndViewAll } from "@/lib/categoryRails";
import { rankSimilarMovies, SIMILAR_MATCH_OPTIONS } from "@/lib/similarMovies";
import type { Movie, TasteModel } from "@/lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2022",
    is_released: true,
    score: "8.1",
    score_num: 8.1,
    bayesian_quality: 0.8,
    vote_count: 1200,
    runtime: 130,
    lang_code: "te",
    original_language: overrides.lang_code ?? "te",
    media_type: "movie",
    genres: ["Thriller", "Mystery"],
    genre_ids: [],
    moods: ["edge_of_seat"],
    categories: [],
    platforms: ["Prime Video"],
    is_ott_available: true,
    director: "Director A",
    cast: "Actor One, Actor Two",
    overview: "A twisting investigative thriller.",
    why: "",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("Pure Cinema 8-Mode Similar & Disjoint Home Rails", () => {
  it("permanently exposes all 8 similarity modes including franchise", () => {
    const keys = SIMILAR_MATCH_OPTIONS.map((o) => o.key);
    expect(keys).toEqual([
      "all",
      "franchise",
      "genre",
      "cast",
      "director",
      "vibe",
      "era",
      "timeline",
    ]);
  });

  it("produces pure cinema matches with zero taste/persona/watched exclusions and strict native same-language", () => {
    const anchor = makeMovie({
      id: 1,
      title: "Anchor Telugu Thriller",
      lang_code: "te",
      original_language: "te",
    });
    const nativePeer = makeMovie({
      id: 2,
      title: "Native Telugu Thriller",
      lang_code: "te",
      original_language: "te",
      year: "2021",
    });
    const dubbedPeer = makeMovie({
      id: 3,
      title: "Malayalam Dubbed Thriller",
      lang_code: "te",
      original_language: "ml",
      is_dubbed: true,
      audio_languages: ["ml", "te"],
      year: "2022",
    });
    const classic1996 = makeMovie({
      id: 4,
      title: "1996 Telugu Classic",
      lang_code: "te",
      original_language: "te",
      year: "1996",
    });

    const catalog = [anchor, nativePeer, dubbedPeer, classic1996];
    const biasedTaste = {
      signalCount: 25,
      ratedCount: 15,
      positiveIds: new Set([2]),
      negativeIds: new Set([2]),
      excludedIds: new Set([2]),
      genreWeights: { thriller: -5, comedy: 5 },
      moodWeights: {},
      langWeights: {},
      directorWeights: {},
      castWeights: {},
      dnaTags: [],
      anchorMovie: null,
    } as unknown as TasteModel;

    const pureSame = rankSimilarMovies(anchor, catalog, "all", new Set([2]), 50, {
      languageScope: "same",
      pureCinema: true,
      strictNativeLanguage: true,
      tasteModel: biasedTaste,
      allowPre2000: false,
    });
    // Watched/excluded ID 2 is still included in pure cinema mode; Malayalam dub & 1996 classic excluded by default
    expect(pureSame.map((r) => r.movie.id)).toEqual([2]);

    const withPre2000 = rankSimilarMovies(anchor, catalog, "all", undefined, 50, {
      languageScope: "same",
      pureCinema: true,
      strictNativeLanguage: true,
      allowPre2000: true,
    });
    expect(withPre2000.map((r) => r.movie.id)).toEqual(expect.arrayContaining([2, 4]));
    expect(withPre2000.some((r) => r.movie.id === 3)).toBe(false);
  });

  it("splits reel & View All strictly disjointly and removes Just Added from HOME_RAIL_ORDER_CONFIG", () => {
    const pool = Array.from({ length: 14 }, (_, i) => ({ id: i + 1, title: `M${i + 1}` }));
    const { reelItems, viewAllItems } = splitReelAndViewAll(pool, 8);
    expect(reelItems).toHaveLength(8);
    expect(viewAllItems).toHaveLength(6);
    const reelIds = new Set(reelItems.map((m) => m.id));
    for (const item of viewAllItems) {
      expect(reelIds.has(item.id)).toBe(false);
    }

    const small = splitReelAndViewAll(pool.slice(0, 5), 8);
    expect(small.reelItems).toHaveLength(5);
    expect(small.viewAllItems).toHaveLength(0);

    expect(HOME_RAIL_ORDER_CONFIG.some((e) => e.slot === "new_arrivals")).toBe(false);
  });
});
