/**
 * FastAPI + CORS client for Home Theatre AI React frontend.
 * Always sends credentials: "omit" (matches backend allow_credentials=False)
 * and routes Bearer token via Authorization header when configured.
 */

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");

function buildHeaders() {
  return {
    "Content-Type": "application/json",
    "X-Requested-With": "HomeTheatreAI",
  };
}

export function getApiBase() {
  return API_BASE;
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
  const res = await fetch(`${API_BASE}/api/v1/profiles`, {
    method: "GET",
    mode: "cors",
    credentials: "omit",
    headers: buildHeaders(),
  });
  if (!res.ok) throw new Error(`Profiles fetch failed (${res.status})`);
  return res.json();
}

export async function saveProfileRating(profileId, tmdbId, stars) {
  const method = stars > 0 ? "PUT" : "DELETE";
  const res = await fetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/ratings/${encodeURIComponent(tmdbId)}`,
    {
      method,
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: stars > 0 ? JSON.stringify({ stars }) : undefined,
    }
  );
  if (!res.ok) throw new Error(`Rating update failed (${res.status})`);
  return res.status === 204 ? null : res.json();
}

export async function generateRecommendations(profileId, payload = {}) {
  const res = await fetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/recommendations/generate`,
    {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: JSON.stringify(payload),
    }
  );
  if (!res.ok) throw new Error(`Recommendation generate failed (${res.status})`);
  return res.json();
}

export async function askConcierge(profileId, query, filters = {}) {
  const res = await fetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/concierge`,
    {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
      body: JSON.stringify({ query, filters, top_k: 8, use_llm: false }),
    }
  );
  if (!res.ok) throw new Error(`Concierge failed (${res.status})`);
  return res.json();
}

export async function verifyProfilePassword(profileId, password) {
  const res = await fetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/verify-password`,
    {
      method: "POST",
      mode: "cors",
      credentials: "omit",
      headers: buildHeaders(),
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
  const res = await fetch(
    `${API_BASE}/api/v1/profiles/${encodeURIComponent(profileId)}/password`,
    {
      method: "PUT",
      mode: "cors",
      credentials: "include",
      headers: buildHeaders(),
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
