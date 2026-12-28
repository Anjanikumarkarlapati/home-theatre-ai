import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getCatalogFastIndex, splitPeopleFast } from "@/lib/catalogIndex";
import { searchMoviesWithNearby } from "@/lib/smartSearch";
import { buildTasteModel, rankTasteHome } from "@/lib/tasteEngine";
import { buildWeekendReleasesRail } from "@/lib/weekendReleases";
import type { CatalogMeta, Movie, ProfileData } from "@/lib/types";

describe("Weekend Releases #1 Rail, Actor Affinity, Cross-Rail Dedup & Millisecond Speed", () => {
  const catalogPath = path.resolve(process.cwd(), "public/data/catalog.json");
  const metaPath = path.resolve(process.cwd(), "public/data/meta.json");
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8")) as Movie[];
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as CatalogMeta;

  const byId = new Map(catalog.map((m) => [m.id, m]));
  const baseProfile: ProfileData = {
    ratings: {},
    ratingTs: {},
    likes: [],
    dislikes: [],
    ignored: [],
    watched: [],
    watchlist: [],
    inProgress: [],
    customItems: [],
    addons: [],
    events: [],
  };

  it("exports slim meta.json (<25 KB) with curated weekend_releases for all, te, hi, and en", () => {
    const sizeBytes = fs.statSync(metaPath).size;
    expect(sizeBytes).toBeLessThan(25_000);
    expect(meta.weekend_releases).toBeDefined();
    expect(meta.weekend_releases?.all.length).toBeGreaterThanOrEqual(8);
    expect(meta.weekend_releases?.te.length).toBeGreaterThanOrEqual(8);
    expect(meta.weekend_releases?.hi.length).toBeGreaterThanOrEqual(8);
    expect(meta.weekend_releases?.en.length).toBeGreaterThanOrEqual(8);
  });

  it("builds Best Movies This Weekend rail strictly respecting language scope and year >= 2000", () => {
    const model = buildTasteModel(byId, baseProfile);
    for (const lang of ["all", "te", "hi", "en"] as const) {
      const rail = buildWeekendReleasesRail(catalog, meta, model, {
        activeLang: lang,
        limit: 12,
      });
      expect(rail.title).toMatch(/^Best (?:(?:Telugu|Hindi|English) )?Movies This Weekend$/);
      expect(rail.movies.length).toBeGreaterThanOrEqual(6);
      for (const mv of rail.movies) {
        expect(Number(mv.year)).toBeGreaterThanOrEqual(2000);
        if (lang === "hi") expect(mv.lang_code).toBe("hi");
        if (lang === "en") expect(mv.lang_code).toBe("en");
      }
    }
  });

  it("learns lead-actor affinity (actorWeights) in TasteModel and deduplicates across Home rails via seenIds", () => {
    const sampleTe = catalog.find(
      (m) => m.lang_code === "te" && splitPeopleFast(m.cast).length >= 2
    )!;
    const leadActor = splitPeopleFast(sampleTe.cast)[0];
    const likedProfile: ProfileData = {
      ...baseProfile,
      ratings: { [String(sampleTe.id)]: 5 },
      ratingTs: { [String(sampleTe.id)]: Date.now() },
      likes: [sampleTe.id],
    };
    const model = buildTasteModel(byId, likedProfile);
    expect(model.actorWeights?.[leadActor.toLowerCase()] ?? model.actorWeights?.[leadActor]).toBeGreaterThan(0);

    const weekendRail = buildWeekendReleasesRail(catalog, meta, model, {
      activeLang: "te",
      limit: 10,
    });
    const seen = new Set(weekendRail.movies.map((m) => m.id));
    const tastePicks = rankTasteHome(catalog, model, "2026-12-26", 12, {
      activeLang: "te",
      seenIds: seen,
    });
    expect(tastePicks.length).toBeGreaterThan(0);
    // Top picks should avoid repeating Weekend Releases cards
    const overlapCount = tastePicks.slice(0, 8).filter((m) => seen.has(m.id)).length;
    expect(overlapCount).toBe(0);
  });

  it("executes precomputed CatalogFastIndex search and Home ranking at millisecond speed", () => {
    const model = buildTasteModel(byId, baseProfile);
    const idx1 = getCatalogFastIndex(catalog);
    const idx2 = getCatalogFastIndex(catalog);
    expect(idx1).toBe(idx2); // WeakMap identity hit

    // Warm once (including matching language dedup cache)
    searchMoviesWithNearby(catalog, "kalki", { activeLang: "all", tasteModel: model });
    rankTasteHome(catalog, model, "2026-12-26", 20, { activeLang: "all" });

    let bestSearchMs = Infinity;
    let sr = searchMoviesWithNearby(catalog, "interstelar", {
      activeLang: "all",
      tasteModel: model,
      directLimit: 12,
      nearbyLimit: 6,
    });
    for (let i = 0; i < 3; i++) {
      const s0 = performance.now();
      sr = searchMoviesWithNearby(catalog, "interstelar", {
        activeLang: "all",
        tasteModel: model,
        directLimit: 12,
        nearbyLimit: 6,
      });
      bestSearchMs = Math.min(bestSearchMs, performance.now() - s0);
    }
    expect(sr.directMatches.length).toBeGreaterThan(0);
    expect(bestSearchMs).toBeLessThan(80);

    let bestHomeMs = Infinity;
    let home: Movie[] = [];
    for (let i = 0; i < 3; i++) {
      const h0 = performance.now();
      home = rankTasteHome(catalog, model, "2026-12-26", 20, { activeLang: "all" });
      bestHomeMs = Math.min(bestHomeMs, performance.now() - h0);
    }
    expect(home.length).toBe(20);
    expect(bestHomeMs).toBeLessThan(60);
  });
});
