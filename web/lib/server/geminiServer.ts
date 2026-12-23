import { GoogleGenAI } from "@google/genai";

export const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // 5 MB (~15s Opus/WebM or WAV clip)
export const MAX_QUERY_CHARS = 400;
export const MAX_TTS_CHARS = 600;

export const ALLOWED_AUDIO_MIMES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/ogg",
  "audio/wav",
  "audio/x-wav",
  "audio/mpeg",
  "audio/mp3",
  "audio/aac",
  "audio/flac",
  "audio/m4a",
]);

export const GEMINI_TEXT_MODEL = "gemini-helium";
export const GEMINI_TRANSCRIBE_MODEL = "gemini-3.5-transcribe";
export const GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
export const GEMINI_DECISION_MODEL = "gemini-decision-2";

let cachedAi: GoogleGenAI | null = null;
let cachedAudioAi: GoogleGenAI | null = null;
let cachedDecisionsAi: GoogleGenAI | null = null;
let cachedKey: string | undefined;

export function getGeminiClients(): {
  ai: GoogleGenAI;
  audioAi: GoogleGenAI;
  decisionsAi: GoogleGenAI;
} {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error("GEMINI_API_KEY is not configured on the server.");
    (err as Error & { status?: number }).status = 503;
    throw err;
  }

  if (!cachedAi || !cachedAudioAi || !cachedDecisionsAi || cachedKey !== apiKey) {
    cachedKey = apiKey;
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    // Audio transcription (gemini-3.5-transcribe) and TTS (gemini-3.8-flash-lite-tts)
    // require apiVersion: "v1beta" because @google/genai >= 3.0 defaults to v1.
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
    // Gemini Decisions API (gemini-decision-2) requires apiVersion: "v1beta".
    cachedDecisionsAi = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }

  return { ai: cachedAi, audioAi: cachedAudioAi, decisionsAi: cachedDecisionsAi };
}

export function normalizeAudioMime(rawMime: string): string | null {
  const base = rawMime.split(";")[0]?.trim().toLowerCase() || "";
  if (!ALLOWED_AUDIO_MIMES.has(base)) return null;
  if (base === "audio/x-wav") return "audio/wav";
  if (base === "audio/m4a") return "audio/mp4";
  if (base === "audio/mp3") return "audio/mpeg";
  return base;
}

export function formatGeminiError(err: unknown): { status: number; message: string } {
  const statusFromErr =
    typeof err === "object" && err !== null && "status" in err && typeof (err as { status?: unknown }).status === "number"
      ? (err as { status: number }).status
      : 0;
  const rawMsg = err instanceof Error ? err.message : String(err ?? "Unknown error");
  const lower = rawMsg.toLowerCase();

  if (statusFromErr === 503 || lower.includes("gemini_api_key is not configured")) {
    return {
      status: 503,
      message: "Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  if (statusFromErr === 401 || statusFromErr === 403 || lower.includes("api_key_invalid") || lower.includes("permission_denied")) {
    return {
      status: 403,
      message: "Gemini API key was rejected. Please verify your API key in Settings > Secrets.",
    };
  }
  if (statusFromErr === 429 || lower.includes("resource_exhausted") || lower.includes("quota")) {
    return {
      status: 429,
      message: "Gemini API rate limit reached. Please wait a moment and try again.",
    };
  }
  if (statusFromErr === 400 || lower.includes("invalid_argument")) {
    return {
      status: 400,
      message: "Could not process the request input. Please try again.",
    };
  }
  return {
    status: 502,
    message: "The AI service could not complete this request right now. Please try again.",
  };
}
