from __future__ import annotations

from datetime import date

from tools.daily_taste_picks import (
    DAILY_TASTE_PICKS_LIMIT,
    compute_active_ist_festival,
    rank_daily_picks_for_profile,
)


def test_daily_picks_count_is_20_and_boosts_new_ott_releases():
    assert DAILY_TASTE_PICKS_LIMIT == 20
    catalog = [
        {
            "id": 1000 + i,
            "title": f"Movie {i}",
            "year": "2025",
            "lang_code": "te",
            "genres": ["Action", "Thriller"] if i % 2 == 0 else ["Comedy"],
            "moods": ["thriller"] if i % 2 == 0 else ["comedy"],
            "platforms": ["Netflix"],
            "is_released": True,
            "is_ott_available": True,
            "bayesian_quality": 0.72,
            "ott_first_seen_at": "2026-12-25" if i in (24, 25) else "2024-05-01",
            "is_new": i in (24, 25),
        }
        for i in range(30)
    ]
    picks = rank_daily_picks_for_profile(
        catalog,
        liked_genres={"thriller": 2.0, "action": 1.5},
        excluded_ids={1000},
        build_day=date(2026, 12, 26),
        limit=DAILY_TASTE_PICKS_LIMIT,
    )
    assert len(picks) == 20
    assert 1000 not in picks
    assert picks[0] == 1024
    assert 1025 in picks


def test_festivals_are_strictly_te_hi_eligible_including_devotional_windows():
    christmas = compute_active_ist_festival(date(2026, 12, 25))
    assert christmas is not None
    assert christmas["eligible_langs"] == ["te", "hi"]

    shivaratri = compute_active_ist_festival(date(2026, 2, 15))
    assert shivaratri is not None
    assert shivaratri["is_devotional"] is True
    assert shivaratri["eligible_langs"] == ["te", "hi"]

    sankranti = compute_active_ist_festival(date(2026, 1, 14))
    assert sankranti is not None
    assert sankranti["key"] == "sankranti"
