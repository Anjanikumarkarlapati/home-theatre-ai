import { describe, expect, it } from "vitest";
import {
  assessIndianOttAvailability,
  assessMovieQualityAndOutliers,
  computeCatalogQualityStats,
  INDIAN_OTT_UNAVAILABLE_MSG,
  recommendOttPlatforms,
} from "../lib/outlierDetector";
import {
  createEmptyProfileData,
  recordInProgress,
  recordMovieOpen,
  recordSearchEvent,
  toggleProfileListId,
} from "../lib/profileStore";
import {
  buildTasteModel,
  computeMuseDiscoveries,
  rankSurface,
  rankTasteHome,
} from "../lib/tasteEngine";
import type { Movie, Profile } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    id: overrides.id,
    title: overrides.title,
    year: overrides.year ?? "2024",
    is_released: overrides.is_released ?? true,
    is_new: overrides.is_new ?? false,
    score: overrides.score ?? "7.8/10",
    score_num: overrides.score_num ?? 7.8,
    bayesian_quality: overrides.bayesian_quality ?? 0.78,
    vote_count: overrides.vote_count ?? 250,
    language: overrides.language ?? "Telugu",
    lang_code: overrides.lang_code ?? "te",
    genres: overrides.genres ?? ["Drama"],
    moods: overrides.moods ?? ["thoughtful"],
    categories: overrides.categories ?? ["drama"],
    platforms: overrides.platforms ?? ["Netflix"],
    actions: overrides.actions ?? [
      {
        platform: "Netflix",
        launch_url: "https://www.netflix.com/title/1",
      },
    ],
    poster_url: overrides.poster_url ?? "https://image.tmdb.org/t/p/w500/p.jpg",
    backdrop_url: overrides.backdrop_url ?? "https://image.tmdb.org/t/p/w780/b.jpg",
    overview:
      overrides.overview ??
      "A well-crafted cinema drama with strong performances and critical acclaim.",
    why: overrides.why ?? "Critically acclaimed drama",
    director: overrides.director ?? "Director A",
    cast: overrides.cast ?? "Actor One, Actor Two",
    runtime: overrides.runtime ?? 118,
    social: overrides.social ?? {},
    classifier: overrides.classifier ?? {},
  };
}

function makeProfile(): Profile {
  return {
    id: "primary",
    name: "Anjani",
    isPrimary: true,
    passwordHash: null,
    createdAt: 1700000000000,
    data: createEmptyProfileData(),
  };
}

describe("Outlier detection & Indian OTT availability", () => {
  it("keeps the exact verbatim message when a movie is not available on Indian OTTs", () => {
    expect(INDIAN_OTT_UNAVAILABLE_MSG).toBe(
      "It is not available on any Indian OTT platforms right now."
    );

    const unavailable = makeMovie({
      id: 101,
      title: "Festival Release Only",
      platforms: [],
      actions: [],
    });

    const ott = assessIndianOttAvailability(unavailable);
    expect(ott.availableInIndia).toBe(false);
    expect(ott.indianPlatforms).toEqual([]);
    expect(ott.primaryPlatform).toBeNull();
    expect(ott.availabilityMessage).toBe(
      "It is not available on any Indian OTT platforms right now."
    );
  });

  it("flags 1-2 vote 9.0/10 outliers and ranks credible Indian OTT hits above them", () => {
    const outlier = makeMovie({
      id: 201,
      title: "Aakasamlo Oka Tara",
      director: "Director Outlier",
      score: "9.0/10",
      score_num: 9.0,
      bayesian_quality: 0.72,
      vote_count: 2,
      platforms: [],
      actions: [],
    });

    const zeroVote = makeMovie({
      id: 202,
      title: "Zero Vote Entry",
      director: "Director Zero",
      score: "8.8/10",
      score_num: 8.8,
      bayesian_quality: 0.7,
      vote_count: 0,
      platforms: ["Netflix"],
      actions: [{ platform: "Netflix", launch_url: "https://netflix.com" }],
    });

    const credibleHit = makeMovie({
      id: 203,
      title: "Hi Nanna",
      director: "Director Hit",
      score: "8.1/10",
      score_num: 8.1,
      bayesian_quality: 0.79,
      vote_count: 520,
      platforms: ["Netflix"],
      actions: [{ platform: "Netflix", launch_url: "https://netflix.com" }],
    });

    const catalog = [outlier, zeroVote, credibleHit];
    const stats = computeCatalogQualityStats(catalog);

    const qaOutlier = assessMovieQualityAndOutliers(outlier, stats);
    const qaZero = assessMovieQualityAndOutliers(zeroVote, stats);
    const qaHit = assessMovieQualityAndOutliers(credibleHit, stats);

    expect(qaOutlier.isLowVoteOutlier).toBe(true);
    expect(qaZero.isLowVoteOutlier).toBe(true);
    expect(qaHit.isLowVoteOutlier).toBe(false);
    expect(qaHit.calibratedQuality).toBeGreaterThan(qaOutlier.calibratedQuality);
    expect(qaHit.calibratedQuality).toBeGreaterThan(qaZero.calibratedQuality);

    const model = buildTasteModel(
      new Map(catalog.map((m) => [m.id, m])),
      createEmptyProfileData()
    );
    const homeRanked = rankTasteHome(catalog, model, "2026-12-21", 5);
    expect(homeRanked[0].id).toBe(credibleHit.id);

    const museRanked = computeMuseDiscoveries(catalog, model, new Set(), 5);
    expect(museRanked[0].movie.id).toBe(credibleHit.id);
    const unavailablePick = museRanked.find((p) => p.movie.id === outlier.id);
    expect(unavailablePick?.availableInIndia).toBe(false);
    expect(unavailablePick?.availabilityMessage).toBe(
      "It is not available on any Indian OTT platforms right now."
    );
    expect(unavailablePick?.museReason).toBe(
      "It is not available on any Indian OTT platforms right now."
    );
  });

  it("strictly filters and attributes OTT platforms across all recommendation surfaces", () => {
    const primeMulti = makeMovie({
      id: 301,
      title: "Prime Thriller",
      genres: ["Thriller"],
      moods: ["intense"],
      platforms: ["Netflix", "Amazon Prime Video"],
      actions: [
        { platform: "Netflix", launch_url: "https://netflix.com/301" },
        { platform: "Amazon Prime Video", launch_url: "https://primevideo.com/301" },
      ],
    });
    const ahaOnly = makeMovie({
      id: 302,
      title: "Aha Drama",
      genres: ["Drama"],
      moods: ["thoughtful"],
      platforms: ["Aha"],
      actions: [{ platform: "Aha", launch_url: "https://aha.video/302" }],
    });
    const noOtt = makeMovie({
      id: 303,
      title: "No OTT Indie",
      platforms: [],
      actions: [],
    });

    const catalog = [primeMulti, ahaOnly, noOtt];
    const model = buildTasteModel(
      new Map(catalog.map((m) => [m.id, m])),
      createEmptyProfileData()
    );

    const homePrime = rankTasteHome(catalog, model, "2026-12-21", 10, {
      activePlatform: "Prime Video",
    });
    expect(homePrime.map((m) => m.id)).toEqual([301]);

    const musePrime = computeMuseDiscoveries(catalog, model, new Set(), 10, {
      activePlatform: "Prime Video",
    });
    expect(musePrime).toHaveLength(1);
    expect(musePrime[0].movie.id).toBe(301);
    expect(musePrime[0].primaryOtt).toBe("Prime Video");
    expect(musePrime[0].availableInIndia).toBe(true);

    const trendingAha = rankSurface("trending_velocity", catalog, model, {
      activePlatform: "Aha",
      dailyKey: "2026-12-21",
    });
    expect(trendingAha).toHaveLength(1);
    expect(trendingAha[0].movie.id).toBe(302);
    expect(trendingAha[0].primaryOtt).toBe("aha");
  });

  it("collects implicit local dev-mode behavioral signals and recommends matching Indian OTTs", () => {
    const thrillerPrime1 = makeMovie({
      id: 401,
      title: "Midnight Chase",
      genres: ["Thriller", "Crime"],
      moods: ["intense"],
      director: "Dir Prime",
      platforms: ["Prime Video"],
      actions: [{ platform: "Prime Video", launch_url: "https://primevideo.com/401" }],
    });
    const thrillerPrime2 = makeMovie({
      id: 402,
      title: "Silent Witness",
      genres: ["Thriller", "Mystery"],
      moods: ["intense"],
      director: "Dir Prime 2",
      platforms: ["Amazon Prime Video"],
      actions: [{ platform: "Amazon Prime Video", launch_url: "https://primevideo.com/402" }],
    });
    const comedyNetflix = makeMovie({
      id: 403,
      title: "Sunny Days",
      genres: ["Comedy"],
      moods: ["light"],
      director: "Dir Net",
      platforms: ["Netflix"],
      actions: [{ platform: "Netflix", launch_url: "https://netflix.com/403" }],
    });

    const catalog = [thrillerPrime1, thrillerPrime2, comedyNetflix];
    let profile = makeProfile();
    profile = toggleProfileListId(profile, "watchlist", thrillerPrime1.id, 1700001000000);
    profile = recordInProgress(profile, thrillerPrime1.id, "Prime Video", 1700002000000);
    profile = recordMovieOpen(profile, thrillerPrime2.id, "catalog", 1700003000000);
    profile = recordSearchEvent(profile, "thriller prime", 1700004000000);

    // Local events captured with zero DB required
    expect(profile.data.events.some((e) => e.type === "watchlist")).toBe(true);
    expect(profile.data.events.some((e) => e.type === "ott_launch")).toBe(true);
    expect(profile.data.events.some((e) => e.type === "movie_open")).toBe(true);
    expect(profile.data.events.some((e) => e.type === "search")).toBe(true);

    const model = buildTasteModel(
      new Map(catalog.map((m) => [m.id, m])),
      profile.data,
      1700005000000
    );

    // Works in developer mode even with zero star ratings
    expect(model.ratedCount).toBe(0);
    expect(model.signalCount).toBeGreaterThan(0);
    expect(model.dominantPlatform).toBe("prime");
    expect(model.dominantGenre).toBe("thriller");
    expect(model.anchorMovie?.id).toBe(thrillerPrime1.id);

    const ottRecs = recommendOttPlatforms(catalog, model, { activeLang: "te", limit: 3 });
    expect(ottRecs.length).toBeGreaterThanOrEqual(2);
    expect(ottRecs[0].key).toBe("prime");
    expect(ottRecs[0].filterValue).toBe("Prime Video");
  });
});
