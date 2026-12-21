"""TDD tests for released-only, year>=2000, and custom-tailored RecSys gates."""

from __future__ import annotations

from datetime import date, datetime, timezone
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import genre_expansion as ge
import recommender as rec
import social_pulse as sp

TODAY = date(2026, 12, 19)


def _movie(
    mid: int,
    title: str,
    *,
    release_date: str | None = "2024-06-15",
    year: int | None = None,
    lang: str = "te",
    genres: list[str] | None = None,
    genre_ids: list[int] | None = None,
    moods: list[str] | None = None,
    director: str = "",
    cast: str = "",
    va: float = 7.5,
    vc: int = 200,
    pop: float = 10.0,
    freshness: float = 0.0,
    platforms: list[str] | None = None,
    fan_score: int = 70,
) -> dict:
    m: dict = {
        "id": mid,
        "title": title,
        "original_language": lang,
        "lang_code": lang,
        "genres": genres if genres is not None else ["Drama"],
        "genre_ids": genre_ids if genre_ids is not None else [18],
        "moods": moods if moods is not None else ["family"],
        "director": director,
        "cast": cast,
        "vote_average": va,
        "vote_count": vc,
        "popularity": pop,
        "freshness": freshness,
        "platforms": platforms if platforms is not None else [],
        "fan_consensus": {"score": fan_score},
        "social": {"bayesian": rec.bayesian_quality(va, vc), "buzz_source": "none", "real_buzz_mentions": 0},
    }
    if release_date is not None:
        m["release_date"] = release_date
    if year is not None:
        m["year"] = year
    return m


def test_is_released_strictly_rejects_future_tba_empty_and_malformed() -> None:
    assert rec.is_released("2026-12-19", TODAY) is True
    assert rec.is_released("2026-12-18", TODAY) is True
    assert rec.is_released("2000-01-01", TODAY) is True
    assert rec.is_released(date(2026, 12, 19), TODAY) is True
    assert rec.is_released(datetime(2026, 12, 19, 8, 0, tzinfo=timezone.utc), TODAY) is True
    assert rec.is_released("2026-12-20", TODAY) is False
    assert rec.is_released("2027-03-01", TODAY) is False
    for bad in ("", "   ", "TBA", "TBD", "2026", "not-a-date", "2026-13-45", None, True, False):
        assert rec.is_released(bad, TODAY) is False, f"expected False for {bad!r}"


def test_is_recommendable_requires_year_gte_2000_and_released() -> None:
    assert rec.is_recommendable(_movie(1, "Today Drop", release_date="2026-12-19"), TODAY) is True
    assert rec.is_recommendable(_movie(2, "Y2K Start", release_date="2000-01-01"), TODAY) is True
    # Future movies rejected across all languages even with high votes
    for lang in ("te", "hi", "en"):
        assert rec.is_recommendable(
            _movie(10, "Upcoming Hit", release_date="2026-12-23", lang=lang, va=9.2, vc=5000),
            TODAY,
        ) is False
    # Pre-2000 movies rejected across all languages
    for lang, rd in (("te", "1991-08-18"), ("hi", "1995-10-20"), ("en", "1980-05-23")):
        assert rec.is_recommendable(_movie(20, "Classic", release_date=rd, lang=lang), TODAY) is False
    # Missing/TBA release_date rejected even if numeric year >= 2000
    assert rec.is_recommendable(_movie(30, "No Date", release_date="", year=2026), TODAY) is False
    assert rec.is_recommendable(_movie(31, "TBA Date", release_date="TBA", year=2026), TODAY) is False
    assert rec.is_recommendable(_movie(32, "Missing Date", release_date=None, year=2026), TODAY) is False
    assert rec.is_recommendable(None, TODAY) is False  # type: ignore[arg-type]
    # Custom min_year respected
    assert rec.is_recommendable(_movie(40, "Older", release_date="2015-05-01"), TODAY, min_year=2020) is False
    assert rec.is_recommendable(_movie(41, "Newer", release_date="2020-05-01"), TODAY, min_year=2020) is True


def test_freshness_score_and_is_new_never_reward_future_dates() -> None:
    assert rec.freshness_score("2026-12-19", TODAY) == 1.0
    assert rec.freshness_score("2026-12-20", TODAY) == 0.0
    assert rec.freshness_score("2027-01-15", TODAY) == 0.0
    assert rec.freshness_score("TBA", TODAY) == 0.0
    assert rec.freshness_score("", TODAY) == 0.0
    half = rec.freshness_score("2026-11-19", TODAY)
    assert 0.49 <= half <= 0.51

    assert rec.is_new("2026-12-19", TODAY) is True
    assert rec.is_new("2026-12-01", TODAY) is True
    assert rec.is_new("2026-11-28", TODAY) is True  # exactly 21 days
    assert rec.is_new("2026-11-27", TODAY) is False  # 22 days
    assert rec.is_new("2026-12-20", TODAY) is False
    assert rec.is_new("2027-01-10", TODAY) is False
    assert rec.is_new("TBA", TODAY) is False
    assert rec.is_new("", TODAY) is False

    # Unreleased film must not masquerade as a hidden gem
    future_gem = _movie(99, "Future Gem", release_date="2026-12-25", va=8.8, vc=500, pop=1.0)
    assert rec.is_hidden_gem(future_gem, popularity_cap=10.0, today=TODAY) is False


def test_calibrated_mmr_select_filters_future_pre2000_and_tba_candidates() -> None:
    cands = [
        _movie(1, "Future Blockbuster", release_date="2026-12-24", pop=1.0),
        _movie(2, "Pre-2000 Classic", release_date="1999-12-31", pop=1.0),
        _movie(3, "TBA Release", release_date="TBA", year=2026, pop=1.0),
        _movie(4, "Valid Modern A", release_date="2024-03-01", genres=["Comedy"], moods=["comedy"], pop=5.0),
        _movie(5, "Valid Modern B", release_date="2023-08-10", genres=["Thriller"], moods=["thriller"], pop=6.0),
    ]
    scores = {1: 99.0, 2: 98.0, 3: 97.0, 4: 1.5, 5: 1.4}
    picked = rec.calibrated_mmr_select(cands, scores, k=5, explore_slots=2, today=TODAY)
    assert set(picked) == {4, 5}
    assert rec.calibrated_mmr_select(cands[:3], scores, k=3, today=TODAY) == []


def test_build_profile_context_skips_unreleased_and_zeroes_future_freshness() -> None:
    valid_pos = _movie(1, "Valid Fav", release_date="2024-05-01", genres=["Thriller"], moods=["thriller"], director="Sesh")
    future_pos = _movie(2, "Future Fake", release_date="2026-12-25", genres=["Horror"], moods=["horror"], director="FutureDir")
    future_neg = _movie(3, "Future Neg", release_date="2027-01-01", genres=["Romance"], moods=["romance"])
    ctx = rec.build_profile_context(
        ratings={1: (5, 0.0), 2: (5, 0.0), 3: (1, 0.0)},
        likes={2},
        watched=set(),
        ignored={3},
        item_by_id={1: valid_pos, 2: future_pos, 3: future_neg},
        today=TODAY,
    )
    assert [a["id"] for a, _ in ctx["pos_anchors"]] == [1]
    assert ctx["neg_anchors"] == []
    assert "futuredir" not in ctx["dir_w"]
    assert ctx["has_personal_anchors"] is True

    future_cand = _movie(99, "Stale Cached Future", release_date="2026-12-24", freshness=1.0)
    fv = rec.build_feature_vector(future_cand, ctx)
    assert float(fv[22]) == 0.0


def test_stage0_personal_anchors_dominate_generic_blockbuster_priors() -> None:
    fav = _movie(
        1,
        "Anchor Thriller",
        release_date="2022-04-10",
        lang="te",
        genres=["Thriller", "Mystery"],
        moods=["thriller", "edge_of_seat"],
        director="Venkat Ramji",
        cast="Adivi Sesh, Regina",
        va=7.6,
        vc=200,
    )
    tailored_match = _movie(
        10,
        "Tailored Cousin",
        release_date="2021-07-01",
        lang="te",
        genres=["Thriller", "Mystery"],
        moods=["thriller", "edge_of_seat"],
        director="Venkat Ramji",
        cast="Adivi Sesh",
        va=6.8,
        vc=120,
        pop=4.0,
        freshness=0.0,
        platforms=[],
        fan_score=58,
    )
    subtle_match = _movie(
        11,
        "Subtle Genre Match",
        release_date="2023-01-15",
        lang="te",
        genres=["Thriller"],
        moods=["thriller"],
        va=6.7,
        vc=80,
        pop=5.0,
        freshness=0.0,
        platforms=[],
        fan_score=55,
    )
    unrelated_blockbuster = _movie(
        12,
        "Generic Fresh Blockbuster",
        release_date="2026-12-18",
        lang="en",
        genres=["Romance", "Comedy"],
        moods=["romance", "comedy"],
        director="Other Dir",
        cast="Other Star",
        va=8.9,
        vc=20000,
        pop=180.0,
        freshness=1.0,
        platforms=["Netflix"],
        fan_score=96,
    )
    ctx = rec.build_profile_context(
        ratings={1: (5, 0.0)},
        likes=set(),
        watched=set(),
        ignored=set(),
        item_by_id={1: fav},
        launches={"Netflix": 5},
        today=TODAY,
    )
    fv_tailored = rec.build_feature_vector(tailored_match, ctx)
    fv_subtle = rec.build_feature_vector(subtle_match, ctx)
    fv_generic = rec.build_feature_vector(unrelated_blockbuster, ctx)

    s_tailored = rec.score_stage0_features(fv_tailored)
    s_subtle = rec.score_stage0_features(fv_subtle)
    s_generic = rec.score_stage0_features(fv_generic)
    assert s_tailored > s_subtle > s_generic

    st_tailored = rec.score_stage0_features(fv_tailored, has_pos_anchors=True)
    st_subtle = rec.score_stage0_features(fv_subtle, has_pos_anchors=True)
    st_generic = rec.score_stage0_features(fv_generic, has_pos_anchors=True)
    assert st_tailored > st_subtle > st_generic
    assert (st_tailored - st_generic) > (s_tailored - s_generic)

    # Cold-start (no personal anchors) still rewards higher Bayesian quality
    empty_ctx = rec.build_profile_context(
        ratings={}, likes=set(), watched=set(), ignored=set(), item_by_id={}, today=TODAY
    )
    assert empty_ctx["has_personal_anchors"] is False
    cold_hi = rec.score_stage0_features(rec.build_feature_vector(unrelated_blockbuster, empty_ctx), has_pos_anchors=False)
    cold_lo = rec.score_stage0_features(rec.build_feature_vector(subtle_match, empty_ctx), has_pos_anchors=False)
    assert cold_hi > cold_lo


def test_genre_expansion_rejects_future_and_unreleased_titles() -> None:
    future = _movie(501, "Future Horror", release_date="2026-12-25", lang="te", genre_ids=[27], va=9.0, vc=500)
    tba = _movie(502, "TBA Horror", release_date="TBA", year=2026, lang="te", genre_ids=[27], va=9.0, vc=500)
    valid = _movie(503, "Released Horror", release_date="2024-10-31", lang="te", genre_ids=[27], va=7.8, vc=300)

    assert ge.passes_rating_gate(future, {"imdb_rating": 9.5, "mentions": 20}, relaxed=True, today=TODAY) is False
    assert ge.passes_rating_gate(future, {"imdb_rating": 9.5, "mentions": 20}, relaxed=False, today=TODAY) is False
    assert ge.passes_rating_gate(tba, {"imdb_rating": 9.5, "mentions": 20}, relaxed=True, today=TODAY) is False
    assert ge.passes_rating_gate(valid, None, today=TODAY) is True

    counts = ge.count_by_genre_language([future, tba, valid], today=TODAY)
    assert counts["Horror"]["te"] == 1
    assert counts["Horror"]["total"] == 1

    # Also block future dates during expand_genres discovery & post-enrich re-gating
    flipped = _movie(504, "Enrich Flips Future", release_date="2024-09-01", lang="te", genre_ids=[27], va=8.0, vc=200)
    new_movies, _ = ge.expand_genres(
        existing_movies=[],
        discover_fn=lambda **kw: [future, tba, valid, flipped],
        search_fn=lambda *a: None,
        enrich_fn=lambda cands, req: [
            {**c, "release_date": "2026-12-30"} if c["id"] == 504 else c for c in cands
        ],
        target=5,
        genres=["Horror"],
        today=TODAY,
    )
    assert [m["id"] for m in new_movies] == [503]


def test_social_pulse_does_not_boost_future_or_missing_dates_as_fresh() -> None:
    future_pulse = sp.compute_social_pulse(
        {"title": "Future Unknown Film", "release_date": "2026-12-25", "original_language": "te", "vote_average": 0.0, "vote_count": 0, "popularity": 40.0, "genre_ids": [28]},
        today=TODAY,
    )
    released_pulse = sp.compute_social_pulse(
        {"title": "Future Unknown Film", "release_date": "2026-12-10", "original_language": "te", "vote_average": 0.0, "vote_count": 0, "popularity": 40.0, "genre_ids": [28]},
        today=TODAY,
    )
    missing_pulse = sp.compute_social_pulse(
        {"title": "Missing Date Film", "release_date": "", "original_language": "te", "vote_average": 0.0, "vote_count": 0, "popularity": 40.0, "genre_ids": [28]},
        today=TODAY,
    )
    assert future_pulse["buzz_source"] == "unavailable"
    assert future_pulse["x_buzz"] is None
    assert future_pulse["social_score"] is None
    assert "Trending" not in future_pulse["badge"]

    assert released_pulse["buzz_source"] == "unavailable"
    assert released_pulse["x_buzz"] is None
    assert released_pulse["social_score"] is None
    assert "Trending" in released_pulse["badge"]

    assert missing_pulse["buzz_source"] == "unavailable"
    assert missing_pulse["x_buzz"] is None
    assert missing_pulse["social_score"] is None
    assert missing_pulse["match_pct"] == future_pulse["match_pct"]
    assert "Trending" not in missing_pulse["badge"]
