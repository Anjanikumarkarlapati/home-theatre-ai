import { describe, expect, it } from "vitest";
import { filterNewThisWeekMovies, istTodayIso } from "@/lib/newThisWeek";
import type { CatalogMeta, Movie } from "@/lib/types";

function makeMovie(id: number, title: string, overrides: Partial<Movie> = {}): Movie {
  return {
    id,
    title,
    year: "2026",
    release_date: "2026-12-24",
    is_released: true,
    score: "7.6 ★",
    score_num: 7.6,
    bayesian_quality: 0.76,
    vote_count: 180,
    lang_code: "te",
    original_language: "te",
    genres: ["Drama"],
    moods: ["feel-good"],
    categories: [],
    platforms: ["Netflix"],
    actions: [
      {
        platform: "Netflix",
        launch_url: `https://www.netflix.com/in/title/${id}`,
        is_direct: true,
      },
    ],
    social: {},
    classifier: {},
    ...overrides,
  };
}

const BASE_META: CatalogMeta = {
  build_day: "2026-12-26",
  total_movies: 0,
  counts_by_lang: {},
  menu: [],
  new_arrivals: [],
  new_this_week: [],
  released_today: [],
  new_this_week_window: {
    today: "2026-12-26",
    week_start: "2026-12-20",
    window_days: 7,
    ott_verified_count: 0,
    today_count: 0,
    dubbed_count: 0,
    fallback_used: false,
  },
  classics_2000s: [],
  monthly: {},
  classifier_model: {},
};

describe("newThisWeek helper", () => {
  it("computes IST date rollover accurately at 18:30 UTC", () => {
    expect(istTodayIso(new Date("2026-12-25T18:29:00Z"))).toBe("2026-12-25");
    expect(istTodayIso(new Date("2026-12-25T18:30:00Z"))).toBe("2026-12-26");
  });

  it("keeps only OTT-verified Telugu and verified Telugu-dubbed releases ordered Today first", () => {
    const catalog = [
      makeMovie(1, "Week Original Te", { release_date: "2026-12-22" }),
      makeMovie(2, "Today OTT Drop Te", {
        release_date: "2026-10-01",
        ott_first_seen_at: "2026-12-26",
      }),
      makeMovie(3, "Today Tamil Dub", {
        release_date: "2026-12-26",
        lang_code: "ta",
        original_language: "ta",
        is_dub: true,
        dub_lang: "te",
        platforms: ["aha"],
        actions: [{ platform: "aha", launch_url: "https://www.aha.video/movie/3", is_direct: true }],
      }),
      makeMovie(4, "No OTT", { release_date: "2026-12-26", platforms: [], actions: [] }),
      makeMovie(5, "Bad HTTP URL", {
        release_date: "2026-12-26",
        actions: [{ platform: "Netflix", launch_url: "http://www.netflix.com/in/title/5" }],
      }),
      makeMovie(6, "Unrelated English", {
        release_date: "2026-12-26",
        lang_code: "en",
        original_language: "en",
      }),
      makeMovie(7, "Unreleased Future", { release_date: "2026-12-30", is_released: true }),
      makeMovie(8, "Pre 2000 Film", { release_date: "1999-01-01", year: "1999" }),
    ];

    const res = filterNewThisWeekMovies(catalog, BASE_META, { todayIso: "2026-12-26" });
    expect(res.fallbackUsed).toBe(false);
    expect(res.movies.map((m) => m.id)).toEqual([2, 3, 1]);
    expect(res.todayCount).toBe(2);
    expect(res.dubbedCount).toBe(1);
    expect(res.teluguCount).toBe(2);
    expect(res.badgesById[3]).toBe("Today");
    expect(res.badgesById[2]).toBe("Today");
    expect(res.badgesById[1]).toBe("This Week");

    // Chip filters
    expect(
      filterNewThisWeekMovies(catalog, BASE_META, { todayIso: "2026-12-26", filter: "dubbed" }).movies.map(
        (m) => m.id
      )
    ).toEqual([3]);
    expect(
      filterNewThisWeekMovies(catalog, BASE_META, { todayIso: "2026-12-26", filter: "telugu" }).movies.map(
        (m) => m.id
      )
    ).toEqual([2, 1]);
    expect(
      filterNewThisWeekMovies(catalog, BASE_META, { todayIso: "2026-12-26", filter: "today" }).movies.map(
        (m) => m.id
      )
    ).toEqual([2, 3]);
  });

  it("excludes watched, rated, disliked, and ignored titles and respects platform filter", () => {
    const catalog = [
      makeMovie(10, "Watched", { release_date: "2026-12-26" }),
      makeMovie(11, "Rated", { release_date: "2026-12-26" }),
      makeMovie(12, "Disliked", { release_date: "2026-12-26" }),
      makeMovie(13, "Ignored", { release_date: "2026-12-26" }),
      makeMovie(14, "Fresh Netflix", { release_date: "2026-12-25", platforms: ["Netflix"] }),
      makeMovie(15, "Fresh ZEE5", {
        release_date: "2026-12-25",
        platforms: ["ZEE5"],
        actions: [{ platform: "ZEE5", launch_url: "https://www.zee5.com/movies/details/15" }],
      }),
    ];

    const res = filterNewThisWeekMovies(catalog, BASE_META, {
      todayIso: "2026-12-26",
      watchedIds: new Set([10]),
      ratedIds: new Set([11]),
      dislikedIds: new Set([12]),
      ignoredIds: new Set([13]),
    });
    expect(res.movies.map((m) => m.id)).toEqual([14, 15]);

    const zeeOnly = filterNewThisWeekMovies(catalog, BASE_META, {
      todayIso: "2026-12-26",
      activePlatform: "ZEE5",
    });
    expect(zeeOnly.movies.map((m) => m.id)).toEqual([15]);
  });

  it("collapses synthetic duplicate entries and avoids fake badges during fallback", () => {
    const catalog = [
      makeMovie(1496785, "Aadarsha Kutumbam House No 47", { release_date: "2026-11-12", ott_first_seen_at: "2026-11-12" }),
      makeMovie(9000041, "Aadarsha Kutumbam House No 4", { release_date: "2026-11-12", ott_first_seen_at: "2026-11-12" }),
      makeMovie(200, "Older Drop", { release_date: "2026-10-10", ott_first_seen_at: "2026-10-10" }),
    ];

    const res = filterNewThisWeekMovies(catalog, BASE_META, { todayIso: "2026-12-26" });
    expect(res.fallbackUsed).toBe(true);
    expect(res.movies.map((m) => m.id)).toEqual([1496785, 200]);
    expect(res.todayCount).toBe(0);
    expect(res.thisWeekCount).toBe(0);
    expect(res.badgesById).toEqual({});
  });
});
