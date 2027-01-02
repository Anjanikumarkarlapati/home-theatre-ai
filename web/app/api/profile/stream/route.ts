/**
 * Authenticated Server-Sent Events (SSE) real-time cross-device profile sync stream.
 *
 * Security invariants:
 * - Requires a verified Google (Neon JWT / Bridge Bearer / Bridge Cookie) or Local Account session.
 * - Strict CORS + Origin allowlist (never wildcard `*`).
 * - Emits only lightweight `{ sync_rev, updated_at }` notifications — never raw PII or secrets.
 * - Bounded connection lifetime (50s) so serverless platforms close cleanly while clients auto-reconnect.
 */

import { NextRequest } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  resolveRequestGoogleIdentity,
  resolveRequestLocalIdentity,
} from "@/lib/server/googleSessionBridge";
import { ensureGoogleProfileRow } from "@/lib/server/profileStateService";
import {
  readProfileSyncRev,
  subscribeProfileRev,
  type ProfileRevSignal,
} from "@/lib/server/realtimeHub";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_STREAM_MS = 50_000;
const HEARTBEAT_MS = 15_000;
const DISTRIBUTED_POLL_MS = 4_000;

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request, { credentials: true });
}

export async function GET(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }

  const googleResolved = await resolveRequestGoogleIdentity(request, {
    requireCsrfForCookie: false,
  });
  const localResolved = !googleResolved
    ? await resolveRequestLocalIdentity(request, { requireCsrfForCookie: false })
    : null;

  if (!googleResolved && !localResolved) {
    return applyCorsHeaders(
      request,
      new Response(JSON.stringify({ error: "Valid session required for sync stream." }), {
        status: 401,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      }),
      { credentials: true }
    );
  }

  let profileId: string;
  try {
    profileId = googleResolved
      ? await ensureGoogleProfileRow(googleResolved.identity)
      : localResolved!.identity.profileId;
  } catch {
    profileId = googleResolved
      ? googleResolved.identity.email || `g_${googleResolved.identity.googleUserId.slice(0, 16)}`
      : localResolved!.identity.profileId;
  }

  const url = new URL(request.url);
  const sinceRevRaw = Number(url.searchParams.get("since_rev") || request.headers.get("last-event-id") || 0);
  let lastEmittedRev = Number.isFinite(sinceRevRaw) && sinceRevRaw >= 0 ? Math.floor(sinceRevRaw) : 0;

  const encoder = new TextEncoder();
  const initialSignal = await readProfileSyncRev(profileId);
  if (initialSignal.syncRev > lastEmittedRev && sinceRevRaw === 0) {
    lastEmittedRev = initialSignal.syncRev;
  }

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

      const emitRev = (signal: ProfileRevSignal) => {
        if (signal.syncRev <= lastEmittedRev) return;
        lastEmittedRev = signal.syncRev;
        safeEnqueue(
          `id: ${signal.syncRev}\nevent: sync_update\ndata: ${JSON.stringify({
            sync_rev: signal.syncRev,
            updated_at: signal.updatedAt,
          })}\n\n`
        );
      };

      safeEnqueue(
        `event: connected\ndata: ${JSON.stringify({
          sync_rev: Math.max(lastEmittedRev, initialSignal.syncRev),
          server_ts: Date.now(),
        })}\n\n`
      );

      // If client passed an older since_rev, immediately push catch-up event
      if (sinceRevRaw > 0 && initialSignal.syncRev > sinceRevRaw) {
        emitRev(initialSignal);
      }

      const unsub = subscribeProfileRev(profileId, emitRev);

      const heartbeatTimer = setInterval(() => {
        safeEnqueue(`: keepalive ${Date.now()}\n\n`);
      }, HEARTBEAT_MS);

      // Cross-instance distributed poll so multi-instance Vercel deploys stay in sync
      const pollTimer = setInterval(() => {
        void readProfileSyncRev(profileId)
          .then((sig) => {
            if (!closed && sig.syncRev > lastEmittedRev) {
              emitRev(sig);
            }
          })
          .catch(() => {
            // Ignore transient store blips
          });
      }, DISTRIBUTED_POLL_MS);

      const closeStream = () => {
        if (closed) return;
        closed = true;
        unsub();
        clearInterval(heartbeatTimer);
        clearInterval(pollTimer);
        clearTimeout(maxLifeTimer);
        try {
          controller.close();
        } catch {
          // Already closed
        }
      };

      const maxLifeTimer = setTimeout(closeStream, MAX_STREAM_MS);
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
  return applyCorsHeaders(request, res, { credentials: true });
}
