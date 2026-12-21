/**
 * In-memory JWT auth client with single-flight refresh mutex.
 *
 * Security invariants:
 * - Access JWT lives strictly in module memory (never written to localStorage/sessionStorage).
 * - Refresh token travels solely in an HttpOnly; Secure; SameSite=None cookie via
 *   `credentials: "include"` + `X-Requested-With: HomeTheatreAI` CSRF header.
 * - Zero `X-HT-Transport` header bypasses or bundled API tokens.
 */

export interface AuthTokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  profile_id: string;
  scopes: string[];
}

export interface RemoteProfileSummary {
  profile_id: string;
  display_name: string;
  is_primary: boolean;
  has_password: boolean;
}

export interface PairingCodeResponse {
  code: string;
  expires_in: number;
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

export function normalizeSafeServiceUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return "";
    if (parsed.protocol === "https:") return trimmed;
    const isLoopback =
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]";
    if (parsed.protocol === "http:" && isLoopback) return trimmed;
    return "";
  } catch {
    return "";
  }
}

function getOriginOf(urlStr: string): string | null {
  try {
    return new URL(urlStr).origin;
  } catch {
    return null;
  }
}

const CSRF_HEADER = { "X-Requested-With": "HomeTheatreAI" } as const;

let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;

export function getAuthApiBase(): string {
  const raw = process.env.NEXT_PUBLIC_API_BASE_URL || "";
  if (!raw.trim()) return "http://127.0.0.1:8000";
  const safe = normalizeSafeServiceUrl(raw);
  if (!safe) {
    throw new AuthError("Invalid API base URL configuration.", 0);
  }
  return safe;
}

export function getAccessToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string | null): void {
  accessToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function clearAuthState(): void {
  accessToken = null;
  refreshPromise = null;
}

/**
 * Single-flight refresh mutex: concurrent 401 callers share one POST /api/v1/auth/refresh
 * network call so refresh token rotation never triggers false replay revocation.
 */
export async function refreshAccessToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${getAuthApiBase()}/api/v1/auth/refresh`, {
        method: "POST",
        mode: "cors",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...CSRF_HEADER,
        },
      });
      if (!res.ok) {
        accessToken = null;
        return null;
      }
      const data = (await res.json()) as Partial<AuthTokenResponse>;
      if (typeof data.access_token === "string" && data.access_token.trim().length > 0) {
        accessToken = data.access_token.trim();
        return accessToken;
      }
      accessToken = null;
      return null;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

/**
 * Authenticated fetch wrapper:
 * - Refuses to send credentials or Bearer tokens to origins other than the configured API base
 * - Attaches `Authorization: Bearer <accessToken>` if present
 * - Always sends `credentials: "include"` and `X-Requested-With: HomeTheatreAI`
 * - On HTTP 401, triggers single-flight `refreshAccessToken()` and retries once (except on refresh itself)
 */
export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const apiBase = getAuthApiBase();
  const apiOrigin = getOriginOf(apiBase);
  const rawUrl =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const resolvedUrl = new URL(rawUrl, apiBase);
  if (!apiOrigin || resolvedUrl.origin !== apiOrigin) {
    throw new AuthError("Refusing to send authenticated request to an untrusted origin.", 0);
  }

  const buildInit = (token: string | null): RequestInit => {
    const headers = new Headers(init.headers);
    if (!headers.has("X-Requested-With")) {
      headers.set("X-Requested-With", "HomeTheatreAI");
    }
    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    } else {
      headers.delete("Authorization");
    }
    return {
      ...init,
      mode: init.mode ?? "cors",
      credentials: "include",
      headers,
    };
  };

  let res = await fetch(input, buildInit(accessToken));
  if (res.status !== 401 || resolvedUrl.pathname === "/api/v1/auth/refresh") {
    return res;
  }

  const refreshed = await refreshAccessToken();
  if (!refreshed) return res;

  res = await fetch(input, buildInit(refreshed));
  return res;
}

export async function listAuthProfiles(): Promise<RemoteProfileSummary[]> {
  const res = await fetch(`${getAuthApiBase()}/api/v1/auth/profiles`, {
    method: "GET",
    mode: "cors",
    credentials: "include",
    headers: { ...CSRF_HEADER },
  });
  if (!res.ok) throw new AuthError(`Auth profiles fetch failed (${res.status})`, res.status);
  return res.json() as Promise<RemoteProfileSummary[]>;
}

function parseTokenResponse(data: Partial<AuthTokenResponse>, label: string): AuthTokenResponse {
  if (typeof data.access_token !== "string" || !data.access_token.trim()) {
    throw new AuthError(`${label} returned an invalid token response`, 502);
  }
  const normalized: AuthTokenResponse = {
    access_token: data.access_token.trim(),
    token_type: "Bearer",
    expires_in: typeof data.expires_in === "number" ? data.expires_in : 0,
    profile_id: typeof data.profile_id === "string" ? data.profile_id : "",
    scopes: Array.isArray(data.scopes) ? data.scopes.map(String) : [],
  };
  setAccessToken(normalized.access_token);
  return normalized;
}

export async function loginProfile(
  profileId: string,
  password: string
): Promise<AuthTokenResponse> {
  const cleanId = profileId.trim();
  if (!cleanId) throw new AuthError("Profile ID is required", 400);
  const res = await fetch(`${getAuthApiBase()}/api/v1/auth/login`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...CSRF_HEADER,
    },
    body: JSON.stringify({ profile_id: cleanId, password }),
  });
  if (!res.ok) throw new AuthError(`Login failed (${res.status})`, res.status);
  const data = (await res.json()) as Partial<AuthTokenResponse>;
  return parseTokenResponse(data, "Login");
}

export async function openUnpasswordedSession(profileId: string): Promise<AuthTokenResponse> {
  const cleanId = profileId.trim();
  if (!cleanId) throw new AuthError("Profile ID is required", 400);
  const res = await fetch(`${getAuthApiBase()}/api/v1/auth/open-session`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...CSRF_HEADER,
    },
    body: JSON.stringify({ profile_id: cleanId }),
  });
  if (!res.ok) throw new AuthError(`Open session failed (${res.status})`, res.status);
  const data = (await res.json()) as Partial<AuthTokenResponse>;
  return parseTokenResponse(data, "Open session");
}

export async function logoutSession(): Promise<void> {
  try {
    await fetch(`${getAuthApiBase()}/api/v1/auth/logout`, {
      method: "POST",
      mode: "cors",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...CSRF_HEADER,
      },
    });
  } catch {
    // Ignore network failures during logout; clear local token unconditionally.
  } finally {
    clearAuthState();
  }
}

export async function mintPairingCode(): Promise<PairingCodeResponse> {
  const res = await authFetch(`${getAuthApiBase()}/api/v1/auth/pairing-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  if (!res.ok) throw new AuthError(`Pairing code creation failed (${res.status})`, res.status);
  return res.json() as Promise<PairingCodeResponse>;
}

export async function exchangePairingCode(code: string): Promise<AuthTokenResponse> {
  const cleanCode = code.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,8}$/.test(cleanCode)) {
    throw new AuthError("Invalid pairing code", 400);
  }
  const res = await fetch(`${getAuthApiBase()}/api/v1/auth/pair`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...CSRF_HEADER,
    },
    body: JSON.stringify({ code: cleanCode }),
  });
  if (!res.ok) throw new AuthError(`Pairing failed (${res.status})`, res.status);
  const data = (await res.json()) as Partial<AuthTokenResponse>;
  return parseTokenResponse(data, "Pairing");
}
