import { useEffect, useMemo, useState } from "react";
import {
  askConcierge,
  checkApiHealth,
  generateRecommendations,
  getApiBase,
  loadLocalCatalog,
  loginProfile,
  logoutSession,
  openUnpasswordedSession,
  saveProfileRating,
  setProfilePassword,
} from "./api.js";
import { hashPassword, verifyPassword } from "./passwordHash.js";

const LANGS = [
  { code: "all", label: "All languages" },
  { code: "te", label: "Telugu" },
  { code: "hi", label: "Hindi" },
  { code: "en", label: "English" },
];

const MOODS = ["all", "comedy", "thriller", "edge_of_seat", "action", "romance", "drama", "horror"];
const RATINGS_KEY = "ht_react_ratings_v1";
const PROFILES_KEY = "ht_react_profiles_v1";
const SESSION_PROFILE_KEY = "ht_react_active_profile";

const DEFAULT_PRIMARY_PROFILE = {
  id: "primary",
  name: "Anjani",
  passwordHash: "",
  isPrimary: true,
};

function langLabel(code) {
  const found = LANGS.find((l) => l.code === code);
  return found ? found.label : (code || "other").toUpperCase();
}

function readProfiles() {
  let raw = [];
  try {
    const parsed = JSON.parse(localStorage.getItem(PROFILES_KEY) || "[]");
    if (Array.isArray(parsed)) raw = parsed;
  } catch {
    raw = [];
  }

  const storedPrimary = raw.find((p) => p && p.id === "primary");
  const primary = {
    ...DEFAULT_PRIMARY_PROFILE,
    name: storedPrimary?.name && typeof storedPrimary.name === "string" ? storedPrimary.name : "Anjani",
    passwordHash:
      storedPrimary && typeof storedPrimary.passwordHash === "string" && storedPrimary.passwordHash.length > 0
        ? storedPrimary.passwordHash
        : "",
    isPrimary: true,
  };

  const seen = new Set(["primary"]);
  const extras = [];
  for (const p of raw) {
    if (!p || typeof p.id !== "string" || !p.id || seen.has(p.id)) continue;
    if (typeof p.name !== "string" || !p.name.trim()) continue;
    seen.add(p.id);
    extras.push({
      id: p.id,
      name: p.name.trim(),
      passwordHash: typeof p.passwordHash === "string" && p.passwordHash.length > 0 ? p.passwordHash : "",
      isPrimary: false,
    });
  }
  return [primary, ...extras];
}

function readSessionProfile() {
  try {
    return sessionStorage.getItem(SESSION_PROFILE_KEY) || "";
  } catch {
    return "";
  }
}

function ratingsKeyFor(profileId) {
  return !profileId || profileId === "primary" ? RATINGS_KEY : `${RATINGS_KEY}_${profileId}`;
}

function readRatings(profileId) {
  try {
    return JSON.parse(localStorage.getItem(ratingsKeyFor(profileId)) || "{}");
  } catch {
    return {};
  }
}

function rankTastePicks(catalog, ratings, lang, mood) {
  const positive = [];
  const dislikedGenres = new Set();
  const likedGenres = new Map();
  const ratedIds = new Set(Object.keys(ratings).map(Number));

  for (const m of catalog) {
    const r = Number(ratings[m.id] || 0);
    if (r >= 4) {
      positive.push(m);
      for (const g of m.genres || []) likedGenres.set(g, (likedGenres.get(g) || 0) + (r === 5 ? 2 : 1));
    } else if (r >= 1 && r <= 2) {
      for (const g of m.genres || []) dislikedGenres.add(g);
    }
  }
  if (!positive.length && dislikedGenres.size === 0) return [];

  return catalog
    .filter((m) => !ratedIds.has(m.id))
    .filter((m) => lang === "all" || m.lang_code === lang)
    .filter((m) => mood === "all" || (m.moods || []).includes(mood))
    .map((m) => {
      let score = Number(m.vote_average || 0) * 0.1;
      let reason = "Quality match";
      for (const g of m.genres || []) {
        if (likedGenres.has(g)) {
          score += likedGenres.get(g) * 1.4;
          reason = `Matches ${g}`;
        }
        if (dislikedGenres.has(g)) score -= 1.2;
      }
      return { ...m, _score: score, _reason: reason };
    })
    .filter((m) => m._score > 0)
    .sort((a, b) => b._score - a._score)
    .slice(0, 8);
}

function rankMuseDiscoveries(catalog, ratings, lang, mood) {
  const ratedIds = new Set(Object.keys(ratings).map(Number));
  const likedGenres = new Map();
  const likedLangs = new Map();
  const likedMoods = new Set();
  const dislikedGenres = new Set();
  let positiveCount = 0;

  for (const m of catalog) {
    const r = Number(ratings[m.id] || 0);
    if (r >= 4) {
      positiveCount += 1;
      const weight = r === 5 ? 2 : 1;
      for (const g of m.genres || []) likedGenres.set(g, (likedGenres.get(g) || 0) + weight);
      if (m.lang_code) likedLangs.set(m.lang_code, (likedLangs.get(m.lang_code) || 0) + weight);
      for (const md of m.moods || []) likedMoods.add(md);
    } else if (r >= 1 && r <= 2) {
      for (const g of m.genres || []) dislikedGenres.add(g);
    }
  }

  if (positiveCount === 0) return [];

  let dominantGenre = "";
  let dominantGenreCount = 0;
  for (const [g, count] of likedGenres.entries()) {
    if (count > dominantGenreCount) {
      dominantGenre = g;
      dominantGenreCount = count;
    }
  }

  let dominantLang = "";
  let dominantLangCount = 0;
  for (const [l, count] of likedLangs.entries()) {
    if (count > dominantLangCount) {
      dominantLang = l;
      dominantLangCount = count;
    }
  }

  return catalog
    .filter((m) => !ratedIds.has(m.id))
    .filter((m) => lang === "all" || m.lang_code === lang)
    .filter((m) => mood === "all" || (m.moods || []).includes(mood))
    .filter((m) => !(m.genres || []).some((g) => dislikedGenres.has(g)))
    .map((m) => {
      const genres = m.genres || [];
      const moods = m.moods || [];
      const outsideGenre = Boolean(dominantGenre) && !genres.includes(dominantGenre);
      const outsideLang = Boolean(dominantLang) && m.lang_code !== dominantLang;
      if (!outsideGenre && !outsideLang) return null;

      let score = Number(m.vote_average || 0) * 1.2;
      for (const md of moods) {
        if (likedMoods.has(md)) score += 1.8;
      }
      for (const g of genres) {
        if (g !== dominantGenre && likedGenres.has(g)) score += 0.9;
      }
      if (outsideGenre) score += 1.0;
      if (outsideLang) score += 1.2;

      let reason = "Beyond your usual picks";
      if (outsideGenre && outsideLang) {
        reason = `Beyond your usual ${dominantGenre} & ${langLabel(dominantLang)}`;
      } else if (outsideLang) {
        reason = `Beyond your usual ${langLabel(dominantLang)} picks`;
      } else if (outsideGenre) {
        reason = `Beyond your usual ${dominantGenre}`;
      }

      return { ...m, _score: score, _reason: reason };
    })
    .filter(Boolean)
    .sort((a, b) => b._score - a._score)
    .slice(0, 4);
}

function LockIcon() {
  return (
    <svg
      className="lock-icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

export default function App() {
  const [profiles, setProfiles] = useState(readProfiles);
  const [activeProfileId, setActiveProfileId] = useState(() => {
    const saved = readSessionProfile();
    if (!saved) return "";
    const existing = readProfiles();
    return existing.some((p) => p.id === saved) ? saved : "";
  });
  const [catalog, setCatalog] = useState([]);
  const [ratings, setRatings] = useState(() => readRatings(readSessionProfile() || "primary"));
  const [lang, setLang] = useState("all");
  const [mood, setMood] = useState("all");
  const [search, setSearch] = useState("");
  const [conciergeQuery, setConciergeQuery] = useState("");
  const [conciergePicks, setConciergePicks] = useState(null);
  const [apiOnline, setApiOnline] = useState(false);
  const [statusNote, setStatusNote] = useState("Checking API...");

  // Change password inline state inside main app
  const [pwFormOpen, setPwFormOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwFeedback, setPwFeedback] = useState("");
  const [pwBusy, setPwBusy] = useState(false);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || null,
    [profiles, activeProfileId]
  );

  useEffect(() => {
    loadLocalCatalog().then(setCatalog).catch(() => setCatalog([]));
    checkApiHealth()
      .then(() => {
        setApiOnline(true);
        setStatusNote(`API live (${getApiBase()})`);
      })
      .catch(() => {
        setApiOnline(false);
        setStatusNote("Offline local mode");
      });
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(PROFILES_KEY, JSON.stringify(profiles));
    } catch {
      // ignore storage quota errors
    }
  }, [profiles]);

  useEffect(() => {
    if (!activeProfileId) return;
    setRatings(readRatings(activeProfileId));
    setConciergePicks(null);
    setPwFormOpen(false);
    setNewPassword("");
    setPwFeedback("");
  }, [activeProfileId]);

  useEffect(() => {
    if (!activeProfileId) return;
    try {
      localStorage.setItem(ratingsKeyFor(activeProfileId), JSON.stringify(ratings));
    } catch {
      // ignore storage quota errors
    }
  }, [ratings, activeProfileId]);

  function handleUnlockProfile(profileId) {
    try {
      sessionStorage.setItem(SESSION_PROFILE_KEY, profileId);
    } catch {
      // ignore storage errors
    }
    setActiveProfileId(profileId);
  }

  function handleLockSwitch() {
    void logoutSession();
    try {
      sessionStorage.removeItem(SESSION_PROFILE_KEY);
    } catch {
      // ignore storage errors
    }
    setActiveProfileId("");
    setPwFormOpen(false);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPwFeedback("");
  }

  async function handleCreateProfile(name, password, confirmPass = "") {
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Please enter a profile name.");
    if (password.length > 128) throw new Error("Password must be 128 characters or fewer.");
    if (password.length > 0 && password !== confirmPass) {
      throw new Error("Passwords do not match.");
    }

    const slug = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    const id = `${slug || "profile"}-${Date.now().toString(36)}`;
    const passwordHash = password.length > 0 ? await hashPassword(password) : "";
    const created = { id, name: trimmed, passwordHash, isPrimary: false };
    setProfiles((prev) => [...prev, created]);
    return created;
  }

  async function handleChangePassword(e) {
    e.preventDefault();
    if (!activeProfile) return;
    if (newPassword.length < 1 || newPassword.length > 128) {
      setPwFeedback("Enter 1 to 128 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwFeedback("Passwords do not match.");
      return;
    }
    if (activeProfile.passwordHash && !currentPassword) {
      setPwFeedback("Enter your current password.");
      return;
    }
    setPwBusy(true);
    setPwFeedback("");
    try {
      if (activeProfile.passwordHash && activeProfile.passwordHash.startsWith("pbkdf2_sha256$")) {
        const ok = await verifyPassword(currentPassword, activeProfile.passwordHash);
        if (!ok) {
          setPwFeedback("Current password did not match.");
          return;
        }
      }
      let apiSynced = false;
      if (apiOnline) {
        try {
          await setProfilePassword(activeProfile.id, newPassword, confirmPassword, currentPassword);
          apiSynced = true;
        } catch (err) {
          const st = err && typeof err.status === "number" ? err.status : 0;
          if (st === 429) {
            setPwFeedback("Too many attempts. Please wait and try again.");
            return;
          }
          if (st === 400 || st === 401 || st === 403 || st === 422) {
            setPwFeedback(
              st === 403
                ? "Re-authenticate with your password before changing security settings."
                : "Current password was rejected or passwords did not match."
            );
            return;
          }
          setStatusNote("Password updated locally (API sync pending)");
        }
      }
      const nextHash = await hashPassword(newPassword);
      setProfiles((prev) =>
        prev.map((p) => (p.id === activeProfile.id ? { ...p, passwordHash: nextHash } : p))
      );
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwFormOpen(false);
      setPwFeedback(apiSynced ? "Password updated & synced." : "Password updated locally.");
    } catch {
      setPwFeedback("Could not update password.");
    } finally {
      setPwBusy(false);
    }
  }

  async function handleRate(movieId, stars) {
    const profileKey = activeProfileId || "primary";
    setRatings((prev) => {
      const next = { ...prev };
      if (stars > 0 && prev[movieId] !== stars) next[movieId] = stars;
      else delete next[movieId];
      return next;
    });
    if (apiOnline) {
      const nextVal = ratings[movieId] === stars ? 0 : stars;
      try {
        await saveProfileRating(profileKey, movieId, nextVal);
        await generateRecommendations(profileKey, { lang: lang === "all" ? null : lang, top_k: 12 });
      } catch {
        setStatusNote("Saved locally (API sync pending)");
      }
    }
  }

  async function handleConcierge(e) {
    e.preventDefault();
    const q = conciergeQuery.trim();
    if (!q) return;
    const profileKey = activeProfileId || "primary";
    if (apiOnline) {
      try {
        const res = await askConcierge(profileKey, q, lang === "all" ? {} : { lang });
        setConciergePicks(res.items || []);
        return;
      } catch {
        // fall through to local keyword filter
      }
    }
    const low = q.toLowerCase();
    const localHits = catalog
      .filter((m) => lang === "all" || m.lang_code === lang)
      .filter((m) =>
        [m.title, ...(m.genres || []), ...(m.moods || [])].join(" ").toLowerCase().includes(low)
      )
      .slice(0, 8);
    setConciergePicks(localHits);
  }

  const tastePicks = useMemo(() => rankTastePicks(catalog, ratings, lang, mood), [catalog, ratings, lang, mood]);
  const museDiscoveries = useMemo(
    () => rankMuseDiscoveries(catalog, ratings, lang, mood),
    [catalog, ratings, lang, mood]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog
      .filter((m) => lang === "all" || m.lang_code === lang)
      .filter((m) => mood === "all" || (m.moods || []).includes(mood))
      .filter((m) => !q || m.title.toLowerCase().includes(q) || (m.genres || []).join(" ").toLowerCase().includes(q))
      .slice(0, 48);
  }, [catalog, lang, mood, search]);

  if (!activeProfile) {
    return (
      <ProfileGate
        profiles={profiles}
        apiOnline={apiOnline}
        statusNote={statusNote}
        onUnlock={handleUnlockProfile}
        onCreateProfile={handleCreateProfile}
      />
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Filters and navigation">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">HT</div>
          <div>
            <h1>Home Theatre AI</h1>
            <p>React + FastAPI edition</p>
          </div>
        </div>

        <div className="profile-panel">
          <div className="profile-panel-head">
            <span className="profile-chip">
              <span className="profile-avatar-sm" aria-hidden="true">
                {activeProfile.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="profile-name-sm">{activeProfile.name}</span>
              {activeProfile.passwordHash && (
                <span className="lock-badge" title="Password protected" aria-label="Password protected">
                  <LockIcon />
                </span>
              )}
            </span>
          </div>
          <div className="profile-panel-actions">
            <button type="button" className="btn btn-ghost" onClick={() => { setPwFormOpen((v) => !v); setPwFeedback(""); }}>
              Change Password
            </button>
            <button type="button" className="btn" onClick={handleLockSwitch}>
              Lock / Switch
            </button>
          </div>
          {pwFormOpen && (
            <form className="inline-pw-form" onSubmit={handleChangePassword}>
              {activeProfile.passwordHash && (
                <input
                  className="search-input"
                  type="password"
                  placeholder="Current password"
                  maxLength={128}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  aria-label="Current password"
                />
              )}
              <input
                className="search-input"
                type="password"
                placeholder="New password"
                maxLength={128}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                aria-label="New password"
              />
              <input
                className="search-input"
                type="password"
                placeholder="Confirm new password"
                maxLength={128}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                aria-label="Confirm new password"
              />
              <div className="inline-pw-actions">
                <button type="submit" className="btn btn-primary" disabled={pwBusy || newPassword !== confirmPassword || !newPassword}>
                  {pwBusy ? "Saving..." : "Save"}
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => { setPwFormOpen(false); setCurrentPassword(""); setNewPassword(""); setConfirmPassword(""); }}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {pwFeedback && <p className="pw-feedback" role="status">{pwFeedback}</p>}
        </div>

        <div className={`status-pill ${apiOnline ? "is-live" : ""}`} role="status" aria-live="polite">
          {statusNote}
        </div>

        <input
          className="search-input"
          type="search"
          placeholder="Search movies or genres"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search movies"
        />

        <div className="nav-group">
          <div className="nav-label">Languages</div>
          {LANGS.map((l) => (
            <button
              key={l.code}
              type="button"
              className={`btn ${lang === l.code ? "btn-active" : ""}`}
              onClick={() => setLang(l.code)}
            >
              <span>{l.label}</span>
              <span className="meta-count">
                {l.code === "all" ? catalog.length : catalog.filter((m) => m.lang_code === l.code).length}
              </span>
            </button>
          ))}
        </div>

        <div className="nav-group">
          <div className="nav-label">Moods</div>
          {MOODS.map((m) => (
            <button
              key={m}
              type="button"
              className={`btn ${mood === m ? "btn-active" : "btn-ghost"}`}
              onClick={() => setMood(m)}
            >
              {m === "all" ? "All moods" : m.replace(/_/g, " ")}
            </button>
          ))}
        </div>
      </aside>

      <main className="stage">
        <header className="mobile-header" aria-label="Profile controls">
          <div className="mobile-header-top">
            <span className="profile-chip">
              <span className="profile-avatar-sm" aria-hidden="true">
                {activeProfile.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="profile-name-sm">{activeProfile.name}</span>
              {activeProfile.passwordHash && <LockIcon />}
            </span>
            <div className="mobile-header-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => { setPwFormOpen((v) => !v); setPwFeedback(""); }}
              >
                Password
              </button>
              <button type="button" className="btn" onClick={handleLockSwitch}>
                Lock / Switch
              </button>
            </div>
          </div>
          {pwFormOpen && (
            <form className="inline-pw-form mobile-pw-form" onSubmit={handleChangePassword}>
              {activeProfile.passwordHash && (
                <input
                  className="search-input"
                  type="password"
                  placeholder="Current password"
                  maxLength={128}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  aria-label="Current password"
                />
              )}
              <input
                className="search-input"
                type="password"
                placeholder="New password"
                maxLength={128}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                aria-label="New password"
              />
              <input
                className="search-input"
                type="password"
                placeholder="Confirm new password"
                maxLength={128}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                aria-label="Confirm new password"
              />
              <div className="inline-pw-actions">
                <button type="submit" className="btn btn-primary" disabled={pwBusy || newPassword !== confirmPassword || !newPassword}>
                  {pwBusy ? "Saving..." : "Save"}
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => { setPwFormOpen(false); setCurrentPassword(""); setNewPassword(""); setConfirmPassword(""); }}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {pwFeedback && <p className="pw-feedback" role="status">{pwFeedback}</p>}
        </header>

        <form className="concierge-bar" onSubmit={handleConcierge}>
          <input
            className="search-input"
            type="text"
            placeholder="Ask concierge (thriller, family)"
            value={conciergeQuery}
            onChange={(e) => setConciergeQuery(e.target.value)}
            aria-label="Ask personal concierge"
          />
          <button type="submit" className="btn btn-primary">Ask</button>
          {conciergePicks && (
            <button type="button" className="btn btn-ghost" onClick={() => setConciergePicks(null)}>Clear</button>
          )}
        </form>

        {conciergePicks && (
          <section aria-labelledby="concierge-head">
            <div className="section-head">
              <h2 id="concierge-head">Concierge picks</h2>
              <span className="meta-count">{conciergePicks.length} results</span>
            </div>
            {conciergePicks.length === 0 ? (
              <div className="empty">No matching titles found</div>
            ) : (
              <div className="grid">
                {conciergePicks.map((m) => (
                  <MovieCard key={`c-${m.id || m.tmdb_id}`} movie={m} rating={ratings[m.id || m.tmdb_id] || 0} onRate={handleRate} />
                ))}
              </div>
            )}
          </section>
        )}

        <section aria-labelledby="muse-head">
          <div className="section-head">
            <h2 id="muse-head">Muse Discoveries · Unexpected picks</h2>
            <span className="meta-count">{museDiscoveries.length} picks</span>
          </div>
          {museDiscoveries.length === 0 ? (
            <div className="empty">Rate a movie 4 or 5 stars below to unlock unexpected picks beyond your usual taste</div>
          ) : (
            <div className="grid">
              {museDiscoveries.map((m) => (
                <MovieCard
                  key={`m-${m.id}`}
                  movie={m}
                  rating={ratings[m.id] || 0}
                  reason={m._reason}
                  isMuse
                  onRate={handleRate}
                />
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="taste-head">
          <div className="section-head">
            <h2 id="taste-head">Movies for your taste</h2>
            <span className="meta-count">{Object.keys(ratings).length} rated</span>
          </div>
          {tastePicks.length === 0 ? (
            <div className="empty">Rate any movie 1 to 5 stars below to tune live recommendations</div>
          ) : (
            <div className="grid">
              {tastePicks.map((m) => (
                <MovieCard key={`t-${m.id}`} movie={m} rating={ratings[m.id] || 0} reason={m._reason} onRate={handleRate} />
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="catalog-head">
          <div className="section-head">
            <h2 id="catalog-head">Catalog</h2>
            <span className="meta-count">{filtered.length} shown</span>
          </div>
          <div className="grid">
            {filtered.map((m) => (
              <MovieCard key={m.id} movie={m} rating={ratings[m.id] || 0} onRate={handleRate} />
            ))}
          </div>
        </section>
      </main>

      <nav className="bottom-nav" aria-label="Language switcher">
        {LANGS.map((l) => (
          <button
            key={l.code}
            type="button"
            className={`btn ${lang === l.code ? "btn-active" : "btn-ghost"}`}
            onClick={() => setLang(l.code)}
          >
            {l.code === "all" ? "All" : l.label}
          </button>
        ))}
      </nav>
    </div>
  );
}

function ProfileGate({ profiles, apiOnline, statusNote, onUnlock, onCreateProfile }) {
  const [selectedId, setSelectedId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [verifying, setVerifying] = useState(false);

  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPass, setNewPass] = useState("");
  const [newConfirmPass, setNewConfirmPass] = useState("");
  const [addError, setAddError] = useState("");
  const [creating, setCreating] = useState(false);

  const selectedProfile = profiles.find((p) => p.id === selectedId) || null;

  function handleSelectProfile(profile) {
    setError("");
    setPassword("");
    setAdding(false);
    setAddError("");
    if (!profile.passwordHash) {
      if (apiOnline) {
        void openUnpasswordedSession(profile.id).catch(() => undefined);
      }
      onUnlock(profile.id);
      return;
    }
    setSelectedId(profile.id);
  }

  async function handleUnlockSubmit(e) {
    e.preventDefault();
    if (!selectedProfile) return;
    setVerifying(true);
    setError("");

    let ok = false;
    try {
      if (apiOnline) {
        try {
          const res = await loginProfile(selectedProfile.id, password);
          ok = Boolean(res && typeof res.access_token === "string" && res.access_token.length > 0);
        } catch (err) {
          if (err && (err.status === 401 || err.status === 403 || err.status === 429)) {
            ok = false;
            if (err.status === 429) {
              setError("Too many attempts. Please wait and try again.");
              return;
            }
          } else {
            ok = await verifyPassword(password, selectedProfile.passwordHash);
          }
        }
      } else {
        ok = await verifyPassword(password, selectedProfile.passwordHash);
      }
    } catch {
      ok = false;
    } finally {
      setVerifying(false);
    }

    if (ok) {
      setPassword("");
      setSelectedId("");
      onUnlock(selectedProfile.id);
    } else {
      setError("Wrong password");
    }
  }

  async function handleAddSubmit(e) {
    e.preventDefault();
    setAddError("");
    if (newPass.length > 0 && newPass !== newConfirmPass) {
      setAddError("Passwords do not match.");
      return;
    }
    setCreating(true);
    try {
      await onCreateProfile(newName, newPass, newConfirmPass);
      setNewName("");
      setNewPass("");
      setNewConfirmPass("");
      setAdding(false);
    } catch (err) {
      setAddError(err?.message || "Could not create profile.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="gate-screen">
      <div className="gate-inner">
        <div className="gate-brand">
          <div className="brand-mark" aria-hidden="true">HT</div>
          <span>Home Theatre AI</span>
        </div>

        <h1 className="gate-title">Who&apos;s watching?</h1>
        <p className="gate-subtitle">Choose a profile to open your personalized cinema catalog.</p>

        <div className="profile-grid" role="list">
          {profiles.map((p) => {
            const isSelected = selectedId === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="listitem"
                className={`profile-card ${isSelected ? "is-selected" : ""}`}
                onClick={() => handleSelectProfile(p)}
              >
                <div className="profile-avatar" aria-hidden="true">
                  {p.name.slice(0, 1).toUpperCase()}
                </div>
                <span className="profile-card-name">{p.name}</span>
                {p.passwordHash ? (
                  <span className="profile-lock-pill">
                    <LockIcon />
                    <span>Locked</span>
                  </span>
                ) : (
                  <span className="profile-open-pill">Open</span>
                )}
              </button>
            );
          })}

          <button
            type="button"
            className="profile-card profile-card-add"
            onClick={() => {
              setSelectedId("");
              setError("");
              setPassword("");
              setAdding((v) => !v);
            }}
          >
            <div className="profile-avatar profile-avatar-add" aria-hidden="true">+</div>
            <span className="profile-card-name">+ Add Profile</span>
          </button>
        </div>

        {selectedProfile && (
          <form className="gate-form" onSubmit={handleUnlockSubmit}>
            <div className="gate-form-head">
              <LockIcon />
              <span>Enter password for <strong>{selectedProfile.name}</strong></span>
            </div>
            <div className="gate-form-row">
              <input
                className="search-input"
                type="password"
                placeholder="Password"
                maxLength={128}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError("");
                }}
                autoFocus
                aria-label={`Password for ${selectedProfile.name}`}
              />
              <button type="submit" className="btn btn-primary" disabled={verifying}>
                {verifying ? "Checking..." : "Unlock"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setSelectedId("");
                  setPassword("");
                  setError("");
                }}
              >
                Cancel
              </button>
            </div>
            {error && <p className="gate-error" role="alert">{error}</p>}
          </form>
        )}

        {adding && (
          <form className="gate-form" onSubmit={handleAddSubmit}>
            <div className="gate-form-head">
              <span>Create a new profile</span>
            </div>
            <div className="gate-form-stack">
              <input
                className="search-input"
                type="text"
                placeholder="Name"
                maxLength={40}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
                autoFocus
                aria-label="Profile name"
              />
              <input
                className="search-input"
                type="password"
                placeholder="Optional password (any characters)"
                maxLength={128}
                value={newPass}
                onChange={(e) => {
                  setNewPass(e.target.value);
                  if (!e.target.value) setNewConfirmPass("");
                }}
                aria-label="Optional profile password"
              />
              {newPass.length > 0 && (
                <input
                  className="search-input"
                  type="password"
                  placeholder="Confirm password"
                  maxLength={128}
                  value={newConfirmPass}
                  onChange={(e) => setNewConfirmPass(e.target.value)}
                  aria-label="Confirm profile password"
                />
              )}
              <div className="gate-form-row">
                <button type="submit" className="btn btn-primary" disabled={creating || (newPass.length > 0 && newPass !== newConfirmPass)}>
                  {creating ? "Creating..." : "Create Profile"}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setAdding(false);
                    setNewName("");
                    setNewPass("");
                    setNewConfirmPass("");
                    setAddError("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
            {addError && <p className="gate-error" role="alert">{addError}</p>}
          </form>
        )}

        <div className={`status-pill gate-status ${apiOnline ? "is-live" : ""}`} role="status">
          {statusNote}
        </div>
      </div>
    </div>
  );
}

function MovieCard({ movie, rating, reason, isMuse, onRate }) {
  const id = movie.id || movie.tmdb_id;
  const poster =
    typeof movie.poster_path === "string" && /^\/[a-zA-Z0-9._-]+$/.test(movie.poster_path)
      ? `https://image.tmdb.org/t/p/w342${movie.poster_path}`
      : null;
  return (
    <article className={`card ${isMuse ? "card-muse" : ""}`}>
      {poster ? (
        <img className="poster" src={poster} alt={movie.title} loading="lazy" />
      ) : (
        <div className="poster-fallback" aria-hidden="true">{(movie.title || "?").slice(0, 1)}</div>
      )}
      <div className="card-body">
        <h3 className="card-title">{movie.title}</h3>
        <div className="card-meta">
          {movie.year || ""} · {(movie.lang_code || "").toUpperCase()} · {Number(movie.vote_average || 0).toFixed(1)}
        </div>
        {reason && <p className={`reason ${isMuse ? "reason-muse" : ""}`}>{reason}</p>}
        <div className="stars" role="group" aria-label={`Rate ${movie.title}`}>
          {[1, 2, 3, 4, 5].map((s) => (
            <button
              key={s}
              type="button"
              className={`star-btn ${rating >= s ? "is-on" : ""}`}
              aria-pressed={rating === s}
              onClick={() => onRate(id, s)}
            >
              {s}★
            </button>
          ))}
        </div>
      </div>
    </article>
  );
}
