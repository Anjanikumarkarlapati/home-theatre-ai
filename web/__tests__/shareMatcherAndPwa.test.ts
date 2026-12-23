import { describe, expect, it } from "vitest";
import manifest from "../app/manifest";
import { generateQrMatrix, qrMatrixToSvgPath } from "../lib/qrSvg";
import {
  extractAndValidateSharePayload,
  matchSharePayloadToCatalog,
} from "../lib/shareMatcher";
import type { Movie } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    score: "8.0",
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    is_released: true,
    genres: ["Drama"],
    moods: [],
    categories: [],
    platforms: ["Netflix"],
    overview: "",
    director: "",
    cast: "",
    actions: [],
    social: {},
    classifier: {},
    bayesian_quality: 0.8,
    ...overrides,
  };
}

const SAMPLE_CATALOG: Movie[] = [
  makeMovie({
    id: 5001,
    title: "Manjummel Boys",
    year: "2024",
    lang_code: "te",
    original_language: "ml",
    audio_languages: ["ml", "te"],
    is_dubbed: true,
    genres: ["Thriller", "Adventure", "Drama"],
    director: "Chidambaram",
    cast: "Soubin Shahir, Sreenath Bhasi",
    bayesian_quality: 0.86,
  }),
  makeMovie({
    id: 5002,
    title: "Premalu",
    year: "2024",
    lang_code: "te",
    original_language: "ml",
    audio_languages: ["ml", "te"],
    is_dubbed: true,
    genres: ["Romance", "Comedy"],
    director: "Girish A. D.",
    cast: "Naslen, Mamitha Baiju",
    bayesian_quality: 0.82,
  }),
  makeMovie({
    id: 5003,
    title: "Drishyam",
    year: "2014",
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    genres: ["Thriller", "Crime", "Drama"],
    bayesian_quality: 0.84,
  }),
  makeMovie({
    id: 5004,
    title: "Drishyam 2",
    year: "2021",
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    genres: ["Thriller", "Crime", "Drama"],
    bayesian_quality: 0.85,
  }),
];

describe("Social share payload validation & matching pipeline", () => {
  it("extracts shared Instagram/X/YouTube URLs from Android `text` field and enforces HTTPS allowlist", () => {
    const androidShare = extractAndValidateSharePayload({
      text: "Must watch Manjummel Boys 2024! https://www.instagram.com/reel/C8x12ab/?igsh=abc",
    });
    expect(androidShare.ok).toBe(true);
    expect(androidShare.sourcePlatform).toBe("instagram");
    expect(androidShare.url).toContain("https://www.instagram.com/reel/C8x12ab/");
    expect(androidShare.clueText).toContain("Manjummel Boys");

    // Rejects disallowed hosts and http:// URLs
    const badHost = extractAndValidateSharePayload({
      url: "https://evil.example.com/reel/123",
      text: "Manjummel Boys",
    });
    expect(badHost.ok).toBe(false);

    const insecureHttp = extractAndValidateSharePayload({
      url: "http://instagram.com/reel/C8x12ab/",
    });
    expect(insecureHttp.ok).toBe(false);

    // Rejects oversized payloads (> 1000 chars)
    const oversized = extractAndValidateSharePayload({
      url: "https://x.com/user/status/123456",
      text: "a".repeat(1005),
    });
    expect(oversized.ok).toBe(false);
  });

  it("routes high-confidence matches to auto_add (>=0.80), uncertain to confirm (0.40-0.79), and bare links to pending (<0.40)", () => {
    // High confidence -> auto_add
    const highPayload = extractAndValidateSharePayload({
      text: "Watch Manjummel Boys (2024) https://www.instagram.com/reel/C8x12ab/",
    });
    const highRes = matchSharePayloadToCatalog(highPayload, SAMPLE_CATALOG);
    expect(highRes.tier).toBe("auto_add");
    expect(highRes.topMatch?.movie.id).toBe(5001);
    expect(highRes.bestConfidence).toBeGreaterThanOrEqual(0.8);

    // Uncertain / partial match -> confirm
    const partialPayload = extractAndValidateSharePayload({
      text: "Check out this crazy Premaluu clip https://x.com/filmclub/status/999111",
    });
    const partialRes = matchSharePayloadToCatalog(partialPayload, SAMPLE_CATALOG);
    expect(partialRes.tier).toBe("confirm");
    expect(partialRes.candidates[0]?.movie.id).toBe(5002);

    // Bare opaque Instagram Reel URL with zero text clue -> pending (never fabricates a match)
    const barePayload = extractAndValidateSharePayload({
      url: "https://www.instagram.com/reel/C8x12ab/",
    });
    const bareRes = matchSharePayloadToCatalog(barePayload, SAMPLE_CATALOG);
    expect(bareRes.tier).toBe("pending");
    expect(bareRes.candidates).toHaveLength(0);
  });

  it("rejects non-movie Instagram Reels, YouTube Shorts, and generic word collisions without false positives", () => {
    const catalogWithGenericTitles: Movie[] = [
      ...SAMPLE_CATALOG,
      makeMovie({
        id: 5005,
        title: "Love",
        year: "2020",
        lang_code: "te",
        original_language: "te",
        audio_languages: ["te"],
        genres: ["Romance"],
      }),
      makeMovie({
        id: 5006,
        title: "Life",
        year: "2017",
        lang_code: "en",
        original_language: "en",
        audio_languages: ["en"],
        genres: ["Science Fiction"],
      }),
    ];

    // 1. Lifestyle/GRWM/workout Reel -> rejected_non_movie
    const grwmReel = extractAndValidateSharePayload({
      text: "GRWM morning workout routine love my life #reelsinstagram #fyp #viral https://www.instagram.com/reel/AbCd123/",
    });
    const grwmRes = matchSharePayloadToCatalog(grwmReel, catalogWithGenericTitles);
    expect(grwmRes.tier).toBe("rejected_non_movie");
    expect(grwmRes.candidates).toHaveLength(0);

    // 2. Cooking recipe Reel -> rejected_non_movie
    const recipeReel = extractAndValidateSharePayload({
      text: "Quick paneer butter masala recipe in 10 mins #cooking #reels https://www.instagram.com/reel/Food99/",
    });
    const recipeRes = matchSharePayloadToCatalog(recipeReel, catalogWithGenericTitles);
    expect(recipeRes.tier).toBe("rejected_non_movie");
    expect(recipeRes.candidates).toHaveLength(0);

    // 3. Pure generic Reel/viral hashtag noise -> rejected_non_movie
    const hashtagNoise = extractAndValidateSharePayload({
      text: "Check out this viral instagram reel #fyp #trending #instareels https://www.instagram.com/reel/Noise88/",
    });
    const hashtagRes = matchSharePayloadToCatalog(hashtagNoise, catalogWithGenericTitles);
    expect(hashtagRes.tier).toBe("rejected_non_movie");

    // 4. YouTube Shorts prank meme clip -> rejected_non_movie
    const prankShort = extractAndValidateSharePayload({
      text: "Funny meme prank compilation #shorts #viral https://www.youtube.com/shorts/Prank123",
    });
    const prankRes = matchSharePayloadToCatalog(prankShort, catalogWithGenericTitles);
    expect(prankRes.tier).toBe("rejected_non_movie");
  });

  it("improves genuine movie accuracy using Indian phonetic typo normalization and year/cast corroboration", () => {
    const manjumelTypo = extractAndValidateSharePayload({
      text: "Must watch Manjumel Boys thriller on Hotstar https://www.instagram.com/reel/C8x12ab/",
    });
    const manjumelRes = matchSharePayloadToCatalog(manjumelTypo, SAMPLE_CATALOG);
    expect(["auto_add", "confirm"]).toContain(manjumelRes.tier);
    expect(manjumelRes.topMatch?.movie.id).toBe(5001);

    const drishiyamTypo = extractAndValidateSharePayload({
      text: "Drishiyam (2014) mind-blowing twist ending movie https://x.com/cinephile/status/888222",
    });
    const drishiyamRes = matchSharePayloadToCatalog(drishiyamTypo, SAMPLE_CATALOG);
    expect(["auto_add", "confirm"]).toContain(drishiyamRes.tier);
    expect(drishiyamRes.topMatch?.movie.id).toBe(5003);
  });
});

describe("PWA Web Share Target manifest & QR SVG generator", () => {
  it("exports valid standalone PWA manifest with share_target and 192/512 icons", () => {
    const m = manifest() as Record<string, unknown>;
    expect(m.display).toBe("standalone");
    const icons = (m.icons as Array<{ sizes?: string }>) || [];
    expect(icons.some((i) => i.sizes === "192x192")).toBe(true);
    expect(icons.some((i) => i.sizes === "512x512")).toBe(true);

    const shareTarget = m.share_target as {
      action: string;
      method: string;
      params: { title: string; text: string; url: string };
    };
    expect(shareTarget).toBeDefined();
    expect(shareTarget.method).toBe("GET");
    expect(shareTarget.action).toMatch(/\/share\/$/);
    expect(shareTarget.params).toEqual({ title: "title", text: "text", url: "url" });
  });

  it("generates a scannable QR matrix with valid finder patterns and non-empty SVG path", () => {
    const qr = generateQrMatrix("https://example.github.io/home-theatre-ai/remote/?code=AB12CD");
    expect(qr.size).toBeGreaterThanOrEqual(29);
    // Top-left 7x7 finder corners must be dark
    expect(qr.modules[0][0]).toBe(true);
    expect(qr.modules[0][6]).toBe(true);
    expect(qr.modules[6][0]).toBe(true);
    expect(qr.modules[3][3]).toBe(true);
    const svgPath = qrMatrixToSvgPath(qr, 2);
    expect(svgPath.length).toBeGreaterThan(200);
  });
});
