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

const CSRF_HEADER = { "X-Requested-With": "HomeTheatreAI" } as const;

let accessToken: string | null = null;
let refreshPromise: Promise<string | null> | null = null;

export function getAuthApiBase(): string {
  return (process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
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
      if (typeof data.access_token === "string" && data.access_token.length > 0) {
        accessToken = data.access_token;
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
 * - Attaches `Authorization: Bearer <accessToken>` if present
 * - Always sends `credentials: "include"` and `X-Requested-With: HomeTheatreAI`
 * - On HTTP 401, triggers single-flight `refreshAccessToken()` and retries once
 */
export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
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
  if (res.status !== 401) return res;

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
  if (!res.ok) throw new Error(`Auth profiles fetch failed (${res.status})`);
  return res.json() as Promise<RemoteProfileSummary[]>;
}

export async function loginProfile(
  profileId: string,
  password: string
): Promise<AuthTokenResponse> {
  const res = await fetch(`${getAuthApiBase()}/api/v1/auth/login`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...CSRF_HEADER,
    },
    body: JSON.stringify({ profile_id: profileId, password }),
  });
  if (!res.ok) throw new Error(`Login failed (${res.status})`);
  const data = (await res.json()) as AuthTokenResponse;
  setAccessToken(data.access_token);
  return data;
}

export async function openUnpasswordedSession(profileId: string): Promise<AuthTokenResponse> {
  const res = await fetch(`${getAuthApiBase()}/api/v1/auth/open-session`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...CSRF_HEADER,
    },
    body: JSON.stringify({ profile_id: profileId }),
  });
  if (!res.ok) throw new Error(`Open session failed (${res.status})`);
  const data = (await res.json()) as AuthTokenResponse;
  setAccessToken(data.access_token);
  return data;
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
  } finally {
    clearAuthState();
  }
}

export async function mintPairingCode(): Promise<PairingCodeResponse> {
  const res = await authFetch(`${getAuthApiBase()}/api/v1/auth/pairing-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  if (!res.ok) throw new Error(`Pairing code creation failed (${res.status})`);
  return res.json() as Promise<PairingCodeResponse>;
}

export async function exchangePairingCode(code: string): Promise<AuthTokenResponse> {
  const res = await fetch(`${getAuthApiBase()}/api/v1/auth/pair`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...CSRF_HEADER,
    },
    body: JSON.stringify({ code: code.trim().toUpperCase() }),
  });
  if (!res.ok) throw new Error(`Pairing failed (${res.status})`);
  const data = (await res.json()) as AuthTokenResponse;
  setAccessToken(data.access_token);
  return data;
}
