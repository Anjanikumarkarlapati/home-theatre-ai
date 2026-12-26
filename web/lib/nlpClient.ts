import { getWebApiUrl, isCrossOriginWebApi } from "./apiClient";
import type {
  ConversationTurn,
  NlgMovieContext,
  NlgUserSignals,
  NluApiResponse,
  NluConstraints,
  TranscribeApiResponse,
  TtsApiResponse,
} from "./nlpTypes";
import { filterOutDislikedMovies, humanizeStreamingReply } from "./nlg";
import type { SmartSearchResult } from "./smartSearch";
import { assessIndianOttAvailability } from "./outlierDetector";

export class NlpApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "NlpApiError";
    this.status = status;
  }
}

export function isFallbackEligibleVoiceError(err: unknown): boolean {
  if (err instanceof NlpApiError) {
    return (
      err.status === 0 ||
      err.status === 404 ||
      err.status === 429 ||
      err.status === 500 ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504
    );
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err || "").toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("networkerror") ||
    msg.includes("network request failed") ||
    msg.includes("empty transcript") ||
    msg.includes("could not detect speech") ||
    msg.includes("(404)") ||
    msg.includes("(429)") ||
    msg.includes("(503)") ||
    msg.includes("(502)") ||
    msg.includes("(500)")
  );
}

function apiUrl(path: string): string {
  return getWebApiUrl(path);
}

function corsFetchInit(): Pick<RequestInit, "mode" | "credentials"> {
  if (isCrossOriginWebApi()) {
    return { mode: "cors", credentials: "omit" };
  }
  return {};
}

async function parseError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string; detail?: string };
    return data.error || data.detail || `Request failed (${res.status})`;
  } catch {
    return `Request failed (${res.status})`;
  }
}

export async function transcribeAudioViaApi(
  audioBlob: Blob,
  languageHint = "auto",
  signal?: AbortSignal
): Promise<TranscribeApiResponse> {
  const formData = new FormData();
  const ext = audioBlob.type.includes("mp4")
    ? "m4a"
    : audioBlob.type.includes("ogg")
      ? "ogg"
      : audioBlob.type.includes("wav")
        ? "wav"
        : "webm";
  formData.append("audio", audioBlob, `voice-query.${ext}`);
  formData.append("languageHint", languageHint);

  let res: Response;
  try {
    res = await fetch(apiUrl("/api/nlp/transcribe/"), {
      method: "POST",
      ...corsFetchInit(),
      body: formData,
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new NlpApiError(
      err instanceof Error ? err.message : "Network error during voice transcription",
      0
    );
  }
  if (!res.ok) {
    throw new NlpApiError(await parseError(res), res.status);
  }
  return (await res.json()) as TranscribeApiResponse;
}

export async function parseQueryNluViaApi(
  params: {
    query: string;
    previousConstraints?: NluConstraints | null;
    recentTurns?: ConversationTurn[];
  },
  signal?: AbortSignal
): Promise<NluApiResponse> {
  const res = await fetch(apiUrl("/api/nlp/nlu/"), {
    method: "POST",
    ...corsFetchInit(),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: params.query,
      previousConstraints: params.previousConstraints ?? null,
      recentTurns: (params.recentTurns ?? []).slice(-3),
    }),
    signal,
  });
  if (!res.ok) {
    throw new NlpApiError(await parseError(res), res.status);
  }
  return (await res.json()) as NluApiResponse;
}

export function buildNlgMovieContexts(
  searchResult: SmartSearchResult,
  preferredPlatform = "ALL",
  userSignals?: NlgUserSignals | null
): { matches: NlgMovieContext[]; nearbyMatches: NlgMovieContext[] } {
  const safeDirect = filterOutDislikedMovies(
    searchResult.directMatches.map((hit) => ({ id: hit.movie.id, title: hit.movie.title, hit })),
    userSignals
  ).map((x) => x.hit);
  const safeNearby = filterOutDislikedMovies(
    searchResult.nearbyMovies.map((near) => ({ id: near.movie.id, title: near.movie.title, near })),
    userSignals
  ).map((x) => x.near);

  const matches: NlgMovieContext[] = safeDirect.slice(0, 6).map((hit) => {
    const ott = assessIndianOttAvailability(hit.movie, preferredPlatform);
    return {
      id: hit.movie.id,
      title: hit.movie.title,
      year: Number(hit.movie.year) || hit.movie.year,
      lang: hit.movie.language || hit.movie.lang_code,
      runtime: hit.movie.runtime ?? null,
      genres: hit.movie.genres.slice(0, 3),
      moods: hit.movie.moods.slice(0, 3),
      director: hit.movie.director || "",
      cast: (hit.movie.cast || "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
        .slice(0, 3),
      availableInIndia: ott.availableInIndia,
      primaryOtt: ott.primaryShortLabel,
      indianOtts: ott.indianPlatforms.slice(0, 4),
      availabilityMessage: ott.availabilityMessage,
      matchReason: hit.matchReason,
      matchSource: "direct",
    };
  });

  const nearbyMatches: NlgMovieContext[] = safeNearby.slice(0, 4).map((near) => {
    const ott = assessIndianOttAvailability(near.movie, preferredPlatform);
    return {
      id: near.movie.id,
      title: near.movie.title,
      year: Number(near.movie.year) || near.movie.year,
      lang: near.movie.language || near.movie.lang_code,
      runtime: near.movie.runtime ?? null,
      genres: near.movie.genres.slice(0, 3),
      moods: near.movie.moods.slice(0, 3),
      director: near.movie.director || "",
      cast: (near.movie.cast || "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
        .slice(0, 3),
      availableInIndia: ott.availableInIndia,
      primaryOtt: ott.primaryShortLabel,
      indianOtts: ott.indianPlatforms.slice(0, 4),
      availabilityMessage: ott.availabilityMessage,
      matchReason: near.nearbyReason,
      matchSource: "nearby",
    };
  });

  return { matches, nearbyMatches };
}

export async function streamNlgReplyViaApi(
  params: {
    query: string;
    nlu: NluConstraints | null;
    matches: NlgMovieContext[];
    nearbyMatches: NlgMovieContext[];
    userSignals?: NlgUserSignals | null;
    turnCount?: number;
  },
  callbacks: {
    onDelta: (chunk: string) => void;
    onDone?: (latencyMs: number) => void;
  },
  signal?: AbortSignal
): Promise<string> {
  const safeMatches = filterOutDislikedMovies(params.matches, params.userSignals);
  const safeNearby = filterOutDislikedMovies(params.nearbyMatches, params.userSignals);
  const res = await fetch(apiUrl("/api/nlp/nlg/"), {
    method: "POST",
    ...corsFetchInit(),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: params.query,
      nlu: params.nlu,
      matches: safeMatches,
      nearbyMatches: safeNearby,
      userSignals: params.userSignals ?? null,
      stream: true,
    }),
    signal,
  });

  if (!res.ok) {
    throw new NlpApiError(await parseError(res), res.status);
  }

  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("text/event-stream") || !res.body) {
    const data = (await res.json()) as { reply?: string; latencyMs?: number };
    const text = (data.reply || "").trim();
    if (text) callbacks.onDelta(text);
    callbacks.onDone?.(data.latencyMs ?? 0);
    return text;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.indexOf("\n\n");
    while (sepIndex !== -1) {
      const rawEvent = buffer.slice(0, sepIndex).trim();
      buffer = buffer.slice(sepIndex + 2);
      if (rawEvent.startsWith("data:")) {
        const jsonPart = rawEvent.slice(5).trim();
        if (jsonPart) {
          try {
            const parsed = JSON.parse(jsonPart) as {
              type?: string;
              text?: string;
              error?: string;
              latencyMs?: number;
            };
            if (parsed.type === "delta" && parsed.text) {
              fullText += parsed.text;
              callbacks.onDelta(parsed.text);
            } else if (parsed.type === "error") {
              throw new Error(parsed.error || "Failed to generate reply.");
            } else if (parsed.type === "done") {
              callbacks.onDone?.(parsed.latencyMs ?? 0);
            }
          } catch (e) {
            if (e instanceof Error && !e.message.includes("JSON")) {
              throw e;
            }
          }
        }
      }
      sepIndex = buffer.indexOf("\n\n");
    }
  }

  return humanizeStreamingReply(fullText, {
    query: params.query,
    nlu: params.nlu,
    matches: safeMatches,
    nearbyMatches: safeNearby,
    userSignals: params.userSignals,
    turnCount: params.turnCount,
  });
}

export async function synthesizeSpeechViaApi(
  text: string,
  options?: { language?: string; voice?: string },
  signal?: AbortSignal
): Promise<TtsApiResponse> {
  const res = await fetch(apiUrl("/api/nlp/tts/"), {
    method: "POST",
    ...corsFetchInit(),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      language: options?.language ?? "en-US",
      voice: options?.voice ?? "Kore",
    }),
    signal,
  });
  if (!res.ok) {
    throw new NlpApiError(await parseError(res), res.status);
  }
  return (await res.json()) as TtsApiResponse;
}
