from __future__ import annotations

from datetime import date

from tools.export_web_catalog import classify_ott_arrivals_and_upcoming, _ensure_movie_fields


def test_new_arrivals_excludes_theatrical_only_and_routes_to_upcoming_ott():
    build_day = date(2026, 12, 26)
    live_ott = _ensure_movie_fields(
        {
            "id": 693134,
            "title": "Dune: Part Two",
            "release_date": "2024-03-01",
            "original_language": "en",
            "platforms": ["Netflix"],
            "is_new": True,
            "ott_first_seen_at": "2026-12-20",
            "collection_id": 726871,
            "collection_name": "Dune Collection",
            "score": "8.2",
        },
        0.81,
        build_day,
    )
    theater_only = _ensure_movie_fields(
        {
            "id": 1170608,
            "title": "Dune: Part Three",
            "release_date": "2026-12-18",
            "original_language": "en",
            "platforms": [],
            "is_new": True,
            "score": "7.9",
        },
        0.74,
        build_day,
    )

    assert live_ott["is_ott_available"] is True
    assert live_ott["collection_id"] == 726871
    assert live_ott["collection_name"] == "Dune Collection"
    assert theater_only["is_ott_available"] is False

    new_arrivals, upcoming_ott = classify_ott_arrivals_and_upcoming([live_ott, theater_only], build_day)
    assert 693134 in new_arrivals
    assert 1170608 not in new_arrivals
    assert 1170608 in upcoming_ott
    assert 693134 not in upcoming_ott
