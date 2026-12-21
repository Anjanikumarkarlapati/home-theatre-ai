"""Tests for social_pulse buzz_source provenance and 24h vs 7d trending velocity."""

from __future__ import annotations

from pathlib import Path
import json

from social_pulse import compute_velocity, update_mention_snapshot


def test_compute_velocity_rising_falling_and_steady() -> None:
    rising = compute_velocity(mentions_24h=18, mentions_7d_avg=3.0, prev_rank=12, curr_rank=4)
    assert rising["trend_badge"] == "rising"
    assert rising["rank_delta"] == 8
    assert rising["velocity_score"] > 1.0

    falling = compute_velocity(mentions_24h=1, mentions_7d_avg=10.0, prev_rank=2, curr_rank=9)
    assert falling["trend_badge"] == "falling"
    assert falling["rank_delta"] == -7
    assert falling["velocity_score"] < 0.0

    steady = compute_velocity(mentions_24h=3, mentions_7d_avg=3.0, prev_rank=5, curr_rank=5)
    assert steady["trend_badge"] == "steady"
    assert steady["rank_delta"] == 0


def test_update_mention_snapshot_persists_rolling_history(tmp_path: Path) -> None:
    snap_path = tmp_path / "social_history.json"
    out = update_mention_snapshot(
        snap_path,
        {"Kalki 2898 AD": 14, "Hi Nanna": 4},
        snapshot_day="2026-12-21",
    )
    assert snap_path.exists()
    saved = json.loads(snap_path.read_text("utf-8"))
    assert "2026-12-21" in saved
    assert "Kalki 2898 AD" in out
    assert out["Kalki 2898 AD"]["velocity_score"] >= 0.0
