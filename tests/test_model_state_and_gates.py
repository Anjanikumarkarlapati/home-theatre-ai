"""Tests for safe JSONB model_state serialization (zero pickle) and stage1_gate_ready ML gates."""

from __future__ import annotations

from pathlib import Path

from recsys_eval import stage1_gate_ready

ROOT = Path(__file__).resolve().parents[1]


def test_no_pickle_used_in_recsys_or_backend() -> None:
    for rel in (
        "recsys_models/ensemble.py",
        "recsys_models/gbdt_ranker.py",
        "backend/routers/recommendations.py",
    ):
        text = (ROOT / rel).read_text("utf-8")
        assert "import pickle" not in text
        assert "pickle.loads" not in text


def test_stage1_gate_blocks_small_datasets_and_counts_dismiss() -> None:
    events = [{"type": "dismiss", "itemId": i} for i in range(60)]
    small_impressions = [{"tmdb_id": i, "clicked": False} for i in range(50)]
    ready, summary = stage1_gate_ready(events, small_impressions)
    assert ready is False
    assert summary["reason"] == "insufficient_impressions"
    assert summary["negatives"] == 60

    large_impressions = [{"tmdb_id": i, "clicked": False} for i in range(500)]
    ready2, summary2 = stage1_gate_ready(
        events,
        large_impressions,
        candidate_metrics={"ndcg_at_k": 0.45, "calibration_kl": 0.12, "ild": 0.6},
        baseline_metrics={"ndcg_at_k": 0.40, "calibration_kl": 0.11, "ild": 0.6},
    )
    assert ready2 is True
    assert summary2["reason"] == "ready_for_promotion"
