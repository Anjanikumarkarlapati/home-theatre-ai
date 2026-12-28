import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PROBE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

/**
 * Lightweight Kubernetes / Docker liveness and readiness probe endpoint.
 * Intentionally avoids DB/Redis/LLM calls and never exposes secrets or stack details.
 */
export function GET() {
  return NextResponse.json(
    { ok: true, status: "ok" },
    { status: 200, headers: PROBE_HEADERS }
  );
}
