/**
 * Shared CORS + Origin allowlist enforcement for Next.js API routes.
 *
 * Security invariants:
 * - Strict env-driven exact allowlist (`API_ALLOWED_ORIGINS` + optional `API_ALLOWED_PREVIEW_ORIGINS`).
 * - No broad third-party `home-theatre-*.vercel.app` wildcard regex.
 * - Never emits wildcard `Access-Control-Allow-Origin: *`.
 * - `Access-Control-Allow-Credentials: true` is strictly opt-in for cookie-auth routes only.
 * - Rejects unexpected cross-origin `Origin` headers (and `Origin: null`) with HTTP 403.
 */

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";

export const API_VERSION = "2026-12";
export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  "https://home-theatre-ai.vercel.app",
  "https://anjanikumarkarlapati.github.io",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CORS_ALLOW_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const CORS_ALLOW_HEADERS = "Authorization, Content-Type, X-Requested-With, X-TV-Poll-Secret, X-Expected-Profile-Email, X-Expected-Local-User, X-Expected-Profile-Id, X-Request-Id";
const CORS_EXPOSE_HEADERS =
  "Retry-After, X-CineQ-LLM-Tier, X-Request-Id, X-API-Version, X-RateLimit-Limit, X-RateLimit-Remaining, X-Total-Count, X-Limit, X-Offset, X-Next-Offset, X-Min-Release-Year, Server-Timing, X-Response-Time-Ms, X-Cache";

export function resolveRequestId(req?: Request): string {
  const raw = (req?.headers.get("x-request-id") || "").trim();
  if (raw && REQUEST_ID_RE.test(raw)) return raw;
  return randomUUID().replace(/-/g, "");
}

function parseCanonicalOrigin(rawOrigin: string): string | null {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed === "null") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function getAllowedOriginSet(): Set<string> {
  const origins = new Set<string>();
  const envExact = (process.env.API_ALLOWED_ORIGINS || "").trim();
  const baseList = envExact
    ? envExact.split(",").map((s) => s.trim()).filter(Boolean)
    : DEFAULT_ALLOWED_ORIGINS;

  for (const item of baseList) {
    const canonical = parseCanonicalOrigin(item);
    if (canonical) origins.add(canonical);
  }

  const previewList = (process.env.API_ALLOWED_PREVIEW_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const item of previewList) {
    const canonical = parseCanonicalOrigin(item);
    if (canonical) origins.add(canonical);
  }

  // Allow only THIS deployment's exact Vercel / APP_URL hostnames (never wildcard third-party origins).
  for (const host of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]) {
    const clean = (host || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
    if (clean) {
      const canonical = parseCanonicalOrigin(`https://${clean}`);
      if (canonical) origins.add(canonical);
    }
  }
  const appUrlRaw = (process.env.APP_URL || "").trim();
  if (appUrlRaw) {
    try {
      const canonical = parseCanonicalOrigin(new URL(appUrlRaw).origin);
      if (canonical) origins.add(canonical);
    } catch {
      // Ignore malformed APP_URL
    }
  }

  return origins;
}

export function isExplicitlyAllowedOrigin(rawOrigin: string): boolean {
  const canonical = parseCanonicalOrigin(rawOrigin);
  if (!canonical) return false;
  return getAllowedOriginSet().has(canonical);
}

/**
 * Checks whether the incoming request's `Origin` header is permitted.
 * - Absent `Origin` -> allowed only when `opts.requireOrigin` is false/omitted.
 * - Same `Origin` as `req.url` -> allowed.
 * - Exact allowlisted origin -> allowed.
 * - Anything else (including `Origin: null` or spoofing lookalikes) -> rejected.
 */
export function isAllowedOrigin(
  req: Request,
  opts?: { requireOrigin?: boolean }
): boolean {
  const rawOrigin = req.headers.get("origin");
  if (!rawOrigin) return !opts?.requireOrigin;

  const canonical = parseCanonicalOrigin(rawOrigin);
  if (!canonical) return false;

  try {
    const requestOrigin = new URL(req.url).origin;
    if (canonical === requestOrigin) return true;
  } catch {
    // Ignore malformed req.url; fall back to explicit allowlist.
  }

  return isExplicitlyAllowedOrigin(canonical);
}

/**
 * Attaches dynamic CORS headers (never wildcard `*`), standardized API metadata
 * (`X-Request-Id`, `X-API-Version`, optional `X-RateLimit-*`), and `Vary: Origin`.
 * Credentials header is emitted ONLY when `opts.credentials === true`.
 */
export function applyCorsHeaders<T extends Response>(
  req: Request,
  res: T,
  opts?: {
    credentials?: boolean;
    rateLimit?: { limit: number; remaining: number };
  }
): T {
  if (!res.headers.has("X-Content-Type-Options")) {
    res.headers.set("X-Content-Type-Options", "nosniff");
  }
  if (!res.headers.has("Cache-Control")) {
    res.headers.set("Cache-Control", "no-store");
  }
  if (!res.headers.has("X-Request-Id")) {
    res.headers.set("X-Request-Id", resolveRequestId(req));
  }
  if (!res.headers.has("X-API-Version")) {
    res.headers.set("X-API-Version", API_VERSION);
  }
  if (opts?.rateLimit) {
    res.headers.set("X-RateLimit-Limit", String(Math.max(1, Math.floor(opts.rateLimit.limit))));
    res.headers.set("X-RateLimit-Remaining", String(Math.max(0, Math.floor(opts.rateLimit.remaining))));
  }

  const existingVary = res.headers.get("Vary");
  if (!existingVary) {
    res.headers.set("Vary", "Origin");
  } else if (!existingVary.toLowerCase().split(",").map((s) => s.trim()).includes("origin")) {
    res.headers.set("Vary", `${existingVary}, Origin`);
  }

  const rawOrigin = req.headers.get("origin");
  if (rawOrigin && isAllowedOrigin(req)) {
    const canonical = parseCanonicalOrigin(rawOrigin);
    if (canonical) {
      res.headers.set("Access-Control-Allow-Origin", canonical);
      if (opts?.credentials === true) {
        res.headers.set("Access-Control-Allow-Credentials", "true");
      }
      res.headers.set("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
      res.headers.set("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
      res.headers.set("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
      res.headers.set("Access-Control-Max-Age", "86400");
    }
  }

  return res;
}

/**
 * Returns HTTP 403 for unexpected cross-origin or disallowed origin-less requests.
 */
export function rejectDisallowedOrigin(req: Request): NextResponse {
  return NextResponse.json(
    { error: "Cross-origin request forbidden." },
    {
      status: 403,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Request-Id": resolveRequestId(req),
        "X-API-Version": API_VERSION,
        Vary: "Origin",
      },
    }
  );
}

/**
 * Handles CORS `OPTIONS` preflight requests against the strict origin allowlist.
 */
export function handleCorsPreflight(
  req: Request,
  opts?: { credentials?: boolean }
): NextResponse {
  if (!isAllowedOrigin(req)) {
    return rejectDisallowedOrigin(req);
  }
  const res = new NextResponse(null, {
    status: 204,
    headers: {
      "X-Content-Type-Options": "nosniff",
    },
  });
  return applyCorsHeaders(req, res, opts);
}
