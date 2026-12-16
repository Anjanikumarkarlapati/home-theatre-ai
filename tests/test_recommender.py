"""Unit tests for the pure recommendation helpers (no network, no browser)."""

from __future__ import annotations

from datetime import date

from recommender import (
    detect_catalog_outliers,
    diverse_pick,
    freshness_score,
    interleave_rail_by_language,
    is_hidden_gem,
    is_new,
    is_valid_english_year,
    quality_score,
    rank_rail,
    similarity,
    why_text,
)

TODAY = date(2026, 12, 10)


def _movie(mid: int, mood: str, *, released: str = "2026-12-01", score: float = 0.0,
           genres: list[int] | None = None, platform: str = "") -> dict:
    movie = {
        "id": mid,
        "title": f"Title {mid}",
        "release_date": released,
        "genre_ids": genres or [53],
        "moods": [mood],
        "vote_average": 8.0,
        "popularity": 20.0,
        "social": {"bayesian": 7.5, "social_score": 80.0, "match_pct": 90, "badge": "Pick"},
        "_score": score,
    }
    if platform:
        movie["platforms"] = [platform]
        movie["ott_pick"] = {"platform": platform}
    return movie


def test_freshness_is_bounded_and_decays() -> None:
    assert freshness_score("2026-12-10", TODAY) == 1.0
    assert freshness_score("2026-12-11", TODAY) == 1.0  # upcoming counts as new
    half = freshness_score("2026-11-10", TODAY)  # 30 days
    quarter = freshness_score("2026-10-11", TODAY)  # 60 days
    assert 0.49 <= half <= 0.51
    assert quarter < half
    assert freshness_score("2005-08-10", TODAY) < 0.01
    assert freshness_score("", TODAY) == 0.0
    assert freshness_score(None, TODAY) == 0.0


def test_is_new_window_includes_upcoming_and_recent() -> None:
    assert is_new("2026-12-05", TODAY)
    assert is_new("2026-11-25", TODAY)  # 15 days
    assert not is_new("2026-11-01", TODAY)  # 39 days
    assert is_new("2027-01-10", TODAY)  # up to 90 days ahead
    assert not is_new("2027-06-01", TODAY)
    assert not is_new("not-a-date", TODAY)


def test_similarity_uses_genres_and_moods() -> None:
    a = _movie(1, "thriller", genres=[53, 80])
    b = _movie(2, "thriller", genres=[53, 80])
    c = _movie(3, "comedy", genres=[35])
    assert similarity(a, b) == 1.0
    assert similarity(a, c) == 0.0
    assert 0.0 < similarity(a, _movie(4, "thriller", genres=[53])) < 1.0


def test_diverse_pick_breaks_same_mood_run() -> None:
    thrillers = [_movie(i, "thriller", score=10 - i) for i in range(5)]
    comedy = _movie(99, "comedy", score=1.0)
    picked = diverse_pick(
        [*thrillers, comedy],
        limit=6,
        score_fn=lambda m: m["_score"],
        max_run=2,
    )
    assert picked[0]["moods"] == ["thriller"]
    assert picked[2]["moods"] == ["comedy"], "third pick should break the thriller run"


def test_diverse_pick_keeps_all_items_and_is_deterministic() -> None:
    items = [_movie(i, "thriller", score=float(i)) for i in range(4)]
    first = diverse_pick(items, None, score_fn=lambda m: m["_score"])
    second = diverse_pick(items, None, score_fn=lambda m: m["_score"])
    assert [m["id"] for m in first] == [m["id"] for m in second]
    assert {m["id"] for m in first} == {m["id"] for m in items}


def test_quality_score_rewards_freshness_all_else_equal() -> None:
    fresh = _movie(1, "thriller", released="2026-12-09")
    old = _movie(2, "thriller", released="2005-01-01")
    assert quality_score(fresh, TODAY) > quality_score(old, TODAY)


def test_why_text_explains_new_titles() -> None:
    text = why_text(_movie(1, "thriller", released="2026-12-09", platform="aha"), TODAY)
    assert "New this week" in text
    assert "aha" in text
    assert len(text) <= 88


def test_rank_rail_respects_limit() -> None:
    items = [_movie(i, "comedy", score=float(i)) for i in range(10)]
    ranked = rank_rail(items, 3, today=TODAY, score_fn=lambda m: m["_score"])
    assert len(ranked) == 3


def test_is_hidden_gem_gates() -> None:
    gem = {"vote_average": 8.1, "popularity": 3.0, "release_date": "2019-05-01"}
    assert is_hidden_gem(gem, popularity_cap=10.0, today="2026-12-13")
    # Too popular to be a gem.
    loud = {"vote_average": 7.2, "popularity": 120.0, "release_date": "2019-05-01"}
    assert not is_hidden_gem(loud, 10.0, today="2026-12-13")
    # Quality gate.
    weak = {"vote_average": 6.4, "popularity": 2.0, "release_date": "2019-05-01"}
    assert not is_hidden_gem(weak, 10.0, today="2026-12-13")
    # Fresh titles belong to the Just Added lane, not here.
    fresh = {"vote_average": 8.5, "popularity": 2.0, "release_date": "2026-12-10"}
    assert not is_hidden_gem(fresh, 10.0, today="2026-12-13")
    # Bayesian social score wins over raw vote_average.
    social = {
        "vote_average": 0.0,
        "popularity": 1.0,
        "release_date": "2018-02-02",
        "social": {"bayesian": 7.4},
    }
    assert is_hidden_gem(social, popularity_cap=5.0, today="2026-12-13")


def _lang_movie(mid: int, lang: str, score: float = 0.0) -> dict:
    return {"id": mid, "title": f"{lang} {mid}", "lang": lang, "_score": score}


def _bucket_by_lang(m: dict) -> str:
    return str(m.get("lang") or "")


def test_interleave_rail_leads_with_telugu_and_round_robins() -> None:
    # Hindi outnumbers Telugu 2:1, but Telugu must still lead the rail and no
    # language may run ahead of the others by more than one card.
    items = (
        [_lang_movie(1, "te", 9.0), _lang_movie(2, "te", 8.0), _lang_movie(3, "te", 7.0)]
        + [_lang_movie(i, "hi", 6.0) for i in range(10, 16)]
        + [_lang_movie(99, "en", 1.0)]
    )
    rail = interleave_rail_by_language(
        items, 9, bucket_fn=_bucket_by_lang, score_fn=lambda m: m["_score"]
    )
    langs = [m["lang"] for m in rail]
    assert langs[0] == "te"
    assert langs[1] == "hi"
    assert langs[2] == "en"
    # No language appears twice in a row while another has cards left.
    for i in range(1, len(langs)):
        if langs[i] == langs[i - 1]:
            remaining = set(langs[i:]) - {langs[i]}
            assert not remaining, f"language {langs[i]} ran ahead: {langs}"


def test_interleave_rail_respects_limit_and_skips_unknown_buckets() -> None:
    items = [_lang_movie(i, "te", float(i)) for i in range(5)]
    items += [_lang_movie(50 + i, "xx", 99.0) for i in range(3)]  # dubs / unknown
    rail = interleave_rail_by_language(
        items, 3, bucket_fn=_bucket_by_lang, score_fn=lambda m: m["_score"]
    )
    assert [m["lang"] for m in rail] == ["te", "te", "te"]
    assert all(m["lang"] != "xx" for m in rail)


def test_interleave_rail_single_language_keeps_ranking() -> None:
    items = [_lang_movie(i, "hi", float(i)) for i in range(6)]
    rail = interleave_rail_by_language(
        items, 4, bucket_fn=_bucket_by_lang, score_fn=lambda m: m["_score"]
    )
    assert [m["id"] for m in rail] == [5, 4, 3, 2]


def test_is_valid_english_year_and_outlier_segregation() -> None:
    assert is_valid_english_year({"id": 1, "title": "Definitely, Maybe", "lang_code": "en", "release_date": "2008-02-08"})
    assert not is_valid_english_year({"id": 2, "title": "Pulp Fiction", "lang_code": "en", "release_date": "1994-09-10"})
    assert not is_valid_english_year({"id": 3, "title": "No Year", "lang_code": "en", "release_date": ""})
    # Non-English titles are not filtered by the English >= 2000 rule.
    assert is_valid_english_year({"id": 4, "title": "Shiva", "lang_code": "te", "release_date": "1989-10-05"})

    clean, rejected = detect_catalog_outliers(
        [
            {"id": 10, "title": "Definitely, Maybe", "lang_code": "en", "release_date": "2008-02-08", "vote_average": 7.1, "vote_count": 1200},
            {"id": 11, "title": "Old English", "lang_code": "en", "release_date": "1995-09-22", "vote_average": 8.4, "vote_count": 5000},
            {"id": 12, "title": "Brigaded", "lang_code": "te", "release_date": "2025-01-01", "vote_average": 9.8, "vote_count": 2},
            {"id": 13, "title": "Dubbed Leak", "lang_code": "te", "release_date": "2024-01-01", "is_dub": True},
            {"id": 0, "title": ""},
        ]
    )
    assert [m["id"] for m in clean] == [10]
    assert [r["reason"] for r in rejected] == [
        "english_pre_2000",
        "invalid_rating_outlier",
        "language_dub_leak",
        "missing_id_or_title",
    ]
