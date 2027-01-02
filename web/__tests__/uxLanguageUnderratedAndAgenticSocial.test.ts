import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  filterNewThisWeekMovies,
  getNewThisWeekRailCopy,
} from "../lib/newThisWeek";
import { buildUnderratedGemsRail } from "../lib/underratedGems";
import {
  fitConformalQuantile,
  fuseModalEvidenceDempsterShafer,
  reciprocalRankFuseCandidates,
  runAgenticSocialPredictor,
  type ModalityCandidateEvidence,
} from "../lib/server/agenticSocialPredictor";
import type { CatalogMeta, Movie } from "../lib/types";

const WEB_ROOT = resolve(__dirname, "..");

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    release_date: "2024-06-15",
    is_released: true,
    lang_code: "te",
    original_language: "te",
    is_dub: false,
    score: "7.9 ★",
    score_num: 7.9,
    bayesian_quality: 0.78,
    vote_count: 140,
    genres: ["Drama", "Thriller"],
    moods: ["Gripping"],
    director: "Test Director",
    actors: ["Actor A", "Actor B"],
    platforms: ["Netflix"],
    actions: [
      {
        platform: "Netflix",
        launch_url: "https://www.netflix.com/title/80000001",
        is_direct: true,
      },
    ],
    poster: "https://image.tmdb.org/t/p/w500/test.jpg",
    backdrop: "https://image.tmdb.org/t/p/w780/test_bg.jpg",
    ...overrides,
  } as Movie;
}

describe("Minimalistic Logo & Age-Inclusive Meta/Netflix UI Polish", () => {
  it("ships a clean, minimalistic CineQ SVG mark with <= 5 geometric primitives", () => {
    const svg = readFileSync(resolve(WEB_ROOT, "public/logo.svg"), "utf-8");
    expect(svg).toContain('aria-label="CineQ"');
    expect(svg).toContain("#E6B84C");
    expect(svg).not.toContain("<linearGradient");
    const shapeMatches = svg.match(/<(rect|circle|path|line|polygon)\b/g) || [];
    expect(shapeMatches.length).toBeGreaterThanOrEqual(2);
    expect(shapeMatches.length).toBeLessThanOrEqual(5);
  });

  it("exposes one-tap Reading Comfort text scale toggle and age-inclusive CSS tokens", () => {
    const pageSrc = readFileSync(resolve(WEB_ROOT, "app/page.tsx"), "utf-8");
    const css = readFileSync(resolve(WEB_ROOT, "app/globals.css"), "utf-8");
    const modalSrc = readFileSync(resolve(WEB_ROOT, "components/MovieDetailModal.tsx"), "utf-8");
    const topNavSrc = readFileSync(resolve(WEB_ROOT, "components/TopNavBar.tsx"), "utf-8");
    expect(pageSrc).toContain('id="ht-text-scale-toggle"');
    expect(pageSrc).toContain('id="section-underrated_gems"');
    expect(pageSrc).toContain("getNewThisWeekRailCopy");
    // Stale date/telemetry subtitles must not appear on Just Added
    expect(pageSrc).not.toContain("modern OTT releases");
    expect(css).toContain('[data-text-scale="easy"]');
    expect(css).toContain("text-wrap: balance;");
    expect(css).toContain("@media (pointer: coarse)");
    // Smart TV 10-foot UI & D-pad navigation invariants
    expect(css).toContain(".ht-tv-mode .ht-card-quick-action");
    expect(css).toContain(".ht-tv-mode .ht-rail-subtitle");
    expect(modalSrc).toContain("moveSpatialFocus");
    expect(modalSrc).toContain("isTvBackKeyEvent");
    expect(topNavSrc).toContain('id="ht-tv-remote-hints"');
  });

  it("uses clean, timeless editorial copy for New This Week without stale Updated IST dates", () => {
    const res = filterNewThisWeekMovies([], null, { todayIso: "2026-12-27" });
    const teCopy = getNewThisWeekRailCopy("te", res);
    expect(teCopy.subtitle).not.toContain("Updated ");
    expect(teCopy.subtitle).not.toContain("IST");
    expect(teCopy.subtitle).not.toContain("OTT-verified");
    expect(teCopy.modalSubtitle).not.toContain("Updated ");
  });
});

describe("Language-Adaptive New This Week Rail (Default: Telugu)", () => {
  const today = "2026-12-27";
  const catalog: Movie[] = [
    makeMovie({
      id: 101,
      title: "Telugu Friday Premiere",
      lang_code: "te",
      original_language: "te",
      release_date: "2026-12-27",
      ott_first_seen_at: "2026-12-27",
    }),
    makeMovie({
      id: 102,
      title: "Malayalam Thriller Telugu Dub",
      lang_code: "te",
      original_language: "ml",
      is_dub: true,
      dub_lang: "te",
      categories: ["telugu_dubbed"],
      release_date: "2026-12-25",
      ott_first_seen_at: "2026-12-25",
    }),
    makeMovie({
      id: 103,
      title: "Hindi Weekend Drop",
      lang_code: "hi",
      original_language: "hi",
      release_date: "2026-12-26",
      ott_first_seen_at: "2026-12-26",
    }),
    makeMovie({
      id: 104,
      title: "English Holiday Drop",
      lang_code: "en",
      original_language: "en",
      release_date: "2026-12-27",
      ott_first_seen_at: "2026-12-27",
    }),
  ];

  it("defaults to Telugu & Telugu-Dubbed and excludes unrelated Hindi/English titles", () => {
    const res = filterNewThisWeekMovies(catalog, null, { todayIso: today });
    const copy = getNewThisWeekRailCopy(res.activeLang, res);
    expect(res.activeLang).toBe("te");
    expect(copy.title).toBe("New This Week · Telugu & Dubbed");
    expect(res.movies.map((m) => m.id)).toEqual([101, 102]);
    expect(copy.chips.map((c) => c.id)).toContain("telugu");
    expect(copy.chips.map((c) => c.id)).toContain("dubbed");
  });

  it("switches dynamically to Hindi, English, and All Languages with tailored titles & chips", () => {
    const hiRes = filterNewThisWeekMovies(catalog, null, { activeLang: "hi", todayIso: today });
    const hiCopy = getNewThisWeekRailCopy("hi", hiRes);
    expect(hiCopy.title).toBe("New This Week · Hindi");
    expect(hiRes.movies.map((m) => m.id)).toEqual([103]);
    expect(hiCopy.chips.map((c) => c.id)).toEqual(["all", "today", "this_week"]);

    const enRes = filterNewThisWeekMovies(catalog, null, { activeLang: "en", todayIso: today });
    const enCopy = getNewThisWeekRailCopy("en", enRes);
    expect(enCopy.title).toBe("New This Week · English");
    expect(enRes.movies.map((m) => m.id)).toEqual([104]);

    const allRes = filterNewThisWeekMovies(catalog, null, { activeLang: "all", todayIso: today });
    const allCopy = getNewThisWeekRailCopy("all", allRes);
    expect(allCopy.title).toBe("New This Week · All Languages");
    expect(allRes.movies.map((m) => m.id).sort((a, b) => a - b)).toEqual([101, 102, 103, 104]);
  });
});

describe("Unseen Language-Adaptive Underrated Gems Home Rail", () => {
  const catalog: Movie[] = [
    makeMovie({ id: 201, title: "C/o Kancharapalem", lang_code: "te", original_language: "te", score_num: 8.6, vote_count: 110 }),
    makeMovie({
      id: 202,
      title: "Kumbalangi Nights (Telugu Dub)",
      lang_code: "te",
      original_language: "ml",
      is_dub: true,
      dub_lang: "te",
      categories: ["telugu_dubbed"],
      score_num: 8.4,
      vote_count: 180,
    }),
    makeMovie({ id: 203, title: "Already Watched Gem", lang_code: "te", original_language: "te", score_num: 8.8, vote_count: 90 }),
    makeMovie({ id: 204, title: "Masaan", lang_code: "hi", original_language: "hi", score_num: 8.1, vote_count: 260 }),
    makeMovie({ id: 205, title: "Past Lives", lang_code: "en", original_language: "en", score_num: 7.9, vote_count: 950 }),
    makeMovie({ id: 206, title: "Overexposed Mega Blockbuster", lang_code: "en", original_language: "en", score_num: 7.8, vote_count: 35000 }),
  ];

  it("includes both Telugu originals & Telugu-dubbed gems on default 'te' and excludes seen movies", () => {
    const res = buildUnderratedGemsRail(catalog, null, null, {
      activeLang: "te",
      watchedIds: new Set([203]),
    });
    expect(res.title).toBe("Underrated Telugu & Dubbed Gems");
    const ids = res.movies.map((m) => m.id);
    expect(ids).toContain(201);
    expect(ids).toContain(202);
    expect(ids).not.toContain(203);
    expect(ids).not.toContain(204);
    expect(res.showDubChips).toBe(true);

    const dubOnly = buildUnderratedGemsRail(catalog, null, null, {
      activeLang: "te",
      filter: "dubbed",
      watchedIds: new Set([203]),
    });
    expect(dubOnly.movies.map((m) => m.id)).toEqual([202]);
  });

  it("updates cleanly for Hindi, English, and real shipped catalog data", () => {
    const hiRes = buildUnderratedGemsRail(catalog, null, null, { activeLang: "hi" });
    expect(hiRes.title).toBe("Underrated Hindi Gems");
    expect(hiRes.movies.map((m) => m.id)).toEqual([204]);
    expect(hiRes.showDubChips).toBe(false);

    const enRes = buildUnderratedGemsRail(catalog, null, null, { activeLang: "en" });
    expect(enRes.title).toBe("Underrated English Gems");
    expect(enRes.movies.map((m) => m.id)).toEqual([205]);

    const realCatalog = JSON.parse(
      readFileSync(resolve(WEB_ROOT, "public/data/catalog.json"), "utf-8")
    ) as Movie[];
    const realMeta = JSON.parse(
      readFileSync(resolve(WEB_ROOT, "public/data/meta.json"), "utf-8")
    ) as CatalogMeta;

    for (const lang of ["te", "hi", "en", "all"] as const) {
      const liveRail = buildUnderratedGemsRail(realCatalog, realMeta, null, { activeLang: lang });
      expect(liveRail.movies.length).toBeGreaterThanOrEqual(5);
      if (lang === "te") {
        expect(liveRail.teluguCount).toBeGreaterThan(0);
        expect(liveRail.dubbedCount).toBeGreaterThan(0);
      }
    }
  });
});

describe("CineQ ERFP-v1 Agentic Social Media Predictor (Research-Grounded)", () => {
  it("auto-adds when Vision, Visual Still Index, and Hybrid RAG achieve high Dempster-Shafer consensus", () => {
    const evidences: ModalityCandidateEvidence[] = [
      { modality: "vision_primary", title: "Salaar", year: "2023", language: "te", confidence: 0.88, rank: 1 },
      { modality: "vision_verifier", title: "Salaar", year: "2023", language: "te", confidence: 0.86, rank: 1 },
      { modality: "visual_still", title: "Salaar", year: "2023", language: "te", confidence: 0.84, rank: 1 },
      { modality: "hybrid_rag", title: "Salaar", year: "2023", language: "te", confidence: 0.81, rank: 1 },
    ];
    const pred = runAgenticSocialPredictor({
      evidences,
      dualVisionConsensus: "agreed",
      platform: "instagram",
    });
    expect(pred.topCandidate?.title).toBe("Salaar");
    expect(pred.conflictDetected).toBe(false);
    expect(pred.conflictMassK).toBeLessThan(0.05);
    expect(pred.conformalSet).toEqual(["Salaar"]);
    expect(pred.decision).toBe("auto_add");
    expect(pred.reactTrace.length).toBe(3);
  });

  it("detects high Dempster-Shafer conflict mass K on spam-caption vs frame mismatch and blocks auto-add", () => {
    const evidences: ModalityCandidateEvidence[] = [
      { modality: "text_llm", title: "Pushpa 2", confidence: 0.86, rank: 1 },
      { modality: "vision_primary", title: "Devara", confidence: 0.85, rank: 1 },
    ];
    const ds = fuseModalEvidenceDempsterShafer(evidences, (t) => t.toLowerCase().replace(/\s+/g, ""));
    expect(ds.conflictMassK).toBeGreaterThanOrEqual(0.35);

    const pred = runAgenticSocialPredictor({ evidences, platform: "instagram" });
    expect(pred.conflictDetected).toBe(true);
    expect(pred.reflexionFlags).toContain("high_inter_modality_conflict");
    expect(pred.decision).not.toBe("auto_add");
  });

  it("enforces Reflexion single-actor trap guard and abstains cleanly on unreadable dark Reels", () => {
    const singleActorPred = runAgenticSocialPredictor({
      evidences: [{ modality: "vision_primary", title: "Kalki 2898 AD", confidence: 0.82, rank: 1 }],
      evidenceType: "single_actor_only",
      platform: "instagram",
    });
    expect(singleActorPred.reflexionFlags).toContain("single_actor_trap_guard");
    expect(singleActorPred.decision).not.toBe("auto_add");

    const darkReelPred = runAgenticSocialPredictor({
      evidences: [],
      captionRejectedAsNonMovie: true,
      platform: "instagram",
    });
    expect(darkReelPred.decision).toBe("pending");
    expect(darkReelPred.recommendedNextAction).toBe("trigger_audio_listen");
    expect(darkReelPred.reflexionFlags).toContain("spam_or_promotional_caption");
  });

  it("fuses heterogeneous ranked lists via RRF and computes finite-sample split-conformal quantiles", () => {
    const rrf = reciprocalRankFuseCandidates(
      [
        { modality: "vision_primary", title: "Kalki", confidence: 0.72, rank: 2 },
        { modality: "vision_primary", title: "Wrong A", confidence: 0.74, rank: 1 },
        { modality: "visual_still", title: "Kalki", confidence: 0.79, rank: 1 },
        { modality: "hybrid_rag", title: "Kalki", confidence: 0.75, rank: 1 },
        { modality: "hybrid_rag", title: "Wrong B", confidence: 0.65, rank: 2 },
      ],
      (t) => t.toLowerCase().replace(/\s+/g, "")
    );
    expect((rrf.get("kalki") ?? 0)).toBeGreaterThan(rrf.get("wronga") ?? 0);
    expect((rrf.get("kalki") ?? 0)).toBeGreaterThan(rrf.get("wrongb") ?? 0);

    const q90 = fitConformalQuantile([0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.9], 0.1);
    expect(q90).toBe(0.9);
  });
});
