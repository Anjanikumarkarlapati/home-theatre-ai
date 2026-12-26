/**
 * Provider-tier failover for share-pipeline LLM calls:
 * Gemini (ranking K2 -> K1 -> legacy) -> NVIDIA NIM (round-robin) -> { ok:false }.
 *
 * Only falls back to NIM on retryable failures (429, 5xx, timeout/network, missing key) —
 * never on client/schema 400/401/403 errors.
 */

import { hasNimKey } from "./nimServer";

export type ShareLlmProvider = "gemini" | "nim";

export type ProviderFailoverOutcome<T> =
  | { ok: true; result: T; provider: ShareLlmProvider }
  | { ok: false; error: unknown };

export function isRetryableProviderFailoverError(err: unknown): boolean {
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
    if (status === 400 || status === 401 || status === 403 || status === 422) {
      return false;
    }
    if (status === 429 || status >= 500) {
      return true;
    }
  }
  const msg = (err instanceof Error ? err.message : String(err ?? "")).toLowerCase();
  if (
    msg.includes("invalid_argument") ||
    msg.includes("bad request") ||
    msg.includes("permission_denied") ||
    msg.includes("api_key_invalid")
  ) {
    return false;
  }
  return true;
}

export async function runWithProviderFailover<T>(
  gemini: () => Promise<T>,
  nim: (() => Promise<T>) | null
): Promise<ProviderFailoverOutcome<T>> {
  try {
    return { ok: true, result: await gemini(), provider: "gemini" };
  } catch (geminiError) {
    if (!nim || !hasNimKey() || !isRetryableProviderFailoverError(geminiError)) {
      return { ok: false, error: geminiError };
    }
    try {
      return { ok: true, result: await nim(), provider: "nim" };
    } catch {
      return { ok: false, error: geminiError };
    }
  }
}

export function describeFailoverError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 140) : String(error ?? "").slice(0, 140);
}
