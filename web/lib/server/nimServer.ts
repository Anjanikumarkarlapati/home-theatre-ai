/**
 * NVIDIA NIM client (OpenAI-compatible `/v1/chat/completions`) — Tier 3 in the
 * share-pipeline provider chain: Gemini K1 → Gemini K2 → NIM round-robin.
 *
 * Guarantees (mirror geminiServer.ts):
 * - Keys live only in server env (`NVIDIA_NIM_API_KEY` / comma-separated `NVIDIA_NIM_API_KEYS`),
 *   sent via `Authorization: Bearer` header, never in URLs, never logged.
 * - Per-key cooldown map: a 429/5xx key is skipped for NIM_KEY_COOLDOWN_MS while the
 *   round-robin cursor advances to the next key.
 * - Guided JSON (`nvext.guided_json`) keeps strict schema adherence even on small models;
 *   falls back to a plain request + JSON parse when the endpoint rejects the extension.
 * - Total failure surfaces { ok:false, reason } — callers keep their existing safe
 *   degradation (heuristic titles + TMDB → Pending Inbox, never a wrong add).
 */

import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
  clearDistributedMemoryStore,
  distributedGetCooldown,
  distributedSetCooldown,
  getSyncMemoryCooldown,
} from "./distributedStore";
import { nextDistributedRoundRobinOffset, clearRoundRobinCursors } from "./geminiServer";

export const NIM_DEFAULT_BASE_URL = "https://integrate.api.nvidia.com/v1";
// nemotron-3.5-lightning: reasoning-capable but runs with thinking disabled (~0.9s/req live).
export const NIM_DEFAULT_TEXT_MODEL = "nvidia/nemotron-3.5-lightning-30b-a3b";
export const NIM_DEFAULT_VISION_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";

export const NIM_TIMEOUT_MS = 30_000;
export const NIM_KEY_COOLDOWN_MS = 60_000;
export const NIM_MAX_TOKENS = 700;

function isPrivateOrNonGlobalIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
  const ver = isIP(clean);
  if (ver === 4) {
    const octets = clean.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ver === 6) {
    if (clean === "::" || clean === "::1") return true;
    if (clean.startsWith("fc") || clean.startsWith("fd")) return true; // ULA
    if (clean.startsWith("fe8") || clean.startsWith("fe9") || clean.startsWith("fea") || clean.startsWith("feb")) return true; // link-local
    if (clean.startsWith("ff")) return true; // multicast
    if (clean.startsWith("::ffff:")) {
      const mapped = clean.slice(7);
      if (isIP(mapped) === 4) {
        return isPrivateOrNonGlobalIp(mapped);
      }
      const hexParts = mapped.split(":");
      if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateOrNonGlobalIp(ipv4);
      }
      return true;
    }
    return false;
  }
  return false;
}

export function getNimBaseURL(): string {
  const raw = process.env.NVIDIA_NIM_BASE_URL?.trim().replace(/\/+$/, "");
  if (!raw) return NIM_DEFAULT_BASE_URL;
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== "https:" ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return NIM_DEFAULT_BASE_URL;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      isPrivateOrNonGlobalIp(host)
    ) {
      return NIM_DEFAULT_BASE_URL;
    }
    return raw;
  } catch {
    return NIM_DEFAULT_BASE_URL;
  }
}

export function getNimTextModel(): string {
  return process.env.NVIDIA_NIM_TEXT_MODEL?.trim() || NIM_DEFAULT_TEXT_MODEL;
}

export function getNimVisionModel(): string {
  return process.env.NVIDIA_NIM_VISION_MODEL?.trim() || NIM_DEFAULT_VISION_MODEL;
}

export function hasNimKey(): boolean {
  return getNimKeyCandidates().length > 0;
}

/**
 * Ordered, deduplicated NIM key candidates. Comma-separated `NVIDIA_NIM_API_KEYS`
 * enables real round-robin; a single `NVIDIA_NIM_API_KEY` works without rotation.
 */
export function getNimKeyCandidates(): string[] {
  const multi = (process.env.NVIDIA_NIM_API_KEYS || "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
  const single =
    process.env.NVIDIA_NIM_API_KEY?.trim() ||
    process.env.NVIDIA_API_KEY?.trim() ||
    "";
  const ordered = multi.length > 0 ? [...multi, ...(single ? [single] : [])] : single ? [single] : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const key of ordered) {
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Per-key cooldown (in-memory, per instance — mirrors the existing L1 cache pattern)
// ---------------------------------------------------------------------------

function nimCooldownMs(): number {
  const raw = Number(process.env.NIM_KEY_COOLDOWN_MS);
  return Number.isFinite(raw) && raw >= 1000 ? raw : NIM_KEY_COOLDOWN_MS;
}

function hashNimKey(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

const nimKeyCooldowns = new Map<string, number>();

export function isNimKeyCooling(key: string): boolean {
  const id = hashNimKey(key);
  const until = nimKeyCooldowns.get(id);
  if (until !== undefined) {
    if (Date.now() <= until) return true;
    nimKeyCooldowns.delete(id);
  }
  return getSyncMemoryCooldown(`nim:${id}`) !== null;
}

export function markNimKeyCooling(key: string, ms: number = nimCooldownMs()): void {
  if (!key) return;
  const id = hashNimKey(key);
  const duration = Math.max(1000, ms);
  nimKeyCooldowns.set(id, Date.now() + duration);
  void distributedSetCooldown(`nim:${id}`, duration, "429");
}

export function clearNimKeyCooldowns(): void {
  nimKeyCooldowns.clear();
  nimCursor = 0;
  clearRoundRobinCursors("nim");
  clearDistributedMemoryStore();
}

export function nimKeySlotLabel(key: string): string {
  const candidates = getNimKeyCandidates();
  const idx = candidates.indexOf(key);
  return `nim#${idx >= 0 ? idx + 1 : "?"}`;
}

/** Round-robin cursor across the NIM key pool. */
let nimCursor = 0;

// ---------------------------------------------------------------------------
// Chat completion (text + vision) with round-robin key rotation
// ---------------------------------------------------------------------------

export interface NimImageData {
  data: string;
  mimeType: string;
}

export interface NimChatParams {
  system: string;
  user: string;
  /** JSON Schema for guided decoding (nvext.guided_json); optional. */
  schema?: Record<string, unknown>;
  imageData?: NimImageData | null;
  vision?: boolean;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}

export type NimChatResult =
  | { ok: true; text: string; model: string; keySlot: string }
  | { ok: false; reason: string; missingNimKey?: boolean };

export function stripJsonFences(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const inner = fenced ? fenced[1] : text;
  const start = inner.indexOf("{");
  const end = inner.lastIndexOf("}");
  if (start >= 0 && end > start) return inner.slice(start, end + 1);
  return inner.trim();
}

function buildNimContentParts(params: NimChatParams): string | Array<Record<string, unknown>> {
  if (!params.imageData) return params.user;
  return [
    { type: "text", text: params.user },
    {
      type: "image_url",
      image_url: {
        url: `data:${params.imageData.mimeType};base64,${params.imageData.data}`,
      },
    },
  ];
}

/** Nemotron-family models emit hidden reasoning unless thinking is disabled. */
function isNemotronFamily(model: string): boolean {
  return model.startsWith("nvidia/") || model.includes("nemotron");
}

/**
 * One chat completion across the NIM key pool:
 * round-robin start → skip cooling keys → guided JSON attempt → plain fallback per key.
 */
export async function nimChatCompletion(params: NimChatParams): Promise<NimChatResult> {
  const candidates = getNimKeyCandidates();
  if (candidates.length === 0) {
    return {
      ok: false,
      missingNimKey: true,
      reason: "NVIDIA_NIM_API_KEY is not configured; NIM failover unavailable.",
    };
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const base = getNimBaseURL();
  const model = params.vision ? getNimVisionModel() : getNimTextModel();
  const content = buildNimContentParts(params);
  const messages = [
    { role: "system", content: params.system },
    { role: "user", content },
  ];
  const buildBody = (guided: boolean): Record<string, unknown> => ({
    model,
    temperature: 0,
    max_tokens: params.maxTokens ?? NIM_MAX_TOKENS,
    messages,
    ...(isNemotronFamily(model) ? { chat_template_kwargs: { thinking: false } } : {}),
    ...(params.schema && guided ? { nvext: { guided_json: params.schema } } : {}),
  });

  const attemptsPerKey = params.schema ? (["guided", "plain"] as const) : (["plain"] as const);
  const startIndex = await nextDistributedRoundRobinOffset("nim", candidates.length);
  nimCursor = (startIndex + 1) % Math.max(1, candidates.length);
  let lastReason = "All NVIDIA NIM keys failed.";

  for (let i = 0; i < candidates.length; i += 1) {
    const key = candidates[(startIndex + i) % candidates.length];
    const keyHash = hashNimKey(key);
    if (isNimKeyCooling(key)) {
      lastReason = "NIM key is cooling down after a rate limit.";
      continue;
    }
    const distUntil = await distributedGetCooldown(`nim:${keyHash}`);
    if (distUntil !== null && distUntil > Date.now()) {
      nimKeyCooldowns.set(keyHash, distUntil);
      lastReason = "NIM key is cooling down after a rate limit.";
      continue;
    }
    for (const attempt of attemptsPerKey) {
      try {
        const res = await fetchFn(`${base}/chat/completions`, {
          method: "POST",
          redirect: "manual",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(buildBody(attempt === "guided")),
          signal: AbortSignal.timeout(NIM_TIMEOUT_MS),
        });

        if (res.status === 429) {
          // Rate limit is the one condition worth cooling a key for.
          const retryAfterHeader = res.headers?.get?.("retry-after");
          const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
          const coolMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(retryAfterSec * 1000, 15 * 60 * 1000)
              : nimCooldownMs();
          markNimKeyCooling(key, coolMs);
          lastReason = `NIM key rate limited (429); cooling down.`;
          break; // next key
        }
        if (res.status >= 500) {
          lastReason = `NIM request hit ${res.status}.`;
          break; // next key (transient upstream — no cooldown)
        }
        if (!res.ok) {
          if (attempt === "guided" && res.status !== 401 && res.status !== 403 && res.status !== 404) {
            continue; // guided extension rejected (400/422) -> plain retry
          }
          lastReason = `NIM request failed with ${res.status}.`;
          break; // next key
        }

        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string | null; reasoning_content?: string } }>;
        };
        const message = data.choices?.[0]?.message;
        let rawText = String(message?.content || "").trim();
        if (!rawText && message?.reasoning_content) {
          // Reasoning model exhausted its budget on thinking — the final JSON usually
          // lands at the tail of the reasoning trail.
          const fromReasoning = stripJsonFences(String(message.reasoning_content));
          if (fromReasoning.startsWith("{")) rawText = fromReasoning;
        }
        if (!rawText) {
          lastReason = "NIM returned an empty response.";
          break; // next key
        }
        const cleanedText = stripJsonFences(rawText);
        if (params.schema && Array.isArray(params.schema.required)) {
          let parsedObj: Record<string, unknown> | null = null;
          try {
            const tmp = JSON.parse(cleanedText) as unknown;
            if (tmp && typeof tmp === "object" && !Array.isArray(tmp)) {
              parsedObj = tmp as Record<string, unknown>;
            }
          } catch {
            parsedObj = null;
          }
          const missingRequired =
            !parsedObj ||
            (params.schema.required as string[]).some((reqKey) => !(reqKey in parsedObj!));
          if (missingRequired) {
            lastReason = "NIM response failed schema validation.";
            break;
          }
        }
        return {
          ok: true,
          text: cleanedText,
          model,
          keySlot: nimKeySlotLabel(key),
        };
      } catch (err) {
        // Client-side timeout/abort/network error: NOT a rate limit — do not cool the key.
        lastReason = `NIM request error: ${err instanceof Error ? err.message.slice(0, 100) : "failed"}.`;
        break; // next key (same key likely still healthy)
      }
    }
  }
  return { ok: false, reason: lastReason };
}
