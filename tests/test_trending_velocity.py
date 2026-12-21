"""Tests for 24h vs 7d trending velocity snapshots and ranking."""

from __future__ import annotations

from pathlib import Path

from social_pulse import compute_velocity, update_mention_snapshot


def test_multi_day_snapshot_computes_rising_and_falling_velocity(tmp_path: Path) -> None:
    snap = tmp_path / "mentions.json"
    update_mention_snapshot(snap, {"Movie A": 2, "Movie B": 12}, snapshot_day="2026-12-19")
    update_mention_snapshot(snap, {"Movie A": 3, "Movie B": 10}, snapshot_day="2026-12-20")
    vel = update_mention_snapshot(snap, {"Movie A": 18, "Movie B": 1}, snapshot_day="2026-12-21")

    assert vel["Movie A"]["trend_badge"] == "rising"
    assert vel["Movie A"]["velocity_score"] > vel["Movie B"]["velocity_score"]
    assert vel["Movie B"]["trend_badge"] == "falling"


def test_compute_velocity_handles_zero_baseline_safely() -> None:
    res = compute_velocity(mentions_24h=5, mentions_7d_avg=0.0, prev_rank=None, curr_rank=1)
    assert res["velocity_score"] > 0.0
    assert res["trend_badge"] in {"rising", "steady"}
