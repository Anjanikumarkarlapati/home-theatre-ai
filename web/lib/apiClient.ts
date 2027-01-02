import { authFetch, getAuthApiBase, normalizeSafeServiceUrl } from "./authClient";
import { istTodayIso } from "./newThisWeek";
import type {
  CatalogMeta,
  ConciergeResponse,
  CustomMovieItem,
  InProgressEntry,
  Movie,
  PendingShareItem,
  Profile,
  ProfileData,
  VoiceConfig,
} from "./types";

export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
export const DEFAULT_VERCEL_API_URL = "https://home-theatre-ai.vercel.app";

export function withBasePath(assetPath: string): string {
  const normalized = assetPath.startsWith("/") ? assetPath : `/${assetPath}`;
  return `${BASE_PATH}${normalized}`;
}

function isLocalhostHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]" ||
    hostname === "::1"
  );
}

/**
 * Returns the cross-origin Vercel API base when running on static hosting
 * (e.g. GitHub Pages `*.github.io`) where Next.js API routes are not mounted.
 * Returns `""` on Vercel or localhost so requests stay same-origin.
 */
export function getWebApiBase(): string {
  const configured = normalizeSafeServiceUrl(process.env.NEXT_PUBLIC_VERCEL_API_URL || "");
  if (typeof window === "undefined") {
    return "";
  }
  const hostname = (window.location?.hostname || "").toLowerCase();
  if (hostname === "github.io" || hostname.endsWith(".github.io")) {
    return configured || DEFAULT_VERCEL_API_URL;
  }
  if (configured && !isLocalhostHost(hostname)) {
    try {
      const targetOrigin = new URL(configured).origin;
      if (targetOrigin !== window.location.origin) {
        return configured;
      }
    } catch {
      // ignore invalid URL
    }
  }
  return "";
}

export function isCrossOriginWebApi(): boolean {
  return getWebApiBase().length > 0;
}

export function getWebApiUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const base = getWebApiBase();
  return base ? `${base}${normalized}` : withBasePath(normalized);
}

export function getApiBase(): string {
  return getAuthApiBase();
}

export function getVoiceConfig(): VoiceConfig {
  return {
    supabaseUrl: normalizeSafeServiceUrl(process.env.NEXT_PUBLIC_SUPABASE_URL || ""),
    supabaseKey: (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim(),
    hotlineNumber: (process.env.NEXT_PUBLIC_HOTLINE_NUMBER || "").trim(),
  };
}

export async function parseConversationalIntent(payload: {
  query: string;
  previous?: Record<string, unknown>;
  turns?: Array<{ query: string; reply: string }>;
}): Promise<Record<string, unknown>> {
  const res = await authFetch(`${getApiBase()}/api/v1/nlp/nlu`, {
    method: "POST",
    headers: buildJsonHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(`Search understanding failed (${res.status})`, res.status);
  return res.json() as Promise<Record<string, unknown>>;
}

export async function streamConversationalReply(
  payload: { query: string; constraints: Record<string, unknown>; results: Array<Record<string, unknown>> },
  onText: (text: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await authFetch(`${getApiBase()}/api/v1/nlp/nlg`, {
    method: "POST",
    headers: buildJsonHeaders(),
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok || !res.body) throw new ApiError(`Search reply failed (${res.status})`, res.status);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const events = buffer.split("\n\n");
    buffer = events.pop() || "";
    for (const event of events) {
      const data = event.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
      if (!data || data === "[DONE]") continue;
      try {
        const parsed = JSON.parse(data) as { text?: string };
        if (parsed.text) onText(parsed.text);
      } catch {
        // Ignore malformed SSE frames and keep the connection alive.
      }
    }
    if (done) break;
  }
}

export async function transcribeConversationalAudio(payload: {
  mime_type: string;
  audio_base64: string;
  language?: string;
  duration_ms: number;
}): Promise<{ transcript: string }> {
  const res = await authFetch(`${getApiBase()}/api/v1/nlp/transcribe`, {
    method: "POST",
    headers: buildJsonHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new ApiError(`Audio transcription failed (${res.status})`, res.status);
  return res.json() as Promise<{ transcript: string }>;
}

export async function synthesizeConversationalReply(text: string): Promise<Blob> {
  const res = await authFetch(`${getApiBase()}/api/v1/nlp/tts`, {
    method: "POST",
    headers: buildJsonHeaders(),
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new ApiError(`Speech synthesis failed (${res.status})`, res.status);
  return res.blob();
}

function buildJsonHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "X-Requested-With": "HomeTheatreAI",
  };
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export async function checkApiHealth(): Promise<{ status: string }> {
  const res = await fetch(`${getApiBase()}/health`, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
  });
  if (!res.ok) throw new ApiError(`Health check failed (${res.status})`, res.status);
  return res.json() as Promise<{ status: string }>;
}

export async function fetchRemoteProfiles(): Promise<Profile[]> {
  const res = await authFetch(`${getApiBase()}/api/v1/profiles`, {
    method: "GET",
    headers: buildJsonHeaders(),
  });
  if (!res.ok) throw new ApiError(`Profiles fetch failed (${res.status})`, res.status);
  return res.json() as Promise<Profile[]>;
}

export function isGuestProfileId(profileId: string | null | undefined): boolean {
  if (!profileId) return true;
  const normalized = profileId.trim().toLowerCase();
  return normalized === "guest" || normalized.startsWith("guest-") || normalized.startsWith("guest_");
}

export interface RemoteProfileState {
  profile_id: string;
  account_type: "google" | "household";
  storage_scope: "neon_central";
  last_synced_at: string | null;
  ratings: Record<string, number>;
  ratingTs: Record<string, number>;
  likes: number[];
  dislikes: number[];
  ignored: number[];
  watched: number[];
  watchlist: number[];
  abandoned?: number[];
  ottImportMeta?: ProfileData["ottImportMeta"];
  sync_rev?: number;
  inProgress: InProgressEntry[];
  customItems: CustomMovieItem[];
  pendingShares: PendingShareItem[];
  addons: string[];
}

export async function fetchNeonProfileState(
  profileId: string,
  neonToken?: string | null,
  expected?: { email?: string | null; localUsername?: string | null }
): Promise<RemoteProfileState> {
  if (isGuestProfileId(profileId)) {
    throw new ApiError("Guest accounts are device-local only and do not sync to Neon.", 403);
  }
  const expEmail = expected?.email || (profileId.includes("@") ? profileId : "");
  const expLocal = expected?.localUsername || (profileId.startsWith("local_") ? profileId.slice(6) : "");
  if (!getApiBase() && (neonToken || !isCrossOriginWebApi())) {
    const res = await fetch(getWebApiUrl("/api/profile/state/"), {
      method: "GET",
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
      headers: {
        ...buildJsonHeaders(),
        "X-Requested-With": "HomeTheatreAI",
        ...(expEmail ? { "X-Expected-Profile-Email": expEmail } : {}),
        ...(expLocal ? { "X-Expected-Local-User": expLocal } : {}),
        ...(neonToken ? { Authorization: `Bearer ${neonToken.trim()}` } : {}),
      },
    });
    if (!res.ok) throw new ApiError(`Profile state fetch failed (${res.status})`, res.status);
    return res.json() as Promise<RemoteProfileState>;
  }
  const res = await authFetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/state`,
    {
      method: "GET",
      headers: buildJsonHeaders(),
    }
  );
  if (!res.ok) throw new ApiError(`Profile state fetch failed (${res.status})`, res.status);
  return res.json() as Promise<RemoteProfileState>;
}

export async function saveNeonProfileState(
  profileId: string,
  data: ProfileData,
  neonToken?: string | null,
  options?: {
    syncMode?: "merge" | "authoritative";
    displayName?: string;
    expectedEmail?: string | null;
    expectedLocalUsername?: string | null;
  }
): Promise<RemoteProfileState> {
  if (isGuestProfileId(profileId)) {
    throw new ApiError("Guest accounts are device-local only and cannot write to Neon.", 403);
  }
  const expEmail = options?.expectedEmail || (profileId.includes("@") ? profileId : "");
  const expLocal =
    options?.expectedLocalUsername || (profileId.startsWith("local_") ? profileId.slice(6) : "");
  const payload = JSON.stringify({
    syncMode: options?.syncMode ?? "merge",
    ...(options?.displayName ? { displayName: options.displayName } : {}),
    ratings: data.ratings || {},
    ratingTs: data.ratingTs || {},
    likes: data.likes || [],
    dislikes: data.dislikes || [],
    ignored: data.ignored || [],
    watched: data.watched || [],
    watchlist: data.watchlist || [],
    ...(data.abandoned && data.abandoned.length > 0 ? { abandoned: data.abandoned } : {}),
    ...(data.ottImportMeta && Object.keys(data.ottImportMeta).length > 0
      ? { ottImportMeta: data.ottImportMeta }
      : {}),
    inProgress: data.inProgress || [],
    customItems: data.customItems || [],
    pendingShares: data.pendingShares || [],
    addons: data.addons || [],
  });
  if (!getApiBase() && (neonToken || !isCrossOriginWebApi())) {
    const res = await fetch(getWebApiUrl("/api/profile/state/"), {
      method: "PUT",
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
      headers: {
        ...buildJsonHeaders(),
        "X-Requested-With": "HomeTheatreAI",
        ...(expEmail ? { "X-Expected-Profile-Email": expEmail } : {}),
        ...(expLocal ? { "X-Expected-Local-User": expLocal } : {}),
        ...(neonToken ? { Authorization: `Bearer ${neonToken.trim()}` } : {}),
      },
      body: payload,
    });
    if (!res.ok) throw new ApiError(`Profile state save failed (${res.status})`, res.status);
    return res.json() as Promise<RemoteProfileState>;
  }
  const res = await authFetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/state`,
    {
      method: "PUT",
      headers: buildJsonHeaders(),
      body: payload,
    }
  );
  if (!res.ok) throw new ApiError(`Profile state save failed (${res.status})`, res.status);
  return res.json() as Promise<RemoteProfileState>;
}

/**
 * Subscribe to real-time cross-device profile sync revision updates via SSE.
 * Works with both same-origin HttpOnly cookies and cross-origin Bearer tokens.
 */
export function subscribeProfileSyncStream(opts: {
  sinceRev?: number;
  token?: string | null;
  refreshToken?: () => Promise<string | null>;
  expectedHeaders?: Record<string, string>;
  onSyncUpdate: (syncRev: number) => void;
  onConnected?: (syncRev: number) => void;
}): () => void {
  if (typeof window === "undefined" || typeof fetch !== "function") {
    return () => {};
  }
  const controller = new AbortController();
  let stopped = false;
  let lastRev = opts.sinceRev ?? 0;
  let currentToken = opts.token ?? null;
  let refreshedOnce = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelayMs = 2000;

  const connect = async () => {
    if (stopped || controller.signal.aborted) return;
    try {
      const crossOrigin = isCrossOriginWebApi();
      const url = getWebApiUrl(`/api/profile/stream/?since_rev=${encodeURIComponent(String(lastRev))}`);
      const res = await fetch(url, {
        method: "GET",
        mode: crossOrigin ? "cors" : undefined,
        credentials: crossOrigin ? "omit" : "same-origin",
        headers: {
          Accept: "text/event-stream",
          "X-Requested-With": "HomeTheatreAI",
          ...(opts.expectedHeaders || {}),
          ...(currentToken ? { Authorization: `Bearer ${currentToken.trim()}` } : {}),
        },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        if (res.status === 401 && opts.refreshToken && !refreshedOnce) {
          refreshedOnce = true;
          const nextToken = await opts.refreshToken().catch(() => null);
          if (nextToken && nextToken.trim() && nextToken.trim() !== (currentToken ?? "").trim()) {
            currentToken = nextToken.trim();
            if (!stopped && !controller.signal.aborted) {
              void connect();
            }
            return;
          }
          stopped = true;
          return;
        }
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          stopped = true;
          return;
        }
        throw new Error(`SSE HTTP ${res.status}`);
      }

      retryDelayMs = 2000;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (!stopped && !controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          let eventName = "message";
          let dataLine = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
          }
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine) as { sync_rev?: unknown };
            const rev = typeof parsed.sync_rev === "number" ? parsed.sync_rev : 0;
            if (eventName === "connected") {
              if (rev > lastRev) lastRev = rev;
              opts.onConnected?.(rev);
            } else if (eventName === "sync_update" && rev > lastRev) {
              lastRev = rev;
              opts.onSyncUpdate(rev);
            }
          } catch {
            // Ignore malformed SSE frame
          }
        }
      }
    } catch {
      // Fall through to bounded reconnect backoff
    }

    if (!stopped && !controller.signal.aborted) {
      reconnectTimer = setTimeout(() => {
        void connect();
      }, retryDelayMs);
      retryDelayMs = Math.min(30_000, Math.round(retryDelayMs * 1.6));
    }
  };

  void connect();

  return () => {
    stopped = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    controller.abort();
  };
}

export interface RemoteRelayPayload {
  command_id: string;
  code: string;
  type: "voice_query" | "share_link";
  query: string;
  share_url?: string;
  ts: number;
  source: "remote" | "agentphone";
}

export async function pushRemoteRelayCommand(cmd: RemoteRelayPayload): Promise<boolean> {
  if (typeof fetch !== "function") return false;
  try {
    const crossOrigin = isCrossOriginWebApi();
    const res = await fetch(getWebApiUrl("/api/remote/relay/"), {
      method: "POST",
      mode: crossOrigin ? "cors" : undefined,
      credentials: crossOrigin ? "omit" : "same-origin",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "HomeTheatreAI",
      },
      body: JSON.stringify(cmd),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function pollRemoteRelayCommands(
  code: string,
  sinceTs = 0
): Promise<RemoteRelayPayload[]> {
  if (typeof fetch !== "function" || !code.trim()) return [];
  try {
    const crossOrigin = isCrossOriginWebApi();
    const url = getWebApiUrl(
      `/api/remote/relay/?code=${encodeURIComponent(code.trim().toUpperCase())}&since=${encodeURIComponent(String(sinceTs))}`
    );
    const res = await fetch(url, {
      method: "GET",
      mode: crossOrigin ? "cors" : undefined,
      credentials: crossOrigin ? "omit" : "same-origin",
      headers: { "X-Requested-With": "HomeTheatreAI" },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { commands?: RemoteRelayPayload[] };
    return Array.isArray(data.commands) ? data.commands : [];
  } catch {
    return [];
  }
}

export async function saveProfileRating(
  profileId: string,
  tmdbId: number,
  stars: number
): Promise<unknown> {
  if (isGuestProfileId(profileId)) {
    throw new ApiError("Guest accounts are device-local only and cannot write to Neon.", 403);
  }
  const method = stars > 0 ? "PUT" : "DELETE";
  const res = await authFetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/ratings/${encodeURIComponent(String(tmdbId))}`,
    {
      method,
      headers: buildJsonHeaders(),
      body: stars > 0 ? JSON.stringify({ stars }) : undefined,
    }
  );
  if (!res.ok) throw new ApiError(`Rating update failed (${res.status})`, res.status);
  return res.status === 204 ? null : res.json();
}

export async function generateRecommendations(
  profileId: string,
  payload: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const res = await authFetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/recommendations/generate`,
    {
      method: "POST",
      headers: buildJsonHeaders(),
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new ApiError(`Recommendation generate failed (${res.status})`, res.status);
  return res.json() as Promise<Record<string, unknown>>;
}

export async function askConcierge(
  profileId: string,
  query: string,
  filters: Record<string, unknown> = {},
  useLlm = true
): Promise<ConciergeResponse> {
  const res = await authFetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/concierge`,
    {
      method: "POST",
      headers: buildJsonHeaders(),
      body: JSON.stringify({
        ...filters,
        query: query.trim().slice(0, 400),
        top_k: 8,
        use_llm: useLlm,
      }),
    }
  );
  if (!res.ok) throw new ApiError(`Concierge failed (${res.status})`, res.status);
  return res.json() as Promise<ConciergeResponse>;
}

export interface SmartSearchApiItem {
  tmdb_id: number;
  title: string;
  year: number | null;
  original_language: string;
  lang_code: string;
  genres: string[];
  moods: string[];
  platforms: string[];
  director: string;
  cast: string[];
  overview: string;
  vote_average: number;
  vote_count: number;
  poster_path: string;
  source: "catalog" | "ai_catalog" | "internet";
  match_score: number;
  match_reason: string;
}

export interface SmartSearchApiResponse {
  query: string;
  normalized_query: string;
  found: boolean;
  source: "catalog" | "ai_catalog" | "internet" | "not_found";
  message: string;
  did_you_mean: string | null;
  llm_used: boolean;
  internet_used: boolean;
  identified_titles: string[];
  items: SmartSearchApiItem[];
  external_items: SmartSearchApiItem[];
  cache_hit: boolean;
}

export interface AssistantChatApiResponse {
  reply: string;
  found: boolean;
  source: "catalog" | "ai_catalog" | "internet" | "not_found";
  llm_used: boolean;
  internet_used: boolean;
  model_used: string;
  suggested_query: string | null;
  items: SmartSearchApiItem[];
  external_items: SmartSearchApiItem[];
}

export async function smartSearchCatalog(
  query: string,
  opts: { lang?: string; limit?: number; useLlm?: boolean; useInternet?: boolean; signal?: AbortSignal } = {}
): Promise<SmartSearchApiResponse> {
  const safeLimit = Math.max(1, Math.min(50, Math.round(opts.limit ?? 24)));
  const res = await authFetch(`${getApiBase()}/api/v1/catalog/smart-search`, {
    method: "POST",
    headers: buildJsonHeaders(),
    signal: opts.signal,
    body: JSON.stringify({
      query: query.trim().slice(0, 300),
      lang: opts.lang && opts.lang !== "all" ? opts.lang : undefined,
      limit: safeLimit,
      use_llm: opts.useLlm ?? true,
      use_internet: opts.useInternet ?? true,
    }),
  });
  if (!res.ok) throw new ApiError(`Smart search failed (${res.status})`, res.status);
  return res.json() as Promise<SmartSearchApiResponse>;
}

export async function askVoiceAssistant(payload: {
  message: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  lang?: string;
  platform?: string;
}): Promise<AssistantChatApiResponse> {
  const res = await authFetch(`${getApiBase()}/api/v1/assistant/chat`, {
    method: "POST",
    headers: buildJsonHeaders(),
    body: JSON.stringify({
      message: payload.message.trim().slice(0, 400),
      history: (payload.history || []).slice(-6).map((h) => ({
        role: h.role === "assistant" ? "assistant" : "user",
        content: String(h.content || "").slice(0, 400),
      })),
      lang: payload.lang && payload.lang !== "all" ? payload.lang : undefined,
      platform: payload.platform && payload.platform !== "ALL" ? payload.platform : undefined,
      use_llm: true,
      use_internet: true,
    }),
  });
  if (!res.ok) throw new ApiError(`Voice assistant failed (${res.status})`, res.status);
  return res.json() as Promise<AssistantChatApiResponse>;
}

export async function postEventsBatch(
  events: Array<Record<string, unknown>>,
  neonToken?: string | null,
  expectedHeaders?: Record<string, string>
): Promise<{ accepted: number; acked_ids?: string[] }> {
  if (!getApiBase()) {
    const res = await fetch(getWebApiUrl("/api/profile/events/"), {
      method: "POST",
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
      headers: {
        ...buildJsonHeaders(),
        "X-Requested-With": "HomeTheatreAI",
        ...(expectedHeaders || {}),
        ...(neonToken ? { Authorization: `Bearer ${neonToken.trim()}` } : {}),
      },
      body: JSON.stringify({ events }),
    });
    if (!res.ok) throw new ApiError(`Events batch failed (${res.status})`, res.status);
    return res.json() as Promise<{ accepted: number; acked_ids?: string[] }>;
  }
  const res = await authFetch(`${getApiBase()}/api/v1/events/batch`, {
    method: "POST",
    headers: buildJsonHeaders(),
    body: JSON.stringify({ events }),
  });
  if (!res.ok) throw new ApiError(`Events batch failed (${res.status})`, res.status);
  return res.json() as Promise<{ accepted: number; acked_ids?: string[] }>;
}

export async function postImpressionsBatch(
  impressions: Array<Record<string, unknown>>,
  neonToken?: string | null,
  expectedHeaders?: Record<string, string>
): Promise<{ accepted: number; acked_ids?: string[] }> {
  if (!getApiBase()) {
    const res = await fetch(getWebApiUrl("/api/profile/impressions/"), {
      method: "POST",
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
      headers: {
        ...buildJsonHeaders(),
        "X-Requested-With": "HomeTheatreAI",
        ...(expectedHeaders || {}),
        ...(neonToken ? { Authorization: `Bearer ${neonToken.trim()}` } : {}),
      },
      body: JSON.stringify({ impressions }),
    });
    if (!res.ok) throw new ApiError(`Impressions batch failed (${res.status})`, res.status);
    return res.json() as Promise<{ accepted: number; acked_ids?: string[] }>;
  }
  const res = await authFetch(`${getApiBase()}/api/v1/impressions/batch`, {
    method: "POST",
    headers: buildJsonHeaders(),
    body: JSON.stringify({ impressions }),
  });
  if (!res.ok) throw new ApiError(`Impressions batch failed (${res.status})`, res.status);
  return res.json() as Promise<{ accepted: number; acked_ids?: string[] }>;
}

export async function verifyProfilePasswordRemote(
  profileId: string,
  password: string
): Promise<{ verified: boolean }> {
  const res = await authFetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/verify-password`,
    {
      method: "POST",
      headers: buildJsonHeaders(),
      body: JSON.stringify({ password }),
    }
  );
  if (!res.ok) throw new ApiError(`Password verification failed (${res.status})`, res.status);
  return res.json() as Promise<{ verified: boolean }>;
}

export async function setProfilePasswordRemote(
  profileId: string,
  password: string,
  currentPassword?: string,
  confirmPassword?: string
): Promise<unknown> {
  const body: Record<string, string> = {
    password,
    confirm_password: confirmPassword ?? password,
  };
  if (currentPassword) body.current_password = currentPassword;
  const res = await authFetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/password`,
    {
      method: "PUT",
      headers: buildJsonHeaders(),
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) throw new ApiError(`Password update failed (${res.status})`, res.status);
  return res.status === 204 ? null : res.json();
}

const CATALOG_CACHE_NAME = "ht_catalog_netfirst_v2";

function appendDailyCacheBuster(url: string, version?: string): string {
  const token = (version || istTodayIso()).replace(/[^a-zA-Z0-9._:-]/g, "");
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}d=${encodeURIComponent(token)}`;
}

/**
 * Network-First catalog JSON loader with IST daily cache-busting and offline CacheStorage fallback.
 * Guarantees 12:00 AM IST CI/CD catalog refreshes appear immediately without serving yesterday's stale JSON.
 */
async function fetchJsonNetworkFirst<T>(
  assetPath: string,
  opts?: { allowFallbackEmpty?: boolean; cacheVersion?: string }
): Promise<T> {
  const baseUrl = withBasePath(assetPath);
  const networkUrl = appendDailyCacheBuster(baseUrl, opts?.cacheVersion);
  const canUseCache =
    typeof window !== "undefined" &&
    "caches" in window &&
    typeof window.caches?.open === "function";

  let cache: Cache | null = null;
  if (canUseCache) {
    try {
      cache = await window.caches.open(CATALOG_CACHE_NAME);
    } catch {
      cache = null;
    }
  }

  try {
    const networkRes = await fetch(networkUrl, { cache: "no-cache" });
    if (networkRes.ok) {
      if (cache) {
        void cache.put(baseUrl, networkRes.clone()).catch(() => undefined);
      }
      return (await networkRes.json()) as T;
    }
    if (opts?.allowFallbackEmpty) return [] as unknown as T;
    throw new Error(`Failed to load ${assetPath} (${networkRes.status})`);
  } catch (networkErr) {
    if (cache) {
      try {
        const cachedRes = (await cache.match(baseUrl)) || (await cache.match(networkUrl));
        if (cachedRes && cachedRes.ok) {
          return (await cachedRes.json()) as T;
        }
      } catch {
        // Ignore CacheStorage read errors and rethrow original network error
      }
    }
    if (opts?.allowFallbackEmpty) return [] as unknown as T;
    throw networkErr;
  }
}

export async function fetchCatalogMeta(cacheVersion?: string): Promise<CatalogMeta> {
  return fetchJsonNetworkFirst<CatalogMeta>("/data/meta.json", { cacheVersion });
}

export async function fetchCatalogLanguage(
  lang: "te" | "hi" | "en",
  cacheVersion?: string
): Promise<Movie[]> {
  return fetchJsonNetworkFirst<Movie[]>(`/data/catalog-${lang}.json`, { cacheVersion });
}

export async function fetchCatalogDubbed(cacheVersion?: string): Promise<Movie[]> {
  return fetchJsonNetworkFirst<Movie[]>("/data/catalog-dubs.json", {
    allowFallbackEmpty: true,
    cacheVersion,
  });
}

export async function fetchFullCatalog(cacheVersion?: string): Promise<Movie[]> {
  return fetchJsonNetworkFirst<Movie[]>("/data/catalog.json", { cacheVersion });
}
