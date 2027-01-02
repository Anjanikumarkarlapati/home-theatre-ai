import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sqlCalls: Array<{ strings: TemplateStringsArray; values: unknown[] }> = [];

vi.mock("@neondatabase/serverless", () => ({
  neon: () => {
    const fn = async (strings: TemplateStringsArray, ...values: unknown[]) => {
      sqlCalls.push({ strings, values });
      return [];
    };
    return fn;
  },
}));

vi.mock("@/lib/server/distributedStore", () => ({
  enforceDistributedRateLimit: async () => ({
    allowed: true,
    limit: 60,
    remaining: 59,
    retryAfterSec: 0,
  }),
}));

vi.mock("@/lib/server/profileStateService", async () => {
  const actual = await vi.importActual<typeof import("@/lib/server/profileStateService")>(
    "@/lib/server/profileStateService"
  );
  return {
    ...actual,
    ensureGoogleProfileRow: async (identity: { email: string }) => identity.email,
  };
});

import {
  issueGoogleBridgeToken,
} from "@/lib/server/googleSessionBridge";
import { subscribeProfileSyncStream } from "@/lib/apiClient";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  sqlCalls.length = 0;
  process.env.HT_JWT_SECRET = "test-secret-key-at-least-32-characters-long!";
  process.env.DATABASE_URL = "postgresql://user:pass@localhost/neondb?sslmode=require";
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

async function makeBearer() {
  const tok = await issueGoogleBridgeToken({
    googleUserId: "uid-sync-test",
    email: "sync.user@gmail.com",
    displayName: "Sync User",
    avatarUrl: null,
  });
  if (!tok) throw new Error("Failed to issue bridge token");
  return tok;
}

describe("Task 1: End-to-End Direct-Neon Events, Impressions & SSE Profile Sync", () => {
  it("POST /api/profile/events/ normalizes watchlist/unwatchlist, accepts watchlist_add/watchlist_remove, and parses occurred_at", async () => {
    const { POST } = await import("@/app/api/profile/events/route");
    const token = await makeBearer();
    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/events/", {
      method: "POST",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Requested-With": "HomeTheatreAI",
        "X-Expected-Profile-Email": "sync.user@gmail.com",
      },
      body: JSON.stringify({
        events: [
          {
            client_event_id: "evt-wl-add",
            tmdb_id: 579974,
            event_type: "watchlist_add",
            occurred_at: "2027-01-01T12:00:00.000Z",
          },
          {
            client_event_id: "evt-wl-legacy",
            tmdb_id: 579975,
            event_type: "watchlist",
            occurred_at: "2027-01-01T12:01:00.000Z",
          },
          {
            client_event_id: "evt-wl-rm",
            tmdb_id: 579976,
            event_type: "watchlist_remove",
            occurred_at: "2027-01-01T12:02:00.000Z",
          },
          {
            client_event_id: "evt-undislike",
            tmdb_id: 579977,
            event_type: "undislike",
            occurred_at: "2027-01-01T12:03:00.000Z",
          },
        ],
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; acked_ids: string[]; accepted: number };
    expect(body.ok).toBe(true);
    expect(body.accepted).toBe(4);
    expect(body.acked_ids).toEqual(["evt-wl-add", "evt-wl-legacy", "evt-wl-rm", "evt-undislike"]);
    const insertCalls = sqlCalls.filter((c) =>
      c.strings.join(" ").includes("INSERT INTO public.user_events")
    );
    expect(insertCalls).toHaveLength(1);
    const typesArg = insertCalls[0].values[3] as string[];
    const tsArg = insertCalls[0].values[6] as string[];
    expect(typesArg).toEqual(["watchlist_add", "watchlist_add", "watchlist_remove", "undislike"]);
    expect(tsArg[0]).toBe("2027-01-01T12:00:00.000Z");
  });

  it("POST /api/profile/events/ returns 401 unauthenticated and 409 on mismatched X-Expected-Profile-Email", async () => {
    const { POST } = await import("@/app/api/profile/events/route");
    const unauth = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/events/", {
      method: "POST",
      headers: { Origin: "https://home-theatre-ai.vercel.app", "Content-Type": "application/json" },
      body: JSON.stringify({ events: [] }),
    });
    expect((await POST(unauth)).status).toBe(401);

    const token = await makeBearer();
    const mismatch = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/events/", {
      method: "POST",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Expected-Profile-Email": "other@gmail.com",
      },
      body: JSON.stringify({ events: [] }),
    });
    const mRes = await POST(mismatch);
    expect(mRes.status).toBe(409);
    const insertCalls = sqlCalls.filter((c) =>
      c.strings.join(" ").includes("INSERT INTO public.user_events")
    );
    expect(insertCalls).toHaveLength(0);
  });

  it("POST/OPTIONS /api/profile/impressions/ enforces auth, CORS, and returns acked_ids", async () => {
    const mod = await import("@/app/api/profile/impressions/route");
    const preflight = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/impressions/", {
      method: "OPTIONS",
      headers: {
        Origin: "https://anjanikumarkarlapati.github.io",
        "Access-Control-Request-Method": "POST",
      },
    });
    const optRes = mod.OPTIONS(preflight);
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("Access-Control-Allow-Credentials")).toBe("true");

    const evilReq = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/impressions/", {
      method: "POST",
      headers: { Origin: "https://evil.example.com", "Content-Type": "application/json" },
      body: JSON.stringify({ impressions: [] }),
    });
    expect((await mod.POST(evilReq)).status).toBe(403);

    const unauthReq = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/impressions/", {
      method: "POST",
      headers: { Origin: "https://home-theatre-ai.vercel.app", "Content-Type": "application/json" },
      body: JSON.stringify({ impressions: [] }),
    });
    expect((await mod.POST(unauthReq)).status).toBe(401);

    const token = await makeBearer();
    const okReq = new NextRequest("https://home-theatre-ai.vercel.app/api/profile/impressions/", {
      method: "POST",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Expected-Profile-Email": "sync.user@gmail.com",
      },
      body: JSON.stringify({
        impressions: [
          {
            client_impression_id: "imp-1",
            tmdb_id: 579974,
            surface: "home",
            position: 0,
            dwell_ms: 2500,
            clicked: true,
            shown_at: "2027-01-01T12:00:00.000Z",
            model_version: "client-taste-v1",
            score: 0.87,
            is_explore: false,
            propensity: 0.42,
          },
        ],
      }),
    });
    const okRes = await mod.POST(okReq);
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("Cache-Control")).toBe("no-store");
    const json = (await okRes.json()) as { ok: boolean; acked_ids: string[]; accepted: number };
    expect(json).toEqual({ ok: true, acked_ids: ["imp-1"], accepted: 1 });
    const impInserts = sqlCalls.filter((c) =>
      c.strings.join(" ").includes("INSERT INTO public.impressions")
    );
    expect(impInserts).toHaveLength(1);
  });

  it("subscribeProfileSyncStream refreshes token at most once on 401 and stops without looping", async () => {
    const authHeadersSeen: Array<string | null> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const h = new Headers(init?.headers);
      authHeadersSeen.push(h.get("Authorization"));
      return new Response(JSON.stringify({ error: "expired" }), { status: 401 });
    });
    const refreshToken = vi.fn(async () => "fresh-token-v2");

    // jsdom-free check: provide minimal window stub if absent
    const hadWindow = "window" in globalThis;
    if (!hadWindow) {
      Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
    }
    try {
      const unsub = subscribeProfileSyncStream({
        sinceRev: 0,
        token: "stale-token-v1",
        refreshToken,
        onSyncUpdate: () => {},
      });
      await new Promise((r) => setTimeout(r, 80));
      unsub();
    } finally {
      if (!hadWindow) {
        delete (globalThis as Record<string, unknown>).window;
      }
    }

    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(authHeadersSeen).toEqual(["Bearer stale-token-v1", "Bearer fresh-token-v2"]);
  });

  it("web/app/page.tsx enables sync flush in direct-Neon Vercel mode while blocking device_local guests", () => {
    const pageSrc = readFileSync(path.resolve(__dirname, "../app/page.tsx"), "utf-8");
    const idx = pageSrc.indexOf("flushSyncQueueWithRetry({");
    expect(idx).toBeGreaterThan(-1);
    const guardSlice = pageSrc.slice(Math.max(0, idx - 1400), idx);
    expect(guardSlice).toContain("!isCentralSyncProfile(activeProfile) && !isApiBaseConfigured()");
    expect(guardSlice).toContain('storageMode === "device_local"');
    expect(guardSlice).toContain("isGuest");
  });
});
