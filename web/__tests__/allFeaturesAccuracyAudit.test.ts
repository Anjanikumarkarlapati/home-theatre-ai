import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildContinueWatchingRail } from "../lib/continueWatchingEngine";
import {
  computeMarkovLast5Transition,
  extractLast5PositiveMovies,
  rankNextWatchCandidates,
} from "../lib/nextWatchPredictor";
import { extractAndValidateSharePayload, matchSharePayloadToCatalog } from "../lib/shareMatcher";
import { parseSearchIntent, searchMoviesWithNearby } from "../lib/smartSearch";
import { pickPersonalizedSurpriseMovie } from "../lib/surpriseMeEngine";
import { buildTasteModel, computeMuseDiscoveries, rankTasteHome } from "../lib/tasteEngine";
import type { Movie, Profile, ProfileData } from "../lib/types";
import {
  applyImportedHistoryToProfile,
  parseMultiPlatformWatchHistory,
} from "../lib/watchHistoryImporter";

const catalogPath = path.resolve(__dirname, "../public/data/catalog.json");
const realCatalog: Movie[] = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));
const byId = new Map<number, Movie>(realCatalog.map((m) => [m.id, m]));

function emptyProfileData(overrides: Partial<ProfileData> = {}): ProfileData {
  return {
    ratings: {},
    ratingTs: {},
    likes: [],
    dislikes: [],
    ignored: [],
    abandoned: [],
    watched: [],
    watchlist: [],
    inProgress: [],
    customItems: [],
    pendingShares: [],
    addons: [],
    events: [],
    ...overrides,
  };
}

describe("All-Features End-to-End Verification & Accuracy Audit (1,350-Title Catalog)", () => {
  it("Smart Search & NLU accurately parses multi-word Indian OTTs, runtime caps, year ranges, aliases, and negations", () => {
    const sunNxt = parseSearchIntent("telugu thriller on sun nxt under 1.5 hours");
    expect(sunNxt.langs).toContain("te");
    expect(sunNxt.ottKeys).toContain("sunnxt");
    expect(sunNxt.maxRuntimeMin).toBe(90);

    const sonyLiv = parseSearchIntent("hindi crime mystery on sony liv after 2021");
    expect(sonyLiv.langs).toContain("hi");
    expect(sonyLiv.ottKeys).toContain("sonyliv");
    expect(sonyLiv.minYear).toBe(2021);

    const etvWin = parseSearchIntent("family comedy on etv win from 2018 to 2023");
    expect(etvWin.ottKeys).toContain("etvwin");
    expect(etvWin.minYear).toBe(2018);
    expect(etvWin.maxYear).toBe(2023);

    const mxPlayer = parseSearchIntent("action movies on mx player <= 115 min");
    expect(mxPlayer.ottKeys).toContain("mxplayer");
    expect(mxPlayer.maxRuntimeMin).toBe(115);

    const aliasIntent = parseSearchIntent("vjs and dq thriller");
    expect(aliasIntent.people).toContain("Vijay Sethupathi");
    expect(aliasIntent.people).toContain("Dulquer Salmaan");

    // Negation & year >= 2000 verification on live catalog
    const negRes = searchMoviesWithNearby(realCatalog, "telugu comedy without horror", {
      directLimit: 15,
    });
    expect(negRes.directMatches.length).toBeGreaterThan(0);
    for (const hit of negRes.directMatches) {
      const genres = (hit.movie.genres || []).map((g) => g.toLowerCase());
      expect(genres).not.toContain("horror");
      expect(Number(hit.movie.year)).toBeGreaterThanOrEqual(2000);
    }

    // Typo-tolerant real catalog retrieval across Indian titles
    const typoQueries = ["bahuabli", "drishiyam", "salar", "hi nana", "avesham"];
    let typoHits = 0;
    for (const q of typoQueries) {
      const res = searchMoviesWithNearby(realCatalog, q, { directLimit: 5 });
      if (res.directMatches.length > 0) typoHits += 1;
    }
    expect(typoHits).toBeGreaterThanOrEqual(4);
  });

  it("Next-Watch Predictor & Surprise Me block taste-poisoning from disliked/abandoned launches and enforce director fatigue cap", () => {
    const rrr = realCatalog.find((m) => m.title === "RRR") || realCatalog[0];
    const dislikedLaunch =
      realCatalog.find((m) => m.id !== rrr.id && m.lang_code === "te") || realCatalog[1];
    const abandonedMovie =
      realCatalog.find((m) => m.id !== rrr.id && m.id !== dislikedLaunch.id && m.lang_code === "te") ||
      realCatalog[2];

    const now = Date.now();
    const profile = emptyProfileData({
      ratings: { [String(rrr.id)]: 5, [String(dislikedLaunch.id)]: 1 },
      ratingTs: { [String(rrr.id)]: now - 10_000, [String(dislikedLaunch.id)]: now - 1_000 },
      likes: [rrr.id],
      dislikes: [dislikedLaunch.id],
      abandoned: [abandonedMovie.id],
      inProgress: [
        { movie_id: dislikedLaunch.id, platform: "Netflix", launched_at: now - 500 },
      ],
      events: [
        {
          client_event_id: "ev-poison-1",
          item_id: dislikedLaunch.id,
          type: "ott_launch",
          ts: now - 500,
        },
        {
          client_event_id: "ev-poison-2",
          item_id: abandonedMovie.id,
          type: "ott_launch",
          ts: now - 400,
        },
      ],
    });

    // 1. Disliked & abandoned launches must NEVER become positive Markov anchors
    const last5 = extractLast5PositiveMovies(profile, byId);
    expect(last5.some((m) => m.id === rrr.id)).toBe(true);
    expect(last5.some((m) => m.id === dislikedLaunch.id)).toBe(false);
    expect(last5.some((m) => m.id === abandonedMovie.id)).toBe(false);

    // 2. Cast + keyword continuity elevates Markov score
    const castPartner: Movie = {
      ...rrr,
      id: 999801,
      title: "Cast & Keyword Followup",
      director: "Different Director",
      keywords: rrr.keywords?.length ? rrr.keywords : ["rebellion", "friendship"],
    };
    const unrelated: Movie = {
      ...rrr,
      id: 999802,
      title: "Unrelated Documentary",
      genres: ["Documentary"],
      moods: ["cozy"],
      director: "Other Director",
      cast: "Nobody Else",
      keywords: ["cooking"],
      year: "2001",
    };
    const m1 = computeMarkovLast5Transition(castPartner, [rrr]);
    const m2 = computeMarkovLast5Transition(unrelated, [rrr]);
    expect(m1.score).toBeGreaterThan(m2.score);

    // 3. rankNextWatchCandidates blocks disliked/abandoned AND enforces director cap <= 2
    const nextWatch = rankNextWatchCandidates(realCatalog, {
      profile,
      activeLang: "all",
      limit: 15,
    });
    expect(nextWatch.length).toBeGreaterThanOrEqual(10);
    const dirCounts = new Map<string, number>();
    for (const item of nextWatch) {
      expect(item.movie.id).not.toBe(dislikedLaunch.id);
      expect(item.movie.id).not.toBe(abandonedMovie.id);
      expect(Number(item.movie.year)).toBeGreaterThanOrEqual(2000);
      const dir = (item.movie.director || "").split(",")[0]?.trim().toLowerCase() || "";
      if (dir) {
        const nextCount = (dirCounts.get(dir) || 0) + 1;
        dirCounts.set(dir, nextCount);
        expect(nextCount).toBeLessThanOrEqual(2);
      }
    }

    // 4. Surprise Me never returns disliked or abandoned titles across deterministic rolls
    for (const seed of [0.05, 0.25, 0.55, 0.85]) {
      const pick = pickPersonalizedSurpriseMovie({
        catalog: realCatalog,
        profile,
        rng: () => seed,
      });
      expect(pick).not.toBeNull();
      expect(pick!.movie.id).not.toBe(dislikedLaunch.id);
      expect(pick!.movie.id).not.toBe(abandonedMovie.id);
    }
  });

  it("Continue Watching matches canonical OTT aliases (Hotstar <-> JioHotstar) and excludes abandoned titles", () => {
    const sampleA =
      realCatalog.find((m) => m.platforms.some((p) => /hotstar/i.test(p))) || realCatalog[0];
    const sampleB = realCatalog.find((m) => m.id !== sampleA.id) || realCatalog[1];
    const now = Date.now();

    const profileData = emptyProfileData({
      watchlist: [sampleA.id],
      abandoned: [sampleB.id],
      inProgress: [
        { movie_id: sampleA.id, platform: "Disney+ Hotstar", launched_at: now - 3600_000 },
        { movie_id: sampleB.id, platform: "Netflix", launched_at: now - 1800_000 },
      ],
    });

    const rail = buildContinueWatchingRail(realCatalog, profileData, {
      activePlatform: "JioHotstar",
      nowMs: now,
    });

    expect(rail.some((c) => c.movie.id === sampleA.id)).toBe(true);
    expect(rail.some((c) => c.movie.id === sampleB.id)).toBe(false);
  });

  it("Watch History Importer matches subtitle-stripped and phonetic Indian titles and clears stale watchlist entries", () => {
    const colonMovie = realCatalog.find((m) => m.title.includes(":") && m.title.indexOf(":") >= 5);
    const drishyam = realCatalog.find((m) => m.title.trim().toLowerCase() === "drishyam");
    expect(colonMovie).toBeDefined();
    expect(drishyam).toBeDefined();

    const shortPrefixTitle = colonMovie!.title.slice(0, colonMovie!.title.indexOf(":")).trim();
    const rawImport = `${shortPrefixTitle} - liked\nDrishiyam (watched)\nStranger Things: Season 4: Episode 1`;
    const entries = parseMultiPlatformWatchHistory(rawImport, "text_lines");
    expect(entries.length).toBe(2);

    const profile: Profile = {
      id: "audit-profile",
      name: "Audit",
      isPrimary: false,
      passwordHash: null,
      createdAt: Date.now(),
      data: emptyProfileData({
        watchlist: [colonMovie!.id, drishyam!.id],
      }),
    };

    const receipt = applyImportedHistoryToProfile(profile, entries, realCatalog);
    expect(receipt.matchedCount).toBe(2);
    expect(receipt.profile.data.watched).toContain(colonMovie!.id);
    expect(receipt.profile.data.watched).toContain(drishyam!.id);
    // Already-watched imported movies are automatically cleared from Watchlist
    expect(receipt.profile.data.watchlist).not.toContain(colonMovie!.id);
    expect(receipt.profile.data.watchlist).not.toContain(drishyam!.id);
  });

  it("Home Taste Engine, Cross-Language Muse, and Social Share Matcher uphold all invariants on live catalog", () => {
    const seedTe = realCatalog.find((m) => m.lang_code === "te" && m.genres.includes("Thriller"));
    const disliked = realCatalog.find((m) => m.id !== seedTe?.id && m.lang_code === "te");
    expect(seedTe).toBeDefined();
    expect(disliked).toBeDefined();

    const profile = emptyProfileData({
      ratings: { [String(seedTe!.id)]: 5 },
      likes: [seedTe!.id],
      dislikes: [disliked!.id],
    });
    const model = buildTasteModel(byId, profile);
    const home = rankTasteHome(realCatalog, model, "2027-01-01", 20);
    expect(home.length).toBe(20);
    expect(home.every((m) => m.id !== disliked!.id && Number(m.year) >= 2000)).toBe(true);

    const muse = computeMuseDiscoveries(realCatalog, model, new Set(home.map((m) => m.id)), 6);
    expect(muse.length).toBeGreaterThan(0);
    expect(muse.every((m) => m.movie.id !== disliked!.id)).toBe(true);

    const validated = extractAndValidateSharePayload({
      title: "RRR (2022)",
      text: "Must watch RRR movie on Netflix! https://www.instagram.com/reel/CxAuditTest/",
      url: "https://www.instagram.com/reel/CxAuditTest/",
    });
    expect(validated.ok).toBe(true);
    const shareRes = matchSharePayloadToCatalog(validated, realCatalog);
    expect(shareRes.tier).toBe("auto_add");
    expect(shareRes.topMatch?.movie.title).toBe("RRR");
  });
});
