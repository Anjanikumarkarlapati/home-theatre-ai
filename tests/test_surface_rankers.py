"""Tests for all 6 canonical surfaces in recommender.rank_surface."""

from __future__ import annotations

from recommender import rank_surface


def _sample_catalog() -> list[dict]:
    return [
        {"id": 1, "title": "Anchor Hit", "year": "2024", "release_date": "2024-06-01", "lang_code": "te", "runtime": 135, "genres": ["Thriller"], "director": "Dir A", "bayesian_quality": 0.9},
        {"id": 2, "title": "Disliked Pick", "year": "2024", "release_date": "2024-06-02", "lang_code": "te", "runtime": 100, "genres": ["Thriller"], "director": "Dir B", "bayesian_quality": 0.95},
        {"id": 3, "title": "Tight 105m Thriller", "year": "2024", "release_date": "2024-05-01", "lang_code": "te", "runtime": 105, "genres": ["Thriller"], "director": "Dir C", "bayesian_quality": 0.84, "social": {"velocity_score": 0.1, "rank_delta": 0}},
        {"id": 4, "title": "Long Rising Epic", "year": "2024", "release_date": "2024-07-01", "lang_code": "te", "runtime": 165, "genres": ["Drama"], "director": "Dir D", "bayesian_quality": 0.82, "social": {"velocity_score": 2.4, "rank_delta": 9}},
        {"id": 5, "title": "Null Runtime Film", "year": "2024", "release_date": "2024-07-02", "lang_code": "te", "runtime": None, "genres": ["Comedy"], "director": "Dir E", "bayesian_quality": 0.88},
        {"id": 6, "title": "Hindi Muse Gem", "year": "2024", "release_date": "2024-04-15", "lang_code": "hi", "runtime": 116, "genres": ["Thriller", "Mystery"], "director": "Dir F", "bayesian_quality": 0.87, "social": {"velocity_score": 1.6, "rank_delta": 4}},
        {"id": 7, "title": "Pre-2000 Classic", "year": "1997", "release_date": "1997-01-01", "lang_code": "te", "runtime": 110, "genres": ["Drama"], "director": "Dir G", "bayesian_quality": 0.99},
    ]


def test_weeknight_sub2h_strict_runtime_and_zero_disliked_leakage() -> None:
    cat = _sample_catalog()
    res = rank_surface("weeknight_sub2h", cat, {"disliked_ids": [2]}, today="2026-12-21")
    ids = [m["id"] for m in res]
    assert 3 in ids and 6 in ids
    assert 2 not in ids  # disliked
    assert 4 not in ids  # 165m > 120m
    assert 5 not in ids  # None runtime excluded
    assert 7 not in ids  # pre-2000 excluded


def test_trending_velocity_ranks_rising_first() -> None:
    cat = _sample_catalog()
    res = rank_surface("trending_velocity", cat, {"disliked_ids": [2]}, today="2026-12-21")
    assert res[0]["id"] == 4
    assert all(m["id"] != 7 for m in res)


def test_because_you_watched_empty_without_anchor() -> None:
    cat = _sample_catalog()
    assert rank_surface("because_you_watched", cat, {}, today="2026-12-21") == []
    res = rank_surface("because_you_watched", cat, {"anchor_id": 1, "disliked_ids": [2]}, today="2026-12-21")
    assert len(res) > 0
    assert all(m["id"] not in {1, 2, 7} for m in res)


def test_continue_watching_excludes_watched_and_disliked() -> None:
    cat = _sample_catalog()
    res = rank_surface(
        "continue_watching",
        cat,
        {"disliked_ids": [2], "watched_ids": [3]},
        in_progress_ids=[2, 3, 4, 6],
        today="2026-12-21",
    )
    assert [m["id"] for m in res] == [4, 6]
