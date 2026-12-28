import { describe, expect, it, vi } from "vitest";
import { buildTasteModel, rankMoviePoolForTaste, rankSurface } from "@/lib/tasteEngine";
import { buildUnderratedGemsRail } from "@/lib/underratedGems";
import { filterNewThisWeekMovies } from "@/lib/newThisWeek";
import { pickPersonalizedSurpriseMovie } from "@/lib/surpriseMeEngine";
import { rankSimilarMovies } from "@/lib/similarMovies";
import {
  clearGlobalSimilarCaches,
  fetchGlobalSimilarMovies,
} from "@/lib/server/globalSimilarService";
import type { CatalogMeta, Movie, ProfileData } from "@/lib/types";

function makeMovie(partial: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    id: partial.id,
    title: partial.title,
    original_title: partial.original_title || partial.title,
    year: partial.year || "2024",
    release_date: partial.release_date || `${partial.year || "2024"}-05-15`,
    is_released: partial.is_released ?? true,
    score: partial.score || "7.8 / 10",
    score_num: partial.score_num ?? 7.8,
    bayesian_quality: partial.bayesian_quality ?? 0.78,
    vote_count: partial.vote_count ?? 1200,
    runtime: partial.runtime ?? 132,
    lang_code: partial.lang_code || "te",
    original_language: partial.original_language || partial.lang_code || "te",
    language: partial.language || "Telugu",
    media_type: "movie",
    genres: partial.genres || ["Thriller", "Mystery"],
    moods: partial.moods || ["edge_of_seat", "dark"],
    categories: partial.categories || [],
    platforms: partial.platforms ?? ["Netflix"],
    is_dub: partial.is_dub ?? false,
    is_dubbed: partial.is_dubbed ?? false,
    is_new: partial.is_new ?? false,
    director: partial.director || "Director A",
    cast: partial.cast || "Actor One, Actor Two",
    overview:
      partial.overview ||
      "A tense investigative thriller with twists and a gripping mystery.",
    keywords: partial.keywords || ["mystery", "investigation", "twist"],
    audio_langs: partial.audio_langs || [partial.lang_code || "te"],
    audio_languages: partial.audio_languages || [partial.lang_code || "te"],
    actions: partial.actions || [],
    social: partial.social || {},
    classifier: partial.classifier || {},
    buzz_source: partial.buzz_source,
    ott_verified_at: partial.ott_verified_at,
    ott_added_this_week: partial.ott_added_this_week,
    release_freshness_date: partial.release_freshness_date,
  };
}

function makeMeta(overrides: Partial<CatalogMeta> = {}): CatalogMeta {
  return {
    build_day: "2026-12-28",
    total_movies: 10,
    counts_by_lang: { te: 10, hi: 0, en: 0 },
    menu: [],
    new_arrivals: [],
    classics_2000s: [],
    monthly: {},
    classifier_model: {},
    ...overrides,
  };
}

function toMovieMap(movies: Movie[]): Map<number, Movie> {
  return new Map(movies.map((m) => [m.id, m]));
}

function emptyProfile(overrides: Partial<ProfileData> = {}): ProfileData {
  return {
    ratings: {},
    ratingTs: {},
    likes: [],
    dislikes: [],
    watched: [],
    watchlist: [],
    ignored: [],
    inProgress: [],
    events: [],
    customItems: [],
    pendingShares: [],
    addons: [],
    ...overrides,
  };
}

describe("Personalized Home rails (except New This Week)", () => {
  const catalog: Movie[] = [
    makeMovie({
      id: 101,
      title: "Midnight Clue",
      genres: ["Thriller", "Mystery"],
      moods: ["dark", "edge_of_seat"],
      director: "Sailesh Kolanu",
      cast: "Nani, Srinidhi Shetty",
      keywords: ["detective", "investigation", "serial killer"],
      score_num: 7.9,
      bayesian_quality: 0.79,
      vote_count: 140,
      platforms: ["Netflix"],
      social: { velocity_score: 1.4, trend_badge: "rising" },
      buzz_source: "live",
    }),
    makeMovie({
      id: 102,
      title: "Sunny Wedding Chaos",
      genres: ["Comedy", "Romance"],
      moods: ["light", "feel-good"],
      director: "Anil Ravipudi",
      cast: "Venkatesh, Meenakshi",
      keywords: ["wedding", "family", "banter"],
      score_num: 8.3,
      bayesian_quality: 0.83,
      vote_count: 180,
      platforms: ["Prime Video"],
      social: { velocity_score: 1.6, trend_badge: "rising" },
      buzz_source: "live",
    }),
    makeMovie({
      id: 103,
      title: "Shadow Alibi",
      genres: ["Thriller", "Crime", "Mystery"],
      moods: ["dark", "edge_of_seat"],
      director: "Sailesh Kolanu",
      cast: "Nani, Rao Ramesh",
      keywords: ["detective", "investigation", "twist"],
      score_num: 7.7,
      bayesian_quality: 0.77,
      vote_count: 110,
      platforms: ["Netflix"],
      social: { velocity_score: 1.35, trend_badge: "rising" },
      buzz_source: "live",
    }),
    makeMovie({
      id: 104,
      title: "Disliked Slapstick",
      genres: ["Comedy"],
      moods: ["light"],
      director: "Director X",
      score_num: 8.8,
      bayesian_quality: 0.88,
      vote_count: 90,
      platforms: ["Netflix"],
    }),
    makeMovie({
      id: 105,
      title: "Old 1995 Classic",
      year: "1995",
      release_date: "1995-03-10",
      genres: ["Thriller", "Mystery"],
      score_num: 9.0,
      bayesian_quality: 0.9,
    }),
  ];

  const thrillerProfile = emptyProfile({
    ratings: { "101": 5 },
    ratingTs: { "101": Date.now() },
    likes: [101],
    dislikes: [104],
    watched: [101],
  });

  it("rankMoviePoolForTaste promotes user-taste matches above higher static quality and blocks dislikes & pre-2000", () => {
    const model = buildTasteModel(toMovieMap(catalog), thrillerProfile);
    const ranked = rankMoviePoolForTaste(catalog, model, "2026-12-28", {
      excludeWatched: true,
      allowWatchedFallback: false,
    });

    const ids = ranked.map((m) => m.id);
    expect(ids).not.toContain(104); // disliked
    expect(ids).not.toContain(105); // pre-2000
    expect(ids).not.toContain(101); // already watched/rated
    expect(ids[0]).toBe(103); // Shadow Alibi matches director/actor/genre/mood over higher-rated Sunny Wedding Chaos
  });

  it("buildUnderratedGemsRail uses case-insensitive TasteModel weights so user ratings re-rank hidden gems", () => {
    const model = buildTasteModel(toMovieMap(catalog), thrillerProfile);
    const meta = makeMeta({
      total_movies: catalog.length,
      new_arrivals: [102, 103],
      underrated_gems: [102, 103],
    });

    const result = buildUnderratedGemsRail(catalog, meta, model, {
      activeLang: "te",
      watchedIds: new Set([101]),
      ratedIds: new Set([101]),
      dislikedIds: new Set([104]),
      dailyKey: "2026-12-28",
    });

    const ids = result.movies.map((m) => m.id);
    expect(ids).not.toContain(104);
    expect(ids).not.toContain(101);
    expect(ids[0]).toBe(103); // Thriller gem ranked above higher-scored comedy gem because of 5-star thriller taste!
  });

  it("trending_velocity and because_you_watched reflect full taste signals without leaking disliked items", () => {
    const model = buildTasteModel(toMovieMap(catalog), thrillerProfile);
    const trending = rankSurface("trending_velocity", catalog, model, {
      activeLang: "te",
      dailyKey: "2026-12-28",
      limit: 10,
    });
    expect(trending.map((c) => c.movie.id)).not.toContain(104);
    expect(trending[0]?.movie.id).toBe(103);

    const byw = rankSurface("because_you_watched", catalog, model, {
      activeLang: "te",
      dailyKey: "2026-12-28",
      limit: 10,
    });
    expect(byw.map((c) => c.movie.id)).not.toContain(104);
    expect(byw[0]?.movie.id).toBe(103);
  });

  it("keeps New This Week strictly chronological OTT-verified and untouched by taste reordering", () => {
    const weeklyCatalog: Movie[] = [
      makeMovie({
        id: 201,
        title: "Latest Comedy Drop",
        year: "2026",
        release_date: "2026-12-26",
        release_freshness_date: "2026-12-26",
        ott_added_this_week: true,
        genres: ["Comedy"],
        moods: ["light"],
        platforms: ["Prime Video"],
        is_new: true,
      }),
      makeMovie({
        id: 202,
        title: "Earlier Thriller Drop",
        year: "2026",
        release_date: "2026-12-23",
        release_freshness_date: "2026-12-23",
        ott_added_this_week: true,
        genres: ["Thriller", "Mystery"],
        moods: ["dark"],
        platforms: ["Netflix"],
        is_new: true,
      }),
    ];
    const meta = makeMeta({
      total_movies: 2,
      new_arrivals: [201, 202],
      new_this_week: [201, 202],
      new_this_week_window: {
        today: "2026-12-28",
        week_start: "2026-12-21",
        window_days: 7,
        ott_verified_count: 2,
        today_count: 0,
        dubbed_count: 0,
        fallback_used: false,
      },
    });

    const res = filterNewThisWeekMovies(weeklyCatalog, meta, {
      activeLang: "te",
      limit: 10,
    });
    // Strict chronological weekly order preserved (201 dropped Dec 26 before 202 dropped Dec 23)
    expect(res.movies.map((m) => m.id)).toEqual([201, 202]);
  });
});

describe("Surprise Me engine with full device data & anti-repeat history", () => {
  const pool: Movie[] = [
    makeMovie({
      id: 301,
      title: "Rated Anchor Thriller",
      genres: ["Thriller", "Crime"],
      director: "Lokesh Kanagaraj",
      cast: "Karthi, Arjun Das",
      keywords: ["cartel", "night", "heist"],
      runtime: 140,
      platforms: ["Netflix"],
    }),
    makeMovie({
      id: 302,
      title: "Midnight Heist Chase",
      genres: ["Thriller", "Crime"],
      director: "Lokesh Kanagaraj",
      cast: "Karthi, Vijay Sethupathi",
      keywords: ["heist", "night", "undercover"],
      runtime: 118,
      platforms: ["Netflix"],
      score_num: 8.1,
      bayesian_quality: 0.81,
    }),
    makeMovie({
      id: 303,
      title: "Neon Undercover",
      genres: ["Thriller", "Mystery"],
      director: "Prashanth Varma",
      cast: "Arjun Das, Nithya Menen",
      keywords: ["undercover", "twist"],
      runtime: 122,
      platforms: ["Prime Video"],
      score_num: 7.9,
      bayesian_quality: 0.79,
    }),
    makeMovie({
      id: 304,
      title: "Disliked Horror",
      genres: ["Horror"],
      moods: ["dark"],
      score_num: 8.5,
      bayesian_quality: 0.85,
      platforms: ["Netflix"],
    }),
  ];

  const deviceProfile = emptyProfile({
    ratings: { "301": 5 },
    ratingTs: { "301": Date.now() },
    likes: [301],
    dislikes: [304],
    watched: [301],
    watchlist: [302],
    events: [
      {
        item_id: 0,
        type: "search",
        meta: { query: "heist undercover" },
        ts: Date.now() - 3600_000,
      },
      {
        item_id: 301,
        type: "ott_launch",
        ts: Date.now() - 7200_000,
      },
    ],
  });

  it("selects unseen taste-aligned movie using device signals and never leaks disliked/watched/rated", () => {
    const pick = pickPersonalizedSurpriseMovie({
      catalog: pool,
      profile: deviceProfile,
      activeLang: "te",
      recentIds: [],
      now: new Date("2026-12-28T22:00:00"),
      rng: () => 0.01,
    });

    expect(pick).not.toBeNull();
    expect(pick!.movie.id).toBe(302);
    expect(pick!.matchPct).toBeGreaterThanOrEqual(70);
    expect(pick!.reason).toContain("Midnight Heist Chase");
    expect(pick!.signalsUsed).toContain("your ratings");
    expect(pick!.signalsUsed).toContain("recent searches");
  });

  it("avoids repeating recently rolled movies via recentIds ring buffer", () => {
    const pick2 = pickPersonalizedSurpriseMovie({
      catalog: pool,
      profile: deviceProfile,
      activeLang: "te",
      recentIds: [302],
      now: new Date("2026-12-28T22:00:00"),
      rng: () => 0.01,
    });

    expect(pick2).not.toBeNull();
    expect(pick2!.movie.id).toBe(303);
    expect(pick2!.cycledHistory).toBe(false);
  });
});

describe("Similar page accuracy, rich matchBreakdown & Global TMDB anchorMeta", () => {
  it("returns structured matchBreakdown, enforces documentary isolation, and blocks tasteModel dislikes", () => {
    const anchor = makeMovie({
      id: 401,
      title: "Dark Investigation",
      genres: ["Thriller", "Crime", "Mystery"],
      moods: ["dark", "edge_of_seat"],
      director: "Sukumar",
      cast: "Allu Arjun, Fahadh Faasil",
      keywords: ["investigation", "conspiracy", "mind games"],
      overview: "A sharp detective untangles a conspiracy with relentless mind games.",
      runtime: 138,
    });
    const craftTwin = makeMovie({
      id: 402,
      title: "Conspiracy Trail",
      genres: ["Thriller", "Crime", "Mystery"],
      moods: ["dark", "edge_of_seat"],
      director: "Sukumar",
      cast: "Fahadh Faasil, Sai Pallavi",
      keywords: ["investigation", "conspiracy", "twist"],
      overview: "An obsessive investigator unravels a dangerous conspiracy of mind games.",
      runtime: 134,
    });
    const documentary = makeMovie({
      id: 403,
      title: "True Crime Documentary",
      genres: ["Documentary", "Crime"],
      moods: ["dark"],
      director: "Doc Maker",
      keywords: ["investigation", "conspiracy"],
      overview: "A real-world documentary investigating a crime conspiracy.",
      runtime: 92,
    });
    const dislikedTwin = makeMovie({
      id: 404,
      title: "Disliked Twin",
      genres: ["Thriller", "Crime", "Mystery"],
      moods: ["dark", "edge_of_seat"],
      director: "Sukumar",
      cast: "Allu Arjun, Fahadh Faasil",
      keywords: ["investigation", "conspiracy"],
      runtime: 138,
    });

    const catalog = [anchor, craftTwin, documentary, dislikedTwin];
    const profile = emptyProfile({
      ratings: { "401": 5 },
      likes: [401],
      dislikes: [404],
    });
    const tasteModel = buildTasteModel(toMovieMap(catalog), profile);

    const results = rankSimilarMovies(anchor, catalog, "all", undefined, 10, {
      languageScope: "all",
      tasteModel,
    });

    expect(results.map((r) => r.movie.id)).not.toContain(404); // disliked suppressed
    expect(results[0]?.movie.id).toBe(402);
    expect(results[0]?.matchBreakdown).toBeDefined();
    expect(results[0]?.matchBreakdown?.sharedDirector).toBe("Sukumar");
    expect(results[0]?.matchBreakdown?.sharedCast).toContain("Fahadh Faasil");
    expect(results[0]?.matchBreakdown?.sharedGenres).toContain("Thriller");
    expect(results[0]?.matchBreakdown?.sharedKeywords).toContain("investigation");
    expect(results[0]?.matchBreakdown?.signals.length).toBeGreaterThan(0);

    // Documentary should never outrank a live-action narrative thriller twin
    const docIdx = results.findIndex((r) => r.movie.id === 403);
    if (docIdx !== -1) {
      expect(docIdx).toBeGreaterThan(0);
    }
  });

  it("fetchGlobalSimilarMovies returns anchorMeta and per-item matchBreakdown while preserving /watch/providers", async () => {
    clearGlobalSimilarCaches();
    vi.stubEnv("TMDB_API_KEY", "test-key-global-similar");

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("/movie/550?")) {
        return new Response(
          JSON.stringify({
            id: 550,
            title: "Anchor Global Film",
            release_date: "2022-09-10",
            original_language: "en",
            runtime: 128,
            vote_average: 8.2,
            vote_count: 5400,
            overview: "A gripping global heist mystery.",
            genres: [
              { id: 53, name: "Thriller" },
              { id: 80, name: "Crime" },
            ],
            credits: {
              crew: [{ id: 90, name: "Denis Villeneuve", job: "Director" }],
              cast: [
                { id: 91, name: "Jake Gyllenhaal", order: 0 },
                { id: 92, name: "Hugh Jackman", order: 1 },
              ],
            },
            keywords: {
              keywords: [
                { id: 1, name: "heist" },
                { id: 2, name: "detective" },
              ],
            },
            recommendations: {
              results: [
                {
                  id: 777,
                  title: "Global Heist Twin",
                  release_date: "2023-04-20",
                  original_language: "ko",
                  genre_ids: [53, 80],
                  vote_average: 8.1,
                  vote_count: 1400,
                  overview: "A tense Korean detective heist thriller.",
                  poster_path: "/twin.jpg",
                },
              ],
            },
            similar: {
              results: [
                {
                  id: 777,
                  title: "Global Heist Twin",
                  release_date: "2023-04-20",
                  original_language: "ko",
                  genre_ids: [53, 80],
                  vote_average: 8.1,
                  vote_count: 1400,
                  overview: "A tense Korean detective heist thriller.",
                  poster_path: "/twin.jpg",
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (url.includes("/watch/providers")) {
        return new Response(JSON.stringify({ results: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({ cast: [], crew: [] }), { status: 200 });
    });

    try {
      const res = await fetchGlobalSimilarMovies({
        tmdbId: 550,
        mode: "all",
        limit: 8,
        fetchImpl: mockFetch,
      });

      expect(res.ok).toBe(true);
      expect(res.anchorMeta?.director).toBe("Denis Villeneuve");
      expect(res.anchorMeta?.cast).toContain("Jake Gyllenhaal");
      expect(res.anchorMeta?.runtime).toBe(128);
      expect(res.anchorMeta?.keywords).toContain("Heist");

      expect(res.items.length).toBe(1);
      expect(res.items[0].movie.id).toBe(777);
      expect(res.items[0].indiaAvailable).toBe(false); // Not on India OTT still included!
      expect(res.items[0].matchBreakdown?.sharedGenres).toContain("Thriller");
      expect(res.items[0].matchBreakdown?.sharedKeywords).toContain("Heist");
      expect(res.items[0].matchBreakdown?.signals).toContain("TMDB Dual Consensus");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
