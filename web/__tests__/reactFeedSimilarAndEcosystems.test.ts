import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildClientEmbeddingStore,
  computeAnchorSemanticBoosts,
  computeUserCentroidSemanticBoosts,
} from "@/lib/clientEmbeddings";
import { retrieveRelevantUserReactions } from "@/lib/decisionClient";
import { detectDevicePlatform, getPlatformCapabilities } from "@/lib/platformAdapter";
import { rankSimilarMovies } from "@/lib/similarMovies";
import { buildTasteModel, extractMultiInterestClusters, rankTasteHome } from "@/lib/tasteEngine";
import type { Movie } from "@/lib/types";

function mkMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    score: "8.1",
    score_num: 8.1,
    bayesian_quality: 7.9,
    vote_count: 1200,
    runtime: 145,
    lang_code: "te",
    original_language: "te",
    genres: ["Action", "Drama"],
    moods: ["epic"],
    director: "S. S. Rajamouli",
    cast: "Prabhas, Rana Daggubati",
    overview: "An epic cinematic journey.",
    why: "Acclaimed blockbuster.",
    platforms: ["Netflix"],
    keywords: ["mythology", "epic", "action"],
    is_released: true,
    poster_url: "",
    backdrop_url: "",
    trailer_url: "",
    release_date: "2024-05-01",
    ott_access: "Stream",
    categories: [],
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("Client int8 Embeddings & Similar Prediction Wiring", () => {
  it("computes accurate cosine boosts for anchor movies and user centroids while excluding negatives", () => {
    const dims = 4;
    // Unit-ish int8 vectors: id=100 aligns with id=101, orthogonal to id=102, opposite to id=103
    const data = new Int8Array([
      127, 0, 0, 0, // id=100
      120, 41, 0, 0, // id=101 (cos ~ 0.945)
      0, 127, 0, 0, // id=102 (cos = 0)
      -127, 0, 0, 0, // id=103 (cos = -1)
    ]);
    const store = buildClientEmbeddingStore([100, 101, 102, 103], dims, data);
    expect(store).not.toBeNull();

    const anchorBoosts = computeAnchorSemanticBoosts(store, 100, 0.25);
    expect(anchorBoosts[101]).toBeGreaterThan(0.85);
    expect(anchorBoosts[102]).toBeUndefined();
    expect(anchorBoosts[103]).toBeUndefined();
    expect(anchorBoosts[100]).toBeUndefined();

    const centroidBoosts = computeUserCentroidSemanticBoosts(
      store,
      [{ id: 100, weight: 1.0 }],
      new Set([103]),
      0.2
    );
    expect(centroidBoosts[101]).toBeGreaterThan(0.85);
    expect(centroidBoosts[103]).toBeUndefined();
  });

  it("SimilarPodiumView wires both offline client embeddings and /api/similar semanticBoostById", () => {
    const podiumSrc = fs.readFileSync(
      path.resolve(__dirname, "../components/SimilarPodiumView.tsx"),
      "utf-8"
    );
    expect(podiumSrc).toContain("loadClientEmbeddings");
    expect(podiumSrc).toContain("computeAnchorSemanticBoosts");
    expect(podiumSrc).toContain("data.semanticBoostById");
    expect(podiumSrc).toContain("semanticBoostById: mergedSemanticBoosts");
  });

  it("rankSimilarMovies lifts semantically aligned candidates when semanticBoostById is supplied", () => {
    const anchor = mkMovie({
      id: 1,
      title: "Anchor Film",
      genres: ["Thriller"],
      moods: ["tense"],
      director: "Dir A",
      cast: "Actor A",
      keywords: ["heist"],
    });
    const lexicalOnly = mkMovie({
      id: 2,
      title: "Lexical Twin",
      genres: ["Thriller"],
      moods: ["tense"],
      director: "Dir B",
      cast: "Actor B",
      keywords: ["heist"],
    });
    const semanticMatch = mkMovie({
      id: 3,
      title: "Semantic Soulmate",
      genres: ["Thriller"],
      moods: ["tense"],
      director: "Dir C",
      cast: "Actor C",
      keywords: ["conspiracy"],
    });
    const withoutSem = rankSimilarMovies(anchor, [anchor, lexicalOnly, semanticMatch], "all", new Set(), 5);
    const withSem = rankSimilarMovies(anchor, [anchor, lexicalOnly, semanticMatch], "all", new Set(), 5, {
      semanticBoostById: { 3: 0.98, 2: 0.1 },
    });
    expect(withoutSem[0]?.movie.id).toBe(2);
    expect(withSem[0]?.movie.id).toBe(3);
  });
});

describe("ReACT AUBR User-Reaction Harness & Multi-Interest Custom For You Feed", () => {
  it("retrieves candidate-relevant positive & negative user reactions without leaking irrelevant noise", () => {
    const cands = [
      mkMovie({ id: 201, title: "Kalki 2898 AD", genres: ["Sci-Fi", "Action"], director: "Nag Ashwin" }),
      mkMovie({ id: 202, title: "Salaar", genres: ["Action", "Thriller"], director: "Prashanth Neel" }),
    ];
    const loved1 = mkMovie({ id: 10, title: "RRR", genres: ["Action", "Drama"], director: "S. S. Rajamouli" });
    const loved2 = mkMovie({ id: 11, title: "Mahanati", genres: ["Drama"], director: "Nag Ashwin" });
    const disliked1 = mkMovie({ id: 12, title: "Adipurush", genres: ["Action", "Fantasy"], director: "Om Raut" });

    const byId = new Map<number, Movie>([
      [10, loved1],
      [11, loved2],
      [12, disliked1],
    ]);

    const { anchors, summary } = retrieveRelevantUserReactions({
      candidates: cands,
      ratings: { 10: 5, 11: 5, 12: 1 },
      likes: [10],
      dislikes: [12],
      moviesById: byId,
    });

    expect(anchors.some((a) => a.title === "RRR" && a.sentiment === "loved")).toBe(true);
    expect(anchors.some((a) => a.title === "Mahanati" && a.director === "Nag Ashwin")).toBe(true);
    expect(anchors.some((a) => a.title === "Adipurush" && a.sentiment === "disliked")).toBe(true);
    expect(summary).toContain("User Loved/Liked:");
    expect(summary).toContain("User Disliked/Rejected:");
    expect(summary.length).toBeLessThanOrEqual(1200);
  });

  it("extractMultiInterestClusters & rankTasteHome serve multi-genre users with zero disliked/pre-2000 leakage", () => {
    const likedAction = mkMovie({ id: 1, title: "Action Hit", genres: ["Action", "Thriller"], moods: ["adrenaline"] });
    const likedScifi = mkMovie({ id: 2, title: "Sci-Fi Hit", genres: ["Sci-Fi", "Mystery"], moods: ["mind_bending"] });
    const dislikedHorror = mkMovie({ id: 3, title: "Bad Horror", genres: ["Horror"], moods: ["scary"] });

    const candAction = mkMovie({ id: 101, title: "New Action", genres: ["Action"], moods: ["adrenaline"], director: "D1" });
    const candScifi = mkMovie({ id: 102, title: "New Sci-Fi", genres: ["Sci-Fi"], moods: ["mind_bending"], director: "D2" });
    const pre2000 = mkMovie({ id: 103, title: "Old 1995", year: "1995", genres: ["Action"], director: "D3" });

    const catalog = [likedAction, likedScifi, dislikedHorror, candAction, candScifi, pre2000];
    const byId = new Map<number, Movie>(catalog.map((m) => [m.id, m]));
    const model = buildTasteModel(byId, {
      likes: [1, 2],
      dislikes: [3],
      ratings: { 1: 5, 2: 5, 3: 1 },
      ratingTs: {},
      events: [],
      watched: [],
      watchlist: [],
      ignored: [],
      inProgress: [],
      customItems: [],
      pendingShares: [],
      addons: [],
    });

    const clusters = extractMultiInterestClusters(model, 3);
    expect(clusters.length).toBeGreaterThanOrEqual(2);

    const feed = rankTasteHome(catalog, model, "2026-12-30", 10, {
      activeLang: "te",
      semanticBoostById: { 102: 0.95 },
    });
    const ids = feed.map((m) => m.id);
    expect(ids).toContain(101);
    expect(ids).toContain(102);
    expect(ids).not.toContain(3);
    expect(ids).not.toContain(103);
  });
});

describe("Cross-TV & Multi-Ecosystem Detection Parity (12+ Platforms)", () => {
  const cases: Array<[string, string, boolean]> = [
    ["Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36", "tizen", true],
    ["Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36", "webos", true],
    ["Mozilla/5.0 (Linux; Android 11; AFTMM Build/NS6294) AppleWebKit/537.36", "fire_tv", true],
    ["Mozilla/5.0 (Linux; Android 12; Chromecast Build/STTE) CrKey/1.56", "android_tv", true],
    ["Mozilla/5.0 (Linux; Android 14; Sabrina Build/UP1A) GoogleTV", "android_tv", true],
    ["AppleTV14,1/17.4 tvOS", "tvos", true],
    ["Roku/DVP-12.5 (12.5.0.4178-CR)", "roku_tv", true],
    ["Mozilla/5.0 (Linux; VIDAA 6.0; Hisense)", "vidaa_tv", true],
    ["Mozilla/5.0 (X11; Linux armv7l) SmartCast/4.0 Vizio", "smart_tv", true],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Safari/604.1", "ios", false],
    ["Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile", "android", false],
    // Negative test: "after" or "craft" in UA must NOT falsely trigger fire_tv!
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) CraftBrowser/1.0 AfterDark/2.0", "desktop", false],
  ];

  it.each(cases)("detects %s -> %s (isTenFootTv=%s)", (ua, expectedPlatform, expectedTv) => {
    expect(detectDevicePlatform(ua)).toBe(expectedPlatform);
    expect(getPlatformCapabilities({ userAgent: ua }).isTenFootTv).toBe(expectedTv);
  });
});
