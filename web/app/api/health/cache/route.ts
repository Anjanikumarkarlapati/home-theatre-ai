import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  enforceDistributedRateLimit,
  getConfiguredCacheDiagnostics,
} from "@/lib/server/distributedStore";
import { resolveRoleKeyList } from "@/lib/server/geminiServer";
import { getNimKeyCandidates } from "@/lib/server/nimServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SECURITY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  Vary: "Origin",
} as const;

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request, { credentials: false });
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const startedAt = Date.now();
  const rate = await enforceDistributedRateLimit(request.headers, "health_cache", 30, 60_000);
  const rlOpts = { credentials: false, rateLimit: { limit: rate.limit, remaining: rate.remaining } };
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Rate limit reached." },
        { status: 429, headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) } }
      ),
      rlOpts
    );
  }

  const diag = getConfiguredCacheDiagnostics();

  const res = NextResponse.json(
    {
      ok: true,
      activeTier: rate.tier,
      upstashConfigured: diag.upstashConfigured,
      neonConfigured: diag.neonConfigured,
      geminiConfigured: resolveRoleKeyList("interactive").length > 0,
      nimConfigured: getNimKeyCandidates().length > 0,
      latencyMs: Date.now() - startedAt,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
  return applyCorsHeaders(request, res, rlOpts);
}
