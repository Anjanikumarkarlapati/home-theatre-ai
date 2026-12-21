import { describe, expect, it } from "vitest";
import {
  buildFallbackOttUrl,
  FILTER_PLATFORMS,
  isSafeHttpsUrl,
  isSafeTvDeepLink,
  matchPlatformFilter,
  normalizeOttKey,
  resolveMovieOttActions,
  resolveTrailerUrl,
} from "../lib/ottPlatforms";
import { launchOttDeepLink, normalizeTvKey } from "../lib/tvBridge";
import type { Movie } from "../lib/types";

function sampleMovie(overrides: Partial<Movie> = {}): Movie {
  return {
    id: 1001,
    title: "Kalki 2898 AD",
    year: "2024",
    is_released: true,
    score: "8.1 / 10",
    bayesian_quality: 0.8,
    lang_code: "te",
    genres: ["Sci-Fi", "Action"],
    moods: ["adventure"],
    categories: ["adventure"],
    platforms: ["Amazon Prime Video", "Netflix"],
    actions: [
      {
        platform: "Amazon Prime Video",
        package: "com.amazon.amazonvideo.livingroom",
        launch_url: "https://app.primevideo.com/detail?gti=test",
        tv_url: "https://app.primevideo.com/detail?gti=test",
        is_direct: true,
      },
    ],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("ottPlatforms registry, alias matching, and redirection", () => {
  it("normalizes platform aliases so Prime Video matches Amazon Prime Video", () => {
    expect(normalizeOttKey("Amazon Prime Video")).toBe("prime");
    expect(normalizeOttKey("Prime Video")).toBe("prime");
    expect(normalizeOttKey("Disney+ Hotstar")).toBe("jiohotstar");
    expect(normalizeOttKey("JioHotstar")).toBe("jiohotstar");
    expect(normalizeOttKey("aha")).toBe("aha");
    expect(normalizeOttKey("Sun NXT")).toBe("sunnxt");
    expect(normalizeOttKey("ETV Win")).toBe("etvwin");

    expect(matchPlatformFilter(["Amazon Prime Video"], "Prime Video")).toBe(true);
    expect(matchPlatformFilter(["Amazon Prime Video"], "Netflix")).toBe(false);
    expect(matchPlatformFilter(["JioHotstar"], "Hotstar")).toBe(true);
    expect(matchPlatformFilter([], "ALL")).toBe(true);
    expect(FILTER_PLATFORMS).toContain("Prime Video");
    expect(FILTER_PLATFORMS).toContain("Sun NXT");
  });

  it("resolves all direct actions plus safe https fallback URLs for listed platforms", () => {
    const movie = sampleMovie();
    const actions = resolveMovieOttActions(movie);
    expect(actions.length).toBe(2);
    expect(actions[0].key).toBe("prime");
    expect(actions[0].is_direct).toBe(true);
    expect(actions[0].launch_url).toBe("https://app.primevideo.com/detail?gti=test");

    expect(actions[1].key).toBe("netflix");
    expect(actions[1].is_direct).toBe(false);
    expect(actions[1].launch_url).toMatch(/^https:\/\/www\.netflix\.com\/search\?q=/);
    expect(actions[1].package).toBe("com.netflix.ninja");
  });

  it("blocks unsafe javascript: URLs, embedded credentials, and non-allowlisted TV schemes", () => {
    const badMovie = sampleMovie({
      platforms: ["aha"],
      actions: [{ platform: "aha", launch_url: "javascript:alert(1)", tv_url: "vbscript:msgbox(1)" }],
      trailer_url: "javascript:void(0)",
    });
    const actions = resolveMovieOttActions(badMovie);
    expect(actions[0].launch_url).toMatch(/^https:\/\/www\.aha\.video\/search\?q=/);
    expect(actions[0].tv_url).toMatch(/^https:\/\/www\.aha\.video\/search\?q=/);
    expect(launchOttDeepLink("aha", undefined, undefined, "javascript:alert(1)")).toBe(false);
    expect(isSafeHttpsUrl("https://user:pass@example.com/watch")).toBe(false);
    expect(isSafeTvDeepLink("hotstar://content/123")).toBe(true);
    expect(isSafeTvDeepLink("sunnxt://deeplink/123")).toBe(true);
    expect(isSafeTvDeepLink("file:///etc/passwd")).toBe(false);
    expect(isSafeTvDeepLink("http://example.com")).toBe(false);

    const trailer = resolveTrailerUrl(badMovie);
    expect(trailer).toMatch(/^https:\/\/www\.youtube\.com\/results\?search_query=/);
    expect(buildFallbackOttUrl("ZEE5", "RRR", "2022")).toMatch(/^https:\/\/www\.zee5\.com\/search/);
  });

  it("recognizes Samsung Tizen Return (10009) and LG webOS Back (461)", () => {
    expect(normalizeTvKey("Unknown", 10009)).toEqual({ type: "back" });
    expect(normalizeTvKey("Unknown", 461)).toEqual({ type: "back" });
  });
});
