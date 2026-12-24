import { NextRequest, NextResponse } from "next/server";
import {
  formatGeminiError,
  GEMINI_TRANSCRIBE_MODEL,
  getGeminiClients,
  MAX_AUDIO_BYTES,
  normalizeAudioMime,
} from "@/lib/server/geminiServer";
import { createRateLimiter, getClientIp } from "@/lib/server/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const transcribeRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 15,
});

const LANG_HINT_MAP: Record<string, string> = {
  auto: "auto-detect between English, Telugu, and Hindi",
  "en-in": "Indian English (with Indian cinema names)",
  "te-in": "Telugu and English (Tenglish) movie names",
  "hi-in": "Hindi and English (Hinglish) movie names",
};

export async function POST(request: NextRequest) {
  const rate = transcribeRateLimiter.check(getClientIp(request.headers));
  if (!rate.allowed) {
    return NextResponse.json(
      { error: `Rate limit reached. Please wait ${rate.retryAfterSec}s before transcribing again.` },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } }
    );
  }
  const startedAt = Date.now();
  try {
    const contentType = request.headers.get("content-type") || "";
    let base64Audio = "";
    let normalizedMime: string | null = null;
    let languageHint = "auto";

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const file = formData.get("audio");
      const hintRaw = formData.get("languageHint");
      if (typeof hintRaw === "string" && hintRaw.trim()) {
        languageHint = hintRaw.trim().toLowerCase();
      }
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "Missing audio file." }, { status: 400 });
      }
      if (file.size <= 0 || file.size > MAX_AUDIO_BYTES) {
        return NextResponse.json(
          { error: "Audio clip must be between 1 byte and 5 MB." },
          { status: 413 }
        );
      }
      normalizedMime = normalizeAudioMime(file.type || "audio/webm");
      if (!normalizedMime) {
        return NextResponse.json({ error: "Unsupported audio format." }, { status: 415 });
      }
      const bytes = Buffer.from(await file.arrayBuffer());
      base64Audio = bytes.toString("base64");
    } else {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body.audioBase64 !== "string" || !body.audioBase64.trim()) {
        return NextResponse.json({ error: "Missing audioBase64 payload." }, { status: 400 });
      }
      const cleanB64 = body.audioBase64.replace(/^data:[^;]+;base64,/, "").trim();
      const approxBytes = Math.floor((cleanB64.length * 3) / 4);
      if (approxBytes <= 0 || approxBytes > MAX_AUDIO_BYTES) {
        return NextResponse.json(
          { error: "Audio clip exceeds the 5 MB limit." },
          { status: 413 }
        );
      }
      normalizedMime = normalizeAudioMime(
        typeof body.mimeType === "string" ? body.mimeType : "audio/webm"
      );
      if (!normalizedMime) {
        return NextResponse.json({ error: "Unsupported audio format." }, { status: 415 });
      }
      if (typeof body.languageHint === "string" && body.languageHint.trim()) {
        languageHint = body.languageHint.trim().toLowerCase();
      }
      base64Audio = cleanB64;
    }

    const hintInstruction = LANG_HINT_MAP[languageHint] || LANG_HINT_MAP.auto;
    const { audioAi } = getGeminiClients();

    const interaction = await audioAi.interactions.create({
      model: GEMINI_TRANSCRIBE_MODEL,
      input: [
        {
          type: "audio",
          data: base64Audio,
          mime_type: normalizedMime,
        },
        {
          type: "text",
          text:
            `Transcribe this short voice movie search query cleanly (${hintInstruction}). ` +
            "Accurately spell Indian and international movie titles, actors, directors, and Indian OTT platforms " +
            "(Netflix, Prime Video, JioHotstar, Aha, SonyLIV, ZEE5, Sun NXT, Apple TV+). " +
            "Return ONLY the spoken search text in Latin/English script when transliterated movie names are spoken, with no labels or commentary.",
        },
      ],
      store: false,
    });

    const transcript = (interaction.output_text ?? "")
      .replace(/^["'`]+|["'`]+$/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);

    return NextResponse.json({
      transcript,
      latencyMs: Date.now() - startedAt,
      model: GEMINI_TRANSCRIBE_MODEL,
    });
  } catch (err) {
    const formatted = formatGeminiError(err);
    return NextResponse.json({ error: formatted.message }, { status: formatted.status });
  }
}
