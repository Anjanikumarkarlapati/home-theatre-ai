import { NextRequest, NextResponse } from "next/server";
import {
  applyCorsHeaders,
  handleCorsPreflight,
} from "@/lib/server/cors";
import { parseJsonBytes, withLlmAuthAndLimits } from "@/lib/server/llmRouteGuard";
import {
  formatGeminiError,
  GEMINI_TRANSCRIBE_FALLBACK_MODEL,
  GEMINI_TRANSCRIBE_MODEL,
  MAX_AUDIO_BYTES,
  normalizeAudioMime,
  withGeminiKeyFailover,
} from "@/lib/server/geminiServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

const LANG_HINT_MAP: Record<string, string> = {
  auto: "auto-detect between English, Telugu, and Hindi",
  "en-in": "Indian English (with Indian cinema names)",
  "te-in": "Telugu and English (Tenglish) movie names",
  "hi-in": "Hindi and English (Hinglish) movie names",
};

function cleanTranscript(raw: string): string {
  return raw
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

export function OPTIONS(request: NextRequest) {
  return handleCorsPreflight(request);
}

export async function POST(request: NextRequest) {
  const guard = await withLlmAuthAndLimits(request, {
    routeKey: "nlp_transcribe",
    maxBodyBytes: Math.ceil(MAX_AUDIO_BYTES * 1.45),
    rpmLimit: 15,
  });
  if (!guard.ok) return guard.response;
  const rlOpts = { rateLimit: guard.rateLimit };
  const startedAt = Date.now();
  try {
    const contentType = request.headers.get("content-type") || "";
    let base64Audio = "";
    let normalizedMime: string | null = null;
    let languageHint = "auto";

    if (contentType.includes("multipart/form-data")) {
      const formData = await new Response(guard.rawBytes, {
        headers: { "content-type": contentType },
      }).formData();
      const file = formData.get("audio");
      const hintRaw = formData.get("languageHint");
      if (typeof hintRaw === "string" && hintRaw.trim()) {
        languageHint = hintRaw.trim().toLowerCase();
      }
      if (!(file instanceof File)) {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Missing audio file." }, { status: 400 }),
          rlOpts
        );
      }
      if (file.size <= 0 || file.size > MAX_AUDIO_BYTES) {
        return applyCorsHeaders(
          request,
          NextResponse.json(
            { error: "Audio clip must be between 1 byte and 5 MB." },
            { status: 413 }
          ),
          rlOpts
        );
      }
      normalizedMime = normalizeAudioMime(file.type || "audio/webm");
      if (!normalizedMime) {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Unsupported audio format." }, { status: 415 }),
          rlOpts
        );
      }
      const bytes = Buffer.from(await file.arrayBuffer());
      base64Audio = bytes.toString("base64");
    } else {
      const body = parseJsonBytes(guard.rawBytes);
      if (!body || typeof body.audioBase64 !== "string" || !body.audioBase64.trim()) {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Missing audioBase64 payload." }, { status: 400 }),
          rlOpts
        );
      }
      const cleanB64 = body.audioBase64.replace(/^data:[^;]+;base64,/, "").trim();
      const approxBytes = Math.floor((cleanB64.length * 3) / 4);
      if (approxBytes <= 0 || approxBytes > MAX_AUDIO_BYTES) {
        return applyCorsHeaders(
          request,
          NextResponse.json(
            { error: "Audio clip exceeds the 5 MB limit." },
            { status: 413 }
          ),
          rlOpts
        );
      }
      normalizedMime = normalizeAudioMime(
        typeof body.mimeType === "string" ? body.mimeType : "audio/webm"
      );
      if (!normalizedMime) {
        return applyCorsHeaders(
          request,
          NextResponse.json({ error: "Unsupported audio format." }, { status: 415 }),
          rlOpts
        );
      }
      if (typeof body.languageHint === "string" && body.languageHint.trim()) {
        languageHint = body.languageHint.trim().toLowerCase();
      }
      base64Audio = cleanB64;
    }

    const hintInstruction = LANG_HINT_MAP[languageHint] || LANG_HINT_MAP.auto;
    const promptText =
      `Transcribe this short voice movie search query cleanly (${hintInstruction}). ` +
      "Accurately spell Indian and international movie titles, actors, directors, and Indian OTT platforms " +
      "(Netflix, Prime Video, JioHotstar, Aha, SonyLIV, ZEE5, Sun NXT, Apple TV+). " +
      "Return ONLY the spoken search text in Latin/English script when transliterated movie names are spoken, with no labels or commentary.";

    let transcript = "";
    let usedModel = GEMINI_TRANSCRIBE_MODEL;
    let primaryErr: unknown = null;

    try {
      const interaction = await withGeminiKeyFailover(
        "interactive",
        (audioAi) =>
          audioAi.interactions.create({
            model: GEMINI_TRANSCRIBE_MODEL,
            input: [
              {
                type: "audio",
                data: base64Audio,
                mime_type: normalizedMime,
              },
              {
                type: "text",
                text: promptText,
              },
            ],
            store: false,
          }),
        { apiVersion: "v1beta" }
      );
      transcript = cleanTranscript(interaction.output_text ?? "");
    } catch (err) {
      primaryErr = err;
      const msg = err instanceof Error ? err.message.toLowerCase() : "";
      if (msg.includes("gemini_api_key is not configured")) {
        throw err;
      }
    }

    if (!transcript) {
      const mimeTypeForFallback = normalizedMime;
      try {
        const fallbackRes = await withGeminiKeyFailover("interactive", (ai) =>
          ai.models.generateContent({
            model: GEMINI_TRANSCRIBE_FALLBACK_MODEL,
            contents: [
              {
                inlineData: {
                  mimeType: mimeTypeForFallback,
                  data: base64Audio,
                },
              },
              {
                text: promptText,
              },
            ],
          })
        );
        transcript = cleanTranscript(fallbackRes.text ?? "");
        usedModel = GEMINI_TRANSCRIBE_FALLBACK_MODEL;
      } catch (fallbackErr) {
        throw primaryErr ?? fallbackErr;
      }
    }

    const dur = Math.max(0.1, Date.now() - startedAt);
    return applyCorsHeaders(
      request,
      NextResponse.json(
        {
          transcript,
          latencyMs: Date.now() - startedAt,
          model: usedModel,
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
