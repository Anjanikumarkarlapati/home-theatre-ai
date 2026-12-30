import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runAgenticSocialPredictor } from "@/lib/server/agenticSocialPredictor";
import { retrieveMoviesViaHybridRag } from "@/lib/server/movieHybridRag";
import { rankSimilarMovies } from "@/lib/similarMovies";
import { searchMoviesWithNearby } from "@/lib/smartSearch";
import { buildTasteModel } from "@/lib/tasteEngine";
import { buildUnderratedGemsRail } from "@/lib/underratedGems";
import type { Movie, ProfileData } from "@/lib/types";

function makeMovie(partial: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    release_date: `${partial.year || "2024"}-05-15`,
    is_released: true,
    score: "7.8",
    score_num: 7.8,
    bayesian_quality: 0.78,
    vote_count: 120,
    runtime: 130,
    lang_code: "te",
    original_language: partial.lang_code || "te",
    media_type: "movie",
    genres: ["Thriller", "Crime"],
    moods: ["dark", "thriller"],
    categories: [],
    platforms: ["Netflix"],
    director: "Director A",
    cast: "Actor One, Actor Two",
    overview: "A gripping investigative thriller.",
    keywords: ["investigation", "mystery"],
    collection_id: null,
    actions: [],
    social: {},
    classifier: {},
    ...partial,
  };
}

describe("Wave 1.1 RAG, Similar, Social Predictor & Page Recommender Upgrades", () => {
  it("prevents sequel conflation and blocks auto_add on pre-2000 or spam captions in agenticSocialPredictor", () => {
    const sequelRes = runAgenticSocialPredictor({
      evidences: [
        { modality: "vision_primary", title: "Pushpa", confidence: 0.85, rank: 1, year: "2021" },
        { modality: "text_llm", title: "Pushpa 2: The Rule", confidence: 0.84, rank: 1, year: "2024" },
      ],
    });
    expect(sequelRes.rankedCandidates.length).toBe(2);

    const pre2kRes = runAgenticSocialPredictor({
      evidences: [
        { modality: "audio_listen", title: "Sholay", confidence: 0.95, rank: 1, year: "1975" },
        { modality: "vision_primary", title: "Sholay", confidence: 0.92, rank: 1, year: "1975" },
      ],
    });
    expect(pre2kRes.reflexionFlags).toContain("pre_2000_catalog_guard");
    expect(pre2kRes.decision).not.toBe("auto_add");

    const spamRes = runAgenticSocialPredictor({
      captionRejectedAsNonMovie: true,
      evidences: [
        { modality: "oembed", title: "RRR", confidence: 0.94, rank: 1, year: "2022" },
        { modality: "text_llm", title: "RRR", confidence: 0.94, rank: 1, year: "2022" },
      ],
    });
    expect(spamRes.reflexionFlags).toContain("spam_or_promotional_caption");
    expect(spamRes.decision).not.toBe("auto_add");
  });

  it("queries top-level m.director with COALESCE fallback in movieHybridRag and enforces is_released in visualStillIndex", async () => {
    const queries: string[] = [];
    const sqlRunner = async (q: string) => {
      queries.push(q);
      if (q.includes("search_tsv")) return [{ tmdb_id: 101, lex_score: 0.8 }];
      if (q.includes("ANY($1::int[])")) {
        return [
          {
            tmdb_id: 101,
            title: "RRR",
            year: 2022,
            original_language: "te",
            lang_code: "te",
            cast_text: "Ram Charan",
            director_text: "S. S. Rajamouli",
          },
        ];
      }
      return [];
    };
    const hits = await retrieveMoviesViaHybridRag({
      queryText: "epic freedom fighters Rajamouli",
      actors: ["Rajamouli"],
      sqlRunner,
      embedFn: null,
    });
    expect(hits.length).toBe(1);
    expect(hits[0].actorMatch).toBe(true);
    expect(queries.some((q) => q.includes("COALESCE(NULLIF(m.director, ''), m.metadata->>'director', '')"))).toBe(true);

    const visualSrc = readFileSync(resolve(__dirname, "../lib/server/visualStillIndex.ts"), "utf-8");
    expect(visualSrc).toContain("is_released");
  });

  it("enforces non-anchor same-collection cap <= 1 and multi-director cap in rankSimilarMovies", () => {
    const anchor = makeMovie({ id: 1, title: "Anchor Spy Thriller", director: "Dir Anchor", collection_id: null });
    const foreignCol1 = makeMovie({ id: 2, title: "Foreign Franchise Part 1", director: "Dir B", collection_id: 999 });
    const foreignCol2 = makeMovie({ id: 3, title: "Foreign Franchise Part 2", director: "Dir C", collection_id: 999 });
    const coDir1 = makeMovie({ id: 4, title: "CoDir Film 1", director: "Raj Nidimoru, Krishna D.K." });
    const coDir2 = makeMovie({ id: 5, title: "CoDir Film 2", director: "Raj Nidimoru" });
    const coDir3 = makeMovie({ id: 6, title: "CoDir Film 3", director: "Raj Nidimoru, Krishna D.K." });

    const ranked = rankSimilarMovies(anchor, [anchor, foreignCol1, foreignCol2, coDir1, coDir2, coDir3], "all", undefined, 10, {
      maxPerDirector: 2,
    });
    const ids = ranked.map((r) => r.movie.id);
    // At most 1 film from unrelated collection 999
    expect(ids.filter((id) => id === 2 || id === 3).length).toBe(1);
    // At most 2 films sharing Raj Nidimoru across single + co-directed entries
    expect(ids.filter((id) => id === 4 || id === 5 || id === 6).length).toBe(2);
  });

  it("uses normalized OTT platform weights and director cap in buildUnderratedGemsRail", () => {
    const liked = makeMovie({ id: 10, title: "Liked Prime Film", platforms: ["Amazon Prime Video"], director: "Dir Prime" });
    const gemPrime = makeMovie({ id: 11, title: "Hidden Prime Gem", platforms: ["Amazon Prime Video"], director: "Dir X", score_num: 7.5, bayesian_quality: 0.75 });
    const gemOther = makeMovie({ id: 12, title: "Hidden Other Gem", platforms: ["ZEE5"], director: "Dir Y", score_num: 7.5, bayesian_quality: 0.75 });
    const dupDir1 = makeMovie({ id: 13, title: "Same Dir 1", platforms: ["Amazon Prime Video"], director: "Repeat Dir", score_num: 8.2, bayesian_quality: 0.82 });
    const dupDir2 = makeMovie({ id: 14, title: "Same Dir 2", platforms: ["Amazon Prime Video"], director: "Repeat Dir", score_num: 8.1, bayesian_quality: 0.81 });
    const dupDir3 = makeMovie({ id: 15, title: "Same Dir 3", platforms: ["Amazon Prime Video"], director: "Repeat Dir", score_num: 8.0, bayesian_quality: 0.80 });

    const catalog = [liked, gemPrime, gemOther, dupDir1, dupDir2, dupDir3];
    const profile: ProfileData = {
      ratings: { "10": 5 },
      ratingTs: { "10": Date.now() },
      likes: [10],
      dislikes: [],
      watched: [10],
      watchlist: [],
      ignored: [],
      inProgress: [],
      events: [],
      customItems: [],
      pendingShares: [],
      addons: [],
    };
    const model = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), profile);
    const res = buildUnderratedGemsRail(catalog, null, model, {
      activeLang: "te",
      watchedIds: new Set([10]),
      dailyKey: "2026-12-29",
    });
    const ids = res.movies.map((m) => m.id);
    expect(ids.filter((id) => id === 13 || id === 14 || id === 15).length).toBeLessThanOrEqual(2);
    expect(ids.indexOf(11)).toBeLessThan(ids.indexOf(12));
  });

  it("preserves Telugu Drushyam without hijacking to Drishyam in smartSearch", () => {
    const catalog = [
      makeMovie({ id: 201, title: "Drushyam", lang_code: "te", original_language: "te" }),
      makeMovie({ id: 202, title: "Drishyam", lang_code: "hi", original_language: "hi" }),
    ];
    const res = searchMoviesWithNearby(catalog, "Drushyam");
    expect(res.directMatches[0]?.movie.id).toBe(201);
  });
});
