"""Tests for 24h vs 7d trending velocity snapshots and ranking."""

from __future__ import annotations

from pathlib import Path

from social_pulse import compute_velocity, update_mention_snapshot


def test_multi_day_snapshot_computes_rising_and_falling_velocity(tmp_path: Path) -> None:
    snap = tmp_path / "mentions.json"
    update_mention_snapshot(snap, "2026-12-19", {"Movie A": 2, "Movie B": 12})
    history = update_mention_snapshot(snap, "2026-12-20", {"Movie A": 3, "Movie B": 10})
    hist_a = [day.get("Movie A", 0) for day in history.values()]
    hist_b = [day.get("Movie B", 0) for day in history.values()]

    vel_a = compute_velocity(18, hist_a)
    vel_b = compute_velocity(1, hist_b)

    assert vel_a["badge"] == "rising"
    assert vel_a["velocity_score"] > vel_b["velocity_score"]
    assert vel_b["badge"] == "falling"


def test_compute_velocity_handles_zero_baseline_safely() -> None:
    res = compute_velocity(5, [0, 0, 0], rank_delta=2)
    assert res["velocity_score"] > 0.0
    assert res["badge"] in {"rising", "steady"}
    assert res["rank_delta"] == 2
