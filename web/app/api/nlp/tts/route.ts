import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
} from "@/lib/server/cors";
import { parseJsonBytes, withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import {
  formatGeminiError,
  GEMINI_TTS_MODEL,
  MAX_TTS_CHARS,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const ALLOWED_VOICES = new Set(["Kore", "Puck", "Charon", "Fenrir", "Zephyr"]);

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

export async function POST(request: NextRequest) {
  const guard = await withLlmAuthAndLimits(request, {
    routeKey: "nlp_tts",
    maxBodyBytes: 16 * 1024,
    rpmLimit: 20,
  });
  if (!guard.ok) return guard.response;
  const rlOpts = { rateLimit: guard.rateLimit };
  const startedAt = Date.now();
  try {
    const body = parseJsonBytes(guard.rawBytes);
    if (!body || typeof body.text !== "string") {
      return applyCorsHeaders(
        request,
        NextResponse.json({ error: "Missing text to speak." }, { status: 400 }),
        rlOpts
      );
    }
    const text = body.text.replace(/\s+/g, " ").trim();
    if (!text || text.length > MAX_TTS_CHARS) {
      return applyCorsHeaders(
        request,
        NextResponse.json(
          { error: `Text must be between 1 and ${MAX_TTS_CHARS} characters.` },
          { status: 400 }
        ),
        rlOpts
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
        ),
        rlOpts
      );
    }

    // Unary gemini-3.8-flash-lite-tts returns a complete audio/wav file (24kHz mono 16-bit).
    const dur = Math.max(0.1, Date.now() - startedAt);
    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          audioBase64: audio.data,
          mimeType: audio.mime_type || "audio/wav",
          latencyMs: Date.now() - startedAt,
          model: GEMINI_TTS_MODEL,
        },
        { headers: { "X-CineQ-LLM-Tier": "gemini", "Server-Timing": `total;dur=${dur}` } }
      ),
      rlOpts
    );
  } catch (err) {
    const formatted = formatGeminiError(err);
    return applyCorsHeaders(
      request,
      NextResponse.json({ error: formatted.message }, { status: formatted.status }),
      rlOpts
    );
  }
}
