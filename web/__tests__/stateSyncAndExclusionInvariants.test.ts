import { describe, expect, it } from "vitest";
import {
  applyRemoteProfileState,
  createDefaultPrimaryProfile,
  createEmptyProfileData,
  getProfileStorageMode,
  mergeProfileData,
} from "@/lib/profileStore";
import {
  applyWatchlistCrdtOp,
  compareHlc,
  createWatchlistCrdt,
  loadWatchlistCrdt,
  lwwValues,
  mergeRatingsWithHlc,
  mergeWatchlistCrdtStates,
  reconcileWatchlistCrdtWithAuthoritativeRemote,
} from "@/lib/hlcSync";
import { linkGuestProfileToGoogle } from "@/lib/neonAuth";
import { buildTasteModel, rankTasteHome } from "@/lib/tasteEngine";
import { createSingleFlightSaveQueue, flushSyncQueue } from "@/lib/syncQueue";
import { createImpressionTracker } from "@/lib/impressionTracker";
import type { Movie, Profile } from "@/lib/types";

function makeMovie(id: number, title: string, genres: string[], moods: string[] = ["thriller"]): Movie {
  return {
    id,
    title,
    year: 2024,
    release_date: "2024-06-01",
    is_released: true,
    is_new: false,
    score: "8.2",
    score_num: 8.2,
    vote_count: 500,
    lang: "Telugu",
    lang_code: "te",
    genres,
    moods,
    platforms: ["Netflix"],
    overview: `${title} overview`,
    poster_url: "",
    backdrop_url: "",
    trailer_url: "",
    ott_access: "Stream",
    runtime: 130,
    director: "Director X",
    cast: ["Actor A"],
    buzz_score: 0.7,
    buzz_source: "test",
    is_dubbed: false,
  } as unknown as Movie;
}

describe("Task 5 — Household boundary, custom-item round-trip, CRDT clock, watchlist exclusion & sync contracts", () => {
  it("classifies local PIN/Household profiles as device_local when external FastAPI is unconfigured", () => {
    const prev = process.env.NEXT_PUBLIC_API_BASE_URL;
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
    try {
      const household: Profile = {
        ...createDefaultPrimaryProfile(),
        id: "prof_family_1",
        accountType: "household",
        passwordHash: "argon2-hash",
      };
      expect(getProfileStorageMode(household)).toBe("device_local");

      const googleProf: Profile = {
        ...household,
        id: "viewer@gmail.com",
        accountType: "google",
        email: "viewer@gmail.com",
        passwordHash: null,
      };
      expect(getProfileStorageMode(googleProf)).toBe("neon_central");
    } finally {
      if (prev === undefined) delete process.env.NEXT_PUBLIC_API_BASE_URL;
      else process.env.NEXT_PUBLIC_API_BASE_URL = prev;
    }
  });

  it("normalizes nested server customItems ({id, added_at, payload}) and snake_case pendingShares cleanly", () => {
    const local = createEmptyProfileData();
    const remoteNested = {
      ...createEmptyProfileData(),
      customItems: [
        {
          id: 1416889,
          added_at: 1700000000000,
          payload: {
            title: "Perusu",
            year: "2025",
            genres: ["Comedy"],
            lang_code: "ta",
            source: "tmdb_share",
          },
        },
      ],
      pendingShares: [
        {
          id: "sh-1",
          url: "https://www.threads.net/@x/post/123",
          source_host: "threads.net",
          raw_text: "Perusu movie review",
          extracted_candidate: "Perusu",
          created_at: 1700000123456,
        },
      ],
    } as unknown as Profile["data"];

    const merged = mergeProfileData(local, remoteNested);
    expect(merged.customItems).toHaveLength(1);
    expect(merged.customItems[0].title).toBe("Perusu");
    expect(merged.customItems[0].id).toBe(1416889);
    expect(merged.pendingShares).toHaveLength(1);
    expect(merged.pendingShares?.[0].sourceHost).toBe("threads.net");
    expect(merged.pendingShares?.[0].rawText).toBe("Perusu movie review");
    expect(merged.pendingShares?.[0].createdAt).toBe(1700000123456);
  });

  it("excludes My List (watchlist) titles from discovery rails while keeping them as positive taste signals", () => {
    const saved = makeMovie(101, "Saved Thriller", ["Thriller"], ["dark"]);
    const similar = makeMovie(102, "New Thriller", ["Thriller"], ["dark"]);
    const unrelated = makeMovie(103, "Random Romance", ["Romance"], ["cozy"]);
    const catalog = [saved, similar, unrelated];
    const moviesById = new Map(catalog.map((m) => [m.id, m]));

    const data = {
      ...createEmptyProfileData(),
      watchlist: [101],
    };
    const model = buildTasteModel(moviesById, data);
    expect(model.excludedIds.has(101)).toBe(true);
    expect((model.genreWeights.thriller || 0) > 0).toBe(true);

    const ranked = rankTasteHome(catalog, model, "2026-12-26", 10);
    expect(ranked.some((m) => m.id === 101)).toBe(false);
    expect(ranked[0]?.id).toBe(102);
  });

  it("maps client event types (watchlist/unwatchlist) and sends model_version on impressions", async () => {
    let sentEvents: Array<Record<string, unknown>> = [];
    let sentImps: Array<Record<string, unknown>> = [];

    const res = await flushSyncQueue({
      optInEnabled: true,
      storageMode: "neon_central",
      events: [
        { client_event_id: "e1", item_id: 101, type: "watchlist" as never, ts: 1700000000000 },
        { client_event_id: "e2", item_id: 101, type: "unwatchlist" as never, ts: 1700000001000 },
      ],
      impressions: [
        {
          client_impression_id: "i1",
          tmdb_id: 102,
          surface: "taste_home",
          position: 0,
          dwell_ms: 2000,
          clicked: false,
          shown_at: 1700000002000,
          synced: false,
        },
      ],
      transport: {
        sendEvents: async (evs) => {
          sentEvents = evs;
          return { acked_ids: evs.map((e) => String(e.client_event_id)) };
        },
        sendImpressions: async (imps) => {
          sentImps = imps;
          return { acked_ids: imps.map((i) => String(i.client_impression_id)) };
        },
      },
    });

    expect(res.error).toBeNull();
    expect(sentEvents[0]?.event_type).toBe("watchlist_add");
    expect(sentEvents[1]?.event_type).toBe("watchlist_remove");
    expect(sentImps[0]?.model_version).toBe("client-taste-v1");
  });

  it("stamps model_version on recorded impressions from ImpressionTracker", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const tracker = createImpressionTracker({
      dwellThresholdMs: 10,
      onImpression: (imp) => seen.push(imp as unknown as Record<string, unknown>),
    });
    tracker.onFocusStart("taste_home", 102, 0);
    await new Promise((r) => setTimeout(r, 25));
    tracker.dispose();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.model_version).toBe("client-taste-v1");
  });

  it("computes watch-CRDT initial clock as max HLC (never relying on object insertion order)", () => {
    const state = loadWatchlistCrdt("test-clock-max", [999, 2, 50], "dev-a");
    expect(state.clock).not.toBeNull();
    for (const ts of Object.values(state.set.addSet)) {
      expect(compareHlc(state.clock!, ts)).toBeGreaterThanOrEqual(0);
    }
  });

  it("linkGuestProfileToGoogle imports guest ratings, watchlist, watched, likes, dislikes, and customItems while preserving Google identity", () => {
    const guest: Profile = {
      ...createDefaultPrimaryProfile(),
      id: "guest-local-1",
      name: "Guest Viewer",
      accountType: "guest",
      data: {
        ...createEmptyProfileData(),
        ratings: { "101": 5, "102": 4 },
        ratingTs: { "101": 1700000001000, "102": 1700000002000 },
        watchlist: [201, 202],
        watched: [301],
        likes: [101],
        dislikes: [401],
        customItems: [
          {
            id: 9001,
            title: "Indie Short",
            year: "2025",
            genres: ["Drama"],
            lang_code: "te",
            source: "manual",
            added_at: 1700000003000,
          },
        ],
        ignored: [501],
        inProgress: [{ movie_id: 601, platform: "Netflix", launched_at: 1700000004000 }],
        pendingShares: [
          {
            id: "ps-1",
            url: "https://www.instagram.com/reel/abc123/",
            sourceHost: "instagram.com",
            createdAt: 1700000005000,
          },
        ],
        addons: ["telugu-indies"],
      },
    };
    const existingGoogle: Profile = {
      ...createDefaultPrimaryProfile(),
      id: "viewer@gmail.com",
      name: "Real Google Name",
      email: "viewer@gmail.com",
      avatarUrl: "https://lh3.googleusercontent.com/avatar.png",
      accountType: "google",
      isPrimary: false,
      passwordHash: null,
      data: {
        ...createEmptyProfileData(),
        ratings: { "555": 3 },
        ratingTs: { "555": 1700000000000 },
        watchlist: [555],
      },
    };

    const result = linkGuestProfileToGoogle(
      [guest, existingGoogle],
      {
        id: "google-sub-1",
        email: "viewer@gmail.com",
        name: "Real Google Name",
        image: "https://lh3.googleusercontent.com/new-avatar.png",
      },
      guest.id
    );

    expect(result.copied).toBe(true);
    expect(result.profile.email).toBe("viewer@gmail.com");
    expect(result.profile.name).toBe("Real Google Name");
    expect(result.profile.avatarUrl).toBe("https://lh3.googleusercontent.com/avatar.png");
    expect(result.profile.data.ratings).toEqual({ "101": 5, "102": 4, "555": 3 });
    expect(result.profile.data.watchlist).toEqual(expect.arrayContaining([201, 202, 555]));
    expect(result.profile.data.watched).toEqual([301]);
    expect(result.profile.data.likes).toEqual([101]);
    expect(result.profile.data.dislikes).toEqual([401]);
    expect(result.profile.data.customItems.map((c) => c.id)).toContain(9001);
    expect(result.profile.data.ignored).toEqual([501]);
    expect(result.profile.data.inProgress?.map((e) => e.movie_id)).toEqual([601]);
    expect(result.profile.data.pendingShares?.map((s) => s.id)).toEqual(["ps-1"]);
    expect(result.profile.data.addons).toEqual(["telugu-indies"]);
  });

  it("createSingleFlightSaveQueue coalesces concurrent enqueues (A, B, C -> A then C) without overlap", async () => {
    const executed: string[] = [];
    let active = 0;
    let maxActive = 0;
    const resolvers: Array<() => void> = [];

    const queue = createSingleFlightSaveQueue<string>(async (item) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      executed.push(item);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      active -= 1;
    });

    expect(queue.isBusy()).toBe(false);
    const pA = queue.enqueue("A");
    expect(queue.isBusy()).toBe(true);
    const pB = queue.enqueue("B");
    const pC = queue.enqueue("C");

    // Flush microtasks so A starts executing while B and C are queued
    await Promise.resolve();
    expect(executed).toEqual(["A"]);
    expect(maxActive).toBe(1);

    // Finish A -> queue must coalesce B and execute C next
    resolvers.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(executed).toEqual(["A", "C"]);
    expect(maxActive).toBe(1);
    expect(queue.isBusy()).toBe(true);

    // Finish C -> all promises settle and queue becomes idle
    resolvers.shift()?.();
    await Promise.all([pA, pB, pC]);
    expect(executed).toEqual(["A", "C"]);
    expect(queue.isBusy()).toBe(false);
  });

  it("createSingleFlightSaveQueue clear() discards queued items before in-flight save finishes", async () => {
    const executed: string[] = [];
    const resolvers: Array<() => void> = [];

    const queue = createSingleFlightSaveQueue<string>(async (item) => {
      executed.push(item);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
    });

    const pA = queue.enqueue("A");
    void queue.enqueue("B");
    await Promise.resolve();
    expect(executed).toEqual(["A"]);

    queue.clear();
    expect(queue.isBusy()).toBe(false);

    // Enqueueing D after clear starts a fresh run that is not clobbered when A finishes
    const pD = queue.enqueue("D");
    await Promise.resolve();
    expect(executed).toEqual(["A", "D"]);

    resolvers[0]?.();
    await pA;
    // B must never have run, and D is still active
    expect(executed).toEqual(["A", "D"]);
    expect(queue.isBusy()).toBe(true);

    resolvers[1]?.();
    await pD;
    expect(executed).toEqual(["A", "D"]);
    expect(queue.isBusy()).toBe(false);
  });

  it("createSingleFlightSaveQueue clears stale pending state on reject so next enqueue runs cleanly", async () => {
    const executed: string[] = [];
    const rejectors: Array<(err: Error) => void> = [];

    const queue = createSingleFlightSaveQueue<string>(async (item) => {
      executed.push(item);
      if (item === "A") {
        await new Promise<void>((_, reject) => {
          rejectors.push(reject);
        });
      }
    });

    const pA = queue.enqueue("A");
    const pB = queue.enqueue("B");
    await Promise.resolve();
    expect(executed).toEqual(["A"]);
    expect(queue.isBusy()).toBe(true);

    rejectors.shift()?.(new Error("boom"));
    await expect(Promise.all([pA, pB])).rejects.toThrow("boom");
    expect(queue.isBusy()).toBe(false);

    await queue.enqueue("C");
    expect(executed).toEqual(["A", "C"]);
    expect(queue.isBusy()).toBe(false);
  });

  it("lets a local CRDT removal tombstone win over an epoch-0 seeded remote add", () => {
    const initial = loadWatchlistCrdt("tombstone-local", [101, 202], "dev-a", 1000);
    const afterRemove = applyWatchlistCrdtOp(initial, 101, false, "dev-a", 2000);
    const remoteEpochZero = loadWatchlistCrdt("tombstone-remote", [101, 202], "neon_remote", 0);

    const merged = mergeWatchlistCrdtStates(afterRemove, remoteEpochZero, "dev-a", 3000);
    expect(lwwValues(merged.set)).toEqual([202]);
    expect(merged.set.removeSet["101"]).toBeDefined();
  });

  it("reconcileWatchlistCrdtWithAuthoritativeRemote tombstones remotely removed items and adds remote additions", () => {
    const local = loadWatchlistCrdt("reconcile-local", [101, 202], "dev-a", 1000);
    const reconciled = reconcileWatchlistCrdtWithAuthoritativeRemote(
      local,
      [202, 303],
      "dev-a",
      5000
    );

    expect(lwwValues(reconciled.set)).toEqual([202, 303]);
    expect(reconciled.set.removeSet["101"]).toBeDefined();

    // Subsequent merge with a stale older/epoch-0 remote add must NOT resurrect 101
    const staleRemote = loadWatchlistCrdt("reconcile-stale", [101, 202], "neon_remote", 0);
    const merged = mergeWatchlistCrdtStates(reconciled, staleRemote, "dev-a", 6000);
    expect(lwwValues(merged.set)).toEqual([202, 303]);
  });

  it("applyRemoteProfileState drops ratings absent from authoritative remote state", () => {
    const local: Profile = {
      ...createDefaultPrimaryProfile(),
      id: "viewer@gmail.com",
      accountType: "google",
      email: "viewer@gmail.com",
      passwordHash: null,
      data: {
        ...createEmptyProfileData(),
        ratings: { "101": 5, "202": 4 },
        ratingTs: { "101": 1700000001000, "202": 1700000002000 },
        watchlist: [101, 202],
      },
    };

    const applied = applyRemoteProfileState(local, {
      ratings: { "202": 4 },
      ratingTs: { "202": 1700000002000 },
      watchlist: [202],
    });

    expect(applied.data.ratings).toEqual({ "202": 4 });
    expect(applied.data.ratings["101"]).toBeUndefined();
    expect(applied.data.ratingTs["101"]).toBeUndefined();
    expect(applied.data.watchlist).toEqual([202]);
  });

  it("mergeRatingsWithHlc respects rating-clear tombstones, newer re-ratings, and commutative tie-breaks", () => {
    const merged = mergeRatingsWithHlc(
      { "101": 5, "303": 3 },
      { "101": 1000, "303": 2000 },
      { "101": 5, "202": 4, "303": 5 },
      { "101": 1500, "202": 3000, "303": 2000 },
      { "101": 2000, "202": 2000 }
    );
    // Tombstone at 2000 beats older ratings (1000/1500) for 101
    expect(merged.ratings["101"]).toBeUndefined();
    // Newer rating (3000) supersedes older tombstone (2000) for 202
    expect(merged.ratings["202"]).toBe(4);
    expect(merged.ratingTs["202"]).toBe(3000);
    // Equal-timestamp tie-break is commutative (max value)
    expect(merged.ratings["303"]).toBe(5);
    const reversed = mergeRatingsWithHlc(
      { "303": 5 },
      { "303": 2000 },
      { "303": 3 },
      { "303": 2000 }
    );
    expect(reversed.ratings["303"]).toBe(5);
  });

  it("createWatchlistCrdt seeds pure in-memory CRDT state at epoch 0 without reading localStorage", () => {
    const crdt = createWatchlistCrdt([101, 202], "neon_remote", 0);
    expect(lwwValues(crdt.set)).toEqual([101, 202]);
    expect(crdt.set.addSet["101"]?.wallMs).toBe(0);
    expect(crdt.clock?.wallMs).toBe(0);
  });
});
