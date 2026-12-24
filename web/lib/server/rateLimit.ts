/**
 * Shared per-IP in-memory fixed-window rate limiter for Next.js API routes.
 *
 * shortcut: in-memory Map resets on serverless cold starts and is per-instance;
 * upgrade to Redis/Upstash if distributed multi-region enforcement is needed.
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

/**
 * Extracts the best client IP identifier from request headers.
 * Prefers `x-vercel-forwarded-for`, then `x-real-ip`, then the first hop of `x-forwarded-for`.
 */
export function getClientIp(headers: Pick<Headers, "get">): string {
  const vercelFwd = headers.get("x-vercel-forwarded-for");
  if (vercelFwd) {
    const first = vercelFwd.split(",")[0]?.trim();
    if (first) return first;
  }

  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const fwd = headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }

  return "local";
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
          const oldest = buckets.keys().next().value;
          if (oldest) buckets.delete(oldest);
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
