import { useEffect, useMemo, useState } from "react";
import {
  askConcierge,
  checkApiHealth,
  generateRecommendations,
  getApiBase,
  loadLocalCatalog,
  saveProfileRating,
} from "./api.js";

const LANGS = [
  { code: "all", label: "All languages" },
  { code: "te", label: "Telugu" },
  { code: "hi", label: "Hindi" },
  { code: "en", label: "English" },
];

const MOODS = ["all", "comedy", "thriller", "edge_of_seat", "action", "romance", "drama", "horror"];
const RATINGS_KEY = "ht_react_ratings_v1";

function readRatings() {
  try {
    return JSON.parse(localStorage.getItem(RATINGS_KEY) || "{}");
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

export default function App() {
  const [catalog, setCatalog] = useState([]);
  const [ratings, setRatings] = useState(readRatings);
  const [lang, setLang] = useState("all");
  const [mood, setMood] = useState("all");
  const [search, setSearch] = useState("");
  const [conciergeQuery, setConciergeQuery] = useState("");
  const [conciergePicks, setConciergePicks] = useState(null);
  const [apiOnline, setApiOnline] = useState(false);
  const [statusNote, setStatusNote] = useState("Checking API...");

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
      localStorage.setItem(RATINGS_KEY, JSON.stringify(ratings));
    } catch {
      // ignore storage quota errors
    }
  }, [ratings]);

  async function handleRate(movieId, stars) {
    setRatings((prev) => {
      const next = { ...prev };
      if (stars > 0 && prev[movieId] !== stars) next[movieId] = stars;
      else delete next[movieId];
      return next;
    });
    if (apiOnline) {
      const nextVal = ratings[movieId] === stars ? 0 : stars;
      try {
        await saveProfileRating("primary", movieId, nextVal);
        await generateRecommendations("primary", { lang: lang === "all" ? null : lang, top_k: 12 });
      } catch {
        setStatusNote("Saved locally (API sync pending)");
      }
    }
  }

  async function handleConcierge(e) {
    e.preventDefault();
    const q = conciergeQuery.trim();
    if (!q) return;
    if (apiOnline) {
      try {
        const res = await askConcierge("primary", q, lang === "all" ? {} : { lang });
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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog
      .filter((m) => lang === "all" || m.lang_code === lang)
      .filter((m) => mood === "all" || (m.moods || []).includes(mood))
      .filter((m) => !q || m.title.toLowerCase().includes(q) || (m.genres || []).join(" ").toLowerCase().includes(q))
      .slice(0, 48);
  }, [catalog, lang, mood, search]);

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

function MovieCard({ movie, rating, reason, onRate }) {
  const id = movie.id || movie.tmdb_id;
  const poster = movie.poster_path
    ? `https://image.tmdb.org/t/p/w342${movie.poster_path}`
    : null;
  return (
    <article className="card">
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
        {reason && <p className="reason">{reason}</p>}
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
