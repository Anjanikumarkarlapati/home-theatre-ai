"""Tests for the Muse Serendipity Personal Taste Agent."""

from __future__ import annotations

import sys
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from recsys_models import PersonalRecSysPipeline, compute_muse_discoveries

TODAY = date(2026, 12, 20)


def _make_catalog() -> list[dict]:
    future_date = (TODAY + timedelta(days=30)).isoformat()
    return [
        # Dominant user history: Telugu Drama (3 anchor movies)
        {
            "id": 101,
            "title": "Telugu Drama Anchor 1",
            "lang_code": "te",
            "genres": ["Drama"],
            "moods": ["intense", "emotional"],
            "director": "Dir A",
            "keywords": ["redemption", "twist"],
            "release_date": "2023-04-10",
            "vote_average": 8.4,
            "vote_count": 900,
        },
        {
            "id": 102,
            "title": "Telugu Drama Anchor 2",
            "lang_code": "te",
            "genres": ["Drama"],
            "moods": ["emotional"],
            "director": "Dir B",
            "keywords": ["family", "redemption"],
            "release_date": "2022-07-15",
            "vote_average": 8.2,
            "vote_count": 700,
        },
        {
            "id": 103,
            "title": "Telugu Drama Anchor 3",
            "lang_code": "te",
            "genres": ["Drama"],
            "moods": ["intense"],
            "director": "Dir C",
            "keywords": ["twist"],
            "release_date": "2024-01-20",
            "vote_average": 8.1,
            "vote_count": 650,
        },
        # Interacted / negative items that MUST NEVER leak
        {
            "id": 201,
            "title": "Watched Hindi Thriller",
            "lang_code": "hi",
            "genres": ["Thriller"],
            "moods": ["intense"],
            "release_date": "2023-09-01",
            "vote_average": 8.8,
            "vote_count": 1200,
        },
        {
            "id": 202,
            "title": "Disliked English Sci-Fi",
            "lang_code": "en",
            "genres": ["Sci-Fi"],
            "moods": ["mind-bending"],
            "release_date": "2024-03-11",
            "vote_average": 8.9,
            "vote_count": 1400,
        },
        {
            "id": 203,
            "title": "Skipped Korean Mystery",
            "lang_code": "hi",
            "genres": ["Mystery"],
            "moods": ["intense"],
            "release_date": "2021-10-05",
            "vote_average": 8.7,
            "vote_count": 1000,
        },
        # Same echo-chamber Telugu Drama (lower novelty)
        {
            "id": 301,
            "title": "Another Telugu Drama",
            "lang_code": "te",
            "genres": ["Drama"],
            "moods": ["emotional"],
            "release_date": "2024-05-05",
            "vote_average": 7.6,
            "vote_count": 300,
        },
        # Cross-language / cross-genre high-craft bridges (high novelty + DNA bridge)
        {
            "id": 401,
            "title": "Hindi Neo-Noir Thriller",
            "lang_code": "hi",
            "genres": ["Thriller", "Crime"],
            "moods": ["intense"],
            "director": "Dir A",
            "keywords": ["twist", "redemption"],
            "release_date": "2023-11-12",
            "vote_average": 8.5,
            "vote_count": 1100,
        },
        {
            "id": 402,
            "title": "English Sci-Fi Mystery",
            "lang_code": "en",
            "genres": ["Sci-Fi", "Mystery"],
            "moods": ["intense"],
            "keywords": ["twist"],
            "release_date": "2024-02-18",
            "vote_average": 8.6,
            "vote_count": 1800,
        },
        {
            "id": 403,
            "title": "Telugu Dark Comedy",
            "lang_code": "te",
            "genres": ["Comedy", "Crime"],
            "moods": ["intense"],
            "keywords": ["twist"],
            "release_date": "2024-06-01",
            "vote_average": 8.0,
            "vote_count": 500,
        },
        {
            "id": 404,
            "title": "Hindi Warm Slice of Life",
            "lang_code": "hi",
            "genres": ["Comedy"],
            "moods": ["emotional"],
            "keywords": ["family"],
            "release_date": "2023-08-22",
            "vote_average": 8.1,
            "vote_count": 620,
        },
        # Hard safety floor traps: pre-2000 and unreleased future
        {
            "id": 9001,
            "title": "Classic 1994",
            "lang_code": "en",
            "genres": ["Thriller"],
            "moods": ["intense"],
            "release_date": "1994-09-23",
            "vote_average": 9.5,
            "vote_count": 5000,
        },
        {
            "id": 9002,
            "title": "Unreleased Future",
            "lang_code": "hi",
            "genres": ["Sci-Fi"],
            "moods": ["intense"],
            "release_date": future_date,
            "vote_average": 9.6,
            "vote_count": 2000,
        },
    ]


def test_muse_zero_leakage_no_hallucination_and_safety_floors() -> None:
    catalog = _make_catalog()
    valid_ids = {m["id"] for m in catalog}
    events = [
        {"itemId": 101, "type": "rate", "value": 5, "ts": 100},
        {"itemId": 102, "type": "like", "ts": 200},
        {"itemId": 103, "type": "rate", "value": 5, "ts": 300},
        {"itemId": 201, "type": "watch", "ts": 400},
        {"itemId": 202, "type": "dislike", "ts": 500},
        {"itemId": 203, "type": "skip", "ts": 600},
    ]
    interacted_ids = {101, 102, 103, 201, 202, 203}

    picks = compute_muse_discoveries(catalog, events, ranked_items=[], top_k=6, today=TODAY)
    assert len(picks) > 0
    picked_ids = {p["tmdb_id"] for p in picks}

    assert picked_ids.issubset(valid_ids)
    assert picked_ids.isdisjoint(interacted_ids)
    assert 9001 not in picked_ids
    assert 9002 not in picked_ids

    for pick in picks:
        assert pick["year"] is None or pick["year"] >= 2000
        assert isinstance(pick["muse_reason"], str) and len(pick["muse_reason"]) > 10


def test_muse_surfaces_cross_genre_and_cross_language_bridges() -> None:
    catalog = _make_catalog()
    events = [
        {"itemId": 101, "type": "rate", "value": 5, "ts": 100},
        {"itemId": 102, "type": "rate", "value": 5, "ts": 200},
        {"itemId": 103, "type": "rate", "value": 5, "ts": 300},
    ]
    picks = compute_muse_discoveries(catalog, events, ranked_items=[], top_k=4, today=TODAY)
    assert len(picks) == 4

    picked_langs = {p["lang_code"] for p in picks}
    assert "hi" in picked_langs
    assert "en" in picked_langs

    # Top pick should NOT be the same echo-chamber Telugu Drama (301)
    assert picks[0]["tmdb_id"] in {401, 402, 403, 404}
    assert picks[0]["anchor_tmdb_id"] in {101, 102, 103}
    assert picks[0]["novelty_score"] > 0.5


def test_pipeline_recommend_includes_muse_discoveries() -> None:
    catalog = _make_catalog()
    events = [
        {"itemId": 101, "type": "rate", "value": 5, "ts": 100},
        {"itemId": 102, "type": "like", "ts": 200},
        {"itemId": 103, "type": "rate", "value": 4, "ts": 300},
    ]
    pipe = PersonalRecSysPipeline()
    res = pipe.recommend("primary", events, catalog, top_k=5, today=TODAY)
    assert "muse_discoveries" in res
    assert isinstance(res["muse_discoveries"], list)
    assert len(res["muse_discoveries"]) > 0
    for pick in res["muse_discoveries"]:
        assert pick["tmdb_id"] not in {101, 102, 103, 9001, 9002}

    # Empty catalog also returns muse_discoveries key cleanly
    empty_res = pipe.recommend("primary", events, [], top_k=5, today=TODAY)
    assert empty_res["muse_discoveries"] == []
