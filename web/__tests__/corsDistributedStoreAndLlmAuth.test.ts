import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { applyCorsHeaders, isAllowedOrigin } from "@/lib/server/cors";

describe("Task 3 — CORS tightening, 3-tier distributed store & LLM route guards", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.DATABASE_URL;
    delete process.env.API_ALLOWED_ORIGINS;
    delete process.env.API_ALLOWED_PREVIEW_ORIGINS;
  });

  it("rejects arbitrary third-party home-theatre-*.vercel.app lookalikes and Origin: null", () => {
    const evilReq = new Request("https://home-theatre-ai.vercel.app/api/nlp/nlu/", {
      headers: { Origin: "https://home-theatre-evil-attacker.vercel.app" },
    });
    expect(isAllowedOrigin(evilReq)).toBe(false);

    const nullReq = new Request("https://home-theatre-ai.vercel.app/api/nlp/nlu/", {
      headers: { Origin: "null" },
    });
    expect(isAllowedOrigin(nullReq)).toBe(false);

    const pagesReq = new Request("https://home-theatre-ai.vercel.app/api/nlp/nlu/", {
      headers: { Origin: "https://anjanikumarkarlapati.github.io" },
    });
    expect(isAllowedOrigin(pagesReq)).toBe(true);
  });

  it("emits Access-Control-Allow-Credentials only when explicitly opted in", () => {
    const req = new Request("https://home-theatre-ai.vercel.app/api/resolve-shared-link/", {
      headers: { Origin: "https://anjanikumarkarlapati.github.io" },
    });
    const llmRes = applyCorsHeaders(req, new Response("ok"));
    expect(llmRes.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://anjanikumarkarlapati.github.io"
    );
    expect(llmRes.headers.get("Access-Control-Allow-Credentials")).toBeNull();

    const authRes = applyCorsHeaders(req, new Response("ok"), { credentials: true });
    expect(authRes.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  });

  it("uses Redis REST primary -> Neon L2 -> L1 memory fallback in distributedStore", async () => {
    const mod = await import("@/lib/server/distributedStore");
    mod.clearDistributedMemoryStore();

    // 1. Redis REST tier
    process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "test-upstash-token";
    const redisFetch = vi.fn(async () =>
      new Response(JSON.stringify([{ result: 3 }, { result: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    const r1 = await mod.distributedIncrementWindow("rl:nlu:1.2.3.4", 60_000, {
      fetchImpl: redisFetch as unknown as typeof fetch,
    });
    expect(r1.tier).toBe("redis");
    expect(r1.count).toBe(3);

    // 2. Redis failure -> Neon L2 tier
    const failingRedisFetch = vi.fn(async () => new Response("down", { status: 503 }));
    const neonRunner = vi.fn(async () => [{ counter_val: 5, expires_at: new Date(Date.now() + 60_000).toISOString() }]);
    const r2 = await mod.distributedIncrementWindow("rl:nlu:1.2.3.4", 60_000, {
      fetchImpl: failingRedisFetch as unknown as typeof fetch,
      sqlRunner: neonRunner,
    });
    expect(r2.tier).toBe("neon");
    expect(r2.count).toBe(5);

    // 3. Redis + Neon unavailable -> bounded L1 memory tier
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    const r3 = await mod.distributedIncrementWindow("rl:nlu:9.9.9.9", 60_000, {
      sqlRunner: null,
    });
    expect(r3.tier).toBe("memory");
    expect(r3.count).toBe(1);
    await mod.distributedSetCooldown("hash16abcdef0123", 30_000, "429", { sqlRunner: null });
    const until = await mod.distributedGetCooldown("hash16abcdef0123", { sqlRunner: null });
    expect(until).not.toBeNull();
    expect((until || 0) > Date.now()).toBe(true);
  });

  it("blocks origin-less unauthenticated requests to /api/nlp/nlu and enforces pre-parse 413", async () => {
    const nluPath = "@/app/api/nlp/nlu/route";
    const { POST } = (await import(nluPath)) as {
      POST: (req: NextRequest) => Promise<Response>;
    };
    const cliReq = new NextRequest("https://home-theatre-ai.vercel.app/api/nlp/nlu/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "telugu thriller" }),
    });
    const cliRes = await POST(cliReq);
    expect(cliRes.status).toBe(403);

    const bigReq = new NextRequest("https://home-theatre-ai.vercel.app/api/nlp/nlu/", {
      method: "POST",
      headers: {
        Origin: "https://anjanikumarkarlapati.github.io",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: "x".repeat(40_000) }),
    });
    const bigRes = await POST(bigReq);
    expect(bigRes.status).toBe(413);
    expect(bigRes.headers.get("Cache-Control")).toContain("no-store");
  });

  it("blocks origin-less unauthenticated requests to /api/resolve-shared-link", async () => {
    const sharePath = "@/app/api/resolve-shared-link/route";
    const { POST } = (await import(sharePath)) as {
      POST: (req: NextRequest) => Promise<Response>;
    };
    const cliReq = new NextRequest("https://home-theatre-ai.vercel.app/api/resolve-shared-link/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://youtu.be/abc12345678" }),
    });
    const cliRes = await POST(cliReq);
    expect(cliRes.status).toBe(403);
  });

  it("requires CSRF header on cookie-based GET /api/auth/google-session", async () => {
    const gsPath = "@/app/api/auth/google-session/route";
    const { GET } = (await import(gsPath)) as {
      GET: (req: NextRequest) => Promise<Response>;
    };
    const req = new NextRequest("https://home-theatre-ai.vercel.app/api/auth/google-session/", {
      method: "GET",
      headers: {
        Origin: "https://home-theatre-ai.vercel.app",
        Cookie: "ht_google_bridge=fake.jwt.token",
      },
    });
    const res = await GET(req);
    const data = (await res.json()) as { authenticated?: boolean };
    expect(data.authenticated).toBe(false);
  });
});
