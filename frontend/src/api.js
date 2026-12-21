/**
 * FastAPI + CORS client for Home Theatre AI companion React frontend.
 * Sends credentials: "include" with RFC 8725 in-memory Bearer access JWT,
 * single-flight refresh rotation, and X-Requested-With: HomeTheatreAI CSRF header.
 */

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");

let accessToken = null;
let refreshPromise = null;

function buildHeaders(extra = {}) {
  return {
    "Content-Type": "application/json",
    "X-Requested-With": "HomeTheatreAI",
    ...extra,
  };
}

export function getApiBase() {
  return API_BASE;
}

export function clearAuthState() {
  accessToken = null;
  refreshPromise = null;
}

export async function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: "POST",
        mode: "cors",
        credentials: "include",
        headers: buildHeaders(),
      });
      if (!res.ok) {
        accessToken = null;
        return null;
      }
      const data = await res.json();
      if (data && typeof data.access_token === "string" && data.access_token.length > 0) {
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

async function authFetch(input, init = {}) {
  const buildInit = (token) => {
    const headers = buildHeaders(init.headers || {});
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    } else {
      delete headers.Authorization;
    }
    return {
      ...init,
      mode: "cors",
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

export async function loginProfile(profileId, password) {
  const res = await fetch(`${API_BASE}/api/v1/auth/login`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: buildHeaders(),
    body: JSON.stringify({ profile_id: profileId, password }),
  });
  if (!res.ok) {
    const err = new Error(`Login failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  if (data && typeof data.access_token === "string") {
    accessToken = data.access_token;
  }
  return data;
}

export async function openUnpasswordedSession(profileId) {
  const res = await fetch(`${API_BASE}/api/v1/auth/open-session`, {
    method: "POST",
    mode: "cors",
    credentials: "include",
    headers: buildHeaders(),
    body: JSON.stringify({ profile_id: profileId }),
  });
  if (!res.ok) {
    const err = new Error(`Open session failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  if (data && typeof data.access_token === "string") {
    accessToken = data.access_token;
  }
  return data;
}

export async function logoutSession() {
  try {
    await fetch(`${API_BASE}/api/v1/auth/logout`, {
      method: "POST",
      mode: "cors",
      credentials: "include",
      headers: buildHeaders(),
    });
  } catch {
    // Ignore network failures during logout; clear local token unconditionally.
  } finally {
    clearAuthState();
  }
}

export async function checkApiHealth() {
  const res = await fetch(`${API_BASE}/health`, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
  });
  if (!res.ok) throw new Error(`Health check failed (${res.status})`);
  return res.json();
}

export async function fetchProfiles() {
  const res = await authFetch(`${API_BASE}/api/v1/profiles`, {
    method: "GET",
  });
  if (!res.ok) throw new Error(`Profiles fetch failed (${res.status})`);
  return res.json();
}

export async function saveProfileRating(profileId, tmdbId, stars) {
  const method = stars > 0 ? "PUT" : "DELETE";
  const res = await authFetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/ratings/${encodeURIComponent(tmdbId)}`,
    {
      method,
      body: stars > 0 ? JSON.stringify({ stars }) : undefined,
    }
  );
  if (!res.ok) throw new Error(`Rating update failed (${res.status})`);
  return res.status === 204 ? null : res.json();
}

export async function generateRecommendations(profileId, payload = {}) {
  const res = await authFetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/recommendations/generate`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(`Recommendation generate failed (${res.status})`);
  return res.json();
}

export async function askConcierge(profileId, query, filters = {}) {
  const res = await authFetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/concierge`,
    {
      method: "POST",
      body: JSON.stringify({ query, filters, top_k: 8, use_llm: false }),
    }
  );
  if (!res.ok) throw new Error(`Concierge failed (${res.status})`);
  return res.json();
}

export async function verifyProfilePassword(profileId, password) {
  const res = await authFetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/verify-password`,
    {
      method: "POST",
      body: JSON.stringify({ password }),
    }
  );
  if (!res.ok) {
    const err = new Error(`Password verification failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

export async function setProfilePassword(profileId, password, confirmPassword = password, currentPassword = "") {
  const payload = { password, confirm_password: confirmPassword };
  if (currentPassword) payload.current_password = currentPassword;
  const res = await authFetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/password`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) {
    const err = new Error(`Password update failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export async function loadLocalCatalog() {
  const res = await fetch("/catalog.json");
  if (!res.ok) throw new Error("Local catalog snapshot unavailable");
  return res.json();
}
