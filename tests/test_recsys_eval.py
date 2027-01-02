"""TDD tests for Task 8: non-circular expanding-window temporal CV and Stage 1 GBDT promotion gate."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import recsys_eval as ev


def _sample_events(n: int = 12) -> list[dict]:
    return [
        {
            "type": "rate",
            "itemId": 100 + i,
            "value": 5 if i % 3 != 0 else 1,
            "ts": 1_700_000_000_000 + i * 86_400_000,
        }
        for i in range(n)
    ]


def _catalog_items(n: int = 20) -> list[dict]:
    return [
        {
            "id": 100 + i,
            "genres": ["Sci-Fi"] if i % 2 == 0 else ["Comedy"],
            "moods": ["thriller"] if i % 2 == 0 else ["comedy"],
            "popularity": 5.0 + i,
            "lang_code": "te" if i % 2 == 0 else "en",
        }
        for i in range(n)
    ]


def test_temporal_cv_never_leaks_future_events_into_train() -> None:
    seen_max_train_ts: list[int] = []

    def scorer(train_events, items):
        max_ts = max(e["ts"] for e in train_events)
        seen_max_train_ts.append(max_ts)
        return {m["id"]: float(m["id"]) for m in items}

    events = _sample_events(10)
    res = ev.temporal_cv(events, _catalog_items(15), scorer, min_train=5, k=5)
    assert res["mode"] == "real"
    # Step i trains strictly on events[:i] and evaluates on event[i]
    for idx, max_ts in enumerate(seen_max_train_ts):
        assert max_ts < events[5 + idx]["ts"]


def test_metrics_report_calibration_ild_coverage_and_pop_lift() -> None:
    def scorer(train_events, items):
        return {m["id"]: (10.0 if "Sci-Fi" in m["genres"] else 2.0) for m in items}

    res = ev.temporal_cv(_sample_events(12), _catalog_items(20), scorer, min_train=4, k=5)
    for key in (
        "ndcg_at_k",
        "hit_rate_at_k",
        "rating_mae",
        "rating_spearman",
        "calibration_kl",
        "ild",
        "catalog_coverage",
        "pop_lift",
    ):
        assert key in res


def test_stage1_gate_blocks_promotion_below_500_rows_or_50_negatives() -> None:
    small_events = _sample_events(120)
    small_imps = [{"tmdb_id": 100 + i, "clicked": i % 2 == 0} for i in range(120)]
    ok, info = ev.stage1_gate_ready(small_events, small_imps, candidate_metrics={"ndcg_at_k": 0.9, "calibration_kl": 0.01, "ild": 0.5}, baseline_metrics={"ndcg_at_k": 0.5, "calibration_kl": 0.02, "ild": 0.4})
    assert ok is False
    assert info["reason"] == "insufficient_impressions"

    many_imps = [{"tmdb_id": 100 + (i % 20), "clicked": True} for i in range(600)]
    pos_only = [{"type": "rate", "itemId": 100 + i, "value": 5, "ts": i} for i in range(600)]
    ok2, info2 = ev.stage1_gate_ready(pos_only, many_imps, candidate_metrics={"ndcg_at_k": 0.9, "calibration_kl": 0.01, "ild": 0.5}, baseline_metrics={"ndcg_at_k": 0.5, "calibration_kl": 0.02, "ild": 0.4})
    assert ok2 is False
    assert info2["reason"] == "insufficient_negatives"


def test_stage1_gate_rejects_model_that_hurts_calibration_even_if_ndcg_up() -> None:
    events = [{"type": "rate", "itemId": 100 + (i % 20), "value": (1 if i < 60 else 5), "ts": i} for i in range(550)]
    imps = [{"tmdb_id": 100 + (i % 20), "clicked": i >= 60} for i in range(550)]
    ok, info = ev.stage1_gate_ready(
        events,
        imps,
        candidate_metrics={"ndcg_at_k": 0.85, "calibration_kl": 0.15, "ild": 0.40},
        baseline_metrics={"ndcg_at_k": 0.70, "calibration_kl": 0.05, "ild": 0.40},
    )
    assert ok is False
    assert info["reason"] == "calibration_regression"


def test_zero_real_events_labels_run_fixture_only() -> None:
    res = ev.temporal_cv([], _catalog_items(10), lambda tr, items: {m["id"]: 1.0 for m in items})
    assert res["mode"] == "fixture_only"


def test_temporal_cv_reports_mrr_brier_discovery_ndcg_and_vote_fallback_pop_lift() -> None:
    items = [
        {
            "id": 200 + i,
            "genres": ["Sci-Fi"] if i % 2 == 0 else ["Comedy"],
            "vote_count": 5000 if i % 2 == 0 else 50,
            "lang_code": "te",
        }
        for i in range(24)
    ]
    events = [
        {"type": "rate", "itemId": 200 + i, "value": 5 if i % 2 == 0 else 1, "ts": 1_700_000_000 + i * 3600}
        for i in range(10)
    ]

    def scorer(train_events, cat_items):
        # Mix one out-of-range logit (1.2) with [0,1] scores to verify per-row MAE conversion
        return {m["id"]: (1.2 if m["id"] == 208 else (0.85 if "Sci-Fi" in m["genres"] else 0.15)) for m in cat_items}

    res = ev.temporal_cv(events, items, scorer, min_train=5, k=5)
    assert res["mode"] == "real"
    assert 0.0 <= res["mrr_at_k"] <= 1.0
    assert 0.0 <= res["discovery_ndcg_at_k"] <= 1.0
    assert 0.0 <= res["brier_score"] <= 1.0
    assert res["rating_mae"] < 2.0
    assert res["pop_lift"] > 0.0
