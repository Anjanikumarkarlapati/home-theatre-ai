/**
 * 3-Tier Hybrid Distributed Store for rate limits, daily Guest LLM budgets, and
 * SHA-256 key-hash cooldowns across Vercel serverless instances.
 *
 * Hierarchy:
 *   1. Upstash Redis REST (`UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN`)
 *   2. Neon PostgreSQL L2 (`public.llm_distributed_state` via `@neondatabase/serverless`)
 *   3. Bounded L1 in-memory Map (fast local cache + fail-safe fallback)
 *
 * Security invariants:
 * - Zero raw API keys stored — callers pass SHA-256 key fingerprints only.
 * - Never throws on transient store outages; fails forward cleanly to lower tiers.
 */

import { neon } from "@neondatabase/serverless";
import {
  clearEphemeralRateLimitBlocks,
  getClientIp,
  getEphemeralRateLimitBlock,
  setEphemeralRateLimitBlock,
} from "./rateLimit";

export type DistributedTier = "redis" | "neon" | "memory";

export interface DistributedWindowResult {
  count: number;
  resetAtMs: number;
  tier: DistributedTier;
}

export type SqlRunner = (query: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;

export interface StoreDeps {
  fetchImpl?: typeof fetch;
  /** Pass `null` to explicitly skip Neon L2 (useful in unit tests). */
  sqlRunner?: SqlRunner | null;
}

const MAX_MEM_ENTRIES = 1024;
const memWindows = new Map<string, { count: number; resetAtMs: number }>();
const memCooldowns = new Map<string, { untilMs: number; reason: string }>();
const memJson = new Map<string, { value: string; expiresAtMs: number }>();

let cachedDbUrl = "";
let cachedSql: SqlRunner | null = null;

function getUpstashConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL || "").trim().replace(/\/+$/, "");
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  if (!url || !token || !/^https:\/\//i.test(url)) return null;
  return { url, token };
}

function getDefaultNeonRunner(): SqlRunner | null {
  const dbUrl = (process.env.DATABASE_URL || "").trim();
  if (!dbUrl || !/^postgres(?:ql)?:\/\//i.test(dbUrl)) return null;
  if (cachedSql && cachedDbUrl === dbUrl) return cachedSql;
  const sql = neon(dbUrl);
  cachedDbUrl = dbUrl;
  cachedSql = async (query: string, params: unknown[] = []) => {
    const rows = await sql.query(query, params);
    return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  };
  return cachedSql;
}

function pruneMemMap<T>(map: Map<string, T>, isExpired: (v: T) => boolean): void {
  for (const [k, v] of map) {
    if (isExpired(v)) map.delete(k);
  }
  while (map.size >= MAX_MEM_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function clearDistributedMemoryStore(): void {
  memWindows.clear();
  memCooldowns.clear();
  memJson.clear();
  clearEphemeralRateLimitBlocks();
}

function cleanKey(raw: string): string {
  return raw.replace(/[\x00-\x20\x7f]+/g, "_").slice(0, 160);
}

/**
 * Atomically increments a fixed-window counter across Redis REST -> Neon L2 -> L1 memory.
 */
export async function distributedIncrementWindow(
  rawKey: string,
  windowMs: number,
  deps?: StoreDeps
): Promise<DistributedWindowResult> {
  const key = `ht:w:${cleanKey(rawKey)}`;
  const ttlMs = Math.max(1000, Math.min(Math.floor(windowMs), 7 * 86_400_000));
  const now = Date.now();
  const fallbackReset = now + ttlMs;

  // Tier 1: Upstash Redis REST pipeline (atomic INCR + conditional PEXPIRE)
  const upstash = getUpstashConfig();
  if (upstash) {
    const fetchFn = deps?.fetchImpl ?? fetch;
    try {
      const res = await fetchFn(`${upstash.url}/pipeline`, {
        method: "POST",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          ["INCR", key],
          ["PEXPIRE", key, String(ttlMs), "NX"],
        ]),
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const data = (await res.json()) as Array<{ result?: unknown }>;
        const count = Number(data?.[0]?.result);
        if (Number.isFinite(count) && count >= 1) {
          return { count, resetAtMs: fallbackReset, tier: "redis" };
        }
      }
    } catch {
      // Fall through to Neon L2
    }
  }

  // Tier 2: Neon PostgreSQL L2 (public.llm_distributed_state)
  const runner = deps?.sqlRunner === undefined ? getDefaultNeonRunner() : deps.sqlRunner;
  if (runner) {
    try {
      const rows = await runner(
        `
        INSERT INTO public.llm_distributed_state (state_key, counter_val, expires_at, updated_at)
        VALUES ($1, 1, now() + ($2::bigint * interval '1 millisecond'), now())
        ON CONFLICT (state_key) DO UPDATE
        SET counter_val = CASE
              WHEN public.llm_distributed_state.expires_at <= now() THEN 1
              ELSE public.llm_distributed_state.counter_val + 1
            END,
            expires_at = CASE
              WHEN public.llm_distributed_state.expires_at <= now()
                THEN now() + ($2::bigint * interval '1 millisecond')
              ELSE public.llm_distributed_state.expires_at
            END,
            updated_at = now()
        RETURNING counter_val, expires_at
        `,
        [key, ttlMs]
      );
      const row = rows[0];
      const count = Number(row?.counter_val);
      const parsedExp = row?.expires_at ? new Date(String(row.expires_at)).getTime() : fallbackReset;
      if (Number.isFinite(count) && count >= 1) {
        return {
          count,
          resetAtMs: Number.isFinite(parsedExp) ? parsedExp : fallbackReset,
          tier: "neon",
        };
      }
    } catch {
      // Table may not yet exist or Neon transient blip -> fall through to L1 memory
    }
  }

  // Tier 3: Bounded L1 memory map
  const existing = memWindows.get(key);
  if (!existing || now >= existing.resetAtMs) {
    pruneMemMap(memWindows, (v) => now >= v.resetAtMs);
    const entry = { count: 1, resetAtMs: fallbackReset };
    memWindows.set(key, entry);
    return { count: 1, resetAtMs: fallbackReset, tier: "memory" };
  }
  existing.count += 1;
  return { count: existing.count, resetAtMs: existing.resetAtMs, tier: "memory" };
}

/**
 * Reads an active cooldown expiry timestamp (epoch ms) for a hashed API key fingerprint.
 */
export async function distributedGetCooldown(
  keyHash: string,
  deps?: StoreDeps
): Promise<number | null> {
  const key = `ht:cool:${cleanKey(keyHash)}`;
  const now = Date.now();

  const local = memCooldowns.get(key);
  if (local) {
    if (local.untilMs > now) return local.untilMs;
    memCooldowns.delete(key);
  }

  const upstash = getUpstashConfig();
  if (upstash) {
    const fetchFn = deps?.fetchImpl ?? fetch;
    try {
      const res = await fetchFn(`${upstash.url}/get/${encodeURIComponent(key)}`, {
        method: "GET",
        redirect: "manual",
        headers: { Authorization: `Bearer ${upstash.token}` },
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const data = (await res.json()) as { result?: unknown };
        const parsed = Number(data?.result);
        if (Number.isFinite(parsed) && parsed > now) {
          memCooldowns.set(key, { untilMs: parsed, reason: "redis" });
          return parsed;
        }
        return null;
      }
    } catch {
      // Fall through to Neon L2
    }
  }

  const runner = deps?.sqlRunner === undefined ? getDefaultNeonRunner() : deps.sqlRunner;
  if (runner) {
    try {
      const rows = await runner(
        `
        SELECT expires_at
        FROM public.llm_distributed_state
        WHERE state_key = $1 AND expires_at > now()
        LIMIT 1
        `,
        [key]
      );
      const exp = rows[0]?.expires_at ? new Date(String(rows[0].expires_at)).getTime() : 0;
      if (Number.isFinite(exp) && exp > now) {
        memCooldowns.set(key, { untilMs: exp, reason: "neon" });
        return exp;
      }
    } catch {
      // Fail open to memory
    }
  }

  return null;
}

/**
 * Records a shared cooldown window for a hashed API key fingerprint (L1 + Redis REST + Neon L2).
 */
export async function distributedSetCooldown(
  keyHash: string,
  ttlMs: number,
  reason: string,
  deps?: StoreDeps
): Promise<void> {
  const key = `ht:cool:${cleanKey(keyHash)}`;
  const safeTtlMs = Math.max(1000, Math.min(Math.floor(ttlMs), 24 * 60 * 60 * 1000));
  const untilMs = Date.now() + safeTtlMs;
  const safeReason = reason.slice(0, 64);

  pruneMemMap(memCooldowns, (v) => Date.now() >= v.untilMs);
  memCooldowns.set(key, { untilMs, reason: safeReason });

  const upstash = getUpstashConfig();
  if (upstash) {
    const fetchFn = deps?.fetchImpl ?? fetch;
    try {
      await fetchFn(`${upstash.url}/pipeline`, {
        method: "POST",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([["SET", key, String(untilMs), "PX", String(safeTtlMs)]]),
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      // Continue to Neon L2
    }
  }

  const runner = deps?.sqlRunner === undefined ? getDefaultNeonRunner() : deps.sqlRunner;
  if (runner) {
    try {
      await runner(
        `
        INSERT INTO public.llm_distributed_state (state_key, counter_val, meta_json, expires_at, updated_at)
        VALUES ($1, 1, $2::jsonb, now() + ($3::bigint * interval '1 millisecond'), now())
        ON CONFLICT (state_key) DO UPDATE
        SET expires_at = GREATEST(
              public.llm_distributed_state.expires_at,
              now() + ($3::bigint * interval '1 millisecond')
            ),
            meta_json = $2::jsonb,
            updated_at = now()
        `,
        [key, JSON.stringify({ reason: safeReason }), safeTtlMs]
      );
    } catch {
      // L1 memory already holds cooldown
    }
  }
}

export function getSyncMemoryCooldown(keyHash: string): number | null {
  const key = `ht:cool:${cleanKey(keyHash)}`;
  const entry = memCooldowns.get(key);
  if (!entry) return null;
  if (Date.now() >= entry.untilMs) {
    memCooldowns.delete(key);
    return null;
  }
  return entry.untilMs;
}

export type DistributedCasResult = "ok" | "conflict" | "missing";

function clampJsonTtlMs(ttlMs: number): number {
  const safe = Number.isFinite(ttlMs) ? Math.floor(ttlMs) : 1000;
  return Math.max(1000, Math.min(safe, 24 * 60 * 60 * 1000));
}

function parseJsonValue<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object") {
    return raw as T;
  }
  return null;
}

/**
 * Stores a short-lived JSON record across Redis REST -> Neon L2 -> bounded L1 memory.
 * Writes to L1 only when falling back to `"memory"` (and clears stale L1 on remote success)
 * so transient remote outages during `consume` cannot replay remote-owned records from L1.
 */
export async function distributedPutJson<T>(
  rawKey: string,
  value: T,
  ttlMs: number,
  deps?: StoreDeps
): Promise<DistributedTier> {
  const key = `ht:j:${cleanKey(rawKey)}`;
  const safeTtlMs = clampJsonTtlMs(ttlMs);
  const serialized = JSON.stringify(value);
  const now = Date.now();

  const upstash = getUpstashConfig();
  if (upstash) {
    const fetchFn = deps?.fetchImpl ?? fetch;
    try {
      const res = await fetchFn(`${upstash.url}/pipeline`, {
        method: "POST",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([["SET", key, serialized, "PX", String(safeTtlMs)]]),
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        memJson.delete(key);
        return "redis";
      }
    } catch {
      // Fall through to Neon L2
    }
  }

  const runner = deps?.sqlRunner === undefined ? getDefaultNeonRunner() : deps.sqlRunner;
  if (runner) {
    try {
      await runner(
        `
        INSERT INTO public.llm_distributed_state (state_key, counter_val, meta_json, expires_at, updated_at)
        VALUES ($1, 1, $2::jsonb, now() + ($3::bigint * interval '1 millisecond'), now())
        ON CONFLICT (state_key) DO UPDATE
        SET meta_json = $2::jsonb,
            expires_at = now() + ($3::bigint * interval '1 millisecond'),
            updated_at = now()
        `,
        [key, serialized, safeTtlMs]
      );
      memJson.delete(key);
      return "neon";
    } catch {
      // Fall through to L1 memory
    }
  }

  pruneMemMap(memJson, (v) => now >= v.expiresAtMs);
  memJson.set(key, { value: serialized, expiresAtMs: now + safeTtlMs });
  return "memory";
}

/**
 * Atomically compare-and-swaps a JSON record only when unexpired and `status === expectedStatus`.
 */
export async function distributedCasJson<T>(
  rawKey: string,
  expectedStatus: string,
  value: T,
  ttlMs: number,
  deps?: StoreDeps
): Promise<DistributedCasResult> {
  const key = `ht:j:${cleanKey(rawKey)}`;
  const safeTtlMs = clampJsonTtlMs(ttlMs);
  const serialized = JSON.stringify(value);
  const now = Date.now();

  const upstash = getUpstashConfig();
  if (upstash) {
    const fetchFn = deps?.fetchImpl ?? fetch;
    const lua = [
      "local raw = redis.call('GET', KEYS[1])",
      "if not raw then return 0 end",
      "local ok, obj = pcall(cjson.decode, raw)",
      "if not ok or type(obj) ~= 'table' or obj.status ~= ARGV[1] then return -1 end",
      "redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])",
      "return 1",
    ].join("\n");
    try {
      const res = await fetchFn(`${upstash.url}/pipeline`, {
        method: "POST",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([["EVAL", lua, "1", key, expectedStatus, serialized, String(safeTtlMs)]]),
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const data = (await res.json()) as Array<{ result?: unknown; error?: unknown }>;
        const first = Array.isArray(data) ? data[0] : undefined;
        if (first && !first.error && "result" in first) {
          const code = Number(first.result);
          if (code === 1) {
            memJson.delete(key);
            return "ok";
          }
          if (code === 0) {
            memJson.delete(key);
            return "missing";
          }
          if (code === -1) {
            memJson.delete(key);
            return "conflict";
          }
        }
      }
    } catch {
      // Fall through to Neon L2
    }
  }

  const runner = deps?.sqlRunner === undefined ? getDefaultNeonRunner() : deps.sqlRunner;
  if (runner) {
    try {
      const rows = await runner(
        `
        UPDATE public.llm_distributed_state
        SET meta_json = $2::jsonb,
            expires_at = now() + ($3::bigint * interval '1 millisecond'),
            updated_at = now()
        WHERE state_key = $1
          AND expires_at > now()
          AND meta_json->>'status' = $4
        RETURNING state_key
        `,
        [key, serialized, safeTtlMs, expectedStatus]
      );
      memJson.delete(key);
      if (rows.length > 0) return "ok";
      const existing = await runner(
        `
        SELECT state_key
        FROM public.llm_distributed_state
        WHERE state_key = $1 AND expires_at > now()
        LIMIT 1
        `,
        [key]
      );
      return existing.length > 0 ? "conflict" : "missing";
    } catch {
      // Fall through to L1 memory
    }
  }

  const local = memJson.get(key);
  if (!local || now >= local.expiresAtMs) {
    if (local) memJson.delete(key);
    return "missing";
  }
  const parsed = parseJsonValue<{ status?: unknown }>(local.value);
  if (!parsed || parsed.status !== expectedStatus) {
    return "conflict";
  }
  memJson.set(key, { value: serialized, expiresAtMs: now + safeTtlMs });
  return "ok";
}

/**
 * Reads an unexpired JSON record. Authoritative remote tiers (Redis REST -> Neon L2)
 * are checked before L1 memory so cross-instance updates/consumptions stay visible.
 */
export async function distributedGetJson<T>(
  rawKey: string,
  deps?: StoreDeps
): Promise<T | null> {
  const key = `ht:j:${cleanKey(rawKey)}`;
  const now = Date.now();

  const upstash = getUpstashConfig();
  if (upstash) {
    const fetchFn = deps?.fetchImpl ?? fetch;
    try {
      const res = await fetchFn(`${upstash.url}/get/${encodeURIComponent(key)}`, {
        method: "GET",
        redirect: "manual",
        headers: { Authorization: `Bearer ${upstash.token}` },
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const data = (await res.json()) as { result?: unknown };
        return parseJsonValue<T>(data?.result);
      }
    } catch {
      // Fall through to Neon L2
    }
  }

  const runner = deps?.sqlRunner === undefined ? getDefaultNeonRunner() : deps.sqlRunner;
  if (runner) {
    try {
      const rows = await runner(
        `
        SELECT meta_json, expires_at
        FROM public.llm_distributed_state
        WHERE state_key = $1 AND expires_at > now()
        LIMIT 1
        `,
        [key]
      );
      if (rows.length === 0) return null;
      return parseJsonValue<T>(rows[0]?.meta_json);
    } catch {
      // Fall through to L1 memory
    }
  }

  const local = memJson.get(key);
  if (!local) return null;
  if (now >= local.expiresAtMs) {
    memJson.delete(key);
    return null;
  }
  return parseJsonValue<T>(local.value);
}

/**
 * Atomically reads and deletes a single-use JSON record.
 * Always deletes from L1 memory and executes remote delete when configured
 * so concurrent instances cannot replay a consumed record.
 */
export async function distributedConsumeJson<T>(
  rawKey: string,
  deps?: StoreDeps
): Promise<T | null> {
  const key = `ht:j:${cleanKey(rawKey)}`;
  const now = Date.now();

  const local = memJson.get(key);
  const localValue = local && now < local.expiresAtMs ? parseJsonValue<T>(local.value) : null;
  memJson.delete(key);

  const upstash = getUpstashConfig();
  if (upstash) {
    const fetchFn = deps?.fetchImpl ?? fetch;
    try {
      const res = await fetchFn(`${upstash.url}/pipeline`, {
        method: "POST",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${upstash.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([["GETDEL", key]]),
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        const data = (await res.json()) as Array<{ result?: unknown; error?: unknown }>;
        const first = Array.isArray(data) ? data[0] : undefined;
        if (first) {
          if (first.error) {
            const fbRes = await fetchFn(`${upstash.url}/pipeline`, {
              method: "POST",
              redirect: "manual",
              headers: {
                Authorization: `Bearer ${upstash.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify([
                ["GET", key],
                ["DEL", key],
              ]),
              signal: AbortSignal.timeout(1500),
            });
            if (fbRes.ok) {
              const fbData = (await fbRes.json()) as Array<{ result?: unknown; error?: unknown }>;
              const fbFirst = Array.isArray(fbData) ? fbData[0] : undefined;
              if (fbFirst && !fbFirst.error && "result" in fbFirst) {
                return typeof fbFirst.result === "string" && fbFirst.result.length > 0
                  ? parseJsonValue<T>(fbFirst.result)
                  : null;
              }
            }
          } else if ("result" in first) {
            return typeof first.result === "string" && first.result.length > 0
              ? parseJsonValue<T>(first.result)
              : null;
          }
        }
      }
    } catch {
      // Fall through to Neon L2
    }
  }

  const runner = deps?.sqlRunner === undefined ? getDefaultNeonRunner() : deps.sqlRunner;
  if (runner) {
    try {
      const rows = await runner(
        `
        DELETE FROM public.llm_distributed_state
        WHERE state_key = $1 AND expires_at > now()
        RETURNING meta_json
        `,
        [key]
      );
      if (rows.length === 0) return null;
      return parseJsonValue<T>(rows[0]?.meta_json);
    } catch {
      // Fall through to L1 memory
    }
  }

  return localValue;
}

export function getConfiguredCacheDiagnostics(): {
  upstashConfigured: boolean;
  neonConfigured: boolean;
} {
  return {
    upstashConfigured: getUpstashConfig() !== null,
    neonConfigured: getDefaultNeonRunner() !== null,
  };
}

export async function enforceDistributedRateLimit(
  headers: Pick<Headers, "get">,
  scope: string,
  maxRequests: number,
  windowMs: number,
  deps?: StoreDeps
): Promise<{
  allowed: boolean;
  count: number;
  limit: number;
  remaining: number;
  retryAfterSec: number;
  tier: DistributedTier;
}> {
  const ip = getClientIp(headers);
  const blockKey = `rl:${scope}:${ip}`;
  const blockedUntil = getEphemeralRateLimitBlock(blockKey);
  if (blockedUntil !== null) {
    return {
      allowed: false,
      count: maxRequests + 1,
      limit: maxRequests,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000)),
      tier: "memory",
    };
  }
  const res = await distributedIncrementWindow(blockKey, windowMs, deps);
  const allowed = res.count <= maxRequests;
  if (!allowed) {
    setEphemeralRateLimitBlock(blockKey, res.resetAtMs);
  }
  const retryAfterSec = allowed
    ? 0
    : Math.max(1, Math.ceil((res.resetAtMs - Date.now()) / 1000));
  return {
    allowed,
    count: res.count,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - res.count),
    retryAfterSec,
    tier: res.tier,
  };
}
