import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeConnectedOttBonus,
  computeLanguageInversePopularityNovelty,
  computeMarkovLast5Transition,
  rankNextWatchCandidates,
} from "@/lib/nextWatchPredictor";
import type { Movie, ProfileData } from "@/lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2022",
    is_released: true,
    score: String(overrides.score_num ?? 8.0),
    score_num: 8.0,
    bayesian_quality: 0.79,
    vote_count: 120,
    runtime: 118,
    lang_code: "te",
    original_language: overrides.lang_code ?? "te",
    media_type: "movie",
    genres: ["Thriller", "Mystery"],
    genre_ids: [],
    moods: ["edge_of_seat"],
    categories: [],
    platforms: ["Prime Video"],
    is_ott_available: true,
    director: "Director One",
    cast: "Actor A",
    overview: "Smart investigative thriller.",
    why: "",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("Anti-Popularity Sequential Next-Watch Predictor & Choose Movie Stage", () => {
  it("rewards high-craft hidden gems over mega-vote blockbusters via inverse-popularity novelty", () => {
    const hiddenGem = makeMovie({
      id: 101,
      title: "Hidden Gem",
      lang_code: "te",
      score_num: 8.1,
      vote_count: 80,
    });
    const megaBlockbuster = makeMovie({
      id: 102,
      title: "Mega Blockbuster",
      lang_code: "te",
      score_num: 8.1,
      vote_count: 25000,
    });
    expect(computeLanguageInversePopularityNovelty(hiddenGem)).toBeGreaterThan(
      computeLanguageInversePopularityNovelty(megaBlockbuster)
    );
  });

  it("computes Markov last-5 transition, connected OTT bonus, and excludes watched/disliked/low-rated", () => {
    const watchedSeed = makeMovie({
      id: 1,
      title: "Watched Thriller",
      genres: ["Thriller", "Mystery"],
      director: "Director One",
    });
    const matchingUnseen = makeMovie({
      id: 2,
      title: "Next Thriller Gem",
      genres: ["Thriller", "Mystery"],
      director: "Director One",
      platforms: ["Aha"],
      vote_count: 90,
    });
    const dislikedMovie = makeMovie({
      id: 3,
      title: "Disliked Film",
      genres: ["Thriller"],
      platforms: ["Aha"],
    });
    const lowRatedMovie = makeMovie({
      id: 4,
      title: "Low Rated Film",
      genres: ["Thriller"],
      platforms: ["Aha"],
    });
    const mismatchMovie = makeMovie({
      id: 5,
      title: "Unrelated Slapstick",
      genres: ["Comedy"],
      moods: ["light"],
      director: "Director Other",
      platforms: ["ZEE5"],
      vote_count: 15000,
    });

    const profile: ProfileData = {
      ratings: { "1": 5, "4": 2 },
      ratingTs: { "1": Date.now() },
      likes: [1],
      dislikes: [3],
      ignored: [],
      watched: [1],
      watchlist: [],
      inProgress: [],
      customItems: [],
      pendingShares: [],
      addons: [],
      events: [],
    };

    const markov = computeMarkovLast5Transition(matchingUnseen, [watchedSeed]);
    expect(markov.score).toBeGreaterThan(0.5);
    expect(markov.anchorTitle).toBe("Watched Thriller");

    const ott = computeConnectedOttBonus(matchingUnseen, ["Aha"]);
    expect(ott.bonus).toBeGreaterThan(0);
    expect(ott.matchedPlatform).toBe("Aha");

    const ranked = rankNextWatchCandidates(
      [watchedSeed, matchingUnseen, dislikedMovie, lowRatedMovie, mismatchMovie],
      {
        profile,
        connectedOtts: ["Aha"],
        activeLang: "te",
      }
    );

    const ids = ranked.map((r) => r.movie.id);
    expect(ids).not.toContain(1);
    expect(ids).not.toContain(3);
    expect(ids).not.toContain(4);
    expect(ids[0]).toBe(2);
  });

  it("ChooseMovieStage includes focal winner card, 28px/700 match score, runner-ups, and zero-repeat Spin Another", () => {
    const src = readFileSync(resolve(__dirname, "../components/ChooseMovieStage.tsx"), "utf-8");
    expect(src).toContain('id="ht-choose-winner-card"');
    expect(src).toContain("text-[28px] font-bold");
    expect(src).toContain("Spin Another");
    expect(src).toContain("Two Strong Runner-Ups");
    expect(src).toContain("seenWinnerIds");
  });

  it("aligns mood buckets with real catalog mood tags and normalizes sparse metadata & mixed timestamps", () => {
    const edgeThriller = makeMovie({
      id: 201,
      title: "Midnight Twist",
      genres: ["Drama"],
      moods: ["edge_of_seat"],
      cast: "",
      keywords: [],
      director: "",
    });
    const familyGem = makeMovie({
      id: 202,
      title: "Warm Home",
      genres: ["Drama"],
      moods: ["family"],
    });
    const rankedThriller = rankNextWatchCandidates([edgeThriller, familyGem], {
      mood: "thriller",
      activeLang: "te",
    });
    expect(rankedThriller.map((r) => r.movie.id)).toContain(201);
    expect(rankedThriller.map((r) => r.movie.id)).not.toContain(202);

    const rankedFeelGood = rankNextWatchCandidates([edgeThriller, familyGem], {
      mood: "feelgood",
      activeLang: "te",
    });
    expect(rankedFeelGood.map((r) => r.movie.id)).toContain(202);
    expect(rankedFeelGood.map((r) => r.movie.id)).not.toContain(201);

    // Sparse-metadata regional gem should not suffer fixed-denominator penalty in Markov flow
    const sparseTwin = makeMovie({
      id: 203,
      title: "Sparse Drama",
      genres: ["Drama"],
      moods: [],
      director: "",
      cast: "",
      keywords: [],
      year: "2023",
    });
    const mk = computeMarkovLast5Transition(sparseTwin, [edgeThriller]);
    expect(mk.score).toBeGreaterThan(0.8);
  });
});
