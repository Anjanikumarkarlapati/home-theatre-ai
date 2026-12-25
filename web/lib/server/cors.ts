/**
 * Shared CORS + Origin allowlist enforcement for Next.js API routes.
 *
 * Security invariants:
 * - Strict exact allowlist + anchored preview regex (no loose substring matching).
 * - Never emits wildcard `Access-Control-Allow-Origin: *` alongside credentials.
 * - Rejects unexpected cross-origin `Origin` headers with HTTP 403.
 * - Allows same-origin requests and absent `Origin` headers (server-to-server / curl / SSR).
 */

import { NextResponse } from "next/server";

const ALLOWED_EXACT_ORIGINS = new Set([
  "https://home-theatre-ai.vercel.app",
  "https://anjanikumarkarlapati.github.io",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
]);

const ALLOWED_VERCEL_PREVIEW_RE = /^https:\/\/home-theatre-[a-z0-9-]+\.vercel\.app$/;

const CORS_ALLOW_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const CORS_ALLOW_HEADERS = "Authorization, Content-Type, X-Requested-With";
const CORS_EXPOSE_HEADERS = "Retry-After";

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

export function isExplicitlyAllowedOrigin(rawOrigin: string): boolean {
  const canonical = parseCanonicalOrigin(rawOrigin);
  if (!canonical) return false;
  if (ALLOWED_EXACT_ORIGINS.has(canonical)) return true;
  return ALLOWED_VERCEL_PREVIEW_RE.test(canonical);
}

/**
 * Checks whether the incoming request's `Origin` header is permitted.
 * - Absent `Origin` -> allowed (same-origin GET/HEAD, server-to-server, CLI probes).
 * - Same `Origin` as `req.url` -> allowed.
 * - Allowlisted exact origin or strict Vercel preview regex -> allowed.
 * - Anything else (including `Origin: null` or spoofing substrings) -> rejected.
 */
export function isAllowedOrigin(req: Request): boolean {
  const rawOrigin = req.headers.get("origin");
  if (!rawOrigin) return true;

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
 * Attaches dynamic CORS headers (never wildcard `*`) and `Vary: Origin` to a Response.
 */
export function applyCorsHeaders<T extends Response>(req: Request, res: T): T {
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
      res.headers.set("Access-Control-Allow-Credentials", "true");
      res.headers.set("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
      res.headers.set("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
      res.headers.set("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
      res.headers.set("Access-Control-Max-Age", "86400");
    }
  }

  return res;
}

/**
 * Returns HTTP 403 for unexpected cross-origin requests without granting CORS headers.
 */
export function rejectDisallowedOrigin(_req: Request): NextResponse {
  return NextResponse.json(
    { error: "Cross-origin request forbidden." },
    {
      status: 403,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        Vary: "Origin",
      },
    }
  );
}

/**
 * Handles CORS `OPTIONS` preflight requests against the strict origin allowlist.
 */
export function handleCorsPreflight(req: Request): NextResponse {
  if (!isAllowedOrigin(req)) {
    return rejectDisallowedOrigin(req);
  }
  const res = new NextResponse(null, {
    status: 204,
    headers: {
      "X-Content-Type-Options": "nosniff",
    },
  });
  return applyCorsHeaders(req, res);
}
