import { withBasePath } from "./apiClient";
import type {
  ConversationTurn,
  NlgMovieContext,
  NluApiResponse,
  NluConstraints,
  TranscribeApiResponse,
  TtsApiResponse,
} from "./nlpTypes";
import type { SmartSearchResult } from "./smartSearch";
import { assessIndianOttAvailability } from "./outlierDetector";

function apiUrl(path: string): string {
  return withBasePath(path);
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

  const res = await fetch(apiUrl("/api/nlp/transcribe"), {
    method: "POST",
    body: formData,
    signal,
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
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
  const res = await fetch(apiUrl("/api/nlp/nlu"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: params.query,
      previousConstraints: params.previousConstraints ?? null,
      recentTurns: (params.recentTurns ?? []).slice(-3),
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return (await res.json()) as NluApiResponse;
}

export function buildNlgMovieContexts(
  searchResult: SmartSearchResult,
  preferredPlatform = "ALL"
): { matches: NlgMovieContext[]; nearbyMatches: NlgMovieContext[] } {
  const matches: NlgMovieContext[] = searchResult.directMatches.slice(0, 6).map((hit) => {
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

  const nearbyMatches: NlgMovieContext[] = searchResult.nearbyMovies.slice(0, 4).map((near) => {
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
  },
  callbacks: {
    onDelta: (chunk: string) => void;
    onDone?: (latencyMs: number) => void;
  },
  signal?: AbortSignal
): Promise<string> {
  const res = await fetch(apiUrl("/api/nlp/nlg"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: params.query,
      nlu: params.nlu,
      matches: params.matches,
      nearbyMatches: params.nearbyMatches,
      stream: true,
    }),
    signal,
  });

  if (!res.ok) {
    throw new Error(await parseError(res));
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

  return fullText.trim();
}

export async function synthesizeSpeechViaApi(
  text: string,
  options?: { language?: string; voice?: string },
  signal?: AbortSignal
): Promise<TtsApiResponse> {
  const res = await fetch(apiUrl("/api/nlp/tts"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text,
      language: options?.language ?? "en-US",
      voice: options?.voice ?? "Kore",
    }),
    signal,
  });
  if (!res.ok) {
    throw new Error(await parseError(res));
  }
  return (await res.json()) as TtsApiResponse;
}
