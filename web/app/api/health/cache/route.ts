import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  distributedIncrementWindow,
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
  const rate = await enforceDistributedRateLimit(request.headers, "health_cache", 30, 60_000);
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: "Rate limit reached." },
        { status: 429, headers: { ...SECURITY_HEADERS, "Retry-After": String(rate.retryAfterSec) } }
      ),
      { credentials: false }
    );
  }

  const startedAt = Date.now();
  const ping = await distributedIncrementWindow("health:ping", 10_000);
  const diag = getConfiguredCacheDiagnostics();

  const res = NextResponse.json(
    {
      ok: true,
      activeTier: ping.tier,
      upstashConfigured: diag.upstashConfigured,
      neonConfigured: diag.neonConfigured,
      geminiKeyCount: resolveRoleKeyList("interactive").length,
      nimKeyCount: getNimKeyCandidates().length,
      nimConfigured: getNimKeyCandidates().length > 0,
      latencyMs: Date.now() - startedAt,
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
  return applyCorsHeaders(request, res, { credentials: false });
}
