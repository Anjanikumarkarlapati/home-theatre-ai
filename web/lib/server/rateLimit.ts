/**
 * Shared per-IP in-memory fixed-window rate limiter (L1 tier) and
 * ephemeral 429 DoS shield preventing repeated abusive floods from hitting Redis/Neon.
 * Cost-bearing LLM routes layer `distributedStore.ts` (Redis REST -> Neon L2 -> L1).
 */

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  maxTrackedIps?: number;
}

export interface RateLimiter {
  check: (clientKey: string) => RateLimitResult;
  clear: () => void;
}

const DEFAULT_MAX_TRACKED_IPS = 500;
const EPHEMERAL_BLOCK_MAX = 1024;
const ephemeralBlockedKeys = new Map<string, number>();

function isValidIpToken(candidate: string): boolean {
  if (!candidate || candidate.length > 64) return false;
  // IPv4 or IPv6 literal characters only (prevents header/key injection)
  return /^[0-9a-fA-F:.]+$/.test(candidate);
}

function isTrustProxyEnabled(): boolean {
  const raw = (process.env.HT_TRUST_PROXY || "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function trustedProxyHops(): number {
  const parsed = Number.parseInt((process.env.HT_TRUSTED_PROXY_HOPS || "1").trim(), 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 10 ? parsed : 1;
}

/**
 * Extracts the client IP safely without header spoofing:
 * - On Vercel (`VERCEL === "1"`): trusts platform-overwritten `x-vercel-forwarded-for`, then `x-real-ip`.
 * - Off Vercel (Docker/K8s behind Nginx): ignores spoofable `x-vercel-forwarded-for` completely;
 *   only reads rightmost trusted `x-forwarded-for` hop (or `x-real-ip`) when `HT_TRUST_PROXY=true`.
 */
export function getClientIp(headers: Pick<Headers, "get">): string {
  if (process.env.VERCEL === "1") {
    const vercelFwd = headers.get("x-vercel-forwarded-for");
    if (vercelFwd) {
      const first = vercelFwd.split(",")[0]?.trim() || "";
      if (isValidIpToken(first)) return first;
    }
    const realIp = (headers.get("x-real-ip") || "").trim();
    if (isValidIpToken(realIp)) return realIp;
    return "vercel-unknown";
  }

  if (isTrustProxyEnabled()) {
    const fwd = headers.get("x-forwarded-for");
    if (fwd) {
      const parts = fwd
        .split(",")
        .map((p) => p.trim())
        .filter((p) => isValidIpToken(p));
      if (parts.length > 0) {
        const hops = trustedProxyHops();
        const idx = Math.max(0, parts.length - hops);
        return parts[idx]!;
      }
    }
    const realIp = (headers.get("x-real-ip") || "").trim();
    if (isValidIpToken(realIp)) return realIp;
  }

  return "local";
}

/**
 * Short-circuits already-rate-limited callers in bounded L1 memory before burning Redis/Neon I/O.
 */
export function getEphemeralRateLimitBlock(key: string): number | null {
  const untilMs = ephemeralBlockedKeys.get(key);
  if (untilMs === undefined) return null;
  if (Date.now() >= untilMs) {
    ephemeralBlockedKeys.delete(key);
    return null;
  }
  return untilMs;
}

export function setEphemeralRateLimitBlock(key: string, resetAtMs: number): void {
  const now = Date.now();
  if (resetAtMs <= now) return;
  if (ephemeralBlockedKeys.size >= EPHEMERAL_BLOCK_MAX) {
    for (const [k, exp] of ephemeralBlockedKeys) {
      if (now >= exp) ephemeralBlockedKeys.delete(k);
    }
    while (ephemeralBlockedKeys.size >= EPHEMERAL_BLOCK_MAX) {
      const oldest = ephemeralBlockedKeys.keys().next().value;
      if (oldest === undefined) break;
      ephemeralBlockedKeys.delete(oldest);
    }
  }
  ephemeralBlockedKeys.set(key, resetAtMs);
}

export function clearEphemeralRateLimitBlocks(): void {
  ephemeralBlockedKeys.clear();
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const windowMs = Math.max(1000, options.windowMs);
  const maxRequests = Math.max(1, options.maxRequests);
  const maxTrackedIps = Math.max(10, options.maxTrackedIps ?? DEFAULT_MAX_TRACKED_IPS);
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return {
    check(clientKey: string): RateLimitResult {
      const now = Date.now();
      const key = (clientKey || "unknown").slice(0, 128);
      const existing = buckets.get(key);

      if (!existing || now >= existing.resetAt) {
        if (buckets.size >= maxTrackedIps) {
          for (const [k, v] of buckets) {
            if (now >= v.resetAt) buckets.delete(k);
          }
          while (buckets.size >= maxTrackedIps) {
            const oldest = buckets.keys().next().value;
            if (!oldest) break;
            buckets.delete(oldest);
          }
        }
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, retryAfterSec: 0 };
      }

      if (existing.count >= maxRequests) {
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
        };
      }

      existing.count += 1;
      return { allowed: true, retryAfterSec: 0 };
    },
    clear(): void {
      buckets.clear();
    },
  };
}
