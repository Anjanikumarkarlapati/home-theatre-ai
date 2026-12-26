import { createHash } from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import {
  clearDistributedMemoryStore,
  distributedGetCooldown,
  distributedIncrementWindow,
  distributedSetCooldown,
  getSyncMemoryCooldown,
} from "./distributedStore";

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

/** Returns a non-reversible 16-hex SHA-256 fingerprint for safe cooldown/log keying. */
export function fingerprintApiKey(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

/**
 * Returns full ordered, deduplicated key candidates for a task role:
 * - interactive (voice/NLU/NLG/TTS/STT): [K1, K2, legacy]
 * - ranking (Decisions, share extract/alias/vision): [K2, K1, legacy]
 */
export function resolveRoleKeyList(role: GeminiTaskRole): string[] {
  const k1 = process.env.GEMINI_API_KEY_1?.trim() || "";
  const k2 = process.env.GEMINI_API_KEY_2?.trim() || "";
  const multi = (process.env.GEMINI_API_KEYS || "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  const legacy = process.env.GEMINI_API_KEY?.trim() || "";

  const ordered =
    role === "interactive"
      ? [k1, k2, ...multi, legacy]
      : [k2, k1, ...multi, legacy];
  const unique: string[] = [];
  for (const key of ordered) {
    if (key && !unique.includes(key)) {
      unique.push(key);
    }
  }
  return unique;
}

const localRrCursors = new Map<string, number>();

export function clearRoundRobinCursors(poolKey?: string): void {
  if (poolKey) {
    localRrCursors.delete(poolKey);
  } else {
    localRrCursors.clear();
  }
}

export async function nextDistributedRoundRobinOffset(
  poolKey: string,
  poolSize: number
): Promise<number> {
  if (poolSize <= 1) return 0;
  try {
    const res = await distributedIncrementWindow(`rr:${poolKey}`, 86_400_000);
    if (res.tier !== "memory") {
      return (res.count - 1) % poolSize;
    }
  } catch {
    // Fall back to deterministic process-local counter
  }
  const current = localRrCursors.get(poolKey) ?? 0;
  localRrCursors.set(poolKey, (current + 1) % poolSize);
  return current % poolSize;
}

/**
 * Returns ordered, deduplicated [primary, secondary] key candidates for a task role.
 * Never logs or exposes key values in errors.
 */
function resolveRoleKeyCandidates(role: GeminiTaskRole): {
  primaryKey: string;
  secondaryKey: string | null;
} {
  const unique = resolveRoleKeyList(role);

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
      timeout: 15_000,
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

// ---------------------------------------------------------------------------
// Per-key 429 circuit breaker (kills the ~67s daily-limit retry bleed)
// ---------------------------------------------------------------------------

const GEMINI_KEY_COOLDOWN_MS_DEFAULT = 30 * 60 * 1000;
const geminiKeyCooldowns = new Map<string, number>();

function geminiCooldownMs(): number {
  const raw = Number(process.env.GEMINI_KEY_COOLDOWN_MS);
  return Number.isFinite(raw) && raw >= 1000 ? raw : GEMINI_KEY_COOLDOWN_MS_DEFAULT;
}

function parseRetryAfterMs(err: unknown): number | null {
  if (typeof err !== "object" || err === null) return null;
  const rec = err as { headers?: { get?: (k: string) => string | null } };
  const raw = rec.headers?.get?.("retry-after");
  if (!raw) return null;
  const sec = Number(raw);
  if (Number.isFinite(sec) && sec > 0) return Math.min(sec * 1000, 30 * 60 * 1000);
  return null;
}

/** 429-style errors (daily limit / resource exhausted) — cooldown-eligible. 503 is transient and is not. */
function isGeminiRateLimitError(err: unknown): boolean {
  if (typeof err === "object" && err !== null) {
    const rec = err as { status?: unknown; statusCode?: unknown };
    const status =
      typeof rec.status === "number"
        ? rec.status
        : typeof rec.statusCode === "number"
          ? rec.statusCode
          : 0;
    if (status === 429) return true;
  }
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  return (
    msg.includes("resource_exhausted") ||
    (msg.includes("rate limit") && !msg.includes("503")) ||
    msg.includes("free tier")
  );
}

function keyForRoleSlot(role: GeminiTaskRole, slot: GeminiKeySlot): string {
  const keys = resolveRoleKeyList(role);
  const idx = slot === "primary" ? 0 : 1;
  return keys[idx] || "";
}

export function isGeminiKeyCooling(role: GeminiTaskRole, slot: GeminiKeySlot): boolean {
  const rawKey = keyForRoleSlot(role, slot);
  const id = rawKey ? fingerprintApiKey(rawKey) : `${role}:${slot}`;
  const localUntil = geminiKeyCooldowns.get(id);
  if (localUntil !== undefined) {
    if (Date.now() <= localUntil) return true;
    geminiKeyCooldowns.delete(id);
  }
  return getSyncMemoryCooldown(`gem:${id}`) !== null;
}

export function markGeminiKeyCooling(
  role: GeminiTaskRole,
  slot: GeminiKeySlot,
  ms: number = geminiCooldownMs()
): void {
  const rawKey = keyForRoleSlot(role, slot);
  const id = rawKey ? fingerprintApiKey(rawKey) : `${role}:${slot}`;
  const duration = Math.max(1000, ms);
  geminiKeyCooldowns.set(id, Date.now() + duration);
  void distributedSetCooldown(`gem:${id}`, duration, "429");
}

export function clearGeminiKeyCooldowns(): void {
  geminiKeyCooldowns.clear();
  clearRoundRobinCursors();
  clearDistributedMemoryStore();
}

/**
 * Executes a Gemini API call iterating ALL deduplicated keys in role priority order:
 * - interactive: [K1, K2, legacy]
 * - ranking:     [K2, K1, legacy]
 * Cooldowns are keyed by SHA-256 key fingerprint (shared across roles + distributed store).
 * Never logs key values.
 */
export async function withGeminiKeyFailover<T>(
  role: GeminiTaskRole,
  fn: (ai: GoogleGenAI, slot: GeminiKeySlot) => Promise<T>,
  options?: { apiVersion?: GeminiApiVersion }
): Promise<T> {
  const keyList = resolveRoleKeyList(role);
  if (keyList.length === 0) {
    const err = new Error("GEMINI_API_KEY is not configured on the server.");
    (err as Error & { status?: number }).status = 503;
    throw err;
  }

  let lastErr: unknown = null;
  const startOffset = await nextDistributedRoundRobinOffset(`gemini:${role}`, keyList.length);

  for (let i = 0; i < keyList.length; i += 1) {
    const idx = (startOffset + i) % keyList.length;
    const key = keyList[idx];
    const keyHash = fingerprintApiKey(key);
    const localUntil = geminiKeyCooldowns.get(keyHash);
    if (localUntil !== undefined && Date.now() <= localUntil) {
      continue;
    }
    const distUntil = await distributedGetCooldown(`gem:${keyHash}`);
    if (distUntil !== null && distUntil > Date.now()) {
      geminiKeyCooldowns.set(keyHash, distUntil);
      continue;
    }

    const slot: GeminiKeySlot = idx === 0 ? "primary" : "secondary";
    const cacheSlot = `${role}:h_${keyHash}:${options?.apiVersion ?? "default"}`;
    const client = getOrCreateClient(cacheSlot, key, options?.apiVersion);
    try {
      return await fn(client, slot);
    } catch (err) {
      lastErr = err;
      if (isGeminiRateLimitError(err)) {
        const retryAfter = parseRetryAfterMs(err);
        const duration = retryAfter ?? geminiCooldownMs();
        geminiKeyCooldowns.set(keyHash, Date.now() + duration);
        void distributedSetCooldown(`gem:${keyHash}`, duration, "429");
      }
      if (!isRetryableGeminiFailoverError(err)) {
        throw err; // non-retryable (e.g. 400): do not burn other keys
      }
    }
  }

  if (lastErr) {
    throw lastErr;
  }
  const exhausted = new Error(
    "All Gemini API keys for this task role are rate limited or cooling down."
  );
  (exhausted as Error & { status?: number }).status = 429;
  throw exhausted;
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
    typeof err === "object" && err !== null
      ? Number((err as { status?: unknown; statusCode?: unknown; code?: unknown }).status ??
          (err as { statusCode?: unknown }).statusCode ??
          (err as { code?: unknown }).code ??
          0)
      : 0;
  const rawMsg = err instanceof Error ? err.message : String(err ?? "Unknown error");
  const lower = rawMsg.toLowerCase();

  if (lower.includes("gemini_api_key is not configured")) {
    return {
      status: 503,
      message: "Gemini API key is not configured on the server. Add GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  if (statusFromErr === 503 || lower.includes("service unavailable") || lower.includes("overloaded")) {
    return {
      status: 503,
      message: "The AI service is temporarily unavailable. Please try again shortly.",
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
