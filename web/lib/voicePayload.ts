import type { VoiceCommandPayload } from "./types";

const MAX_QUERY_LENGTH = 120;
const DEFAULT_MAX_AGE_MS = 15 * 60 * 1000;

export function buildVoiceCommandPayload(
  query: string,
  source: "remote" | "agentphone",
  nowMs: number = Date.now()
): VoiceCommandPayload | null {
  if (typeof query !== "string") return null;
  const clean = query.trim().slice(0, MAX_QUERY_LENGTH).trim();
  if (!clean) return null;
  return {
    type: "voice_query",
    query: clean,
    ts: Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now(),
    source,
  };
}

export function parseVoiceCommandPayload(
  raw: unknown,
  nowMs: number = Date.now(),
  maxAgeMs: number = DEFAULT_MAX_AGE_MS
): VoiceCommandPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;

  let rawQuery = "";
  let source: "remote" | "agentphone" = "remote";

  if (rec.type === "voice_query" && typeof rec.query === "string") {
    rawQuery = rec.query;
    source = rec.source === "agentphone" ? "agentphone" : "remote";
  } else if (
    (rec.type === "transcript" || rec.type === "text" || rec.type === undefined) &&
    typeof rec.text === "string"
  ) {
    rawQuery = rec.text;
    source = rec.source === "remote" ? "remote" : "agentphone";
  } else if (typeof rec.query === "string") {
    rawQuery = rec.query;
    source = rec.source === "agentphone" ? "agentphone" : "remote";
  } else {
    return null;
  }

  const ts = typeof rec.ts === "number" && Number.isFinite(rec.ts) ? rec.ts : nowMs;
  if (nowMs - ts > maxAgeMs || ts - nowMs > 60_000) {
    return null;
  }

  return buildVoiceCommandPayload(rawQuery, source, ts);
}
