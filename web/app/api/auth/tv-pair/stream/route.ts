/**
 * Real-time SSE wake-up stream for TV QR Login (`/api/auth/tv-pair/stream`).
 *
 * Security invariants:
 * - Strictly requires `X-TV-Poll-Secret` header (never accepts secret in URL query).
 * - Never sends the bridge token over SSE; emits only a `{ status: "approved" }` wake-up
 *   so the TV immediately performs a single-use authenticated `GET /api/auth/tv-pair/` consume!
 * - Bounded 45s stream lifetime so serverless functions exit cleanly.
 */

import crypto from "node:crypto";
import { NextRequest } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import { distributedGetJson } from "@/lib/server/distributedStore";
import { subscribeTvPairSignal } from "@/lib/server/realtimeHub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
const MAX_STREAM_MS = 45_000;
const HEARTBEAT_MS = 12_000;

interface TvPairPeek {
  pollSecretHash: string;
  status: "pending" | "approved";
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function safeHashEqual(a: string, b: string): boolean {
  if (a.length !== 64 || b.length !== 64) return false;
  if (!/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }

  const url = new URL(request.url);
  const code = (url.searchParams.get("code") || "").trim().toUpperCase();
  const secret = (request.headers.get("x-tv-poll-secret") || "").trim();
  if (!CODE_RE.test(code) || secret.length < 16 || secret.length > 128) {
    return applyCorsHeaders(
      request,
      new Response(JSON.stringify({ error: "Invalid code or poll secret." }), {
        status: 400,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      })
    );
  }

  const record = await distributedGetJson<TvPairPeek>(`tvpair:${code}`);
  if (!record || !safeHashEqual(sha256Hex(secret), record.pollSecretHash)) {
    return applyCorsHeaders(
      request,
      new Response(JSON.stringify({ error: "Invalid code or poll secret." }), {
        status: 403,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      })
    );
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
          cleanup?.();
        }
      };

      const closeStream = () => {
        if (closed) return;
        closed = true;
        unsub();
        clearInterval(heartbeat);
        clearTimeout(maxTimer);
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      const unsub = subscribeTvPairSignal(code, (sig) => {
        safeEnqueue(`event: pair_update\ndata: ${JSON.stringify({ status: sig.status, ts: sig.ts })}\n\n`);
        closeStream();
      });

      safeEnqueue(`event: connected\ndata: ${JSON.stringify({ status: record.status })}\n\n`);
      if (record.status === "approved") {
        safeEnqueue(`event: pair_update\ndata: ${JSON.stringify({ status: "approved", ts: Date.now() })}\n\n`);
        closeStream();
        return;
      }

      const heartbeat = setInterval(() => {
        safeEnqueue(`: ping ${Date.now()}\n\n`);
      }, HEARTBEAT_MS);

      const maxTimer = setTimeout(closeStream, MAX_STREAM_MS);
      cleanup = closeStream;

      request.signal.addEventListener("abort", closeStream, { once: true });
    },
    cancel() {
      cleanup?.();
    },
  });

  const res = new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
  return applyCorsHeaders(request, res);
}
