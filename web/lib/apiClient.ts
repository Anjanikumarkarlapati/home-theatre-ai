import type { CatalogMeta, ConciergeResponse, Movie, Profile, VoiceConfig } from "./types";

export const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");

export function withBasePath(assetPath: string): string {
  const normalized = assetPath.startsWith("/") ? assetPath : `/${assetPath}`;
  return `${BASE_PATH}${normalized}`;
}

export function getApiBase(): string {
  return (process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
}

function getApiToken(): string {
  return (process.env.NEXT_PUBLIC_API_TOKEN || "").trim();
}

export function getVoiceConfig(): VoiceConfig {
  return {
    supabaseUrl: (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, ""),
    supabaseKey: (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim(),
    hotlineNumber: (process.env.NEXT_PUBLIC_HOTLINE_NUMBER || "").trim(),
    fixedCode: (process.env.NEXT_PUBLIC_FIXED_PAIR_CODE || "").trim(),
  };
}

function buildHeaders(): HeadersInit {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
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
  const res = await fetch(`${getApiBase()}/api/v1/profiles`, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    headers: buildHeaders(),
  });
  if (!res.ok) throw new ApiError(`Profiles fetch failed (${res.status})`, res.status);
  return res.json() as Promise<Profile[]>;
}

export async function saveProfileRating(
  profileId: string,
  tmdbId: number,
  stars: number
): Promise<unknown> {
  const method = stars > 0 ? "PUT" : "DELETE";
  const res = await fetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/ratings/${encodeURIComponent(String(tmdbId))}`,
    {
      method,
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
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
  const res = await fetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/recommendations/generate`,
    {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new ApiError(`Recommendation generate failed (${res.status})`, res.status);
  return res.json() as Promise<Record<string, unknown>>;
}

export async function askConcierge(
  profileId: string,
  query: string,
  filters: Record<string, unknown> = {}
): Promise<ConciergeResponse> {
  const res = await fetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/concierge`,
    {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: JSON.stringify({ query, filters, top_k: 8, use_llm: false }),
    }
  );
  if (!res.ok) throw new ApiError(`Concierge failed (${res.status})`, res.status);
  return res.json() as Promise<ConciergeResponse>;
}

export async function postEventsBatch(
  profileId: string,
  events: Array<Record<string, unknown>>
): Promise<unknown> {
  const res = await fetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/events/batch`,
    {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: JSON.stringify({ events }),
    }
  );
  if (!res.ok) throw new ApiError(`Events batch failed (${res.status})`, res.status);
  return res.json();
}

export async function verifyProfilePasswordRemote(
  profileId: string,
  password: string
): Promise<{ verified: boolean }> {
  const res = await fetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/verify-password`,
    {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: JSON.stringify({ password }),
    }
  );
  if (!res.ok) throw new ApiError(`Password verification failed (${res.status})`, res.status);
  return res.json() as Promise<{ verified: boolean }>;
}

export async function setProfilePasswordRemote(
  profileId: string,
  password: string
): Promise<unknown> {
  const res = await fetch(
    `${getApiBase()}/api/v1/profiles/${encodeURIComponent(profileId)}/password`,
    {
      method: "PUT",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: JSON.stringify({ password }),
    }
  );
  if (!res.ok) throw new ApiError(`Password update failed (${res.status})`, res.status);
  return res.status === 204 ? null : res.json();
}

export async function fetchCatalogMeta(): Promise<CatalogMeta> {
  const res = await fetch(withBasePath("/data/meta.json"));
  if (!res.ok) throw new Error(`Failed to load meta.json (${res.status})`);
  return res.json() as Promise<CatalogMeta>;
}

export async function fetchCatalogLanguage(lang: "te" | "hi" | "en"): Promise<Movie[]> {
  const res = await fetch(withBasePath(`/data/catalog-${lang}.json`));
  if (!res.ok) throw new Error(`Failed to load catalog-${lang}.json (${res.status})`);
  return res.json() as Promise<Movie[]>;
}

export async function fetchFullCatalog(): Promise<Movie[]> {
  const res = await fetch(withBasePath("/data/catalog.json"));
  if (!res.ok) throw new Error(`Failed to load catalog.json (${res.status})`);
  return res.json() as Promise<Movie[]>;
}
