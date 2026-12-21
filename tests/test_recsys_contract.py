"""Tests for shared/recsys_contract.json and recsys_contract.py parity."""

from __future__ import annotations

from pathlib import Path
import json

from recsys_contract import CONTRACT, load_contract


def test_contract_schema_and_invariants() -> None:
    data = load_contract()
    assert data == CONTRACT
    assert data["primary_profile_id"] == "primary"
    assert data["min_release_year"] == 2000
    assert data["preview_debounce_ms"] == 400
    assert data["dwell_impression_ms"] == 1500
    assert data["recency_half_life_days_long"] == 180
    assert data["recency_half_life_days_short"] == 45
    assert data["local_event_ring_capacity"] == 2000
    assert data["local_event_ring_hard_cap"] == 5000

    expected_surfaces = {
        "home",
        "muse",
        "continue_watching",
        "weeknight_sub2h",
        "trending_velocity",
        "because_you_watched",
    }
    assert expected_surfaces.issubset(set(data["surface_configs"].keys()))
    assert data["surface_configs"]["weeknight_sub2h"]["strict_max_runtime"] == 120


def test_contract_file_is_valid_json() -> None:
    raw = json.loads((Path(__file__).resolve().parents[1] / "shared" / "recsys_contract.json").read_text("utf-8"))
    assert raw["primary_profile_id"] == "primary"
