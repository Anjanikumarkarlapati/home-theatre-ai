import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
  isAllowedOrigin,
  rejectDisallowedOrigin,
} from "@/lib/server/cors";
import {
  formatGeminiError,
  GEMINI_TTS_MODEL,
  MAX_TTS_CHARS,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";
import { createRateLimiter, getClientIp } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_VOICES = new Set(["Kore", "Puck", "Charon", "Fenrir", "Zephyr"]);

const ttsRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 20,
});

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

export async function POST(request: NextRequest) {
  if (!isAllowedOrigin(request)) {
    return rejectDisallowedOrigin(request);
  }
  const rate = ttsRateLimiter.check(getClientIp(request.headers));
  if (!rate.allowed) {
    return applyCorsHeaders(
      request,
      NextResponse.json(
        { error: `Rate limit reached. Please wait ${rate.retryAfterSec}s before retrying.` },
        { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
      )
    );
  }
  const startedAt = Date.now();
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.text !== "string") {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Missing text to speak." }, { status: 400 })
      );
    }
    const text = body.text.replace(/\s+/g, " ").trim();
    if (!text || text.length > MAX_TTS_CHARS) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { error: `Text must be between 1 and ${MAX_TTS_CHARS} characters.` },
          { status: 400 }
        )
      );
    }

    const rawVoice = typeof body.voice === "string" ? body.voice.trim() : "Kore";
    const voice = ALLOWED_VOICES.has(rawVoice) ? rawVoice : "Kore";
    const language =
      typeof body.language === "string" && /^[a-z]{2}-[A-Z]{2}$/.test(body.language.trim())
        ? body.language.trim()
        : "en-US";

    const interaction = await withGeminiKeyFailover(
      "interactive",
      (audioAi) =>
        audioAi.interactions.create({
          model: GEMINI_TTS_MODEL,
          input: [
            {
              type: "text",
              text,
              annotations: [
                {
                  type: "speech_metadata",
                  style: "Warm, clear cinema concierge",
                },
              ],
            },
          ],
          response_format: { type: "audio" },
          generation_config: {
            speech_config: [
              {
                language,
                voice,
              },
            ],
          },
          store: false,
        }),
      { apiVersion: "v1beta" }
    );

    const audio = interaction.output_audio;
    if (!audio?.data) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { error: "Voice synthesis returned empty audio." },
          { status: 502 }
        )
      );
    }

    // Unary gemini-3.8-flash-lite-tts returns a complete audio/wav file (24kHz mono 16-bit).
    return applyCorsHeaders(
      request,
      NextResponse.json({
        audioBase64: audio.data,
        mimeType: audio.mime_type || "audio/wav",
        latencyMs: Date.now() - startedAt,
        model: GEMINI_TTS_MODEL,
      })
    );
  } catch (err) {
    const formatted = formatGeminiError(err);
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: formatted.message }, { status: formatted.status })
    );
  }
}
