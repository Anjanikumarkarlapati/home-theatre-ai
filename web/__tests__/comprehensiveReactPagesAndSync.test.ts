import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TopNavBar } from "@/components/TopNavBar";
import { MobileBottomNav } from "@/components/MobileBottomNav";
import { SyncStatusPill } from "@/components/SyncStatusPill";
import { ShareResolutionDrawer } from "@/components/ShareResolutionDrawer";
import { PendingShareInbox } from "@/components/PendingShareInbox";
import { MovieDetailModal } from "@/components/MovieDetailModal";
import { PairPhoneModal } from "@/components/PairPhoneModal";
import { OTTImportHubModal } from "@/components/OTTImportHubModal";
import { ProductHighlightsStrip } from "@/components/ProductHighlightsStrip";
import { SimilarPodiumView } from "@/components/SimilarPodiumView";
import { createEmptyProfileData, applyRemoteProfileState } from "@/lib/profileStore";
import { buildTasteModel, rankAntiHypeHiddenGems } from "@/lib/tasteEngine";
import { rankSimilarMovies } from "@/lib/similarMovies";
import {
  decideShareOutcome,
  extractAndValidateSharePayload,
  resolveShareViaPipeline,
} from "@/lib/shareMatcher";
import { applyShareDecision } from "@/lib/shareOutcome";
import {
  clearShortcodeCache,
  isAllowedShareTargetUrl,
  resolveSharedLinkServer,
} from "@/lib/server/sharedLinkResolver";
import { clearDistributedMemoryStore } from "@/lib/server/distributedStore";
import {
  issueGoogleBridgeToken,
  issueLocalSessionToken,
} from "@/lib/server/googleSessionBridge";
import {
  bumpProfileSyncRev,
  subscribeProfileRev,
  subscribeTvPairSignal,
} from "@/lib/server/realtimeHub";
import { detectDeviceProfile } from "@/lib/deviceProfile";
import { normalizeTvKey } from "@/lib/tvBridge";
import type { Movie, PendingShareItem, Profile } from "@/lib/types";

const WEB_ROOT = path.resolve(__dirname, "..");

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    score: "8.1",
    score_num: 8.1,
    bayesian_quality: 8.0,
    vote_count: 520,
    lang_code: overrides.lang_code ?? "te",
    original_language: overrides.original_language ?? overrides.lang_code ?? "te",
    language: "Telugu",
    runtime: 128,
    genres: ["Thriller", "Mystery"],
    categories: ["all_movies"],
    director: "Venkat Ramji",
    cast: "Adivi Sesh, Regina Cassandra",
    platforms: ["Prime Video", "Netflix"],
    moods: ["gripping", "twisty"],
    overview: "A tightly wound investigative thriller with layered twists.",
    keywords: ["investigation", "mystery", "twist"],
    is_released: true,
    actions: [
      {
        platform: "Prime Video",
        launch_url: "https://www.primevideo.com/detail/sample",
        access: "subscription",
        is_direct: true,
      },
    ],
    social: { buzz_score: 72 },
    classifier: { confidence: 0.88, primary_mood: "gripping" },
    ...overrides,
  };
}

const SAMPLE_CATALOG: Movie[] = [
  makeMovie({ id: 579974, title: "RRR", year: "2022", genres: ["Action", "Drama"], director: "S. S. Rajamouli", platforms: ["Netflix", "ZEE5"] }),
  makeMovie({ id: 1068452, title: "Hi Nanna", year: "2023", genres: ["Drama", "Romance"], director: "Shouryuv", platforms: ["Netflix"] }),
  makeMovie({ id: 1069945, title: "Manjummel Boys", year: "2024", lang_code: "te", original_language: "ml", is_dubbed: true, genres: ["Thriller", "Adventure"], director: "Chidambaram", platforms: ["JioHotstar"] }),
  makeMovie({ id: 1149791, title: "Premalu", year: "2024", lang_code: "te", original_language: "ml", is_dubbed: true, genres: ["Comedy", "Romance"], director: "Girish A.D.", platforms: ["Aha", "JioHotstar"] }),
  makeMovie({ id: 2001, title: "Evaru", year: "2019", genres: ["Thriller", "Mystery"], director: "Venkat Ramji", platforms: ["Prime Video"] }),
  makeMovie({ id: 2002, title: "Kshanam", year: "2016", genres: ["Thriller", "Mystery"], director: "Ravikanth Perepu", platforms: ["JioHotstar"] }),
];

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "google_viewer_test",
    name: "Anjani",
    isPrimary: true,
    passwordHash: null,
    createdAt: 1700000000000,
    accountType: "google",
    email: "viewer@gmail.com",
    data: createEmptyProfileData(),
    ...overrides,
  };
}

const ORIGINAL_JWT_SECRET = process.env.HT_JWT_SECRET;

afterEach(() => {
  clearDistributedMemoryStore();
  clearShortcodeCache();
  if (ORIGINAL_JWT_SECRET === undefined) delete process.env.HT_JWT_SECRET;
  else process.env.HT_JWT_SECRET = ORIGINAL_JWT_SECRET;
});

describe("1. React Pages Architecture, Routes & Interactive Button Render Audit", () => {
  it("exports dedicated Next.js React pages for Home, Search, Similar, My List, Remote, and Share (Choose page removed)", () => {
    const expectedPages = [
      "app/page.tsx",
      "app/search/page.tsx",
      "app/similar/page.tsx",
      "app/list/page.tsx",
      "app/remote/page.tsx",
      "app/share/page.tsx",
    ];
    for (const rel of expectedPages) {
      const fullPath = path.join(WEB_ROOT, rel);
      expect(fs.existsSync(fullPath), `${rel} must exist`).toBe(true);
      const src = fs.readFileSync(fullPath, "utf8");
      expect(src).toMatch(/export\s+default\s+function/);
    }
    expect(fs.existsSync(path.join(WEB_ROOT, "app/choose/page.tsx"))).toBe(false);

    const homeSrc = fs.readFileSync(path.join(WEB_ROOT, "app/page.tsx"), "utf8");
    // Verify URL deep-linking (?q=, ?id=), Surprise Me powered by rankNextWatchCandidates, Clear button, and Open Full Similar bridge
    expect(homeSrc).not.toContain("<ProductHighlightsStrip");
    expect(homeSrc).not.toContain("<UnifiedFilterBar");
    expect(homeSrc).not.toContain("<ChooseMovieStage");
    expect(homeSrc).toContain("rankNextWatchCandidates");
    expect(homeSrc).toContain('id="ht-list-surprise-btn"');
    expect(homeSrc).toContain('id="ht-list-import-ott-btn"');
    expect(homeSrc).toContain('id="ht-share-clear-btn"');
    expect(homeSrc).toContain('id="ht-share-submit-btn"');
    expect(homeSrc).toContain("onExploreSimilar");
    expect(homeSrc).toContain('params.get("q")');
    expect(homeSrc).toContain('params.get("id")');
  });

  it("renders TopNavBar, MobileBottomNav, and SyncStatusPill with all destinations and accessible interactive buttons", () => {
    const topHtml = renderToStaticMarkup(
      React.createElement(TopNavBar, {
        activeDestination: "home",
        onSelectDestination: () => {},
        navLayout: "top",
        autoMinimizeBar: false,
        isTv: false,
        isGuest: false,
        profileName: "Anjani",
        voiceLabel: "Voice Search",
        watchlistCount: 5,
        pinnedOtts: ["Netflix", "Prime Video"],
        activePlatform: "ALL",
        onSelectPlatform: () => {},
        onOpenVoice: () => {},
        onOpenAccount: () => {},
        onLockSwitch: () => {},
        syncStatus: {
          mode: "neon_central",
          pendingCount: 0,
          syncing: false,
          needsReconnect: false,
          error: null,
        },
      })
    );
    expect(topHtml).toContain('data-nav-dest="home"');
    expect(topHtml).toContain('data-nav-dest="search"');
    expect(topHtml).toContain('data-nav-dest="similar"');
    expect(topHtml).not.toContain('data-nav-dest="choose"');
    expect(topHtml).toContain('data-nav-dest="list"');
    expect(topHtml).toContain('id="ht-top-voice-btn"');
    expect(topHtml).toContain('id="ht-top-account-btn"');
    expect(topHtml).toContain('id="ht-lock-switch-btn"');
    expect(topHtml).toContain("Synced");

    const mobileHtml = renderToStaticMarkup(
      React.createElement(MobileBottomNav, {
        activeTab: "similar",
        onSelect: () => {},
      })
    );
    expect(mobileHtml).toContain("grid-cols-4");
    expect(mobileHtml).toContain('data-mobile-tab="home"');
    expect(mobileHtml).toContain('data-mobile-tab="search"');
    expect(mobileHtml).toContain('data-mobile-tab="similar"');
    expect(mobileHtml).toContain('data-mobile-tab="list"');

    const reconnectPill = renderToStaticMarkup(
      React.createElement(SyncStatusPill, {
        mode: "neon_central",
        pendingCount: 2,
        needsReconnect: true,
        onReconnect: () => {},
      })
    );
    expect(reconnectPill).toContain("Reconnect Google");
    expect(reconnectPill).toContain("min-h-[44px]");
  });

  it("renders MovieDetailModal (with Open Full Similar CTA & 5-star buttons), ShareResolutionDrawer, PendingShareInbox, OTTImportHubModal, PairPhoneModal, and SimilarPodiumView cleanly", () => {
    const movie = SAMPLE_CATALOG[0]!;
    const detailHtml = renderToStaticMarkup(
      React.createElement(MovieDetailModal, {
        movie,
        allMovies: SAMPLE_CATALOG,
        userRating: 4,
        isWatched: true,
        isWatchlisted: true,
        isDisliked: false,
        onClose: () => {},
        onRate: () => {},
        onToggleWatched: () => {},
        onToggleWatchlist: () => {},
        onToggleDislike: () => {},
        onOpenMovie: () => {},
        onExploreSimilar: () => {},
        onOttLaunch: () => {},
        onShareMovie: () => {},
        defaultShareUsername: "Anjani",
      })
    );
    expect(detailHtml).toContain('id="ht-modal-open-similar-btn"');
    expect(detailHtml).toContain("Open Full Similar");
    expect(detailHtml).toContain('id="ht-rate-stars"');
    expect(detailHtml).toContain('id="ht-rate-clear-btn"');

    const drawerHtml = renderToStaticMarkup(
      React.createElement(ShareResolutionDrawer, {
        stage: "confirm",
        sourceHost: "instagram.com",
        candidates: [
          {
            id: 579974,
            title: "RRR",
            year: "2022",
            lang: "TE",
            confidence: 0.91,
            reason: "Caption title match",
          },
        ],
        onSelectCandidate: () => {},
        onSavePending: () => {},
        onClose: () => {},
      })
    );
    expect(drawerHtml).toContain("Pick the right movie");
    expect(drawerHtml).toContain("Save to Pending Inbox");
    expect(drawerHtml).toContain("RRR");

    const pendingItem: PendingShareItem = {
      id: "pend_1",
      url: "https://www.instagram.com/reel/AbCd12345/",
      sourceHost: "instagram.com",
      extractedCandidate: "Hi Nanna",
      createdAt: 1700000000000,
    };
    const inboxHtml = renderToStaticMarkup(
      React.createElement(PendingShareInbox, {
        items: [pendingItem],
        catalog: SAMPLE_CATALOG,
        screenshotBusy: false,
        screenshotHint: null,
        onSelectMovie: () => {},
        onRemoveItem: () => {},
        onUploadScreenshot: () => {},
        onAutoRetryItem: async () => ({ resolved: false }),
        onAudioListenResolved: () => {},
      })
    );
    expect(inboxHtml).toContain("Listen to Reel");
    expect(inboxHtml).toContain("Auto-Identify AI");
    expect(inboxHtml).toContain("Speak Hint");
    expect(inboxHtml).toContain("Open Reel ↗");
    expect(inboxHtml).toContain("Dismiss");
    expect(inboxHtml).toContain("Hi Nanna");

    const ottHtml = renderToStaticMarkup(
      React.createElement(OTTImportHubModal, {
        open: true,
        profile: makeProfile(),
        allMovies: SAMPLE_CATALOG,
        onApplyProfile: () => {},
        onClose: () => {},
      })
    );
    expect(ottHtml).toContain("Netflix");
    expect(ottHtml).toContain("Prime Video");
    expect(ottHtml).toContain("JioHotstar");
    expect(ottHtml).toContain("Apple TV+");

    const pairHtml = renderToStaticMarkup(
      React.createElement(PairPhoneModal, {
        open: true,
        isTv: true,
        mode: "google-login",
        onClose: () => {},
      })
    );
    expect(pairHtml).toContain("Sign in with Google or your CineQ account on your phone.");
    expect(pairHtml).toContain("Generating secure QR code");

    const similarHtml = renderToStaticMarkup(
      React.createElement(SimilarPodiumView, {
        catalog: SAMPLE_CATALOG,
        anchorMovie: SAMPLE_CATALOG[4]!,
        watchlistIds: new Set([2001]),
        ratings: { "2001": 5 },
        onSelectAnchor: () => {},
        onOpenMovie: () => {},
        onToggleWatchlist: () => {},
      })
    );
    expect(similarHtml).toContain("Evaru");
    expect(similarHtml).toContain("Kshanam");

    const highlightsHtml = renderToStaticMarkup(
      React.createElement(ProductHighlightsStrip, {
        catalogCount: 1350,
        watchlistCount: 6,
        onOpenChoose: () => {},
        onOpenMicQr: () => {},
        onOpenSimilar: () => {},
        onOpenSocialShare: () => {},
        onOpenOttImport: () => {},
      })
    );
    expect(highlightsHtml).toContain('id="ht-product-highlights"');
    expect(highlightsHtml).toContain("1,350+");
    expect(highlightsHtml).toContain("AI Mood Fit");
    expect(highlightsHtml).toContain("Cinema Mic QR");
    expect(highlightsHtml).toContain("4-App Deep-Link");
    expect(highlightsHtml).toContain("All-Screen Sync");
  });
});

describe("2. Social Media Link Predictor End-to-End Multi-Platform Verification", () => {
  it("validates supported social platforms and rejects SSRF / unsafe URLs", () => {
    const allowed = [
      "https://www.instagram.com/reel/CxYz12345/",
      "https://www.threads.net/@cine/post/AbC123",
      "https://www.facebook.com/share/r/FbReel123/",
      "https://x.com/tollywood/status/1823456789012345",
      "https://youtu.be/abcDEF12345",
      "https://www.tiktok.com/@movies/video/745678901234567890",
      "https://www.reddit.com/r/tollywood/comments/1a2b3c4/rrr/",
      "https://www.imdb.com/title/tt8178634/",
      "https://letterboxd.com/film/rrr/",
    ];
    for (const u of allowed) {
      expect(isAllowedShareTargetUrl(u), `${u} must be allowed`).toBe(true);
      expect(extractAndValidateSharePayload({ text: u }).ok).toBe(true);
    }

    const blocked = [
      "javascript:alert(1)",
      "http://127.0.0.1:8000/admin",
      "https://169.254.169.254/latest/meta-data/",
      "https://evil-phishing.example.com/reel/123",
    ];
    for (const u of blocked) {
      expect(isAllowedShareTargetUrl(u), `${u} must be blocked`).toBe(false);
    }
  });

  it("predicts movie from shared link end-to-end and auto-adds to My List without touching external network", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("resolve-shared-link")) {
        const res = await resolveSharedLinkServer({
          url: "https://www.instagram.com/reel/HiNannaReel88/",
          userText: "Hi Nanna emotional scene Nani",
          fetchImpl: vi.fn(async () =>
            new Response(
              `<html><head><meta property="og:title" content="Hi Nanna (2023) - Nani &amp; Mrunal Thakur" /></head></html>`,
              { status: 200, headers: { "content-type": "text/html" } }
            )
          ) as unknown as typeof fetch,
          bypassCache: true,
        });
        return new Response(JSON.stringify(res), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ tier: "pending", verifiedMatchId: null, confidence: 0.3 }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const moviesById = new Map(SAMPLE_CATALOG.map((m) => [m.id, m]));
    const resolution = await resolveShareViaPipeline({
      raw: {
        url: "https://www.instagram.com/reel/HiNannaReel88/",
        text: "Hi Nanna emotional scene Nani",
      },
      catalog: SAMPLE_CATALOG,
      moviesById,
      resolveEndpointUrl: "https://home-theatre-ai.vercel.app/api/resolve-shared-link/",
      matchEndpointUrl: "https://home-theatre-ai.vercel.app/api/share/match/",
      isSignedIn: true,
      fetchImpl: mockFetch,
      fallbackCandidates: () => [],
    });

    const decision = decideShareOutcome(resolution);
    expect(decision.action).toBe("add_catalog");
    const applied = applyShareDecision(makeProfile(), decision, resolution.validated!, {
      nowMs: 1700000000000,
    });
    expect(applied.profile.data.watchlist).toContain(1068452);
  });
});

describe("3. TV Account Sync (Google + Local QR Login, SSE Wake-Up, Anti-Enumeration & Remote Relay)", () => {
  it("completes full Google TV QR login with SSE wake-up signal, rejects bad secret, and prevents replay", async () => {
    process.env.HT_JWT_SECRET = "comprehensive-multi-test-jwt-secret-32chars!";
    const pairRoute = await import("@/app/api/auth/tv-pair/route");
    const approveRoute = await import("@/app/api/auth/tv-pair/approve/route");
    const origin = "https://home-theatre-ai.vercel.app";

    // 1. TV creates QR pair code
    const createRes = await pairRoute.POST(
      new NextRequest(`${origin}/api/auth/tv-pair/`, {
        method: "POST",
        headers: { Origin: origin },
      })
    );
    expect(createRes.status).toBe(201);
    const { code, pollSecret } = (await createRes.json()) as {
      code: string;
      pollSecret: string;
    };

    // 2. Wrong pollSecret (valid hex format) must be rejected with 403 (anti-enumeration)
    const badPoll = await pairRoute.GET(
      new NextRequest(`${origin}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: origin, "X-TV-Poll-Secret": "a".repeat(48) },
      })
    );
    expect(badPoll.status).toBe(403);

    // 3. Cookie auth without X-Requested-With CSRF header on /approve must be rejected with 401
    const localToken = await issueLocalSessionToken("anjani_tv", "Anjani TV", 3600, 1);
    expect(localToken).toBeTruthy();

    const csrfFail = await approveRoute.POST(
      new NextRequest(`${origin}/api/auth/tv-pair/approve/`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          Cookie: `ht_local_session=${localToken}`,
        },
        body: JSON.stringify({ code }),
      })
    );
    expect(csrfFail.status).toBe(401);

    // 4. Listen for instant SSE wake-up signal while phone approves with CSRF header
    const signals: string[] = [];
    const unsub = subscribeTvPairSignal(code, (sig) => signals.push(sig.status));
    const approveRes = await approveRoute.POST(
      new NextRequest(`${origin}/api/auth/tv-pair/approve/`, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          "X-Requested-With": "HomeTheatreAI",
          Authorization: `Bearer ${localToken}`,
        },
        body: JSON.stringify({ code }),
      })
    );
    unsub();
    expect(approveRes.status).toBe(200);
    expect(signals).toEqual(["approved"]);

    // 5. TV polls once and receives approved bridge token + profile
    const pollOk = await pairRoute.GET(
      new NextRequest(`${origin}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: origin, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(pollOk.status).toBe(200);
    const pollData = (await pollOk.json()) as {
      status: string;
      profile_id: string;
      auth_provider?: string;
      username?: string;
      bridge_token: string;
    };
    expect(pollData.status).toBe("approved");
    expect(pollData.profile_id).toBe("local_anjani_tv");
    expect(pollData.auth_provider).toBe("local");
    expect(pollData.username).toBe("anjani_tv");
    expect(pollData.bridge_token).toBeTruthy();

    // 6. Single-use claim: replay poll must fail with 403
    const replayPoll = await pairRoute.GET(
      new NextRequest(`${origin}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: origin, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(replayPoll.status).toBe(403);
  });

  it("relays both voice_query and share_link commands from Phone Remote to TV", async () => {
    const relayRoute = await import("@/app/api/remote/relay/route");
    const origin = "https://home-theatre-ai.vercel.app";

    const sendVoice = await relayRoute.POST(
      new NextRequest(`${origin}/api/remote/relay/`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "TV7890",
          type: "voice_query",
          query: "telugu crime thriller under 2 hours",
          command_id: "cmd_voice_1",
        }),
      })
    );
    expect(sendVoice.status).toBe(200);

    const sendShare = await relayRoute.POST(
      new NextRequest(`${origin}/api/remote/relay/`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          code: "TV7890",
          type: "share_link",
          query: "https://www.instagram.com/reel/AbCd12345/",
          command_id: "cmd_share_2",
        }),
      })
    );
    expect(sendShare.status).toBe(200);

    const drain = await relayRoute.GET(
      new NextRequest(`${origin}/api/remote/relay/?code=TV7890&since=0`, {
        method: "GET",
        headers: { Origin: origin },
      })
    );
    expect(drain.status).toBe(200);
    const data = (await drain.json()) as {
      commands: Array<{ type: string; command_id: string; query: string }>;
    };
    expect(data.commands.map((c) => c.command_id)).toEqual(["cmd_voice_1", "cmd_share_2"]);
    expect(data.commands[1]?.type).toBe("share_link");
  });
});

describe("4. Project Account Sync (Deltas, Real-Time Revision Hub, State Merge & Anti-Hype Ranking)", () => {
  it("enforces authentication on /api/profile/deltas/ and /api/profile/stream/ and merges synced profile data cleanly", async () => {
    process.env.HT_JWT_SECRET = "comprehensive-multi-test-jwt-secret-32chars!";
    const deltasRoute = await import("@/app/api/profile/deltas/route");
    const streamRoute = await import("@/app/api/profile/stream/route");
    const origin = "https://home-theatre-ai.vercel.app";

    // Unauthenticated delta POST must return 401
    const unauthDelta = await deltasRoute.POST(
      new NextRequest(`${origin}/api/profile/deltas/`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ delta: { watchlist: [579974] } }),
      })
    );
    expect(unauthDelta.status).toBe(401);

    // Unauthenticated stream GET must return 401
    const unauthStream = await streamRoute.GET(
      new NextRequest(`${origin}/api/profile/stream/`, {
        method: "GET",
        headers: { Origin: origin },
      })
    );
    expect(unauthStream.status).toBe(401);

    // Local account token verification + real-time sync_rev broadcast
    const localToken = await issueLocalSessionToken("family_tv", "Family TV", 3600, 1);
    expect(localToken).toBeTruthy();

    const revs: number[] = [];
    const unsub = subscribeProfileRev("local_family_tv", (sig) => revs.push(sig.syncRev));
    const r1 = await bumpProfileSyncRev("local_family_tv", { sourceDevice: "laptop" });
    const r2 = await bumpProfileSyncRev("local_family_tv", { sourceDevice: "tv" });
    unsub();
    expect(r2.syncRev).toBeGreaterThan(r1.syncRev);
    expect(revs).toEqual([r1.syncRev, r2.syncRev]);

    // applyRemoteProfileState merges ratings, watchlist, dislikes, abandoned, ottImportMeta & syncRev cleanly
    const baseProfile = makeProfile();
    const merged = applyRemoteProfileState(baseProfile, {
      ratings: { "2001": 5 },
      ratingTs: { "2001": 1700000000000 },
      likes: [2001],
      dislikes: [579974],
      ignored: [],
      watched: [2001],
      watchlist: [2002, 1068452],
      abandoned: [1149791],
      ottImportMeta: {
        netflix_export: {
          lastImportedAt: 1700000000000,
          matched: 12,
          watched: 9,
          likes: 3,
          dislikes: 1,
          watchlist: 2,
          abandoned: 1,
        },
      },
      syncRev: r2.syncRev,
    });
    expect(merged.data.ratings["2001"]).toBe(5);
    expect(merged.data.watchlist).toContain(2002);
    expect(merged.data.abandoned).toContain(1149791);
    expect(merged.data.syncRev).toBe(r2.syncRev);

    // Downstream anti-hype Home & Similar respect synced dislikes and abandoned items
    const catalogById = new Map(SAMPLE_CATALOG.map((m) => [m.id, m]));
    const taste = buildTasteModel(catalogById, merged.data);
    const gems = rankAntiHypeHiddenGems(SAMPLE_CATALOG, taste, "2026-12-31", 5);
    expect(gems.some((m) => m.id === 579974)).toBe(false);
    expect(gems.some((m) => m.id === 1149791)).toBe(false);

    const similar = rankSimilarMovies(SAMPLE_CATALOG[4]!, SAMPLE_CATALOG, "all", new Set(), 5, {
      pureCinema: true,
      hideWatched: true,
      tasteModel: taste,
      suppressDislikedIds: taste.negativeIds,
    });
    expect(similar.some((s) => s.movie.id === 579974)).toBe(false);
    expect(similar.some((s) => s.movie.id === 2001)).toBe(false);
  });
});

describe("5. All Device & TV Ecosystems + Customized 5-Pillar Visual Design System", () => {
  it("accurately classifies all Smart TV, Mobile, Tablet, Foldable, Desktop, and Ultrawide ecosystems", () => {
    const tvCases: Array<{
      name: string;
      ua: string;
      w: number;
      h: number;
      opts?: Parameters<typeof detectDeviceProfile>[3];
      eco: string;
    }> = [
      {
        name: "Android TV WebView Bridge",
        ua: "Mozilla/5.0 (Linux; Android 12; SHIELD Android TV)",
        w: 1920,
        h: 1080,
        opts: { hasAndroidBridge: true },
        eco: "android-tv",
      },
      {
        name: "Google TV",
        ua: "Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 GoogleTV/12.0",
        w: 1920,
        h: 1080,
        eco: "google-tv",
      },
      {
        name: "Amazon Fire TV",
        ua: "Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7242) Silk/98.0 Fire TV",
        w: 1920,
        h: 1080,
        eco: "fire-tv",
      },
      {
        name: "Samsung Tizen TV",
        ua: "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 SamsungBrowser/5.0",
        w: 1920,
        h: 1080,
        eco: "tizen",
      },
      {
        name: "LG webOS TV",
        ua: "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 WebOS/23",
        w: 1920,
        h: 1080,
        eco: "webos",
      },
      {
        name: "Apple TV tvOS",
        ua: "Mozilla/5.0 (AppleTV14,1; CPU tvOS 18_0 like Mac OS X)",
        w: 1920,
        h: 1080,
        eco: "apple-tv",
      },
      {
        name: "Roku TV",
        ua: "Roku/DVP-12.5 (12.5.0.4178)",
        w: 1920,
        h: 1080,
        eco: "roku-tv",
      },
      {
        name: "Hisense VIDAA TV",
        ua: "Mozilla/5.0 (Linux; U; VIDAA/6.0; Hisense TV)",
        w: 1920,
        h: 1080,
        eco: "vidaa-tv",
      },
    ];

    for (const tc of tvCases) {
      const profile = detectDeviceProfile(tc.ua, tc.w, tc.h, tc.opts);
      expect(profile.isTv, `${tc.name} must be detected as TV`).toBe(true);
      expect(profile.ecosystem, `${tc.name} ecosystem`).toBe(tc.eco);
      expect(profile.formFactor, `${tc.name} formFactor`).toBe("tv");
      expect(profile.inputModality, `${tc.name} inputModality`).toBe("dpad");
      expect(profile.voiceMode, `${tc.name} voiceMode`).toBe("phone_remote");
    }

    const nonTvCases: Array<{
      name: string;
      ua: string;
      w: number;
      h: number;
      opts?: Parameters<typeof detectDeviceProfile>[3];
      eco: string;
      formFactor: string;
      modality: string;
    }> = [
      {
        name: "iPhone iOS",
        ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148",
        w: 390,
        h: 844,
        opts: { maxTouchPoints: 5, pointerCoarse: true },
        eco: "ios",
        formFactor: "mobile",
        modality: "touch",
      },
      {
        name: "Android Mobile",
        ua: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36",
        w: 412,
        h: 915,
        opts: { maxTouchPoints: 5, pointerCoarse: true },
        eco: "android-mobile",
        formFactor: "mobile",
        modality: "touch",
      },
      {
        name: "iPadOS Tablet",
        ua: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
        w: 1024,
        h: 768,
        opts: { maxTouchPoints: 5, pointerCoarse: true },
        eco: "ipados",
        formFactor: "tablet",
        modality: "touch",
      },
      {
        name: "Foldable Unfolded",
        ua: "Mozilla/5.0 (Linux; Android 15; SM-F956B) AppleWebKit/537.36 Mobile Safari/537.36",
        w: 840,
        h: 760,
        opts: { maxTouchPoints: 5, pointerCoarse: true },
        eco: "android-mobile",
        formFactor: "foldable",
        modality: "touch",
      },
      {
        name: "macOS Desktop",
        ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        w: 1440,
        h: 900,
        opts: { maxTouchPoints: 0 },
        eco: "macos",
        formFactor: "desktop",
        modality: "pointer",
      },
      {
        name: "Windows Desktop",
        ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        w: 1366,
        h: 768,
        opts: { maxTouchPoints: 0 },
        eco: "windows",
        formFactor: "desktop",
        modality: "pointer",
      },
      {
        name: "Linux Ultrawide Desktop",
        ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        w: 3440,
        h: 1440,
        opts: { maxTouchPoints: 0 },
        eco: "linux",
        formFactor: "ultrawide",
        modality: "pointer",
      },
    ];

    for (const nc of nonTvCases) {
      const profile = detectDeviceProfile(nc.ua, nc.w, nc.h, nc.opts);
      expect(profile.isTv, `${nc.name} must NOT be TV`).toBe(false);
      expect(profile.ecosystem, `${nc.name} ecosystem`).toBe(nc.eco);
      expect(profile.formFactor, `${nc.name} formFactor`).toBe(nc.formFactor);
      expect(profile.inputModality, `${nc.name} inputModality`).toBe(nc.modality);
      expect(profile.voiceMode, `${nc.name} voiceMode`).toBe("built_in_mic");
    }
  });

  it("normalizes TV remote keys across Android TV, Samsung Tizen, LG webOS, D-pad, Voice & 1-9 Mood keys", () => {
    expect(normalizeTvKey("Enter")).toEqual({ type: "confirm" });
    expect(normalizeTvKey("Unidentified", 23)).toEqual({ type: "confirm" }); // Android DPAD_CENTER
    expect(normalizeTvKey("Escape")).toEqual({ type: "back" });
    expect(normalizeTvKey("Unidentified", 10009)).toEqual({ type: "back" }); // Samsung Tizen Return
    expect(normalizeTvKey("Unidentified", 461)).toEqual({ type: "back" }); // LG webOS Back
    expect(normalizeTvKey("Unidentified", 4)).toEqual({ type: "back" }); // Android TV Back
    expect(normalizeTvKey("BrowserSearch")).toEqual({ type: "voice" });
    expect(normalizeTvKey("Unidentified", 84)).toEqual({ type: "voice" }); // Android TV Search
    expect(normalizeTvKey("ArrowUp")).toEqual({ type: "up" });
    expect(normalizeTvKey("ArrowDown")).toEqual({ type: "down" });
    expect(normalizeTvKey("ArrowLeft")).toEqual({ type: "left" });
    expect(normalizeTvKey("ArrowRight")).toEqual({ type: "right" });
    expect(normalizeTvKey("5")).toEqual({ type: "shortcut", digit: 5 });
  });

  it("enforces CineQ 5-pillar visual design system (Visual hierarchy, 8pt grid, 4-size type scale, 3-tier layered glass & warm ambient light)", () => {
    const css = fs.readFileSync(path.join(WEB_ROOT, "app/globals.css"), "utf8");
    // 1. Visual hierarchy lead KPI number
    expect(css).toContain(".ht-kpi-lead {");
    // 2. Strict 8-point grid tokens
    expect(css).toContain("--space-1: 8px;");
    expect(css).toContain("--space-2: 16px;");
    expect(css).toContain("--space-3: 24px;");
    expect(css).toContain("--space-4: 32px;");
    expect(css).toContain("--space-6: 48px;");
    expect(css).toContain("--space-8: 64px;");
    // 3. Strict 4-size type scale
    expect(css).toContain("--type-display:");
    expect(css).toContain("--type-heading:");
    expect(css).toContain("--type-body:");
    expect(css).toContain("--type-meta:");
    expect(css).toContain(".ht-type-display {");
    expect(css).toContain(".ht-type-heading {");
    expect(css).toContain(".ht-type-body {");
    expect(css).toContain(".ht-type-meta {");
    // 4. 3-tier Layered Glass + TV matte fallback
    expect(css).toContain(".ht-glass {");
    expect(css).toContain(".ht-glass-l1 {");
    expect(css).toContain(".ht-glass-l2 {");
    expect(css).toContain(".ht-glass-l3 {");
    expect(css).toContain(".ht-tv-mode .ht-glass-l1,");
    expect(css).toContain(".ht-tv-mode .ht-glass-l2,");
    expect(css).toContain(".ht-tv-mode .ht-glass-l3,");
    // 5. CineQ Obsidian & Champagne Gold (IMAX Prestige) palette & warm ambient light
    expect(css).toContain("--bg-obsidian: #09090b;");
    expect(css).toContain("--bg-card: #131317;");
    expect(css).toContain("--bg-elevated: #1d1d23;");
    expect(css).toContain("--text-primary: #f5f2eb;");
    expect(css).toContain("--accent-primary: #e6b84c;");
    expect(css).toContain("--accent-primary-hover: #f2ca63;");
    expect(css).toContain("--accent-ink: #09090b;");
    expect(css).toContain("--ambient-crimson:");
    expect(css).toContain("--ambient-gold:");
    expect(css).toContain(".ht-ambient-stage::before");
    expect(css).not.toContain("rgba(99, 102, 241");

    // 6. Redesigned Obsidian & Champagne Gold logo SVG
    const logoSvg = fs.readFileSync(path.join(WEB_ROOT, "public/logo.svg"), "utf8");
    expect(logoSvg).toContain("#09090B");
    expect(logoSvg).toContain("#F5F2EB");
    expect(logoSvg).toContain("#E6B84C");
  });
});

