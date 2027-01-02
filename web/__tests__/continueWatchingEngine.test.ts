import { describe, expect, it } from "vitest";
import {
  buildContinueWatchingRail,
  mergeInProgressWithHlc,
  removeContinueWatchingEntry,
} from "@/lib/continueWatchingEngine";
import { createDefaultPrimaryProfile, createEmptyProfileData } from "@/lib/profileStore";
import { buildTasteModel, rankSurface } from "@/lib/tasteEngine";
import type { Movie, ProfileData } from "@/lib/types";

function mkMovie(id: number, title: string, platforms: string[] = ["Netflix"], year = "2024"): Movie {
  return {
    id,
    title,
    year,
    is_released: true,
    score: "8.2",
    score_num: 8.2,
    bayesian_quality: 7.9,
    vote_count: 1000,
    runtime: 132,
    lang_code: "te",
    original_language: "te",
    genres: ["Thriller", "Drama"],
    moods: ["tense"],
    categories: ["thriller"],
    platforms,
    actions: [],
    social: {},
    classifier: {},
  };
}

describe("continueWatchingEngine", () => {
  const NOW = 1_767_200_000_000;
  const DAY = 86_400_000;

  it("keeps watchlisted and positively rated movies visible in Continue Watching while excluding watched/disliked/ignored/<=2★ and >30d stale launches", () => {
    const mWatchlisted = mkMovie(101, "Watchlisted Thriller", ["Prime Video"]);
    const mHighRated = mkMovie(102, "Rewatch 5-Star Gem", ["Netflix"]);
    const mWatched = mkMovie(103, "Finished Movie", ["JioHotstar"]);
    const mDisliked = mkMovie(104, "Disliked Movie", ["Aha"]);
    const mLowRated = mkMovie(105, "2-Star Drop", ["Netflix"]);
    const mStale = mkMovie(106, "Stale 40d Launch", ["Netflix"]);
    const catalog = [mWatchlisted, mHighRated, mWatched, mDisliked, mLowRated, mStale];

    const data: ProfileData = {
      ...createEmptyProfileData(),
      watchlist: [101],
      ratings: { "102": 5, "105": 2 },
      watched: [103],
      dislikes: [104],
      inProgress: [
        { movie_id: 101, platform: "Prime Video", launched_at: NOW - 2 * DAY },
        { movie_id: 102, platform: "Netflix", launched_at: NOW - 1 * DAY },
        { movie_id: 103, platform: "JioHotstar", launched_at: NOW - 1 * DAY },
        { movie_id: 104, platform: "Aha", launched_at: NOW - 1 * DAY },
        { movie_id: 105, platform: "Netflix", launched_at: NOW - 1 * DAY },
        { movie_id: 106, platform: "Netflix", launched_at: NOW - 40 * DAY },
      ],
    };

    const cards = buildContinueWatchingRail(catalog, data, { nowMs: NOW });
    expect(cards.map((c) => c.movie.id)).toEqual([102, 101]);
    expect(cards[0].primaryOtt).toBe("Netflix");
    expect(cards[0].reason).toBe("Resume on Netflix");
    expect(cards[1].primaryOtt).toBe("Prime Video");
    expect(cards[1].reason).toBe("Resume on Prime Video");

    // Also verify rankSurface(..., "continue_watching", ...) no longer drops watchlisted items
    const model = buildTasteModel(new Map(catalog.map((m) => [m.id, m])), data);
    expect(model.excludedIds.has(101)).toBe(true); // Still excluded from discovery rails
    const surfCards = rankSurface("continue_watching", catalog, model, {
      dailyKey: "2026-12-31",
      inProgressIds: [101, 102, 103, 104],
      inProgressEntries: data.inProgress,
      profileData: data,
      nowMs: NOW,
    });
    expect(surfCards.map((c) => c.movie.id)).toEqual([102, 101]);
  });

  it("merges local and remote inProgress deterministically by latest launched_at and drops terminal exclusions", () => {
    const merged = mergeInProgressWithHlc(
      [
        { movie_id: 201, platform: "Netflix", launched_at: NOW - 5 * DAY },
        { movie_id: 202, platform: "Aha", launched_at: NOW - 2 * DAY },
      ],
      [
        { movie_id: 201, platform: "Prime Video", launched_at: NOW - 1 * DAY },
        { movie_id: 203, platform: "JioHotstar", launched_at: NOW - 3 * DAY },
      ],
      new Set([202]),
      { nowMs: NOW }
    );
    expect(merged.map((e) => e.movie_id)).toEqual([201, 203]);
    expect(merged[0].platform).toBe("Prime Video");
  });

  it("removeContinueWatchingEntry removes entry cleanly and optionally marks watched", () => {
    const profile = createDefaultPrimaryProfile();
    profile.data.inProgress = [
      { movie_id: 301, platform: "Netflix", launched_at: NOW - DAY },
      { movie_id: 302, platform: "Aha", launched_at: NOW - 2 * DAY },
    ];
    const updated = removeContinueWatchingEntry(profile, 301, true, NOW);
    expect(updated.data.inProgress?.map((e) => e.movie_id)).toEqual([302]);
    expect(updated.data.watched).toContain(301);
  });
});
