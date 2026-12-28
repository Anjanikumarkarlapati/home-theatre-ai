import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveMovieFranchise } from "@/lib/franchiseGraph";
import { rankSimilarMovies, searchAnchorMovies } from "@/lib/similarMovies";
import { buildTasteModel } from "@/lib/tasteEngine";
import type { Movie, ProfileData } from "@/lib/types";

function makeMovie(partial: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    id: partial.id,
    title: partial.title,
    year: partial.year ?? "2023",
    is_released: partial.is_released ?? true,
    score: partial.score ?? "7.8",
    bayesian_quality: partial.bayesian_quality ?? 7.6,
    vote_count: partial.vote_count ?? 1500,
    runtime: partial.runtime ?? 145,
    lang_code: partial.lang_code ?? "te",
    original_language: partial.original_language ?? partial.lang_code ?? "te",
    genres: partial.genres ?? ["Action", "Thriller"],
    moods: partial.moods ?? ["Mass", "Edge-of-Seat"],
    categories: partial.categories ?? ["all"],
    platforms: partial.platforms ?? ["Netflix"],
    overview: partial.overview ?? "An intense cinematic thriller with gripping drama.",
    cast: partial.cast ?? "Lead Actor, Co Star",
    director: partial.director ?? `Director ${partial.id}`,
    poster_url: partial.poster_url ?? "/p.jpg",
    backdrop_url: partial.backdrop_url ?? "/b.jpg",
    is_new: partial.is_new ?? false,
    is_dub: partial.is_dub ?? false,
    dub_lang: partial.dub_lang,
    collection_id: partial.collection_id,
    collection_name: partial.collection_name,
    actions: partial.actions ?? [],
    social: partial.social ?? {},
    classifier: partial.classifier ?? {},
  };
}

describe("3-Tier Franchise Graph & Deep Language-Aware Similar Engine", () => {
  it("merges multi-collection cinematic universes (YRF Spy, K.G.F + Salaar, Maddock)", () => {
    const pathaan = makeMovie({
      id: 1,
      title: "Pathaan",
      year: "2023",
      lang_code: "hi",
      original_language: "hi",
      collection_id: 9001,
      collection_name: "Pathaan Collection",
    });
    const war = makeMovie({
      id: 2,
      title: "War",
      year: "2019",
      lang_code: "hi",
      original_language: "hi",
      collection_id: 9002,
      collection_name: "War Collection",
    });
    const tiger3 = makeMovie({
      id: 3,
      title: "Tiger 3",
      year: "2023",
      lang_code: "hi",
      original_language: "hi",
      collection_id: 9003,
      collection_name: "Tiger Collection",
    });
    const stree = makeMovie({
      id: 4,
      title: "Stree",
      year: "2018",
      lang_code: "hi",
      original_language: "hi",
      genres: ["Horror", "Comedy"],
    });
    const bhediya = makeMovie({
      id: 5,
      title: "Bhediya",
      year: "2022",
      lang_code: "hi",
      original_language: "hi",
      genres: ["Horror", "Comedy"],
    });
    const munjya = makeMovie({
      id: 6,
      title: "Munjya",
      year: "2024",
      lang_code: "hi",
      original_language: "hi",
      genres: ["Horror", "Comedy"],
    });
    const kgf = makeMovie({
      id: 7,
      title: "K.G.F: Chapter 1",
      year: "2018",
      lang_code: "te",
      original_language: "kn",
      is_dub: true,
      dub_lang: "te",
    });
    const salaar = makeMovie({
      id: 8,
      title: "Salaar: Part 1 - Ceasefire",
      year: "2023",
      lang_code: "te",
      original_language: "te",
    });
    const catalog = [pathaan, war, tiger3, stree, bhediya, munjya, kgf, salaar];

    const yrf = resolveMovieFranchise(pathaan, catalog);
    expect(yrf?.franchiseLabel).toBe("YRF Spy Universe");
    expect(yrf?.movies.map((m) => m.title)).toEqual(["War", "Tiger 3"]);

    const maddock = resolveMovieFranchise(stree, catalog);
    expect(maddock?.movies.map((m) => m.title)).toEqual(["Bhediya", "Munjya"]);

    const neel = resolveMovieFranchise(kgf, catalog);
    expect(neel?.movies.map((m) => m.title)).toEqual(["Salaar: Part 1 - Ceasefire"]);
  });

  it("links unlisted sequels via Tier 3 algorithmic stem + cast/director check", () => {
    const part1 = makeMovie({
      id: 201,
      title: "Shadow Protocol",
      year: "2021",
      lang_code: "en",
      original_language: "en",
      cast: "Alex Rivera, Maya Lin",
      director: "Samira Patel",
    });
    const part2 = makeMovie({
      id: 202,
      title: "Shadow Protocol 2",
      year: "2024",
      lang_code: "en",
      original_language: "en",
      cast: "Alex Rivera, Jordan Reed",
      director: "Samira Patel",
    });
    const unrelated = makeMovie({
      id: 203,
      title: "Shadow Protocol 2",
      year: "2022",
      lang_code: "hi",
      original_language: "hi",
      cast: "Different Star",
      director: "Other Director",
    });

    const resolved = resolveMovieFranchise(part1, [part1, part2, unrelated]);
    expect(resolved?.tier).toBe(3);
    expect(resolved?.movies.map((m) => m.id)).toEqual([202]);
  });

  it("keeps watched franchise chapters visible in franchise mode when includeWatchedInFranchise=true", () => {
    const bb1 = makeMovie({ id: 301, title: "Baahubali: The Beginning", year: "2015" });
    const bb2 = makeMovie({ id: 302, title: "Baahubali 2: The Conclusion", year: "2017" });
    const other = makeMovie({ id: 303, title: "Magadheera", year: "2009" });

    const res = rankSimilarMovies(bb1, [bb1, bb2, other], "franchise", new Set([302]), 12, {
      includeWatchedInFranchise: true,
      languageScope: "same",
    });
    expect(res.length).toBeGreaterThan(0);
    expect(res[0].movie.id).toBe(302);
    expect(res[0].reason).toContain("Baahubali");
  });

  it("prioritizes same-language + Telugu-dubbed titles when languageScope='same'", () => {
    const anchor = makeMovie({
      id: 401,
      title: "Rangasthalam",
      year: "2018",
      lang_code: "te",
      original_language: "te",
      genres: ["Action", "Drama"],
      overview: "A village rebel fights a corrupt local president in 1980s coastal Andhra.",
    });
    const te1 = makeMovie({
      id: 402,
      title: "Pushpa: The Rise",
      year: "2021",
      lang_code: "te",
      original_language: "te",
      genres: ["Action", "Drama"],
      overview: "A red sandalwood smuggler rises against corrupt syndicates in Andhra forests.",
    });
    const teDub = makeMovie({
      id: 403,
      title: "Vikram (Telugu Dub)",
      year: "2022",
      lang_code: "te",
      original_language: "ta",
      is_dub: true,
      dub_lang: "te",
      genres: ["Action", "Drama"],
    });
    const hi1 = makeMovie({
      id: 404,
      title: "Mirzapur Film",
      year: "2021",
      lang_code: "hi",
      original_language: "hi",
      genres: ["Action", "Drama"],
      overview: "A village rebel fights a corrupt local president in rural India.",
    });
    const moreTe = [405, 406, 407, 408, 409].map((id) =>
      makeMovie({
        id,
        title: `Telugu Drama ${id}`,
        year: "2020",
        lang_code: "te",
        original_language: "te",
        genres: ["Action", "Drama"],
      })
    );

    const ranked = rankSimilarMovies(
      anchor,
      [anchor, te1, teDub, hi1, ...moreTe],
      "all",
      undefined,
      8,
      { languageScope: "same" }
    );
    expect(ranked.every((c) => c.movie.lang_code === "te")).toBe(true);
    expect(ranked.some((c) => c.movie.id === 402)).toBe(true);
    expect(ranked.some((c) => c.movie.id === 403)).toBe(true);
    expect(ranked.some((c) => c.movie.id === 404)).toBe(false);
  });

  it("ranks Similar results in millisecond latency on the real exported catalog with Taste DNA tie-breaking", () => {
    const catalogPath = path.resolve(process.cwd(), "public/data/catalog.json");
    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as Movie[];
    const anchor = catalog.find((m) => /rrr/i.test(m.title) && m.lang_code === "te") || catalog[0];

    const byId = new Map(catalog.map((m) => [m.id, m]));
    const emptyProfile: ProfileData = {
      ratings: { [String(anchor.id)]: 5 },
      ratingTs: { [String(anchor.id)]: Date.now() },
      likes: [anchor.id],
      dislikes: [],
      ignored: [],
      watched: [],
      watchlist: [],
      inProgress: [],
      customItems: [],
      addons: [],
      events: [],
    };
    const taste = buildTasteModel(byId, emptyProfile);

    // Warm up WeakMap fast index once, then measure repeat query latency
    rankSimilarMovies(anchor, catalog, "all", undefined, 12, {
      languageScope: "same",
      tasteModel: taste,
    });
    let bestSimMs = Infinity;
    let results: ReturnType<typeof rankSimilarMovies> = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      results = rankSimilarMovies(anchor, catalog, "all", undefined, 12, {
        languageScope: "same",
        tasteModel: taste,
      });
      bestSimMs = Math.min(bestSimMs, performance.now() - t0);
    }

    expect(results.length).toBeGreaterThanOrEqual(8);
    expect(bestSimMs).toBeLessThan(80);

    // Typo-tolerant anchor search speed check
    searchAnchorMovies("bahubali", catalog, 6, "te");
    let bestSearchMs = Infinity;
    let hits: Movie[] = [];
    for (let i = 0; i < 3; i++) {
      const s0 = performance.now();
      hits = searchAnchorMovies("bahubali", catalog, 6, "te");
      bestSearchMs = Math.min(bestSearchMs, performance.now() - s0);
    }
    expect(hits.length).toBeGreaterThan(0);
    expect(bestSearchMs).toBeLessThan(40);
  });
});
