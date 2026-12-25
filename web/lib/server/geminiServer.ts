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
export const GEMINI_TRANSCRIBE_FALLBACK_MODEL = "gemini-3.8-flash";
export const GEMINI_TTS_MODEL = "gemini-3.8-flash-lite-tts";
export const GEMINI_DECISION_MODEL = "gemini-decision-2";

export type GeminiTaskRole = "interactive" | "ranking";
export type GeminiApiVersion = "v1" | "v1beta";
export type GeminiKeySlot = "primary" | "secondary";

interface CachedClientEntry {
  key: string;
  client: GoogleGenAI;
}

const slotClientCache = new Map<string, CachedClientEntry>();

/**
 * Checks whether any Gemini API key env var is configured (never returns key values).
 */
export function hasAnyGeminiKey(): boolean {
  return Boolean(
    process.env.GEMINI_API_KEY_1?.trim() ||
      process.env.GEMINI_API_KEY_2?.trim() ||
      process.env.GEMINI_API_KEY?.trim()
  );
}

/**
 * Returns ordered, deduplicated [primary, secondary] key candidates for a task role.
 * Never logs or exposes key values in errors.
 */
function resolveRoleKeyCandidates(role: GeminiTaskRole): {
  primaryKey: string;
  secondaryKey: string | null;
} {
  const k1 = process.env.GEMINI_API_KEY_1?.trim() || "";
  const k2 = process.env.GEMINI_API_KEY_2?.trim() || "";
  const legacy = process.env.GEMINI_API_KEY?.trim() || "";

  const ordered =
    role === "interactive" ? [k1, legacy, k2] : [k2, legacy, k1];
  const unique: string[] = [];
  for (const key of ordered) {
    if (key && !unique.includes(key)) {
      unique.push(key);
    }
  }

  if (unique.length === 0) {
    const err = new Error("GEMINI_API_KEY is not configured on the server.");
    (err as Error & { status?: number }).status = 503;
    throw err;
  }

  return {
    primaryKey: unique[0],
    secondaryKey: unique.length > 1 ? unique[1] : null,
  };
}

/**
 * Task-divided Gemini key resolution with automatic fallback:
 * - Primary Search/NLU/NLG & Voice (transcribe/TTS): GEMINI_API_KEY_1 -> GEMINI_API_KEY -> GEMINI_API_KEY_2
 * - Primary Decisions API & Vision reranking:        GEMINI_API_KEY_2 -> GEMINI_API_KEY -> GEMINI_API_KEY_1
 */
export function resolveTaskGeminiKeys(): {
  interactiveKey: string;
  rankingKey: string;
} {
  const { primaryKey: interactiveKey } = resolveRoleKeyCandidates("interactive");
  const { primaryKey: rankingKey } = resolveRoleKeyCandidates("ranking");
  return { interactiveKey, rankingKey };
}

function getOrCreateClient(
  cacheSlot: string,
  apiKey: string,
  apiVersion?: GeminiApiVersion
): GoogleGenAI {
  const cached = slotClientCache.get(cacheSlot);
  if (cached && cached.key === apiKey) {
    return cached.client;
  }
  const client = new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
  slotClientCache.set(cacheSlot, { key: apiKey, client });
  return client;
}

/**
 * Builds (or returns cached) a GoogleGenAI client bound to a specific role, key slot, and apiVersion.
 * Returns null if slot === "secondary" and no distinct secondary key is configured.
 */
export function createGeminiClientForSlot(
  slot: GeminiKeySlot,
  role: GeminiTaskRole,
  apiVersion?: GeminiApiVersion
): GoogleGenAI | null {
  const { primaryKey, secondaryKey } = resolveRoleKeyCandidates(role);
  const key = slot === "primary" ? primaryKey : secondaryKey;
  if (!key) return null;
  const cacheSlot = `${role}:${slot}:${apiVersion ?? "default"}`;
  return getOrCreateClient(cacheSlot, key, apiVersion);
}

/**
 * Detects transient HTTP 429 (rate limit / quota) or 503 (service unavailable) errors
 * eligible for one-shot failover to the secondary Gemini API key.
 */
export function isRetryableGeminiFailoverError(err: unknown): boolean {
  if (typeof err === "object" && err !== null) {
    const rec = err as { status?: unknown; statusCode?: unknown; code?: unknown };
    const status =
      typeof rec.status === "number"
        ? rec.status
        : typeof rec.statusCode === "number"
          ? rec.statusCode
          : typeof rec.code === "number"
            ? rec.code
            : 0;
    if (status === 429 || status === 503) return true;
  }
  const rawMsg = err instanceof Error ? err.message : String(err ?? "");
  const lower = rawMsg.toLowerCase();
  if (lower.includes("gemini_api_key is not configured")) return false;
  return (
    lower.includes("resource_exhausted") ||
    lower.includes("rate limit") ||
    lower.includes("quota") ||
    lower.includes("service unavailable") ||
    lower.includes("overloaded") ||
    /\b(429|503)\b/.test(lower)
  );
}

/**
 * Executes a Gemini API call on the role's primary key and automatically retries once
 * on the distinct secondary key if the primary throws HTTP 429 or 503.
 * Never logs key values.
 */
export async function withGeminiKeyFailover<T>(
  role: GeminiTaskRole,
  fn: (ai: GoogleGenAI, slot: GeminiKeySlot) => Promise<T>,
  options?: { apiVersion?: GeminiApiVersion }
): Promise<T> {
  const primaryClient = createGeminiClientForSlot("primary", role, options?.apiVersion);
  if (!primaryClient) {
    const err = new Error("GEMINI_API_KEY is not configured on the server.");
    (err as Error & { status?: number }).status = 503;
    throw err;
  }

  try {
    return await fn(primaryClient, "primary");
  } catch (err) {
    if (!isRetryableGeminiFailoverError(err)) {
      throw err;
    }
    const secondaryClient = createGeminiClientForSlot("secondary", role, options?.apiVersion);
    if (!secondaryClient) {
      throw err;
    }
    return await fn(secondaryClient, "secondary");
  }
}

export function getGeminiClients(): {
  ai: GoogleGenAI;
  audioAi: GoogleGenAI;
  decisionsAi: GoogleGenAI;
} {
  const ai = createGeminiClientForSlot("primary", "interactive");
  // Audio transcription (gemini-3.5-transcribe) and TTS (gemini-3.8-flash-lite-tts)
  // require apiVersion: "v1beta" because @google/genai >= 3.0 defaults to v1.
  const audioAi = createGeminiClientForSlot("primary", "interactive", "v1beta");
  // Gemini Decisions API (gemini-decision-2) uses dedicated rankingKey (GEMINI_API_KEY_2)
  // on apiVersion: "v1beta" to isolate ranking/vision quota from interactive voice/search.
  const decisionsAi = createGeminiClientForSlot("primary", "ranking", "v1beta");

  if (!ai || !audioAi || !decisionsAi) {
    const err = new Error("GEMINI_API_KEY is not configured on the server.");
    (err as Error & { status?: number }).status = 503;
    throw err;
  }

  return { ai, audioAi, decisionsAi };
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
