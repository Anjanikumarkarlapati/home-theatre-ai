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

  it("builds streaming OTT search URLs using bare movie title without year", () => {
    expect(buildFallbackOttUrl("Netflix", "Interstellar", "2014")).toBe(
      "https://www.netflix.com/search?q=Interstellar"
    );
    expect(buildFallbackOttUrl("Prime Video", "K.G.F: Chapter 2", "2022")).toBe(
      "https://www.primevideo.com/search/ref=atv_nb_sr?phrase=K.G.F%3A%20Chapter%202"
    );
    expect(buildFallbackOttUrl("JioHotstar", "Hi Nanna", "2023")).toBe(
      "https://www.hotstar.com/in/explore?search_query=Hi%20Nanna"
    );
    // YouTube trailer search keeps year for accuracy
    expect(buildFallbackOttUrl("YouTube", "Hi Nanna", "2023")).toContain("2023");
  });

  it("enforces an explicit scheme allowlist on tv_url deep links", () => {
    expect(isSafeTvDeepLink("netflix://title/123")).toBe(true);
    expect(isSafeTvDeepLink("https://www.netflix.com/watch/123")).toBe(true);
    expect(isSafeTvDeepLink("javascript:alert(1)")).toBe(false);
    expect(isSafeTvDeepLink("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeTvDeepLink("file:///etc/passwd")).toBe(false);

    const unsafeTv = sampleMovie({
      platforms: ["Netflix"],
      actions: [
        {
          platform: "Netflix",
          launch_url: "https://www.netflix.com/title/81476453",
          tv_url: "javascript:alert(1)",
        },
      ],
    });
    expect(resolveMovieOttActions(unsafeTv)[0]?.tv_url).toBe(
      "https://www.netflix.com/title/81476453"
    );
  });
});
