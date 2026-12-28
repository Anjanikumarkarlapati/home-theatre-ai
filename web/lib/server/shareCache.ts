/**
 * 3-Tier Shared-Link, Clue-Fingerprint, and Media-Hash Cache:
 *   L1: Bounded in-process Map (hot path <1 ms, 30 min TTL)
 *   L2: Upstash Redis REST (`distributedGetJson` / `distributedPutJson`, <15 ms, 12 hr TTL)
 *   L3: Neon PostgreSQL `public.shared_link_cache` (24 hr durable fallback)
 *
 * Security & Accuracy Invariants:
 * - Strictly metadata-only: NEVER caches raw image bytes, video frames, base64, signed CDN URLs, or PII.
 * - Verified-only persistence: NEVER caches pending, missing-key, signal-conflict, or single-actor-only
 *   vision guesses in Redis/Neon so wrong predictions cannot become sticky.
 */

import { createHash } from "node:crypto";
import {
  distributedGetJson,
  distributedPutJson,
  type StoreDeps,
} from "./distributedStore";
import { normalizeShareTitle } from "../shareIntelligence";

export const SHARE_CACHE_VERSION = "v3";
const L1_MAX_ENTRIES = 400;
const L1_TTL_MS = 30 * 60 * 1000;
const L2_REDIS_TTL_MS = 12 * 60 * 60 * 1000;

interface L1Entry<T> {
  value: T;
  expiresAt: number;
}

const l1Cache = new Map<string, L1Entry<unknown>>();

export function clearL1ShareCache(): void {
  l1Cache.clear();
}

export function hashNormalizedClue(clueText: string): string | null {
  const norm = normalizeShareTitle(clueText);
  if (!norm || norm.length < 8) return null;
  return createHash("sha256").update(norm).digest("hex").slice(0, 24);
}

/**
 * Computes a deterministic non-reversible SHA-256 fingerprint of thumbnail bytes
 * so identical reposted Reel covers hit the Redis/L1 cache without storing any image data.
 */
export function hashMediaBytes(bytes: Uint8Array): string | null {
  if (!bytes || bytes.byteLength < 64) return null;
  return createHash("sha256").update(bytes).digest("hex").slice(0, 24);
}

export function readL1ShareCache<T>(cacheKey: string): T | null {
  const hit = l1Cache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    l1Cache.delete(cacheKey);
    return null;
  }
  return hit.value as T;
}

export function writeL1ShareCache<T>(cacheKey: string, value: T, ttlMs: number = L1_TTL_MS): void {
  if (l1Cache.size >= L1_MAX_ENTRIES) {
    const oldest = l1Cache.keys().next().value;
    if (oldest !== undefined) l1Cache.delete(oldest);
  }
  l1Cache.set(cacheKey, { value, expiresAt: Date.now() + ttlMs });
}

export interface CacheableResolutionLike {
  ok?: boolean;
  mode?: string;
  missingGeminiKey?: boolean;
  signalConflict?: boolean;
  vision?: {
    movie_title?: string;
    evidence_type?: string;
    confidence?: number;
  } | null;
  canonical?: { tmdbId?: number; matchConfidence?: number } | null;
  extractedTitles?: string[];
  tmdbSuggestions?: unknown[];
}

/**
 * Enforces the Verified-Only Cache Invariant:
 * Never caches unverified guesses, single-actor-only guesses, signal conflicts, or pending fallbacks.
 */
export function isResolutionSafeToCache(res: CacheableResolutionLike): boolean {
  if (!res || !res.ok) return false;
  if (res.mode === "pending" || res.missingGeminiKey || res.signalConflict) return false;
  if (res.vision?.evidence_type === "single_actor_only") return false;
  if (res.mode === "vision" && !res.vision?.movie_title) return false;
  if (
    res.mode === "vision" &&
    !res.canonical &&
    (res.vision?.confidence ?? 0) < 0.78
  ) {
    return false;
  }
  return true;
}

/**
 * Reads a resolved share payload from L1 Memory -> L2 Upstash Redis REST -> optional L3 Neon reader.
 */
export async function readThreeTierShareCache<T extends object>(
  cacheKey: string,
  options?: {
    skipRemote?: boolean;
    storeDeps?: StoreDeps;
    readNeonL3?: (key: string) => Promise<T | null>;
  }
): Promise<{ value: T; tier: "memory" | "redis" | "neon" } | null> {
  const l1 = readL1ShareCache<T>(cacheKey);
  if (l1) return { value: { ...l1, cached: true }, tier: "memory" };

  if (options?.skipRemote) return null;

  // L2: Upstash Redis REST (distributedStore falls back to Neon llm_distributed_state if Upstash unset;
  // pass sqlRunner: null when a dedicated L3 Neon reader is provided so we don't double-query Neon)
  const redisDeps: StoreDeps | undefined = options?.readNeonL3
    ? { ...(options.storeDeps || {}), sqlRunner: null }
    : options?.storeDeps;

  const l2 = await distributedGetJson<T>(`share:${SHARE_CACHE_VERSION}:${cacheKey}`, redisDeps).catch(
    () => null
  );
  if (l2) {
    writeL1ShareCache(cacheKey, l2);
    return { value: { ...l2, cached: true }, tier: "redis" };
  }

  if (options?.readNeonL3) {
    const l3 = await options.readNeonL3(cacheKey).catch(() => null);
    if (l3) {
      writeL1ShareCache(cacheKey, l3);
      // Warm Redis L2 asynchronously
      void distributedPutJson(`share:${SHARE_CACHE_VERSION}:${cacheKey}`, l3, L2_REDIS_TTL_MS, redisDeps);
      return { value: { ...l3, cached: true }, tier: "neon" };
    }
  }

  return null;
}

/**
 * Writes a verified metadata-only share resolution across L1 Memory -> L2 Upstash Redis -> optional L3 Neon.
 */
export async function writeThreeTierShareCache<T extends CacheableResolutionLike>(
  cacheKey: string,
  value: T,
  options?: {
    skipRemote?: boolean;
    storeDeps?: StoreDeps;
    writeNeonL3?: (key: string, val: T) => Promise<void>;
  }
): Promise<boolean> {
  if (!isResolutionSafeToCache(value)) return false;

  writeL1ShareCache(cacheKey, value);
  if (options?.skipRemote) return true;

  const redisDeps: StoreDeps | undefined = options?.writeNeonL3
    ? { ...(options.storeDeps || {}), sqlRunner: null }
    : options?.storeDeps;

  await Promise.allSettled([
    distributedPutJson(`share:${SHARE_CACHE_VERSION}:${cacheKey}`, value, L2_REDIS_TTL_MS, redisDeps),
    options?.writeNeonL3 ? options.writeNeonL3(cacheKey, value) : Promise.resolve(),
  ]);
  return true;
}
