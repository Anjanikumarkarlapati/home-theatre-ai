import { NextRequest, NextResponse } from "next/server";
import {
  formatGeminiError,
  GEMINI_TTS_MODEL,
  getGeminiClients,
  MAX_TTS_CHARS,
} from "@/lib/server/geminiServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_VOICES = new Set(["Kore", "Puck", "Charon", "Fenrir", "Zephyr"]);

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body.text !== "string") {
      return NextResponse.json({ error: "Missing text to speak." }, { status: 400 });
    }
    const text = body.text.replace(/\s+/g, " ").trim();
    if (!text || text.length > MAX_TTS_CHARS) {
      return NextResponse.json(
        { error: `Text must be between 1 and ${MAX_TTS_CHARS} characters.` },
        { status: 400 }
      );
    }

    const rawVoice = typeof body.voice === "string" ? body.voice.trim() : "Kore";
    const voice = ALLOWED_VOICES.has(rawVoice) ? rawVoice : "Kore";
    const language =
      typeof body.language === "string" && /^[a-z]{2}-[A-Z]{2}$/.test(body.language.trim())
        ? body.language.trim()
        : "en-US";

    const { audioAi } = getGeminiClients();
    const interaction = await audioAi.interactions.create({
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
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      return NextResponse.json(
        { error: "Voice synthesis returned empty audio." },
        { status: 502 }
      );
    }

    // Unary gemini-3.8-flash-lite-tts returns a complete audio/wav file (24kHz mono 16-bit).
    return NextResponse.json({
      audioBase64: audio.data,
      mimeType: audio.mime_type || "audio/wav",
      latencyMs: Date.now() - startedAt,
      model: GEMINI_TTS_MODEL,
    });
  } catch (err) {
    const formatted = formatGeminiError(err);
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}
