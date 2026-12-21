"""Tests for 24h vs 7d trending velocity snapshots and ranking."""

from __future__ import annotations

from pathlib import Path

from social_pulse import compute_velocity, update_mention_snapshot


def test_multi_day_snapshot_computes_rising_and_falling_velocity(tmp_path: Path) -> None:
    snap = tmp_path / "mentions.json"
    update_mention_snapshot(snap, "2026-12-19", {"Movie A": 2, "Movie B": 12}, keep_days=2)
    update_mention_snapshot(snap, "2026-12-20", {"Movie A": 3, "Movie B": 10}, keep_days=2)
    history = update_mention_snapshot(snap, "2026-12-21", {"Movie A": 18, "Movie B": 1}, keep_days=2)

    # Capped strictly to keep_days newest chronological keys
    assert list(history.keys()) == ["2026-12-20", "2026-12-21"]

    vel_a = compute_velocity(history["2026-12-21"]["Movie A"], [history["2026-12-20"]["Movie A"], 2])
    vel_b = compute_velocity(history["2026-12-21"]["Movie B"], [history["2026-12-20"]["Movie B"], 12])

    assert vel_a["badge"] == "rising"
    assert vel_b["badge"] == "falling"
    assert vel_a["velocity_score"] > vel_b["velocity_score"]


def test_compute_velocity_handles_zero_baseline_safely() -> None:
    spike = compute_velocity(5, [0, 0, 0], rank_delta=2)
    assert spike["velocity_score"] == 5.0
    assert spike["badge"] == "rising"
    assert spike["rank_delta"] == 2

    quiet = compute_velocity(2, [0, 0, 0], rank_delta=None)
    assert quiet["velocity_score"] == 0.0
    assert quiet["badge"] is None
