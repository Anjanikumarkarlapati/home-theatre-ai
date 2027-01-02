import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { HOME_RAIL_ORDER_CONFIG } from "@/lib/categoryRails";
import { createEmptyProfileData } from "@/lib/profileStore";
import {
  buildLocalCompanionHelperScript,
  parseMultiPlatformWatchHistory,
} from "@/lib/watchHistoryImporter";
import {
  buildTasteModel,
  calibratedMmr,
  computePopularityPropensity,
  rankAntiHypeHiddenGems,
  rankComfortRevisit,
  rankDirectorSpotlight,
  rankIncludedOnUserOtts,
  rankSecondaryBecauseYouLoved,
  tasteHomeScore,
} from "@/lib/tasteEngine";
import { rankSimilarMovies } from "@/lib/similarMovies";
import { isExplicitlyAllowedOrigin } from "@/lib/server/cors";
import { clearDistributedMemoryStore } from "@/lib/server/distributedStore";
import { issueLocalSessionToken } from "@/lib/server/googleSessionBridge";
import { sanitizeProfileStatePayload } from "@/lib/server/profileStateService";
import { bumpProfileSyncRev, subscribeProfileRev } from "@/lib/server/realtimeHub";
import type { Movie } from "@/lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2023",
    score: "7.8",
    score_num: 7.8,
    bayesian_quality: overrides.bayesian_quality ?? 7.7,
    vote_count: 450,
    lang_code: overrides.lang_code ?? "te",
    original_language: overrides.original_language ?? overrides.lang_code ?? "te",
    language: "Telugu",
    runtime: 132,
    genres: ["Thriller", "Drama"],
    categories: ["all_movies"],
    director: "Tharun Bhascker",
    cast: "Actor A, Actor B",
    platforms: ["Netflix", "Prime Video"],
    moods: ["gripping", "smart"],
    overview: "An atmospheric investigative thriller set in Hyderabad.",
    keywords: ["investigation", "slow burn", "hyderabad"],
    is_released: true,
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

const CATALOG: Movie[] = [
  makeMovie({
    id: 1001,
    title: "Pelli Choopulu",
    year: "2016",
    score_num: 8.2,
    vote_count: 420,
    genres: ["Comedy", "Romance"],
    director: "Tharun Bhascker",
    platforms: ["Prime Video", "Aha"],
    moods: ["feel-good", "funny"],
    keywords: ["startup", "food truck", "hyderabad"],
  }),
  makeMovie({
    id: 1002,
    title: "Ee Nagaraniki Emaindi",
    year: "2018",
    score_num: 8.0,
    vote_count: 350,
    genres: ["Comedy", "Drama"],
    director: "Tharun Bhascker",
    platforms: ["Prime Video"],
    moods: ["feel-good", "buddy"],
    keywords: ["goa", "friendship", "short film"],
  }),
  makeMovie({
    id: 1003,
    title: "Keedaa Cola",
    year: "2023",
    score_num: 7.5,
    vote_count: 260,
    genres: ["Comedy", "Crime"],
    director: "Tharun Bhascker",
    platforms: ["Aha"],
    moods: ["quirky", "funny"],
    keywords: ["heist", "cockroach", "hyderabad"],
  }),
  makeMovie({
    id: 1004,
    title: "C/o Kancharapalem",
    year: "2018",
    score_num: 8.6,
    vote_count: 280,
    genres: ["Drama", "Romance"],
    director: "Venkatesh Maha",
    platforms: ["Netflix"],
    moods: ["emotional", "heartwarming"],
    keywords: ["anthology", "small town", "love"],
  }),
  makeMovie({
    id: 1005,
    title: "Mega Hyped Generic Action",
    year: "2025",
    score_num: 6.4,
    vote_count: 28000,
    genres: ["Action"],
    director: "Hype Director",
    platforms: ["Netflix"],
    moods: ["mass"],
    keywords: ["explosions", "sequel"],
  }),
  makeMovie({
    id: 1006,
    title: "Arrival",
    year: "2016",
    score_num: 8.1,
    vote_count: 1400,
    lang_code: "en",
    original_language: "en",
    language: "English",
    genres: ["Science Fiction", "Drama"],
    director: "Denis Villeneuve",
    platforms: ["Apple TV+", "Prime Video"],
    moods: ["mind-bending", "cerebral"],
    keywords: ["linguistics", "time", "aliens"],
  }),
  makeMovie({
    id: 1007,
    title: "Blade Runner 2049",
    year: "2017",
    score_num: 8.0,
    vote_count: 1800,
    lang_code: "en",
    original_language: "en",
    language: "English",
    genres: ["Science Fiction", "Thriller"],
    director: "Denis Villeneuve",
    platforms: ["Apple TV+"],
    moods: ["cerebral", "noir"],
    keywords: ["cyberpunk", "memory", "investigation"],
  }),
  makeMovie({
    id: 1008,
    title: "Evaru",
    year: "2019",
    score_num: 8.1,
    vote_count: 310,
    genres: ["Thriller", "Mystery"],
    director: "Venkat Ramji",
    platforms: ["Prime Video", "JioHotstar"],
    moods: ["twisty", "gripping"],
    keywords: ["murder mystery", "twist", "investigation"],
  }),
  makeMovie({
    id: 1009,
    title: "Kshanam",
    year: "2016",
    score_num: 8.2,
    vote_count: 290,
    genres: ["Thriller", "Mystery"],
    director: "Ravikanth Perepu",
    platforms: ["JioHotstar"],
    moods: ["twisty", "gripping"],
    keywords: ["missing child", "hyderabad", "investigation"],
  }),
];

const ORIGINAL_SECRET = process.env.HT_JWT_SECRET;
const ORIGINAL_APP_URL = process.env.APP_URL;

afterEach(() => {
  clearDistributedMemoryStore();
  if (ORIGINAL_SECRET === undefined) delete process.env.HT_JWT_SECRET;
  else process.env.HT_JWT_SECRET = ORIGINAL_SECRET;
  if (ORIGINAL_APP_URL === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = ORIGINAL_APP_URL;
});

describe("Pillar 1: Multi-Platform OTT Import Hub (Netflix GDPR, Prime, JioHotstar, Apple TV+, Companion)", () => {
  it("parses Netflix GDPR ViewingActivity.csv and classifies short (<10m) drops as abandoned soft-negatives", () => {
    const csv = [
      "Profile Name,Start Time,Duration,Attributes,Title,Supplemental Video Type,Device Type",
      "Anjani,2026-10-12 20:15:00,02:05:10,,Pelli Choopulu,,Apple TV",
      "Anjani,2026-10-13 21:00:00,00:04:12,,Mega Hyped Generic Action,,Apple TV",
      "Anjani,2026-10-14 19:00:00,00:02:10,,Pelli Choopulu Trailer,TRAILER,Apple TV",
    ].join("\n");

    const entries = parseMultiPlatformWatchHistory(csv, "auto");
    const pelli = entries.find((e) => e.title.toLowerCase().includes("pelli choopulu"));
    const hype = entries.find((e) => e.title.toLowerCase().includes("mega hyped"));
    expect(pelli?.sourceFormat).toBe("netflix_viewing_activity_csv");
    expect(pelli?.signal).toBe("watched");
    expect(hype?.signal).toBe("abandoned");
  });

  it("parses Local Companion Helper JSON for JioHotstar & Prime Video with likes, dislikes, watchlist, and ratings", () => {
    const json = JSON.stringify({
      source: "cineq_companion",
      provider: "jiohotstar_export",
      likes: [{ title: "Evaru", year: 2019, rating: 5 }],
      watchlist: [{ title: "Kshanam", year: 2016 }],
      dislikes: [{ title: "Mega Hyped Generic Action", year: 2025 }],
    });
    const entries = parseMultiPlatformWatchHistory(json, "auto");
    const evaru = entries.find((e) => e.title === "Evaru");
    const kshanam = entries.find((e) => e.title === "Kshanam");
    const hype = entries.find((e) => e.title === "Mega Hyped Generic Action");
    expect(evaru?.sourceFormat).toBe("companion_json");
    expect(evaru?.signal).toBe("liked");
    expect(evaru?.stars).toBe(5);
    expect(kshanam?.signal).toBe("watchlist");
    expect(hype?.signal).toBe("disliked");
  });

  it("generates a zero-password local browser companion helper snippet", () => {
    const script = buildLocalCompanionHelperScript("netflix");
    expect(script).toContain("cineq_companion");
    expect(script).not.toMatch(/password|cookie|authorization/i);
  });
});

describe("Pillar 2 & 3: Anti-Hype True-Taste Engine, Steck Calibration & OTT Home Rails", () => {
  it("penalizes generic OTT hype and ranks personal craft twins higher with zero disliked/abandoned leakage", () => {
    const catalogById = new Map(CATALOG.map((m) => [m.id, m]));
    const data = createEmptyProfileData();
    data.ratings = { "1001": 5, "1006": 5 };
    data.likes = [1001, 1006];
    data.watched = [1001, 1006];
    data.dislikes = [1005];
    data.abandoned = [1003];
    data.addons = ["Prime Video", "Apple TV+"];

    const model = buildTasteModel(catalogById, data);
    expect(model.abandonedIds?.has(1003)).toBe(true);
    expect((model.interestClusters?.length ?? 0) >= 2).toBe(true);

    const gemProp = computePopularityPropensity(CATALOG.find((m) => m.id === 1002)!);
    const hypeProp = computePopularityPropensity(CATALOG.find((m) => m.id === 1005)!);
    expect(hypeProp).toBeGreaterThan(gemProp);

    const craftTwinScore = tasteHomeScore(CATALOG.find((m) => m.id === 1002)!, model, "2026-12-31");
    const hypeScore = tasteHomeScore(CATALOG.find((m) => m.id === 1005)!, model, "2026-12-31");
    expect(craftTwinScore).toBeGreaterThan(hypeScore);

    const hiddenGems = rankAntiHypeHiddenGems(CATALOG, model, "2026-12-31", 6);
    expect(hiddenGems.some((m) => m.id === 1005)).toBe(false);
    expect(hiddenGems.some((m) => m.id === 1003)).toBe(false);

    const included = rankIncludedOnUserOtts(CATALOG, model, ["Prime Video", "Apple TV+"], "2026-12-31", 6);
    expect(included.movies.length).toBeGreaterThan(0);
    expect(
      included.movies.every((m) => (m.platforms || []).some((p) => /prime|apple/i.test(p)))
    ).toBe(true);

    const spotlight = rankDirectorSpotlight(CATALOG, model, "2026-12-31", 4);
    expect(spotlight?.director).toBeTruthy();
    expect((spotlight?.movies.length ?? 0) > 0).toBe(true);

    const comfort = rankComfortRevisit(CATALOG, model, data, 4);
    expect(comfort.map((m) => m.id)).toContain(1001);

    const secondary = rankSecondaryBecauseYouLoved(CATALOG, model, "2026-12-31", 4);
    if (secondary) {
      expect(secondary.anchor.id).not.toBe(model.anchorMovie?.id);
    }

    // Calibrated MMR enforces director fatigue cap <= 2
    const mmr = calibratedMmr(
      CATALOG.filter((m) => m.id !== 1005).map((m) => ({
        movie: m,
        score: tasteHomeScore(m, model, "2026-12-31"),
      })),
      6,
      {
        maxPerDirector: 2,
        targetGenreDist: model.genreDistribution,
        targetLangDist: model.langDistribution,
      }
    );
    const tharunCount = mmr.filter((m) => m.director === "Tharun Bhascker").length;
    expect(tharunCount).toBeLessThanOrEqual(2);
  });

  it("keeps New This Week at slot 0 and Continue Watching at slot 1 while including new OTT rails", () => {
    const slots = HOME_RAIL_ORDER_CONFIG.map((r) => r.slot);
    expect(slots[0]).toBe("new_this_week");
    expect(slots[1]).toBe("continue_watching");
    expect(slots).toContain("hidden_gems_antihype");
    expect(slots).toContain("included_on_your_otts");
    expect(slots).toContain("director_spotlight");
    expect(slots).toContain("watch_it_again");
  });
});

describe("Pillar 2B: Similar Page 4-Axis Breakdown & Optional Hide Watched", () => {
  it("computes theme/craft/mood/taste percentages and supports hideWatched filtering", () => {
    const catalogById = new Map(CATALOG.map((m) => [m.id, m]));
    const data = createEmptyProfileData();
    data.watched = [1009];
    const model = buildTasteModel(catalogById, data);
    const seed = CATALOG.find((m) => m.id === 1008)!; // Evaru
    const results = rankSimilarMovies(seed, CATALOG, "all", new Set(), 5, {
      pureCinema: true,
      hideWatched: true,
      tasteModel: model,
    });
    expect(results.some((r) => r.movie.id === 1009)).toBe(false);
    expect(results.length).toBeGreaterThan(0);
    const top = results[0]!;
    expect(top.matchBreakdown?.themePct).toBeGreaterThanOrEqual(0);
    expect(top.matchBreakdown?.craftPct).toBeGreaterThanOrEqual(0);
    expect(top.matchBreakdown?.moodPct).toBeGreaterThanOrEqual(0);
    expect(typeof top.matchBreakdown?.antiHypeGem).toBe("boolean");
  });
});

describe("Pillar 4: QR TV Login (Google + Local Account) & Real-Time Cross-Device Sync", () => {
  it("allows exact APP_URL origin in CORS allowlist without enabling wildcards", () => {
    process.env.APP_URL = "https://preview-cineq.example.app/some/path";
    expect(isExplicitlyAllowedOrigin("https://preview-cineq.example.app")).toBe(true);
    expect(isExplicitlyAllowedOrigin("https://evil-cineq.example.app")).toBe(false);
  });

  it("approves TV QR login with a Local Account Bearer token and polls back local auth_provider", async () => {
    process.env.HT_JWT_SECRET = "test-tv-pair-local-secret-at-least-32-chars!";
    const pairRoute = await import("@/app/api/auth/tv-pair/route");
    const approveRoute = await import("@/app/api/auth/tv-pair/approve/route");

    const origin = "https://home-theatre-ai.vercel.app";
    const startRes = await pairRoute.POST(
      new NextRequest(`${origin}/api/auth/tv-pair/`, {
        method: "POST",
        headers: { Origin: origin },
      })
    );
    expect(startRes.status).toBe(201);
    const { code, pollSecret } = (await startRes.json()) as { code: string; pollSecret: string };

    const localJwt = await issueLocalSessionToken("anjani_home", "Anjani Home", 3600, 1);
    expect(localJwt).toBeTruthy();

    const approveRes = await approveRoute.POST(
      new NextRequest(`${origin}/api/auth/tv-pair/approve/`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Requested-With": "HomeTheatreAI",
          Authorization: `Bearer ${localJwt}`,
        },
        body: JSON.stringify({ code }),
      })
    );
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as { ok: boolean; auth_provider?: string };
    expect(approveJson.ok).toBe(true);
    expect(approveJson.auth_provider).toBe("local");

    const pollRes = await pairRoute.GET(
      new NextRequest(`${origin}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: origin, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as {
      status: string;
      profile_id: string;
      auth_provider?: string;
      username?: string;
      bridge_token: string;
    };
    expect(pollJson.status).toBe("approved");
    expect(pollJson.profile_id).toBe("local_anjani_home");
    expect(pollJson.auth_provider).toBe("local");
    expect(pollJson.username).toBe("anjani_home");
    expect(pollJson.bridge_token).toBeTruthy();
  });

  it("relays cross-device TV remote commands and broadcasts monotonic sync_rev updates", async () => {
    const relayRoute = await import("@/app/api/remote/relay/route");
    const origin = "https://home-theatre-ai.vercel.app";

    const postRes = await relayRoute.POST(
      new NextRequest(`${origin}/api/remote/relay/`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "AB23CD",
          type: "voice_query",
          query: "slow burn telugu thriller",
          command_id: "cmd_test_1",
        }),
      })
    );
    expect(postRes.status).toBe(200);

    const getRes = await relayRoute.GET(
      new NextRequest(`${origin}/api/remote/relay/?code=AB23CD&since=0`, {
        method: "GET",
        headers: { Origin: origin },
      })
    );
    expect(getRes.status).toBe(200);
    const payload = (await getRes.json()) as { commands: Array<{ command_id: string; query: string }> };
    expect(payload.commands.some((c) => c.command_id === "cmd_test_1" && c.query === "slow burn telugu thriller")).toBe(true);

    // Real-time sync revision pub/sub
    const received: number[] = [];
    const unsub = subscribeProfileRev("viewer@gmail.com", (sig) => received.push(sig.syncRev));
    const sig1 = await bumpProfileSyncRev("viewer@gmail.com", { sourceDevice: "phone" });
    const sig2 = await bumpProfileSyncRev("viewer@gmail.com", { sourceDevice: "tv" });
    unsub();
    expect(sig2.syncRev).toBeGreaterThan(sig1.syncRev);
    expect(received).toEqual([sig1.syncRev, sig2.syncRev]);

    // Profile state sanitization preserves abandoned & ottImportMeta
    const sanitized = sanitizeProfileStatePayload({
      abandoned: [1005, 1005, -1],
      ottImportMeta: {
        netflix: { lastImportedAt: Date.now(), matchedCount: 42, sourceMode: "export" },
      },
    });
    expect(sanitized.abandoned).toEqual([1005]);
    expect(sanitized.ottImportMeta?.netflix).toBeTruthy();
  });
});
