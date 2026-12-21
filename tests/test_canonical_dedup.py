"""Tests for canonical dubbed-vs-original deduplication and remake year guard."""

from __future__ import annotations

from recommender import canonical_entity_id, dedupe_canonical_entities, normalize_canonical_title


def test_dub_variants_collapse_while_remakes_remain_distinct() -> None:
    assert normalize_canonical_title("Kalki 2898 AD (Hindi Dub)") == "kalki 2898 ad"
    assert normalize_canonical_title("Kalki 2898 AD - Telugu Version") == "kalki 2898 ad"

    movies = [
        {"id": 10, "title": "Kalki 2898 AD", "year": "2024", "lang_code": "te", "is_dub": False, "bayesian_quality": 0.85},
        {"id": 11, "title": "Kalki 2898 AD (Hindi)", "year": "2024", "lang_code": "hi", "is_dub": True, "bayesian_quality": 0.82},
        {"id": 20, "title": "Don", "year": "2006", "lang_code": "hi", "is_dub": False, "bayesian_quality": 0.80},
        {"id": 21, "title": "Don", "year": "2022", "lang_code": "ta", "is_dub": False, "bayesian_quality": 0.78},
    ]

    assert canonical_entity_id(movies[0]) == canonical_entity_id(movies[1])
    assert canonical_entity_id(movies[2]) != canonical_entity_id(movies[3])

    deduped = dedupe_canonical_entities(movies, preferred_lang="te")
    assert len(deduped) == 3
    kalki = next(m for m in deduped if m["id"] == 10)
    assert kalki["audio_langs"] == ["hi", "te"]
    assert {m["id"] for m in deduped} == {10, 20, 21}
