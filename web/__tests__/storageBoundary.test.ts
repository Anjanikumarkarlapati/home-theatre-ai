import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  fetchNeonProfileState,
  isGuestProfileId,
  saveNeonProfileState,
} from "@/lib/apiClient";
import {
  clearAuthState,
  exchangeGoogleTokenForSession,
  getAccessToken,
} from "@/lib/authClient";
import { findOrCreateGoogleProfile } from "@/lib/neonAuth";
import {
  applyRemoteProfileState,
  clearGoogleOfflineCache,
  createDefaultPrimaryProfile,
  createEmptyProfileData,
  createGuestProfile,
  getProfileStorageMode,
  isGoogleProfile,
  loadProfiles,
  saveProfiles,
} from "@/lib/profileStore";
import { flushSyncQueue } from "@/lib/syncQueue";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    get length() {
      return map.size;
    },
  };
}

const ORIGINAL_API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL;
const ORIGINAL_WINDOW = globalThis.window;
const ORIGINAL_FETCH = globalThis.fetch;

describe("Google central Neon vs device-local Guest storage boundary", () => {
  beforeEach(() => {
    clearAuthState();
    const localStorageMock = createMemoryStorage();
    const sessionStorageMock = createMemoryStorage();
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: localStorageMock,
        sessionStorage: sessionStorageMock,
        location: { protocol: "https:", hostname: "home-theatre-ai.vercel.app", origin: "https://home-theatre-ai.vercel.app" },
      },
      configurable: true,
      writable: true,
    });
    process.env.NEXT_PUBLIC_API_BASE_URL = "https://api.hometheatre.example";
  });

  afterEach(() => {
    clearAuthState();
    if (ORIGINAL_API_BASE === undefined) {
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_API_BASE_URL = ORIGINAL_API_BASE;
    }
    Object.defineProperty(globalThis, "window", {
      value: ORIGINAL_WINDOW,
      configurable: true,
      writable: true,
    });
    globalThis.fetch = ORIGINAL_FETCH;
    vi.restoreAllMocks();
  });

  it("classifies Google accounts as neon_central and Guest accounts as device_local", () => {
    const guest = createGuestProfile("Living Room Guest");
    const unlockedPrimary = createDefaultPrimaryProfile();
    const google = findOrCreateGoogleProfile([], {
      id: "sub_google_001",
      email: "viewer@gmail.com",
      name: "Google Viewer",
    }).profile;

    expect(getProfileStorageMode(guest)).toBe("device_local");
    expect(getProfileStorageMode(unlockedPrimary)).toBe("device_local");
    expect(getProfileStorageMode(google)).toBe("neon_central");
    expect(isGoogleProfile(google)).toBe(true);
    expect(isGoogleProfile(guest)).toBe(false);
    expect(isGuestProfileId(guest.id)).toBe(true);
    expect(isGuestProfileId(google.id)).toBe(false);
  });

  it("isolates Google offline cache from device-local Guest storage and clears only Google cache on sign-out", () => {
    const guest = createGuestProfile("Device Guest");
    guest.data.ratings["550"] = 5;
    guest.data.watchlist = [550];

    const google = findOrCreateGoogleProfile([], {
      id: "user_neon_99",
      email: "central@gmail.com",
      name: "Central User",
    }).profile;
    google.data.ratings["999"] = 4;
    google.data.watchlist = [999];

    saveProfiles([guest, google]);

    const localBucket = JSON.parse(window.localStorage.getItem("ht_profiles_v2") || "[]") as Array<{ id: string }>;
    const googleCacheBucket = JSON.parse(
      window.localStorage.getItem("ht_google_profile_cache_v1") || "[]"
    ) as Array<{ id: string }>;

    expect(localBucket.map((p) => p.id)).toEqual([guest.id]);
    expect(googleCacheBucket.map((p) => p.id)).toEqual([google.id]);

    clearGoogleOfflineCache();
    expect(window.localStorage.getItem("ht_google_profile_cache_v1")).toBeNull();

    const reloaded = loadProfiles();
    expect(reloaded.some((p) => p.id === google.id)).toBe(false);
    const reloadedGuest = reloaded.find((p) => p.id === guest.id);
    expect(reloadedGuest?.data.ratings["550"]).toBe(5);
    expect(reloadedGuest?.data.watchlist).toEqual([550]);
  });

  it("refuses Neon state reads/writes for Guest profile IDs with zero outbound network calls", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    await expect(fetchNeonProfileState("guest-abc123")).rejects.toBeInstanceOf(ApiError);
    await expect(saveNeonProfileState("guest_local", createEmptyProfileData())).rejects.toBeInstanceOf(
      ApiError
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks flushSyncQueue from sending events or impressions when storageMode is device_local", async () => {
    const sendEvents = vi.fn();
    const sendImpressions = vi.fn();

    const res = await flushSyncQueue({
      optInEnabled: true,
      storageMode: "device_local",
      events: [{ client_event_id: "e1", item_id: 101, type: "like", ts: 1700000000000, synced: false }],
      impressions: [
        {
          client_impression_id: "i1",
          tmdb_id: 101,
          surface: "home",
          position: 0,
          dwell_ms: 2000,
          clicked: false,
          shown_at: 1700000000000,
          synced: false,
        },
      ],
      transport: { sendEvents, sendImpressions },
    });

    expect(res.attempted).toBe(false);
    expect(sendEvents).not.toHaveBeenCalled();
    expect(sendImpressions).not.toHaveBeenCalled();
  });

  it("hydrates central Neon state into a Google profile while preserving unsynced local events", () => {
    const google = findOrCreateGoogleProfile([], {
      id: "user_hydrate",
      email: "sync@gmail.com",
      name: "Sync Viewer",
    }).profile;
    google.data.events = [
      { client_event_id: "ev-unsynced", item_id: 42, type: "like", ts: 1700000001000, synced: false },
      { client_event_id: "ev-synced", item_id: 43, type: "watch", ts: 1700000002000, synced: true },
    ];

    const hydrated = applyRemoteProfileState(google, {
      ratings: { "100": 5 },
      ratingTs: { "100": 1700000005000 },
      likes: [100],
      dislikes: [200],
      ignored: [300],
      watched: [100],
      watchlist: [400],
      inProgress: [{ movie_id: 400, platform: "Netflix", launched_at: 1700000006000 }],
      pendingShares: [
        {
          id: "share-1",
          url: "https://x.com/user/status/123",
          sourceHost: "x.com",
          extractedCandidate: "Kalki 2898 AD",
          createdAt: 1700000007000,
        },
      ],
      customItems: [],
      addons: ["Dolby Atmos"],
    });

    expect(hydrated.data.ratings["100"]).toBe(5);
    expect(hydrated.data.ignored).toEqual([300]);
    expect(hydrated.data.inProgress?.[0]).toEqual({
      movie_id: 400,
      platform: "Netflix",
      launched_at: 1700000006000,
    });
    expect(hydrated.data.pendingShares?.[0]?.extractedCandidate).toBe("Kalki 2898 AD");
    expect(hydrated.data.addons).toEqual(["Dolby Atmos"]);
    expect(hydrated.data.events.map((e) => e.client_event_id)).toEqual(["ev-unsynced"]);
  });

  it("exchanges Neon Auth Google token for an in-memory backend JWT without storing tokens in Web Storage", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "eyJhbGciOiJIUzI1NiJ9.payload.sig",
          token_type: "Bearer",
          expires_in: 900,
          profile_id: "google-sub-1",
          scopes: ["profile:read", "profile:write", "events:write"],
          account_type: "google",
          email: "viewer@gmail.com",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const tokenRes = await exchangeGoogleTokenForSession("neon-google-jwt-token-value", "web");

    expect(tokenRes.profile_id).toBe("google-sub-1");
    expect(tokenRes.account_type).toBe("google");
    expect(getAccessToken()).toBe("eyJhbGciOiJIUzI1NiJ9.payload.sig");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.hometheatre.example/api/v1/auth/google");
    expect(init.credentials).toBe("include");
    expect((init.headers as Record<string, string>)["X-Requested-With"]).toBe("HomeTheatreAI");
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });
});
