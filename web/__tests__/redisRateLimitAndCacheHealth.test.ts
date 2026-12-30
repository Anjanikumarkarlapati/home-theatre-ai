import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import {
  clearDistributedMemoryStore,
  enforceDistributedRateLimit,
  getConfiguredCacheDiagnostics,
} from "@/lib/server/distributedStore";

describe("Task 1.3: Unified Redis Rate Limiting & /api/health/cache/", () => {
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const prevDb = process.env.DATABASE_URL;

  beforeEach(() => {
    clearDistributedMemoryStore();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.DATABASE_URL;
  });

  afterEach(() => {
    process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    process.env.UPSTASH_REDIS_REST_TOKEN = prevToken;
    process.env.DATABASE_URL = prevDb;
    vi.restoreAllMocks();
  });

  it("enforces Upstash Redis sliding/fixed window rate limits and returns 429 metadata", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://example-redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "secret-upstash-token";

    let hit = 0;
    const mockFetch = vi.fn(async () => {
      hit += 1;
      return new Response(JSON.stringify([{ result: hit }, { result: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const headers = new Headers({ "x-real-ip": "203.0.113.10" });
    const r1 = await enforceDistributedRateLimit(headers, "profile_state", 2, 60_000, {
      fetchImpl: mockFetch,
      sqlRunner: null,
    });
    const r2 = await enforceDistributedRateLimit(headers, "profile_state", 2, 60_000, {
      fetchImpl: mockFetch,
      sqlRunner: null,
    });
    const r3 = await enforceDistributedRateLimit(headers, "profile_state", 2, 60_000, {
      fetchImpl: mockFetch,
      sqlRunner: null,
    });

    expect(r1.allowed).toBe(true);
    expect(r1.tier).toBe("redis");
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
    expect(r3.retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it("reports booleans only (never secrets) from getConfiguredCacheDiagnostics and /api/health/cache/", async () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://secret-url.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "top-secret-token";
    const diag = getConfiguredCacheDiagnostics();
    expect(diag).toEqual({ upstashConfigured: true, neonConfigured: false });

    const routeModPath = "@/app/api/health/cache/route";
    const route = await import(routeModPath);
    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/health/cache/", {
      headers: { Origin: "https://home-theatre-ai.vercel.app" },
    });
    const res = await route.GET(req);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("top-secret-token");
    expect(text).not.toContain("secret-url.upstash.io");
    const json = JSON.parse(text);
    expect(json.ok).toBe(true);
    expect(["redis", "neon", "memory"]).toContain(json.activeTier);
    expect(typeof json.geminiConfigured).toBe("boolean");
    expect(typeof json.nimConfigured).toBe("boolean");
    expect(json.geminiKeyCount).toBeUndefined();
    expect(json.nimKeyCount).toBeUndefined();
    expect(res.headers.get("x-api-version")).toBe("2026-12");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(res.headers.get("x-ratelimit-limit")).toBe("30");
  });
});
