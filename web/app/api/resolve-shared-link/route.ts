import { NextRequest, NextResponse } from "next/server";
import { extractAndValidateSharePayload } from "@/lib/shareMatcher";
import {
  applyCorsHeaders,
  handleCorsPreflight,
} from "@/lib/server/cors";
import { parseJsonBytes, withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import {
  isAllowedShareTargetUrl,
  resolveAudioListenServer,
  resolveClipFramesServer,
  resolveScreenshotServer,
  resolveSharedLinkServer,
} from "@/lib/server/sharedLinkResolver";

export const runtime = "nodejs";
export const maxDuration = 60;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

export function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req);
}

export async function POST(req: NextRequest) {
  const startedAt = performance.now();
  const guard = await withLlmAuthAndLimits(req, {
    routeKey: "resolve_shared_link",
    maxBodyBytes: 8 * 1024 * 1024, // caps multi-frame clip + optional short audio payload pre-parse
    rpmLimit: 20,
  });
  if (!guard.ok) return guard.response;
  const rlOpts = { rateLimit: guard.rateLimit };
  const timedHeaders = (tier?: string): Record<string, string> => ({
    ...NO_STORE_HEADERS,
    "Server-Timing": `total;dur=${Math.max(0.1, Number((performance.now() - startedAt).toFixed(2)))}`,
    ...(tier ? { "X-CineQ-LLM-Tier": tier } : {}),
  });
  try {
    const parsedBody = parseJsonBytes(guard.rawBytes);
    if (!parsedBody) {
      return applyCorsHeaders(
        req,
        NextResponse.json(
          {
            ok: false,
            mode: "pending",
            tier: "pending",
            source: "no_public_signals",
            reason: "Invalid JSON payload.",
          },
          { status: 400, headers: NO_STORE_HEADERS }
        ),
        rlOpts
      );
    }
    const body = parsedBody as {
      mode?: "link" | "screenshot" | "clip_frames" | "audio_listen";
      url?: string;
      text?: string;
      title?: string;
      note?: string;
      bypassCache?: boolean;
      imageBase64?: string;
      mimeType?: string;
      frames?: Array<{ imageBase64?: string; mimeType?: string }>;
      audioBase64?: string;
      audioMimeType?: string;
    };

    // One-tap microphone audio listen mode (ephemeral 6-8s dialogue/song snippet, zero persistence)
    if (body?.mode === "audio_listen") {
      if (typeof body.audioBase64 !== "string" || !body.audioBase64.trim()) {
        return applyCorsHeaders(
          req,
          NextResponse.json(
            {
              ok: false,
              mode: "pending",
              tier: "pending",
              source: "no_public_signals",
              reason: "Please record a short 4–8 second audio snippet from the playing Reel or clip.",
            },
            { status: 400, headers: NO_STORE_HEADERS }
          ),
          rlOpts
        );
      }

      const safeUrl =
        typeof body.url === "string" && isAllowedShareTargetUrl(body.url) ? body.url : undefined;

      const result = await resolveAudioListenServer({
        audioBase64: body.audioBase64,
        audioMimeType: typeof body.audioMimeType === "string" ? body.audioMimeType : "audio/webm",
        url: safeUrl,
        note: typeof body.note === "string" ? body.note.slice(0, 200) : undefined,
      });

      return applyCorsHeaders(
        req,
        NextResponse.json(result, {
          status: result.ok ? 200 : 400,
          headers: timedHeaders(result.cached ? "cache" : result.missingGeminiKey ? "deterministic" : "gemini"),
        }),
        rlOpts
      );
    }

    // Multi-frame video clip / edit mode (client-extracted keyframes + optional short audio)
    if (body?.mode === "clip_frames") {
      const rawFrames = Array.isArray(body.frames) ? body.frames.slice(0, 8) : [];
      const frames = rawFrames
        .filter(
          (f): f is { imageBase64: string; mimeType: string } =>
            Boolean(f && typeof f.imageBase64 === "string" && f.imageBase64.trim())
        )
        .map((f) => ({
          imageBase64: f.imageBase64,
          mimeType: typeof f.mimeType === "string" ? f.mimeType : "image/jpeg",
        }));

      if (frames.length === 0) {
        return applyCorsHeaders(
          req,
          NextResponse.json(
            {
              ok: false,
              mode: "pending",
              tier: "pending",
              source: "no_public_signals",
              reason: "Please attach a short movie clip or screenshot with at least 1 readable frame.",
            },
            { status: 400, headers: NO_STORE_HEADERS }
          ),
          rlOpts
        );
      }

      const safeUrl =
        typeof body.url === "string" && isAllowedShareTargetUrl(body.url) ? body.url : undefined;

      const result = await resolveClipFramesServer({
        frames,
        audioBase64: typeof body.audioBase64 === "string" ? body.audioBase64 : undefined,
        audioMimeType: typeof body.audioMimeType === "string" ? body.audioMimeType : undefined,
        url: safeUrl,
        note: typeof body.note === "string" ? body.note.slice(0, 200) : undefined,
      });

      return applyCorsHeaders(
        req,
        NextResponse.json(result, {
          status: result.ok ? 200 : 400,
          headers: timedHeaders(result.cached ? "cache" : result.missingGeminiKey ? "deterministic" : "gemini"),
        }),
        rlOpts
      );
    }

    // Screenshot fallback mode (from Pending Share Inbox upload / paste)
    if (body?.mode === "screenshot") {
      if (typeof body.imageBase64 !== "string" || !body.imageBase64.trim()) {
        return applyCorsHeaders(
          req,
          NextResponse.json(
            {
              ok: false,
              mode: "pending",
              tier: "pending",
              source: "no_public_signals",
              reason: "Please attach or paste a screenshot image.",
            },
            { status: 400, headers: NO_STORE_HEADERS }
          ),
          rlOpts
        );
      }

      const safeUrl =
        typeof body.url === "string" && isAllowedShareTargetUrl(body.url) ? body.url : undefined;

      const result = await resolveScreenshotServer({
        imageBase64: body.imageBase64,
        mimeType: typeof body.mimeType === "string" ? body.mimeType : "",
        url: safeUrl,
        note: typeof body.note === "string" ? body.note.slice(0, 200) : undefined,
      });

      return applyCorsHeaders(
        req,
        NextResponse.json(result, {
          status: result.ok ? 200 : 400,
          headers: timedHeaders(result.cached ? "cache" : result.missingGeminiKey ? "deterministic" : "gemini"),
        }),
        rlOpts
      );
    }

    // Shared social link resolution mode (12 platforms + Direct ID + Reddit comments + Vision consensus + Hybrid RAG)
    const validated = extractAndValidateSharePayload({
      url: typeof body?.url === "string" ? body.url : "",
      text: typeof body?.text === "string" ? body.text : "",
      title: typeof body?.title === "string" ? body.title : "",
    });

    if (!validated.ok || !isAllowedShareTargetUrl(validated.url)) {
      return applyCorsHeaders(
        req,
        NextResponse.json(
          {
            ok: false,
            mode: "pending",
            tier: "pending",
            source: "no_public_signals",
            reason:
              validated.error ||
              "Only https:// links from Instagram, Threads, Facebook, X/Twitter, YouTube, TikTok, Reddit, Bluesky, Letterboxd, IMDb, TMDB, and Pinterest are supported.",
          },
          { status: 400, headers: NO_STORE_HEADERS }
        ),
        rlOpts
      );
    }

    const result = await resolveSharedLinkServer({
      url: validated.url,
      note: typeof body?.note === "string" ? body.note.slice(0, 200) : undefined,
      userText: validated.clueText,
      bypassCache: body?.bypassCache === true,
    });

    const tier = result.cached
      ? "cache"
      : result.missingGeminiKey || result.source === "no_public_signals" || result.source === "direct_movie_id"
        ? "deterministic"
        : "gemini";
    return applyCorsHeaders(
      req,
      NextResponse.json(result, { status: 200, headers: timedHeaders(tier) }),
      rlOpts
    );
  } catch {
    return applyCorsHeaders(
      req,
      NextResponse.json(
        {
          ok: true,
          mode: "pending",
          tier: "pending",
          source: "no_public_signals",
          reason:
            "Could not read this link right now. Saved to Pending Share Inbox — tap Listen while the Reel plays or Speak a hint.",
        },
        { status: 200, headers: timedHeaders("deterministic") }
      ),
      rlOpts
    );
  }
}
