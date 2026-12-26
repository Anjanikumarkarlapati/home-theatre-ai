"""Unit tests for daily OTT freshness tracking and New This Week · Telugu & Dubbed pipeline."""

from __future__ import annotations

from datetime import date, datetime, timezone
from pathlib import Path

from ott_freshness import (
    build_new_this_week_ott,
    has_verified_telugu_dub,
    is_telugu_or_dub,
    ist_today,
    load_ott_seen_dates,
    save_ott_seen_dates,
    stamp_ott_first_seen,
)


def _movie(mid: int, title: str, **overrides):
    base = {
        "id": mid,
        "title": title,
        "release_date": "2026-12-24",
        "year": "2026",
        "is_released": True,
        "original_language": "te",
        "lang_code": "te",
        "platforms": ["Netflix"],
        "actions": [
            {
                "platform": "Netflix",
                "launch_url": f"https://www.netflix.com/in/title/{mid}",
                "is_direct": True,
            }
        ],
        "vote_average": 7.4,
        "vote_count": 200,
    }
    base.update(overrides)
    return base


def test_ist_today_rolls_over_at_1830_utc():
    assert ist_today(datetime(2026, 12, 25, 18, 29, tzinfo=timezone.utc)) == date(2026, 12, 25)
    assert ist_today(datetime(2026, 12, 25, 18, 30, tzinfo=timezone.utc)) == date(2026, 12, 26)


def test_stamp_ott_first_seen_bootstrap_vs_daily_refresh(tmp_path: Path):
    build_day = date(2026, 12, 26)
    old_film = _movie(101, "Old Classic", release_date="2023-05-10", year="2023")
    state = {"initialized_on": "", "items": {}}

    # Bootstrap anchors conservatively to release_date, never faking today's date
    stamp_ott_first_seen([old_film], state, build_day)
    assert state["initialized_on"] == "2026-12-26"
    assert old_film["ott_first_seen_at"] == "2023-05-10"
    assert old_film["ott_verified_at"] == "2026-12-26"

    state_file = tmp_path / "ott_seen_dates.json"
    save_ott_seen_dates(state_file, state)
    loaded = load_ott_seen_dates(state_file)
    assert loaded["initialized_on"] == "2026-12-26"

    # Next day, an older theatrical movie landing on OTT gets stamped as today's drop
    next_day = date(2026, 12, 27)
    new_ott_drop = _movie(202, "Late OTT Drop", release_date="2026-10-15", year="2026", platforms=["aha"])
    old_with_new_plat = _movie(101, "Old Classic", release_date="2023-05-10", year="2023", platforms=["Netflix", "Prime Video"])
    stamp_ott_first_seen([old_with_new_plat, new_ott_drop], loaded, next_day)

    assert new_ott_drop["ott_first_seen_at"] == "2026-12-27"
    assert old_with_new_plat["ott_first_seen_at"] == "2023-05-10"
    assert old_with_new_plat["ott_platform_added_at"] == "2026-12-27"


def test_has_verified_telugu_dub_and_scope():
    assert has_verified_telugu_dub(_movie(1, "Te Orig", original_language="te")) is False
    assert is_telugu_or_dub(_movie(1, "Te Orig", original_language="te")) is True

    valid_dub = _movie(2, "Ml Dub", original_language="ml", lang_code="ml", is_dub=True, dub_lang="te")
    assert has_verified_telugu_dub(valid_dub) is True
    assert is_telugu_or_dub(valid_dub) is True

    en_dub = _movie(
        3,
        "Hollywood Dub",
        original_language="en",
        lang_code="en",
        is_dub=True,
        dub_lang="te",
        categories=["telugu_dubbed"],
    )
    assert has_verified_telugu_dub(en_dub) is True

    untagged_en = _movie(4, "Titanic", original_language="en", lang_code="en", is_dub=False, categories=[])
    assert has_verified_telugu_dub(untagged_en) is False
    assert is_telugu_or_dub(untagged_en) is False


def test_build_new_this_week_ott_strict_window_dedupe_and_safety():
    today = date(2026, 12, 26)
    movies = [
        _movie(10, "Today Te Release", release_date="2026-12-26"),
        _movie(11, "Today Ott Drop", release_date="2026-11-01", ott_first_seen_at="2026-12-26"),
        _movie(12, "Week Dub Release", release_date="2026-12-22", original_language="ta", lang_code="ta", is_dub=True, dub_lang="te"),
        _movie(13, "No OTT Platform", release_date="2026-12-26", platforms=[], actions=[]),
        _movie(
            14,
            "Insecure Action URL",
            release_date="2026-12-26",
            actions=[{"platform": "Netflix", "launch_url": "http://www.netflix.com/in/title/14"}],
        ),
        _movie(15, "Future Theatrical", release_date="2026-12-30"),
        _movie(16, "Old Classic Pre2000", release_date="1999-05-01", year="1999"),
        _movie(17, "Random English", release_date="2026-12-26", original_language="en", lang_code="en"),
        # Duplicate real TMDB vs synthetic Wikipedia entry
        _movie(1496785, "Aadarsha Kutumbam House No 47", release_date="2026-12-24"),
        _movie(9000041, "Aadarsha Kutumbam House No 4", release_date="2026-12-24"),
    ]

    items, today_ids, fallback_used, meta = build_new_this_week_ott(movies, today)
    ids = [m["id"] for m in items]

    assert fallback_used is False
    assert set(today_ids) == {10, 11}
    assert ids[:2] == [10, 11] or ids[:2] == [11, 10]
    assert 12 in ids
    assert 1496785 in ids
    assert 9000041 not in ids  # synthetic dup collapsed
    for bad_id in (13, 14, 15, 16, 17):
        assert bad_id not in ids
    assert meta["ott_verified_count"] == 4
    assert meta["today_count"] == 2
    assert meta["dubbed_count"] == 1
    assert meta["fallback_used"] is False


def test_build_new_this_week_fallback_never_fakes_today_flags():
    today = date(2026, 12, 26)
    movies = [
        _movie(i, f"Recent Title {i}", release_date=f"2026-11-{10 + i:02d}", ott_first_seen_at=f"2026-11-{10 + i:02d}")
        for i in range(1, 15)
    ]
    items, today_ids, fallback_used, meta = build_new_this_week_ott(movies, today)

    assert fallback_used is True
    assert today_ids == []
    assert len(items) == 12
    assert meta["fallback_used"] is True
    assert meta["today_count"] == 0
    for m in items:
        assert m["is_released_today"] is False
        assert m["ott_added_today"] is False
        assert m["is_released_this_week"] is False
        assert m["ott_added_this_week"] is False


def test_generate_feed_places_new_this_week_before_continue_watching():
    src = Path(__file__).resolve().parents[1].joinpath("generate_feed.py").read_text(encoding="utf-8")
    idx_ntw = src.find('id="section-new_this_week"')
    idx_cw = src.find('id="section-continue_watching"')
    assert idx_ntw != -1, "generate_feed.py missing #section-new_this_week"
    assert idx_cw != -1, "generate_feed.py missing #section-continue_watching"
    assert idx_ntw < idx_cw, "#section-new_this_week must appear before #section-continue_watching"
