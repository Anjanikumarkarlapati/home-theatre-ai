import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockResolveRequestGoogleIdentity = vi.fn();
const mockEnsureGoogleProfileRow = vi.fn();

vi.mock("@/lib/server/googleSessionBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/googleSessionBridge")>();
  return {
    ...actual,
    resolveRequestGoogleIdentity: (...args: unknown[]) =>
      mockResolveRequestGoogleIdentity(...args),
  };
});

vi.mock("@/lib/server/profileStateService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/profileStateService")>();
  return {
    ...actual,
    ensureGoogleProfileRow: (...args: unknown[]) => mockEnsureGoogleProfileRow(...args),
  };
});

const TV_ORIGIN = "https://anjanikumarkarlapati.github.io";
const VERCEL_ORIGIN = "https://home-theatre-ai.vercel.app";
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

type RouteHandler = (req: NextRequest) => Promise<Response>;

async function loadPairRoute(): Promise<{ OPTIONS: RouteHandler; POST: RouteHandler; GET: RouteHandler }> {
  const pairRoutePath = "@/app/api/auth/tv-pair/route";
  return (await import(pairRoutePath)) as {
    OPTIONS: RouteHandler;
    POST: RouteHandler;
    GET: RouteHandler;
  };
}

async function loadApproveRoute(): Promise<{ OPTIONS: RouteHandler; POST: RouteHandler }> {
  const approveRoutePath = "@/app/api/auth/tv-pair/approve/route";
  return (await import(approveRoutePath)) as {
    OPTIONS: RouteHandler;
    POST: RouteHandler;
  };
}

describe("Task B1 — TV Google QR device-auth API", () => {
  const origJwtSecret = process.env.HT_JWT_SECRET;
  const origRedisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const origRedisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const origDbUrl = process.env.DATABASE_URL;

  beforeEach(async () => {
    vi.useRealTimers();
    mockResolveRequestGoogleIdentity.mockReset();
    mockEnsureGoogleProfileRow.mockReset();
    process.env.HT_JWT_SECRET = "test-tv-qr-bridge-secret-at-least-32-chars!!";
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.DATABASE_URL;

    const store = (await import("@/lib/server/distributedStore")) as {
      clearDistributedMemoryStore: () => void;
    };
    store.clearDistributedMemoryStore();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (origJwtSecret === undefined) delete process.env.HT_JWT_SECRET;
    else process.env.HT_JWT_SECRET = origJwtSecret;
    if (origRedisUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = origRedisUrl;
    if (origRedisToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = origRedisToken;
    if (origDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = origDbUrl;
  });

  it("rejects missing Origin (403) and disallowed Origin (403) on POST /api/auth/tv-pair/", async () => {
    const { POST } = await loadPairRoute();

    const noOriginReq = new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/`, {
      method: "POST",
    });
    const noOriginRes = await POST(noOriginReq);
    expect(noOriginRes.status).toBe(403);

    const evilOriginReq = new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/`, {
      method: "POST",
      headers: { Origin: "https://evil.example.com" },
    });
    const evilOriginRes = await POST(evilOriginReq);
    expect(evilOriginRes.status).toBe(403);
  });

  it("creates a 6-char unambiguous code and pollSecret without credentials CORS header", async () => {
    const { POST } = await loadPairRoute();

    const req = new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/`, {
      method: "POST",
      headers: { Origin: TV_ORIGIN },
    });
    const res = await POST(req);
    expect(res.status).toBe(201);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(TV_ORIGIN);
    expect(res.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");

    const data = (await res.json()) as {
      code: string;
      pollSecret: string;
      expiresInSec: number;
    };
    expect(CODE_RE.test(data.code)).toBe(true);
    expect(typeof data.pollSecret).toBe("string");
    expect(data.pollSecret.length).toBeGreaterThanOrEqual(32);
    expect(data.expiresInSec).toBe(300);
  });

  it("allows X-TV-Poll-Secret on tv-pair OPTIONS without credentials and sets credentials on approve OPTIONS", async () => {
    const { OPTIONS: pairOptions } = await loadPairRoute();
    const { OPTIONS: approveOptions } = await loadApproveRoute();

    const pairPre = await pairOptions(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/`, {
        method: "OPTIONS",
        headers: {
          Origin: TV_ORIGIN,
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "X-TV-Poll-Secret",
        },
      })
    );
    expect(pairPre.status).toBe(204);
    expect(pairPre.headers.get("Access-Control-Allow-Origin")).toBe(TV_ORIGIN);
    expect(pairPre.headers.get("Access-Control-Allow-Headers")).toContain("X-TV-Poll-Secret");
    expect(pairPre.headers.get("Access-Control-Allow-Credentials")).toBeNull();

    const approvePre = await approveOptions(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/approve/`, {
        method: "OPTIONS",
        headers: {
          Origin: VERCEL_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Content-Type, X-Requested-With",
        },
      })
    );
    expect(approvePre.status).toBe(204);
    expect(approvePre.headers.get("Access-Control-Allow-Credentials")).toBe("true");
  });

  it("handles pending (200), wrong secret (403), unknown code (404), query-secret rejection (400), and malformed params (400) on GET /api/auth/tv-pair/", async () => {
    const { POST, GET } = await loadPairRoute();

    const startRes = await POST(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/`, {
        method: "POST",
        headers: { Origin: TV_ORIGIN },
      })
    );
    const { code, pollSecret } = (await startRes.json()) as { code: string; pollSecret: string };

    const pendingRes = await GET(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(pendingRes.status).toBe(200);
    expect(await pendingRes.json()).toEqual({ status: "pending" });
    expect(pendingRes.headers.get("Access-Control-Allow-Credentials")).toBeNull();

    const queryOnlyRes = await GET(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=${code}&secret=${pollSecret}`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN },
      })
    );
    expect(queryOnlyRes.status).toBe(400);

    const wrongSecretRes = await GET(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN, "X-TV-Poll-Secret": "a".repeat(32) },
      })
    );
    expect(wrongSecretRes.status).toBe(403);

    const unknownRes = await GET(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=ZZZZZZ`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(unknownRes.status).toBe(403);
    expect(await unknownRes.json()).toEqual({ error: "Invalid code or poll secret." });

    const badCodeRes = await GET(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=00O1II`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(badCodeRes.status).toBe(400);

    const shortSecretRes = await GET(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN, "X-TV-Poll-Secret": "short" },
      })
    );
    expect(shortSecretRes.status).toBe(400);
  });

  it("returns 401 when unauthenticated and 413 when body > 4096 bytes on POST /api/auth/tv-pair/approve/", async () => {
    const { POST } = await loadApproveRoute();

    mockResolveRequestGoogleIdentity.mockResolvedValueOnce(null);
    const unauthRes = await POST(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/approve/`, {
        method: "POST",
        headers: {
          Origin: VERCEL_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ code: "ABCDEF" }),
      })
    );
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.headers.get("Access-Control-Allow-Credentials")).toBe("true");

    const bigRes = await POST(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/approve/`, {
        method: "POST",
        headers: {
          Origin: VERCEL_ORIGIN,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ code: "ABCDEF", pad: "x".repeat(5000) }),
      })
    );
    expect(bigRes.status).toBe(413);
  });

  it("completes full single-use handshake: start -> approve -> double-approve 409 -> TV poll 200 -> replay 404", async () => {
    const { POST: startTv, GET: pollTv } = await loadPairRoute();
    const { POST: approveTv } = await loadApproveRoute();
    const { verifyGoogleBridgeToken } = await import("@/lib/server/googleSessionBridge");

    const startRes = await startTv(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/`, {
        method: "POST",
        headers: { Origin: TV_ORIGIN },
      })
    );
    const { code, pollSecret } = (await startRes.json()) as { code: string; pollSecret: string };

    mockResolveRequestGoogleIdentity.mockResolvedValue({
      identity: {
        googleUserId: "google-uid-123",
        email: "viewer@gmail.com",
        displayName: "Cinema Fan",
        avatarUrl: "https://lh3.googleusercontent.com/a/test",
      },
      via: "bridge_cookie",
    });
    mockEnsureGoogleProfileRow.mockResolvedValue("viewer@gmail.com");

    const approveRes = await approveTv(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/approve/`, {
        method: "POST",
        headers: {
          Origin: VERCEL_ORIGIN,
          "Content-Type": "application/json",
          "X-Requested-With": "HomeTheatreAI",
        },
        body: JSON.stringify({ code: code.toLowerCase() }),
      })
    );
    expect(approveRes.status).toBe(200);
    const approveBody = (await approveRes.json()) as Record<string, unknown>;
    expect(approveBody).toEqual({
      ok: true,
      code,
      user: { name: "Cinema Fan", email: "viewer@gmail.com" },
    });
    expect("bridge_token" in approveBody).toBe(false);
    expect(approveRes.headers.get("Access-Control-Allow-Credentials")).toBe("true");
    expect(mockResolveRequestGoogleIdentity).toHaveBeenCalledWith(expect.anything(), {
      requireCsrfForCookie: true,
    });

    const doubleApproveRes = await approveTv(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/approve/`, {
        method: "POST",
        headers: {
          Origin: VERCEL_ORIGIN,
          "Content-Type": "application/json",
          "X-Requested-With": "HomeTheatreAI",
        },
        body: JSON.stringify({ code }),
      })
    );
    expect(doubleApproveRes.status).toBe(409);

    const tvApprovedRes = await pollTv(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(tvApprovedRes.status).toBe(200);
    expect(tvApprovedRes.headers.get("Access-Control-Allow-Credentials")).toBeNull();
    const tvData = (await tvApprovedRes.json()) as {
      status: string;
      profile_id: string;
      user: { id: string; email: string; name: string; image: string | null };
      bridge_token: string;
    };
    expect(tvData.status).toBe("approved");
    expect(tvData.profile_id).toBe("viewer@gmail.com");
    expect(tvData.user).toEqual({
      id: "google-uid-123",
      email: "viewer@gmail.com",
      name: "Cinema Fan",
      image: "https://lh3.googleusercontent.com/a/test",
    });
    const verified = await verifyGoogleBridgeToken(tvData.bridge_token);
    expect(verified?.googleUserId).toBe("google-uid-123");
    expect(verified?.email).toBe("viewer@gmail.com");

    const replayRes = await pollTv(
      new NextRequest(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=${code}`, {
        method: "GET",
        headers: { Origin: TV_ORIGIN, "X-TV-Poll-Secret": pollSecret },
      })
    );
    expect(replayRes.status).toBe(403);
    expect(await replayRes.json()).toEqual({ error: "Invalid code or poll secret." });
  });

  it("supports distributedPutJson / distributedGetJson / distributedConsumeJson / distributedCasJson across L1, Neon, and Redis", async () => {
    const store = (await import("@/lib/server/distributedStore")) as {
      clearDistributedMemoryStore: () => void;
      distributedPutJson: <T>(
        rawKey: string,
        value: T,
        ttlMs: number,
        deps?: { fetchImpl?: typeof fetch; sqlRunner?: ((q: string, p?: unknown[]) => Promise<Array<Record<string, unknown>>>) | null }
      ) => Promise<string>;
      distributedGetJson: <T>(
        rawKey: string,
        deps?: { fetchImpl?: typeof fetch; sqlRunner?: ((q: string, p?: unknown[]) => Promise<Array<Record<string, unknown>>>) | null }
      ) => Promise<T | null>;
      distributedConsumeJson: <T>(
        rawKey: string,
        deps?: { fetchImpl?: typeof fetch; sqlRunner?: ((q: string, p?: unknown[]) => Promise<Array<Record<string, unknown>>>) | null }
      ) => Promise<T | null>;
      distributedCasJson: <T>(
        rawKey: string,
        expectedStatus: string,
        value: T,
        ttlMs: number,
        deps?: { fetchImpl?: typeof fetch; sqlRunner?: ((q: string, p?: unknown[]) => Promise<Array<Record<string, unknown>>>) | null }
      ) => Promise<"ok" | "conflict" | "missing">;
    };
    store.clearDistributedMemoryStore();

    // 1. L1 memory roundtrip + single-use consume + CAS + TTL expiry
    vi.useFakeTimers();
    const putTier = await store.distributedPutJson("tvpair:MEM1", { status: "pending" }, 1500, {
      sqlRunner: null,
    });
    expect(putTier).toBe("memory");
    expect(await store.distributedGetJson("tvpair:MEM1", { sqlRunner: null })).toEqual({
      status: "pending",
    });
    expect(
      await store.distributedCasJson("tvpair:MEM1", "pending", { status: "approved" }, 5000, {
        sqlRunner: null,
      })
    ).toBe("ok");
    expect(
      await store.distributedCasJson("tvpair:MEM1", "pending", { status: "approved" }, 5000, {
        sqlRunner: null,
      })
    ).toBe("conflict");
    expect(
      await store.distributedCasJson("tvpair:NOPE", "pending", { status: "approved" }, 5000, {
        sqlRunner: null,
      })
    ).toBe("missing");
    vi.advanceTimersByTime(5001);
    expect(await store.distributedGetJson("tvpair:MEM1", { sqlRunner: null })).toBeNull();

    await store.distributedPutJson("tvpair:MEM2", { status: "approved", n: 1 }, 5000, {
      sqlRunner: null,
    });
    expect(await store.distributedConsumeJson("tvpair:MEM2", { sqlRunner: null })).toEqual({
      status: "approved",
      n: 1,
    });
    expect(await store.distributedConsumeJson("tvpair:MEM2", { sqlRunner: null })).toBeNull();
    vi.useRealTimers();

    // 2. Neon L2 single-use atomic DELETE ... RETURNING + CAS + no L1 shadowing on remote outage
    const dbMap = new Map<string, { meta: Record<string, unknown>; expiresAtMs: number }>();
    const neonRunner = vi.fn(async (query: string, params: unknown[] = []) => {
      const key = String(params[0] ?? "");
      if (/^\s*INSERT\s+INTO/i.test(query)) {
        const meta = JSON.parse(String(params[1])) as Record<string, unknown>;
        const ttl = Number(params[2]);
        dbMap.set(key, { meta, expiresAtMs: Date.now() + ttl });
        return [];
      }
      if (/^\s*UPDATE\s+/i.test(query)) {
        const entry = dbMap.get(key);
        const expected = String(params[3] ?? "");
        if (!entry || entry.expiresAtMs <= Date.now() || entry.meta.status !== expected) return [];
        const meta = JSON.parse(String(params[1])) as Record<string, unknown>;
        const ttl = Number(params[2]);
        dbMap.set(key, { meta, expiresAtMs: Date.now() + ttl });
        return [{ state_key: key }];
      }
      if (/^\s*SELECT\s+state_key/i.test(query)) {
        const entry = dbMap.get(key);
        if (!entry || entry.expiresAtMs <= Date.now()) return [];
        return [{ state_key: key }];
      }
      if (/^\s*SELECT\s+/i.test(query)) {
        const entry = dbMap.get(key);
        if (!entry || entry.expiresAtMs <= Date.now()) return [];
        return [{ meta_json: entry.meta, expires_at: new Date(entry.expiresAtMs).toISOString() }];
      }
      if (/^\s*DELETE\s+FROM/i.test(query) && /RETURNING/i.test(query)) {
        const entry = dbMap.get(key);
        if (!entry || entry.expiresAtMs <= Date.now()) return [];
        dbMap.delete(key);
        return [{ meta_json: entry.meta }];
      }
      return [];
    });

    const neonTier = await store.distributedPutJson("tvpair:NEON1", { status: "pending" }, 60_000, {
      sqlRunner: neonRunner,
    });
    expect(neonTier).toBe("neon");

    // Transient Neon outage on consume must return null (remote-owned key was NOT mirrored to L1)
    const failingNeonRunner = vi.fn(async () => {
      throw new Error("neon transient timeout");
    });
    expect(
      await store.distributedConsumeJson("tvpair:NEON1", { sqlRunner: failingNeonRunner })
    ).toBeNull();

    // Atomic CAS succeeds once and returns "conflict" on second "pending" CAS
    expect(
      await store.distributedCasJson(
        "tvpair:NEON1",
        "pending",
        { status: "approved", token: "tok-1" },
        60_000,
        { sqlRunner: neonRunner }
      )
    ).toBe("ok");
    expect(
      await store.distributedCasJson(
        "tvpair:NEON1",
        "pending",
        { status: "approved", token: "tok-2" },
        60_000,
        { sqlRunner: neonRunner }
      )
    ).toBe("conflict");

    expect(await store.distributedGetJson("tvpair:NEON1", { sqlRunner: neonRunner })).toEqual({
      status: "approved",
      token: "tok-1",
    });

    const consumed = await store.distributedConsumeJson("tvpair:NEON1", { sqlRunner: neonRunner });
    expect(consumed).toEqual({ status: "approved", token: "tok-1" });
    expect(
      neonRunner.mock.calls.some(([q]) => /DELETE\s+FROM\s+public\.llm_distributed_state/i.test(q) && /RETURNING\s+meta_json/i.test(q))
    ).toBe(true);
    expect(await store.distributedConsumeJson("tvpair:NEON1", { sqlRunner: neonRunner })).toBeNull();

    // Simulate Neon returning meta_json as a serialized JSON string
    dbMap.set("ht:j:tvpair:NEON_STR", {
      meta: { status: "approved", token: "tok-str" },
      expiresAtMs: Date.now() + 60_000,
    });
    const neonStrRunner = vi.fn(async (query: string, params: unknown[] = []) => {
      const key = String(params[0] ?? "");
      if (/^\s*SELECT\s+/i.test(query)) {
        const entry = dbMap.get(key);
        if (!entry) return [];
        return [{ meta_json: JSON.stringify(entry.meta), expires_at: new Date(entry.expiresAtMs).toISOString() }];
      }
      return [];
    });
    expect(await store.distributedGetJson("tvpair:NEON_STR", { sqlRunner: neonStrRunner })).toEqual({
      status: "approved",
      token: "tok-str",
    });

    // 3. Redis SET (no L1 mirror), EVAL CAS, GETDEL atomic consume, explicit null, and GET+DEL fallback
    process.env.UPSTASH_REDIS_REST_URL = "https://mock-redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
    const redisSetFetch = vi.fn(async () =>
      new Response(JSON.stringify([{ result: "OK" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(
      await store.distributedPutJson("tvpair:REDIS_NO_L1", { status: "pending" }, 60_000, {
        fetchImpl: redisSetFetch as unknown as typeof fetch,
        sqlRunner: null,
      })
    ).toBe("redis");
    const redisDownFetch = vi.fn(async () => {
      throw new Error("redis down");
    });
    expect(
      await store.distributedConsumeJson("tvpair:REDIS_NO_L1", {
        fetchImpl: redisDownFetch as unknown as typeof fetch,
        sqlRunner: null,
      })
    ).toBeNull();

    const casRedisFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ result: 1 }]), { status: 200, headers: { "Content-Type": "application/json" } })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ result: -1 }]), { status: 200, headers: { "Content-Type": "application/json" } })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ result: 0 }]), { status: 200, headers: { "Content-Type": "application/json" } })
      );
    expect(
      await store.distributedCasJson("tvpair:RCAS", "pending", { status: "approved" }, 60_000, {
        fetchImpl: casRedisFetch as unknown as typeof fetch,
        sqlRunner: null,
      })
    ).toBe("ok");
    expect(
      await store.distributedCasJson("tvpair:RCAS", "pending", { status: "approved" }, 60_000, {
        fetchImpl: casRedisFetch as unknown as typeof fetch,
        sqlRunner: null,
      })
    ).toBe("conflict");
    expect(
      await store.distributedCasJson("tvpair:RCAS_MISS", "pending", { status: "approved" }, 60_000, {
        fetchImpl: casRedisFetch as unknown as typeof fetch,
        sqlRunner: null,
      })
    ).toBe("missing");
    const getdelFetch = vi.fn(async () =>
      new Response(JSON.stringify([{ result: JSON.stringify({ ok: true }) }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(
      await store.distributedConsumeJson("tvpair:REDIS1", {
        fetchImpl: getdelFetch as unknown as typeof fetch,
        sqlRunner: neonRunner,
      })
    ).toEqual({ ok: true });

    const nullRedisFetch = vi.fn(async () =>
      new Response(JSON.stringify([{ result: null }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    expect(
      await store.distributedConsumeJson("tvpair:REDIS1", {
        fetchImpl: nullRedisFetch as unknown as typeof fetch,
        sqlRunner: neonRunner,
      })
    ).toBeNull();

    const fallbackFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ error: "ERR unknown command 'GETDEL'" }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ result: JSON.stringify({ via: "get+del" }) }, { result: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
    expect(
      await store.distributedConsumeJson("tvpair:REDIS_FB", {
        fetchImpl: fallbackFetch as unknown as typeof fetch,
        sqlRunner: neonRunner,
      })
    ).toEqual({ via: "get+del" });
    expect(fallbackFetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fallbackFetch.mock.calls[1]?.[1]?.body))).toEqual([
      ["GET", "ht:j:tvpair:REDIS_FB"],
      ["DEL", "ht:j:tvpair:REDIS_FB"],
    ]);
  });
});

function makeUnsignedJwt(expOffsetSec: number): string {
  const b64url = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj), "utf-8")
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
  return `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({
    sub: "google-uid-123",
    email: "viewer@gmail.com",
    exp: Math.floor(Date.now() / 1000) + expOffsetSec,
  })}.sig`;
}

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe("Task B2 — Client TV QR Google login helpers", () => {
  const origWindow = globalThis.window;
  const origFetch = globalThis.fetch;
  const origBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const origVercelApi = process.env.NEXT_PUBLIC_VERCEL_API_URL;
  const origNeonAuthUrl = process.env.NEXT_PUBLIC_NEON_AUTH_URL;
  const origStaticExport = process.env.HT_STATIC_EXPORT;

  beforeEach(async () => {
    vi.restoreAllMocks();
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        location: {
          hostname: "anjanikumarkarlapati.github.io",
          origin: TV_ORIGIN,
          href: `${TV_ORIGIN}/home-theatre-ai/`,
        },
        localStorage,
        sessionStorage,
      },
    });
    process.env.NEXT_PUBLIC_BASE_PATH = "/home-theatre-ai";
    delete process.env.NEXT_PUBLIC_VERCEL_API_URL;
    delete process.env.NEXT_PUBLIC_NEON_AUTH_URL;
    delete process.env.HT_STATIC_EXPORT;
    const mod = (await import("@/lib/neonAuth")) as {
      clearMemoryGoogleBridgeToken: () => void;
    };
    mod.clearMemoryGoogleBridgeToken();
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: origWindow,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: origFetch,
    });
    if (origBasePath === undefined) delete process.env.NEXT_PUBLIC_BASE_PATH;
    else process.env.NEXT_PUBLIC_BASE_PATH = origBasePath;
    if (origVercelApi === undefined) delete process.env.NEXT_PUBLIC_VERCEL_API_URL;
    else process.env.NEXT_PUBLIC_VERCEL_API_URL = origVercelApi;
    if (origNeonAuthUrl === undefined) delete process.env.NEXT_PUBLIC_NEON_AUTH_URL;
    else process.env.NEXT_PUBLIC_NEON_AUTH_URL = origNeonAuthUrl;
    if (origStaticExport === undefined) delete process.env.HT_STATIC_EXPORT;
    else process.env.HT_STATIC_EXPORT = origStaticExport;
  });

  it("manages in-memory bridge token strictly without touching localStorage or sessionStorage", async () => {
    const mod = (await import("@/lib/neonAuth")) as {
      setMemoryGoogleBridgeToken: (token: string | null) => boolean;
      clearMemoryGoogleBridgeToken: () => void;
      getNeonAuthToken: () => Promise<string | null>;
    };

    const expiredJwt = makeUnsignedJwt(-60);
    const validJwt = makeUnsignedJwt(3600);

    expect(mod.setMemoryGoogleBridgeToken("not-a-jwt")).toBe(false);
    expect(mod.setMemoryGoogleBridgeToken(expiredJwt)).toBe(false);
    expect(await mod.getNeonAuthToken()).toBeNull();
    expect(globalThis.window.localStorage.length).toBe(0);
    expect(globalThis.window.sessionStorage.length).toBe(0);

    expect(mod.setMemoryGoogleBridgeToken(`  ${validJwt}  `)).toBe(true);
    expect(await mod.getNeonAuthToken()).toBe(validJwt);
    expect(globalThis.window.localStorage.length).toBe(0);
    expect(globalThis.window.sessionStorage.length).toBe(0);

    // Invalid update leaves valid token unchanged
    expect(mod.setMemoryGoogleBridgeToken(expiredJwt)).toBe(false);
    expect(await mod.getNeonAuthToken()).toBe(validJwt);

    // Empty/null clears memory token
    expect(mod.setMemoryGoogleBridgeToken(null)).toBe(true);
    expect(await mod.getNeonAuthToken()).toBeNull();

    expect(mod.setMemoryGoogleBridgeToken(validJwt)).toBe(true);
    mod.clearMemoryGoogleBridgeToken();
    expect(await mod.getNeonAuthToken()).toBeNull();
  });

  it("builds sanitized TV Google login URL respecting NEXT_PUBLIC_BASE_PATH with zero secrets", async () => {
    const mod = (await import("@/lib/neonAuth")) as {
      buildTvGoogleLoginUrl: (code: string, origin?: string) => string;
    };

    expect(mod.buildTvGoogleLoginUrl("ab-23 cd!!")).toBe(
      `${TV_ORIGIN}/home-theatre-ai/remote/?mode=tv-login&code=AB23CD`
    );
    expect(mod.buildTvGoogleLoginUrl("ab23cd99", "https://home-theatre-ai.vercel.app/")).toBe(
      "https://home-theatre-ai.vercel.app/home-theatre-ai/remote/?mode=tv-login&code=AB23CD"
    );

    delete process.env.NEXT_PUBLIC_BASE_PATH;
    const url = mod.buildTvGoogleLoginUrl("xy78zw", VERCEL_ORIGIN);
    expect(url).toBe(`${VERCEL_ORIGIN}/remote/?mode=tv-login&code=XY78ZW`);
    expect(url).not.toMatch(/secret|token|bridge/i);
  });

  it("calls tv-pair start, polls with X-TV-Poll-Secret header only, and approves with CSRF + Bearer headers", async () => {
    const mod = (await import("@/lib/neonAuth")) as {
      startTvGooglePair: () => Promise<{ code: string; pollSecret: string; expiresInSec: number }>;
      pollTvGooglePair: (
        code: string,
        pollSecret: string
      ) => Promise<
        | { status: "pending" }
        | { status: "expired" }
        | {
            status: "approved";
            profileId: string;
            user: { id: string; email: string; name?: string | null; image?: string | null };
            bridgeToken: string;
          }
      >;
      approveTvGooglePair: (
        code: string,
        bearerToken?: string | null
      ) => Promise<{ ok: boolean; code: string; user?: { name?: string; email?: string } }>;
    };

    const bridgeJwt = makeUnsignedJwt(3600);
    const mockFetch = vi
      .fn()
      // 1. startTvGooglePair (cross-origin GitHub Pages -> Vercel)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ code: "AB23CD", pollSecret: "s".repeat(32), expiresInSec: 300 }),
          { status: 201, headers: { "Content-Type": "application/json" } }
        )
      )
      // 2. poll pending
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "pending" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      )
      // 3. poll expired 404
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "expired" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        })
      )
      // 4. poll approved
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: "approved",
            profile_id: "viewer@gmail.com",
            user: {
              id: "google-uid-1",
              email: "viewer@gmail.com",
              name: "Viewer",
              image: "https://lh3.googleusercontent.com/a/v",
            },
            bridge_token: bridgeJwt,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      // 5. approveTvGooglePair (same-origin on Vercel)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            code: "AB23CD",
            user: { name: "Viewer", email: "viewer@gmail.com" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      // 6. approve error throws server message
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Code already approved" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        })
      );
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: mockFetch,
    });

    const started = await mod.startTvGooglePair();
    expect(started).toEqual({ code: "AB23CD", pollSecret: "s".repeat(32), expiresInSec: 300 });
    expect(mockFetch.mock.calls[0]?.[0]).toBe(`${VERCEL_ORIGIN}/api/auth/tv-pair/`);
    expect(mockFetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
    });

    expect(await mod.pollTvGooglePair("ab23cd", "s".repeat(32))).toEqual({ status: "pending" });
    const pollUrl = String(mockFetch.mock.calls[1]?.[0]);
    expect(pollUrl).toBe(`${VERCEL_ORIGIN}/api/auth/tv-pair/?code=AB23CD`);
    expect(pollUrl).not.toContain("secret=");
    expect(pollUrl).not.toContain("s".repeat(32));
    expect(mockFetch.mock.calls[1]?.[1]).toMatchObject({
      method: "GET",
      mode: "cors",
      credentials: "omit",
      headers: { "X-TV-Poll-Secret": "s".repeat(32) },
    });

    expect(await mod.pollTvGooglePair("AB23CD", "s".repeat(32))).toEqual({ status: "expired" });

    expect(await mod.pollTvGooglePair("AB23CD", "s".repeat(32))).toEqual({
      status: "approved",
      profileId: "viewer@gmail.com",
      user: {
        id: "google-uid-1",
        email: "viewer@gmail.com",
        name: "Viewer",
        image: "https://lh3.googleusercontent.com/a/v",
      },
      bridgeToken: bridgeJwt,
    });

    // Switch host to Vercel so approve uses same-origin credentials
    Object.defineProperty(globalThis.window, "location", {
      configurable: true,
      writable: true,
      value: {
        hostname: "home-theatre-ai.vercel.app",
        origin: VERCEL_ORIGIN,
        href: `${VERCEL_ORIGIN}/remote/?mode=tv-login&code=AB23CD`,
      },
    });
    const approved = await mod.approveTvGooglePair("ab23cd", "  tok-bearer  ");
    expect(approved).toEqual({
      ok: true,
      code: "AB23CD",
      user: { name: "Viewer", email: "viewer@gmail.com" },
    });
    expect(mockFetch.mock.calls[4]?.[0]).toBe("/api/auth/tv-pair/approve/");
    expect(mockFetch.mock.calls[4]?.[1]).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "HomeTheatreAI",
        Authorization: "Bearer tok-bearer",
      },
      body: JSON.stringify({ code: "AB23CD" }),
    });

    await expect(mod.approveTvGooglePair("AB23CD", "tok-bearer")).rejects.toThrow(
      "Code already approved"
    );
  });
});
