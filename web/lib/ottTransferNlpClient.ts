import { getWebApiUrl, isCrossOriginWebApi } from "./apiClient";
import {
  buildPlainGuideNlg,
  MAX_NLU_NOTE_CHARS,
  parseNaturalOttNotesLocal,
  type ParsedOttNoteEntry,
  type PlainGuideNlgResponse,
  type SmartMergeStats,
  type TransferGuideTopic,
  type TransferNlgSummary,
} from "./ottTransferEngine";

/**
 * Parses natural-language OTT watch notes using hybrid NLU:
 * - Attempts server-side Gemini NLU (`/api/ott/transfer-nlp/`) with a snappy timeout.
 * - Falls back seamlessly to instant local deterministic NLU when offline or on static builds.
 */
export async function parseOttNotesWithHybridNlu(
  rawText: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<{
  entries: ParsedOttNoteEntry[];
  source: "gemini" | "nim" | "local";
}> {
  const trimmed = (rawText || "").slice(0, MAX_NLU_NOTE_CHARS).trim();
  const localEntries = parseNaturalOttNotesLocal(trimmed);
  if (!trimmed) {
    return { entries: [], source: "local" };
  }

  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 6500;
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onOuterAbort, { once: true });

  try {
    const res = await fetch(getWebApiUrl("/api/ott/transfer-nlp/"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "include" : "same-origin",
      signal: controller.signal,
      body: JSON.stringify({ mode: "nlu_notes", text: trimmed }),
    });
    if (!res.ok) {
      return { entries: localEntries, source: "local" };
    }
    const data = (await res.json().catch(() => null)) as {
      entries?: ParsedOttNoteEntry[];
      tier?: string;
    } | null;
    if (data && Array.isArray(data.entries) && data.entries.length > 0) {
      const source = data.tier === "nim" ? "nim" : "gemini";
      return { entries: data.entries, source };
    }
    return { entries: localEntries, source: "local" };
  } catch {
    return { entries: localEntries, source: "local" };
  } finally {
    globalThis.clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * Optionally refines a grounded local NLG transfer recap via server-side Gemini NLG.
 * Returns null if offline/static/unavailable so the caller keeps the instant local NLG recap.
 */
export async function fetchTransferNlgRecap(
  kind: "import" | "export",
  stats: Partial<SmartMergeStats> & { method?: string; detailMetric?: string },
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<TransferNlgSummary | null> {
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 5000;
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onOuterAbort, { once: true });

  try {
    const res = await fetch(getWebApiUrl("/api/ott/transfer-nlp/"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "include" : "same-origin",
      signal: controller.signal,
      body: JSON.stringify({ mode: "nlg_recap", kind, stats }),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      headline?: string;
      summary?: string;
      tasteNote?: string;
      tier?: string;
    } | null;
    if (!data?.summary) return null;
    return {
      headline: data.headline || (kind === "export" ? "Export Complete" : "Smart Merge Complete"),
      summary: data.summary,
      tasteNote: data.tasteNote || "",
      source: data.tier === "nim" ? "nim" : "gemini",
    };
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onOuterAbort);
  }
}

/**
 * Fetches a plain-English NLG explanation of CineQ procedures & rules,
 * falling back cleanly to the instant local grounded guide when offline or static.
 */
export async function fetchPlainGuideNlg(
  topic: TransferGuideTopic,
  question?: string,
  options?: { signal?: AbortSignal; timeoutMs?: number }
): Promise<PlainGuideNlgResponse> {
  const localFallback = buildPlainGuideNlg(topic, question);
  const controller = new AbortController();
  const timeoutMs = options?.timeoutMs ?? 5000;
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs);
  const onOuterAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onOuterAbort, { once: true });

  try {
    const res = await fetch(getWebApiUrl("/api/ott/transfer-nlp/"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "include" : "same-origin",
      signal: controller.signal,
      body: JSON.stringify({
        mode: "nlg_guide",
        topic,
        question: (question || "").trim().slice(0, 240),
      }),
    });
    if (!res.ok) return localFallback;
    const data = (await res.json().catch(() => null)) as {
      title?: string;
      summary?: string;
      steps?: string[];
      ruleTip?: string;
      tier?: string;
    } | null;
    if (!data?.summary || !Array.isArray(data.steps) || data.steps.length === 0) {
      return localFallback;
    }
    return {
      title: data.title || localFallback.title,
      summary: data.summary,
      steps: data.steps.slice(0, 4),
      ruleTip: data.ruleTip || localFallback.ruleTip,
      source: data.tier === "nim" ? "nim" : "gemini",
    };
  } catch {
    return localFallback;
  } finally {
    globalThis.clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onOuterAbort);
  }
}
