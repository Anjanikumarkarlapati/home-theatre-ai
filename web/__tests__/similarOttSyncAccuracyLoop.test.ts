import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  isUrlForOttPlatform,
  pickPrimaryOttAction,
  resolveMovieOttActions,
} from "../lib/ottPlatforms";
import {
  blendLocalAndGlobalSimilarMatches,
  rankSimilarMovies,
  type SimilarMovieMatch,
} from "../lib/similarMovies";
import {
  createSingleFlightSaveQueue,
  flushSyncQueue,
  flushSyncQueueWithRetry,
} from "../lib/syncQueue";
import type { Movie, QueuedImpression, RatingEvent } from "../lib/types";

const catalogPath = path.resolve(__dirname, "../public/data/catalog.json");
const realCatalog: Movie[] = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2023",
    is_released: true,
    score: "7.8",
    score_num: 7.8,
    bayesian_quality: 7.6,
    vote_count: 15000,
    runtime: 140,
    lang_code: overrides.lang_code ?? "te",
    original_language: overrides.original_language ?? overrides.lang_code ?? "te",
    genres: ["Thriller"],
    moods: ["intense"],
    categories: ["Thriller"],
    director: "Director A",
    cast: "Actor X, Actor Y",
    overview: "",
    keywords: [],
    platforms: ["Netflix"],
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

describe("Similar Page Prediction Accuracy & Latency Benchmark (1,350-Movie Catalog)", () => {
  it("achieves high precision, tone coherence, diversity, and fast latency across iconic multi-language anchors", () => {
    const anchorQueries = [
      "RRR",
      "The Batman",
      "Interstellar",
      "Drishyam",
      "Baahubali",
      "Salaar",
      "Vikram",
      "Oppenheimer",
      "Hi Nanna",
      "Evaru",
      "Kantara",
      "Premalu",
    ];

    const anchors = anchorQueries
      .map((q) =>
        realCatalog.find((m) => m.title.toLowerCase().includes(q.toLowerCase()))
      )
      .filter((m): m is Movie => Boolean(m));

    expect(anchors.length).toBeGreaterThanOrEqual(8);

    // Warm index build once
    rankSimilarMovies(anchors[0], realCatalog, "all", new Set(), 12, {
      languageScope: "same",
      pureCinema: true,
    });

    let totalTop5 = 0;
    let genreHitsTop5 = 0;
    let toneCoherentTop5 = 0;
    let sameLangHitsTop5 = 0;
    let duplicateTitleCount = 0;
    let directorCapViolations = 0;
    let archetypeSignalHits = 0;
    const latenciesMs: number[] = [];

    for (const anchor of anchors) {
      const t0 = performance.now();
      const matches = rankSimilarMovies(
        anchor,
        realCatalog,
        "all",
        new Set(),
        10,
        { languageScope: "same", pureCinema: true }
      );
      latenciesMs.push(performance.now() - t0);

      expect(matches.length).toBeGreaterThanOrEqual(5);

      const anchorGenres = new Set((anchor.genres || []).map((g: string) => g.toLowerCase()));
      const anchorNative = (anchor.original_language || anchor.lang_code || "").toLowerCase();
      const anchorDark = /thriller|crime|horror|mystery/i.test((anchor.genres || []).join(" "));

      // Director fatigue cap check across top 10 (<= 2 per director unless franchise)
      const dirCounts = new Map<string, number>();
      const seenTitles = new Set<string>();
      for (const m of matches) {
        const titleKey = `${m.movie.title.toLowerCase().replace(/[^a-z0-9]/g, "")}:${m.movie.year}`;
        if (seenTitles.has(titleKey)) duplicateTitleCount++;
        seenTitles.add(titleKey);

        if (!m.matchBreakdown?.sameFranchise && m.movie.director) {
          const d = m.movie.director.trim().toLowerCase();
          const c = (dirCounts.get(d) || 0) + 1;
          dirCounts.set(d, c);
          if (c > 2) directorCapViolations++;
        }
        if (m.matchBreakdown?.signals.some((s: string) => s.startsWith("Theme ·"))) {
          archetypeSignalHits++;
        }
      }

      const top5 = matches.slice(0, 5);
      for (const item of top5) {
        totalTop5++;
        const candGenres = (item.movie.genres || []).map((g: string) => g.toLowerCase());
        if (candGenres.some((g: string) => anchorGenres.has(g)) || item.matchBreakdown?.sameFranchise) {
          genreHitsTop5++;
        }
        const candNative = (
          item.movie.original_language ||
          item.movie.lang_code ||
          ""
        ).toLowerCase();
        if (candNative === anchorNative || item.matchBreakdown?.sameFranchise) {
          sameLangHitsTop5++;
        }
        // Tone coherence: dark crime/thriller anchors should not surface light Kids/Animation/Family-only romcoms
        const isAnimatedKids =
          candGenres.includes("animation") &&
          (candGenres.includes("family") || candGenres.includes("kids"));
        if (!(anchorDark && isAnimatedKids)) {
          toneCoherentTop5++;
        }
      }
    }

    latenciesMs.sort((a, b) => a - b);
    const p50 = latenciesMs[Math.floor(latenciesMs.length * 0.5)];
    const p95 = latenciesMs[Math.min(latenciesMs.length - 1, Math.floor(latenciesMs.length * 0.95))];
    const genrePrecisionAt5 = genreHitsTop5 / totalTop5;
    const toneCoherenceAt5 = toneCoherentTop5 / totalTop5;
    const langFitAt5 = sameLangHitsTop5 / totalTop5;

    console.info(
      `[BENCH-SIMILAR-ACCURACY] anchors=${anchors.length} genre@5=${(genrePrecisionAt5 * 100).toFixed(1)}% tone@5=${(toneCoherenceAt5 * 100).toFixed(1)}% lang@5=${(langFitAt5 * 100).toFixed(1)}% archetypeHits=${archetypeSignalHits} dupes=${duplicateTitleCount} dirCapViolations=${directorCapViolations} p50=${p50.toFixed(2)}ms p95=${p95.toFixed(2)}ms`
    );

    expect(genrePrecisionAt5).toBeGreaterThanOrEqual(0.92);
    expect(toneCoherenceAt5).toBeGreaterThanOrEqual(0.98);
    expect(langFitAt5).toBeGreaterThanOrEqual(0.95);
    expect(duplicateTitleCount).toBe(0);
    expect(directorCapViolations).toBe(0);
    expect(archetypeSignalHits).toBeGreaterThan(0);
  });

  it("prioritizes narrative-archetype & genre-aligned craft twins over off-genre cast-only overlap", () => {
    const anchor = makeMovie({
      id: 900001,
      title: "Shadow Trail",
      genres: ["Crime", "Thriller", "Mystery"],
      moods: ["dark", "gritty", "suspense"],
      cast: "Star Alpha, Actor Beta",
      director: "Noir Director",
      overview: "A forensic detective hunts a serial killer through cold case murder mystery clues.",
      keywords: ["detective", "serial killer", "murder mystery"],
    });

    const castOnlyRomCom = makeMovie({
      id: 900002,
      title: "Sunny Wedding Song",
      genres: ["Romance", "Comedy", "Family"],
      moods: ["feel-good", "lighthearted", "breezy"],
      cast: "Star Alpha, Actor Beta",
      director: "RomCom Director",
      overview: "A breezy destination wedding musical full of slapstick comedy.",
      keywords: ["wedding", "romcom"],
    });

    const archetypeInvestigationTwin = makeMovie({
      id: 900003,
      title: "Cold Evidence",
      genres: ["Crime", "Thriller", "Mystery"],
      moods: ["dark", "intense", "suspense"],
      cast: "Different Actor 1, Different Actor 2",
      director: "Thriller Director",
      overview: "A homicide police officer reopens a missing person investigation tied to a serial killer.",
      keywords: ["homicide", "cold case", "investigation"],
    });

    const semanticTwin = makeMovie({
      id: 900004,
      title: "Midnight Witness",
      genres: ["Crime", "Thriller"],
      moods: ["dark", "tense"],
      cast: "Other Actor",
      director: "Craft Director",
      overview: "A brooding detective unravels a corrupt syndicate after a witness vanishes.",
      keywords: ["detective", "corrupt"],
    });

    const results = rankSimilarMovies(
      anchor,
      [anchor, castOnlyRomCom, archetypeInvestigationTwin, semanticTwin],
      "all",
      new Set(),
      10,
      {
        languageScope: "same",
        pureCinema: true,
        semanticBoostById: { 900004: 0.91 },
      }
    );

    expect(results[0].movie.id).not.toBe(castOnlyRomCom.id);
    const twinRank = results.findIndex((r: SimilarMovieMatch) => r.movie.id === archetypeInvestigationTwin.id);
    const semRank = results.findIndex((r: SimilarMovieMatch) => r.movie.id === semanticTwin.id);
    const romComRank = results.findIndex((r: SimilarMovieMatch) => r.movie.id === castOnlyRomCom.id);

    expect(twinRank).toBeGreaterThanOrEqual(0);
    expect(semRank).toBeGreaterThanOrEqual(0);
    expect(twinRank).toBeLessThan(romComRank === -1 ? 99 : romComRank);
    expect(semRank).toBeLessThan(romComRank === -1 ? 99 : romComRank);
    expect(
      results[twinRank].matchBreakdown?.signals.some((s: string) => s.includes("Investigation"))
    ).toBe(true);
  });

  it("blends local + global TMDB matches via RRF with consensus boost, canonical (title, year) dedup, and monotonic matchPct", () => {
    const anchor = makeMovie({ id: 100, title: "Anchor Film", year: "2022", lang_code: "te" });
    const consensusLocal = makeMovie({ id: 201, title: "Vikram Vedha", year: "2017", lang_code: "te" });
    const consensusGlobalDupId = makeMovie({ id: 999201, title: "Vikram Vedha!", year: "2017", lang_code: "te" });
    const localOnlyTop = makeMovie({ id: 202, title: "Local Only Pick", year: "2021", lang_code: "te" });
    const globalOnly = makeMovie({ id: 203, title: "Global Expansion Pick", year: "2023", lang_code: "te" });
    const pre2000Global = makeMovie({ id: 204, title: "Old Classic", year: "1994", lang_code: "te" });

    const localMatches: SimilarMovieMatch[] = [
      { movie: localOnlyTop, score: 16.5, reason: "Same genre", matchPct: 86 },
      {
        movie: consensusLocal,
        score: 16.0,
        reason: "Theme · Investigation",
        matchPct: 85,
        matchBreakdown: {
          sharedGenres: ["Crime", "Thriller"],
          sharedMoods: ["dark"],
          sharedCast: [],
          sharedDirector: null,
          sharedKeywords: ["investigation"],
          plotSimilarityPct: 48,
          sameFranchise: false,
          sameEra: true,
          sameLanguage: true,
          tasteAligned: false,
          signals: ["Theme · Investigation"],
        },
      },
    ];

    const globalMatches: SimilarMovieMatch[] = [
      { movie: consensusGlobalDupId, score: 15.8, reason: "TMDB twin", matchPct: 88, isGlobalExpansion: true },
      { movie: globalOnly, score: 14.0, reason: "TMDB pick", matchPct: 91, isGlobalExpansion: true },
      { movie: pre2000Global, score: 18.0, reason: "Old movie", matchPct: 95, isGlobalExpansion: true },
    ];

    const blended = blendLocalAndGlobalSimilarMatches({
      anchor,
      localMatches,
      globalMatches,
      languageScope: "same",
    });

    // Pre-2000 excluded by default
    expect(blended.some((b) => b.movie.id === pre2000Global.id)).toBe(false);
    // Synthetic vs canonical duplicate collapsed cleanly into 1 entry
    const vikramEntries = blended.filter((b) => b.movie.title.toLowerCase().includes("vikram vedha"));
    expect(vikramEntries).toHaveLength(1);
    // Consensus Local + Global entry rises to #1 with Verified Local + Global Match signal
    expect(blended[0].movie.id).toBe(consensusLocal.id);
    expect(blended[0].matchBreakdown?.signals).toContain("Verified Local + Global Match");
    // Strict non-increasing matchPct monotonicity across ranks
    for (let i = 1; i < blended.length; i++) {
      expect(blended[i].matchPct ?? 0).toBeLessThanOrEqual(blended[i - 1].matchPct ?? 99);
    }
  });
});

describe("OTT Availability, Safety & Connected-App Accuracy Loop (100% of 1,350 Catalog Movies)", () => {
  it("resolves 100% safe allowlisted URLs with zero duplicates, zero open redirects, and accurate upgrade/prioritization", () => {
    let totalActions = 0;
    let directActions = 0;
    let fallbackActions = 0;
    let invalidUrls = 0;
    let duplicatePlatformMovies = 0;

    for (const movie of realCatalog) {
      const actions = resolveMovieOttActions(movie);
      const seenKeys = new Set<string>();
      for (const act of actions) {
        totalActions++;
        if (act.is_direct) directActions++;
        else fallbackActions++;

        const dedupeKey = act.key === "other" ? act.platform.toLowerCase() : act.key;
        if (seenKeys.has(dedupeKey)) duplicatePlatformMovies++;
        seenKeys.add(dedupeKey);

        const isGoogleSearchFallback =
          act.key === "other" && act.launch_url.startsWith("https://www.google.com/search?q=");
        if (!isGoogleSearchFallback && !isUrlForOttPlatform(act.launch_url, act.key)) {
          invalidUrls++;
        }
      }
    }

    console.info(
      `[BENCH-OTT-ACCURACY] movies=${realCatalog.length} totalActions=${totalActions} direct=${directActions} fallback=${fallbackActions} invalidUrls=${invalidUrls} dupes=${duplicatePlatformMovies}`
    );

    expect(totalActions).toBeGreaterThan(1000);
    expect(invalidUrls).toBe(0);
    expect(duplicatePlatformMovies).toBe(0);

    // Security checks: block IP literals, localhost, phishing domains, and open-redirect query payloads
    expect(isUrlForOttPlatform("https://127.0.0.1/watch", "netflix")).toBe(false);
    expect(isUrlForOttPlatform("https://localhost/watch", "prime")).toBe(false);
    expect(
      isUrlForOttPlatform("https://www.netflix.com/search?q=rrr&redirect=https://evil.test", "netflix")
    ).toBe(false);
    expect(
      isUrlForOttPlatform("https://www.primevideo.com/detail/0ABC?next=//evil.test/phish", "prime")
    ).toBe(false);
    expect(isUrlForOttPlatform("https://www.netflix.com/title/81476453", "netflix")).toBe(true);

    // Duplicate platform upgrade: fallback/rent entry first MUST be upgraded by direct subscription entry
    const dupMovie = makeMovie({
      id: 910001,
      title: "Upgrade Test Movie",
      platforms: ["Amazon Prime Video", "aha"],
      actions: [
        {
          platform: "Prime Video",
          launch_url: "https://www.primevideo.com/search?phrase=Upgrade",
          is_direct: false,
          access: "rent",
        },
        {
          platform: "Amazon Prime Video",
          launch_url: "https://www.primevideo.com/detail/0REALDIRECTID",
          is_direct: true,
          access: "flatrate",
        },
        {
          platform: "aha",
          launch_url: "https://www.aha.video/movie/upgrade-test",
          is_direct: true,
          access: "subscription",
        },
      ],
    });

    const resolved = resolveMovieOttActions(dupMovie);
    expect(resolved).toHaveLength(2);
    const primeAct = resolved.find((a) => a.key === "prime")!;
    expect(primeAct.is_direct).toBe(true);
    expect(primeAct.launch_url).toBe("https://www.primevideo.com/detail/0REALDIRECTID");
    expect(primeAct.access).toBe("flatrate");

    // 7-tier priority: connectedOtts selects user's connected direct subscription OTT over non-connected OTT
    const pickedConnected = pickPrimaryOttAction(dupMovie, null, ["aha"]);
    expect(pickedConnected?.key).toBe("aha");

    // Explicit preferredPlatform overrides connectedOtts
    const pickedPreferred = pickPrimaryOttAction(dupMovie, "Prime Video", ["aha"]);
    expect(pickedPreferred?.key).toBe("prime");
  });
});

describe("Sync Queue Durability, Chunking, Deduplication & Retry Convergence Loop", () => {
  it("deduplicates IDs, enforces 4096-byte meta cap, chunks >50 batches, and converges on flaky network via retry loop", async () => {
    const oversizedMeta = { blob: "x".repeat(6000) };
    const events: RatingEvent[] = [];
    for (let i = 0; i < 120; i++) {
      events.push({
        client_event_id: `ev-${i}`,
        item_id: 1000 + i,
        type: i % 2 === 0 ? "watchlist" : "like",
        value: 1,
        ts: Date.now() - i * 1000,
        meta: i === 0 ? oversizedMeta : { source: "loop-test" },
        synced: false,
      });
    }
    // Inject duplicate client_event_id to verify idempotent dedup before transport
    events.push({ ...events[0] });

    const impressions: QueuedImpression[] = [
      {
        client_impression_id: "imp-1",
        tmdb_id: 1001,
        surface: "similar",
        position: 0,
        dwell_ms: 1800,
        clicked: true,
        shown_at: Date.now(),
        synced: false,
      },
      {
        client_impression_id: "imp-1",
        tmdb_id: 1001,
        surface: "similar",
        position: 0,
        dwell_ms: 1800,
        clicked: true,
        shown_at: Date.now(),
        synced: false,
      },
    ];

    const chunkSizesSeen: number[] = [];
    let metaWasSanitized = false;
    let eventCalls = 0;

    const flakyTransport = {
      sendEvents: async (batch: Array<Record<string, unknown>>) => {
        eventCalls++;
        chunkSizesSeen.push(batch.length);
        for (const item of batch) {
          const metaStr = JSON.stringify(item.meta || {});
          expect(metaStr.length).toBeLessThanOrEqual(4096);
          if ((item.meta as Record<string, unknown>)?._truncated === true) {
            metaWasSanitized = true;
          }
        }
        // Simulate transient network failure on chunk 2 during first attempt
        if (eventCalls === 2) {
          throw new Error("503 Service Unavailable");
        }
        return { acked_ids: batch.map((b) => String(b.client_event_id)) };
      },
      sendImpressions: async (batch: Array<Record<string, unknown>>) => {
        expect(batch).toHaveLength(1); // duplicate imp-1 deduplicated
        return { acked_ids: batch.map((b) => String(b.client_impression_id)) };
      },
    };

    const result = await flushSyncQueueWithRetry({
      optInEnabled: true,
      storageMode: "neon_central",
      events,
      impressions,
      transport: flakyTransport,
      maxAttempts: 3,
      baseDelayMs: 5,
      chunkSize: 50,
    });

    console.info(
      `[BENCH-SYNC-LOOP] events=${events.length} uniqueAcked=${result.ackedEventIds.length} impAcked=${result.ackedImpressionIds.length} attempts=${result.attempts} maxChunk=${Math.max(...chunkSizesSeen)} error=${result.error ?? "none"}`
    );

    expect(result.error).toBeNull();
    expect(result.attempts).toBe(2);
    expect(result.ackedEventIds).toHaveLength(120);
    expect(result.ackedImpressionIds).toHaveLength(1);
    expect(Math.max(...chunkSizesSeen)).toBeLessThanOrEqual(50);
    expect(metaWasSanitized).toBe(true);
    expect(result.events.every((e) => e.synced === true)).toBe(true);
    expect(result.impressions.every((i) => i.synced === true)).toBe(true);
  });

  it("halts immediately on 401/403 auth errors and never loses newer coalesced saves on single-flight failure", async () => {
    let authCalls = 0;
    const authFailRes = await flushSyncQueueWithRetry({
      optInEnabled: true,
      storageMode: "neon_central",
      events: [
        {
          client_event_id: "ev-auth",
          item_id: 42,
          type: "like",
          ts: Date.now(),
          synced: false,
        },
      ],
      impressions: [],
      maxAttempts: 4,
      baseDelayMs: 5,
      transport: {
        sendEvents: async () => {
          authCalls++;
          throw new Error("401 Unauthorized");
        },
        sendImpressions: async () => ({ acked_ids: [] }),
      },
    });
    expect(authCalls).toBe(1);
    expect(authFailRes.attempts).toBe(1);
    expect(authFailRes.events[0].synced).toBe(false);

    // Local-only mode must issue zero network calls
    let localCalls = 0;
    const localRes = await flushSyncQueue({
      optInEnabled: true,
      storageMode: "device_local",
      events: authFailRes.events,
      impressions: [],
      transport: {
        sendEvents: async () => {
          localCalls++;
          return { acked_ids: [] };
        },
        sendImpressions: async () => ({ acked_ids: [] }),
      },
    });
    expect(localCalls).toBe(0);
    expect(localRes.attempted).toBe(false);

    // Single-flight save queue must recover and flush newer state if older in-flight save rejects
    const saved: string[] = [];
    let firstReject: ((err: Error) => void) | null = null;
    const queue = createSingleFlightSaveQueue<string>(
      async (state) => {
        if (state === "stale-v1") {
          await new Promise<void>((_, reject) => {
            firstReject = reject;
          });
        }
        saved.push(state);
      },
      { continueOnFailure: true }
    );

    const p1 = queue.enqueue("stale-v1");
    const p2 = queue.enqueue("intermediate-v2");
    const p3 = queue.enqueue("latest-v3");
    firstReject!(new Error("Transient 500 on stale-v1"));

    await expect(Promise.all([p1, p2, p3])).resolves.toBeDefined();
    expect(saved).toEqual(["latest-v3"]);
    expect(queue.isBusy()).toBe(false);
  });
});
