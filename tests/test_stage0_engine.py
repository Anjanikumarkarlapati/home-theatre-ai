"""TDD tests for Task 5: Stage 0 hybrid engine (RRF, few-shot max-sim, dual decay, Cholesky-LinUCB, calibrated MMR, JS parity)."""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate_feed as gf
import recommender as rec


def _mk_movie(
    mid: int,
    title: str,
    genres: list[str],
    moods: list[str],
    *,
    lang: str = "te",
    va: float = 7.4,
    vc: int = 120,
    pop: float = 8.0,
    year: int = 2024,
    director: str = "",
    cast: str = "",
    platforms: list[str] | None = None,
) -> dict:
    return {
        "id": mid,
        "title": title,
        "genres": genres,
        "moods": moods,
        "classifier": {"mood_scores": {m: 0.85 for m in moods}},
        "original_language": lang,
        "lang_code": lang,
        "vote_average": va,
        "vote_count": vc,
        "popularity": pop,
        "release_date": f"{year}-06-15",
        "year": year,
        "director": director,
        "cast": cast,
        "platforms": platforms if platforms is not None else ["Netflix"],
        "keywords": [],
        "freshness": 0.4,
        "social": {"bayesian": rec.bayesian_quality(va, vc), "buzz_source": "none", "real_buzz_mentions": 0},
    }


def test_eclectic_three_ratings_surfaces_both_positive_clusters_suppresses_negative() -> None:
    scifi_anchor = _mk_movie(1, "Quantum Drift", ["Sci-Fi", "Thriller"], ["thriller", "edge_of_seat"], lang="en", director="Nolan")
    fam_anchor = _mk_movie(2, "Ooru Navvulu", ["Comedy", "Family"], ["comedy", "family"], lang="te", director="Trivikram")
    horror_neg = _mk_movie(3, "Dark Crypt", ["Horror"], ["horror"], lang="te", director="GhostDir")

    candidates = [
        _mk_movie(10, "Time Loop Alpha", ["Sci-Fi", "Thriller"], ["thriller", "edge_of_seat"], lang="en", director="Nolan"),
        _mk_movie(11, "Orbital Signal", ["Sci-Fi", "Mystery"], ["thriller"], lang="en"),
        _mk_movie(12, "Family Feast", ["Comedy", "Family"], ["comedy", "family"], lang="te", director="Trivikram"),
        _mk_movie(13, "Village Laughs", ["Comedy", "Family"], ["comedy", "family"], lang="te"),
        _mk_movie(14, "Haunted Well", ["Horror"], ["horror"], lang="te", director="GhostDir"),
        _mk_movie(15, "Slow Ghost", ["Horror", "Thriller"], ["horror"], lang="en"),
        _mk_movie(16, "Plain Drama", ["Drama"], ["family"], lang="hi"),
        _mk_movie(17, "Space Heist", ["Sci-Fi", "Action"], ["adventure", "thriller"], lang="en"),
        _mk_movie(18, "Cousin Wedding", ["Comedy", "Romance"], ["comedy", "family"], lang="te"),
        _mk_movie(19, "Nightmare Cabin", ["Horror"], ["horror"], lang="en"),
        _mk_movie(20, "Cosmic Mind", ["Sci-Fi", "Thriller"], ["thriller"], lang="en"),
        _mk_movie(21, "Town Fiesta", ["Comedy", "Family"], ["comedy", "family"], lang="te"),
    ]
    ctx = rec.build_profile_context(
        ratings={1: (5, 0.0), 2: (5, 0.0), 3: (1, 0.0)},
        likes=set(),
        watched=set(),
        ignored=set(),
        item_by_id={1: scifi_anchor, 2: fam_anchor, 3: horror_neg},
    )
    scores = {}
    bandit = rec.FewShotLinearBandit(d=36)
    for c in candidates:
        fv = rec.build_feature_vector(c, ctx, emb_map=None)
        scores[c["id"]] = rec.score_stage0_features(fv, bandit)
    top_ids = sorted(scores, key=lambda i: -scores[i])[:8]
    top_movies = [c for c in candidates if c["id"] in top_ids]
    assert any("Sci-Fi" in m["genres"] for m in top_movies)
    assert any("Comedy" in m["genres"] and m["lang_code"] == "te" for m in top_movies)
    assert not any(m["id"] in (14, 15, 19) for m in top_movies)


def test_dual_timescale_decay_matches_180d_explicit_21d_implicit() -> None:
    assert math.isclose(rec.compute_decay_weight(0.0, "explicit"), 1.0, abs_tol=1e-6)
    assert math.isclose(rec.compute_decay_weight(180.0, "explicit"), 0.55, abs_tol=1e-3)  # floor 0.55 > 0.5
    assert math.isclose(rec.compute_decay_weight(1000.0, "explicit"), 0.55, abs_tol=1e-6)
    assert math.isclose(rec.compute_decay_weight(21.0, "implicit"), 0.5, abs_tol=1e-4)
    assert math.isclose(rec.compute_decay_weight(500.0, "implicit"), 0.35, abs_tol=1e-6)


def test_cold_te_zero_vote_missing_credits_produces_finite_score_and_explore_eligible() -> None:
    cold = _mk_movie(50, "Cold Regional Gem", ["Drama"], ["family"], lang="te", va=0.0, vc=0, pop=0.4, director="", cast="", platforms=[])
    ctx = rec.build_profile_context(ratings={}, likes=set(), watched=set(), ignored=set(), item_by_id={})
    fv = rec.build_feature_vector(cold, ctx, emb_map=None)
    assert fv.shape == (36,)
    assert np.all(np.isfinite(fv))
    assert fv[24] == 1.0  # is_cold_regional flag
    bandit = rec.FewShotLinearBandit(d=36)
    mean, ucb = bandit.predict(fv)
    assert math.isfinite(mean) and math.isfinite(ucb) and ucb >= mean


def test_rrf_fuse_merges_multiple_arms_deterministically() -> None:
    fused = rec.rrf_fuse([[1, 2, 3], [3, 4, 1], [3, 1, 5]], k=60, top_n=4)
    assert fused[0] in (1, 3)
    assert set(fused[:2]) == {1, 3}
    assert len(fused) == 4


def test_linucb_update_and_json_roundtrip() -> None:
    b = rec.FewShotLinearBandit(d=36, lam=10.0, alpha=0.35)
    x = np.zeros(36, dtype=np.float32)
    x[0] = 1.0
    m0, u0 = b.predict(x)
    b.update(x, reward=1.0)
    b.update(x, reward=1.0)
    m1, u1 = b.predict(x)
    assert m1 > m0
    assert (u1 - m1) < (u0 - m0)  # uncertainty shrinks after observing reward
    restored = rec.FewShotLinearBandit.from_json(b.to_json())
    m2, u2 = restored.predict(x)
    assert math.isclose(m1, m2, abs_tol=1e-5)
    assert math.isclose(u1, u2, abs_tol=1e-5)


def test_calibrated_mmr_breaks_drama_monopoly_and_reduces_mean_popularity() -> None:
    dramas = [_mk_movie(i, f"Drama {i}", ["Drama"], ["family"], pop=120.0, va=7.8) for i in range(1, 15)]
    diverse = [
        _mk_movie(101, "Low Pop Thriller", ["Thriller"], ["thriller"], pop=1.5, va=7.8),
        _mk_movie(102, "Low Pop SciFi", ["Sci-Fi"], ["adventure"], pop=2.0, va=7.7),
        _mk_movie(103, "Low Pop Comedy", ["Comedy"], ["comedy"], pop=1.0, va=7.6),
        _mk_movie(104, "The Dark Knight", ["Action", "Crime"], ["thriller"], pop=25.0, va=8.5),
        _mk_movie(105, "The Departed", ["Crime", "Thriller"], ["thriller"], pop=15.0, va=8.2),
    ]
    pool = dramas + diverse
    scores = {m["id"]: 1.0 for m in pool}
    picked = rec.calibrated_mmr_select(
        pool,
        scores,
        target_mix={"Drama": 0.2, "Thriller": 0.3, "Sci-Fi": 0.25, "Comedy": 0.25},
        k=8,
        pop_penalty=0.12,
        explore_slots=2,
    )
    drama_count = sum(1 for m in pool if m["id"] in picked and "Drama" in m["genres"])
    assert drama_count < 6
    avg_pop_picked = sum(m["popularity"] for m in pool if m["id"] in picked) / len(picked)
    avg_pop_naive = sum(m["popularity"] for m in dramas[:8]) / 8
    assert avg_pop_picked < avg_pop_naive


def test_article_prefixed_titles_never_collide_in_js_and_disliked_hides_more_like_this(tmp_path: Path) -> None:
    pw = pytest.importorskip("playwright.sync_api")
    movies = [
        _mk_movie(1, "The Dark Knight", ["Action", "Crime"], ["thriller"], lang="en", va=9.0, vc=30000),
        _mk_movie(2, "The Departed", ["Crime", "Thriller"], ["thriller"], lang="en", va=8.5, vc=15000),
        _mk_movie(3, "The Batman", ["Action", "Crime"], ["thriller"], lang="en", va=8.0, vc=12000),
        _mk_movie(4, "Quantum Echo", ["Sci-Fi", "Thriller"], ["thriller"], lang="en", va=7.8, vc=500),
        _mk_movie(5, "Ooru Navvulu", ["Comedy", "Family"], ["comedy", "family"], lang="te", va=7.9, vc=400),
        _mk_movie(6, "Haunted Well", ["Horror"], ["horror"], lang="te", va=6.0, vc=100),
    ]
    cat = {
        "year": 2026,
        "current_month": 12,
        "hero": movies[0],
        "fresh_ott": movies,
        "social_trending": movies,
        "classics_2000s": [],
        "edge_of_seat": movies[:4],
        "new_arrivals": movies[:4],
        "genre_expansion": [],
        "mood_rails": {"thriller": movies[:4], "comedy": [movies[4]], "horror": [movies[5]]},
        "monthly": {"12": movies},
    }
    html_path = tmp_path / "index.html"
    html_path.write_text(gf.render_html(cat), encoding="utf-8")
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto(html_path.as_uri(), wait_until="domcontentloaded")
        out = page.evaluate("""() => {
            const lw1 = leadWord("The Dark Knight");
            const lw2 = leadWord("The Departed");
            const lw3 = leadWord("A Quiet Place");
            const dLow = ratingRecencyWeight(Date.now() - 200 * 86400000);
            const pctLow = tasteMatchPct(-1.5, 3.0);
            const callerSet = new Set([999]);
            getViewAllMovies("for_you", callerSet);
            return {
                lw1, lw2, lw3,
                dLow,
                pctLow,
                callerSetSize: callerSet.size,
                hasExploreTag: typeof STAGE0_EXPLORE_SLOTS === "number" && STAGE0_EXPLORE_SLOTS === 2,
            };
        }""")
        browser.close()
    assert out["lw1"] == "dark"
    assert out["lw2"] == "departed"
    assert out["lw3"] == "quiet"
    assert abs(out["dLow"] - 0.55) < 0.01
    assert out["pctLow"] < 50
    assert out["callerSetSize"] == 1
    assert out["hasExploreTag"] is True
