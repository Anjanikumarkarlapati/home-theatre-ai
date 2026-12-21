"""Tests for social_pulse buzz_source provenance and 24h vs 7d trending velocity."""

from __future__ import annotations

from pathlib import Path
import json

from social_pulse import compute_social_pulse, compute_velocity, update_mention_snapshot


def test_compute_velocity_rising_falling_and_steady() -> None:
    rising = compute_velocity(18, [3, 3, 3, 3, 3, 3, 3], rank_delta=8)
    assert rising["badge"] == "rising"
    assert rising["rank_delta"] == 8
    assert rising["velocity_score"] == 6.0

    falling = compute_velocity(1, [10, 10, 10, 10, 10, 10, 10], rank_delta=-7)
    assert falling["badge"] == "falling"
    assert falling["rank_delta"] == -7
    assert falling["velocity_score"] == 0.1

    steady = compute_velocity(3, [3, 3, 3, 3, 3, 3, 3], rank_delta=0)
    assert steady["badge"] == "steady"
    assert steady["rank_delta"] == 0
    assert steady["velocity_score"] == 1.0

    empty = compute_velocity(5, [])
    assert empty == {"velocity_score": None, "rank_delta": None, "badge": None}


def test_update_mention_snapshot_persists_rolling_history(tmp_path: Path) -> None:
    snap_path = tmp_path / "social_history.json"
    out = update_mention_snapshot(
        snap_path,
        "2026-12-21",
        {"Kalki 2898 AD": 14, "Hi Nanna": 4, "Bad Negative": -3},
    )
    assert snap_path.exists()
    saved = json.loads(snap_path.read_text("utf-8"))
    assert "2026-12-21" in saved
    assert out == saved
    assert saved["2026-12-21"]["Kalki 2898 AD"] == 14
    assert saved["2026-12-21"]["Hi Nanna"] == 4
    assert saved["2026-12-21"]["Bad Negative"] == 0


def test_compute_social_pulse_honest_provenance() -> None:
    base_movie = {
        "title": "Unknown Indie Film",
        "original_language": "te",
        "vote_average": 7.6,
        "vote_count": 120,
        "popularity": 45.0,
        "release_date": "2026-10-01",
        "genre_ids": [53],
    }
    unavailable = compute_social_pulse(base_movie, {}, today="2026-12-21")
    assert unavailable["buzz_source"] == "unavailable"
    assert unavailable["x_buzz"] is None
    assert unavailable["ig_buzz"] is None
    assert unavailable["reddit_wom"] is None
    assert unavailable["social_score"] is None
    assert unavailable["velocity_score"] is None

    live = compute_social_pulse(
        base_movie,
        {"unknownindiefilm": 6},
        today="2026-12-21",
        history_7d=[1, 1, 2, 1, 1, 2, 1],
    )
    assert live["buzz_source"] == "live"
    assert live["reddit_wom"] is not None
    assert live["x_buzz"] is None
    assert live["ig_buzz"] is None
    assert live["trend_badge"] == "rising"
    assert live["velocity_score"] > 1.35

    curated = compute_social_pulse(
        {**base_movie, "title": "Athadu"},
        {},
        today="2026-12-21",
    )
    assert curated["buzz_source"] == "curated"
    assert curated["x_buzz"] is not None and curated["ig_buzz"] is not None and curated["reddit_wom"] is not None
