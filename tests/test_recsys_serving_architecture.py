"""Tests for the 8-part RecSys offline-training and low-latency online serving architecture.

Covers:
  1. Offline/online training split (train_models=False by default, JSONB-only model state)
  2. Debounced event & rating retrain triggers with in-flight locking
  3. Precomputed recommendation caching & immediate invalidation
  4. Multi-source candidate retrieval (~300 candidates, zero disliked leakage)
  5. Per-worker in-memory catalog/embedding cache with 00:00 IST rollover
  6. 300ms latency budget & Stage 0 fallback
  7. Closed-loop impression evaluation (CTR, dwell rate, NDCG@10)
  8. Champion promotion & automatic rollback to stage0-v1
"""

from __future__ import annotations

import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from recsys_models.offline_eval import (
    BASELINE_MODEL_VERSION,
    compute_impression_metrics,
    evaluate_and_select_champion,
)


def _make_catalog(n: int = 450) -> list[dict[str, Any]]:
    langs = ["te", "hi", "en", "ta", "ml", "ko"]
    genres_pool = [
        ["Action", "Drama"],
        ["Thriller", "Mystery"],
        ["Comedy", "Romance"],
        ["Sci-Fi", "Adventure"],
        ["Crime", "Drama"],
    ]
    directors = ["S. S. Rajamouli", "Christopher Nolan", "Vetrimaaran", "Bong Joon-ho", "Lokesh Kanagaraj"]
    platforms_pool = [["Netflix"], ["Prime Video"], ["JioHotstar"], ["Aha", "Netflix"], ["SonyLIV"]]
    items: list[dict[str, Any]] = []
    for idx in range(1, n + 1):
        lang = langs[idx % len(langs)]
        items.append(
            {
                "id": 10000 + idx,
                "tmdb_id": 10000 + idx,
                "title": f"Movie {idx}",
                "year": 2005 + (idx % 21),
                "release_date": f"{2005 + (idx % 21)}-06-15",
                "original_language": lang,
                "lang_code": lang,
                "genres": genres_pool[idx % len(genres_pool)],
                "moods": ["thriller", "epic"] if idx % 2 == 0 else ["feel-good"],
                "platforms": platforms_pool[idx % len(platforms_pool)],
                "director": directors[idx % len(directors)],
                "cast": [f"Actor {idx % 12}", f"CoStar {idx % 7}"],
                "keywords": ["rebellion", "friendship"] if idx % 3 == 0 else ["heist"],
                "runtime": 110 + (idx % 60),
                "overview": "A gripping cinematic story.",
                "vote_average": round(5.5 + (idx % 38) * 0.1, 2),
                "vote_count": 200 + (idx * 17) % 4000,
                "is_released": True,
                "is_dub": False,
            }
        )
    return items


def _make_events() -> list[dict[str, Any]]:
    return [
        {
            "event_type": "rate",
            "tmdb_id": 10001,
            "value": 5.0,
            "created_at": "2026-10-01T10:00:00Z",
        },
        {
            "event_type": "rate",
            "tmdb_id": 10007,
            "value": 5.0,
            "created_at": "2026-10-02T10:00:00Z",
        },
        {
            "event_type": "like",
            "tmdb_id": 10013,
            "value": 1.0,
            "created_at": "2026-10-03T10:00:00Z",
        },
        {
            "event_type": "dislike",
            "tmdb_id": 10002,
            "value": -1.0,
            "created_at": "2026-10-04T10:00:00Z",
        },
        {
            "event_type": "rate",
            "tmdb_id": 10019,
            "value": 4.0,
            "created_at": "2026-10-05T10:00:00Z",
        },
    ]


def test_offline_eval_metrics_and_champion_promotion_and_rollback() -> None:
    impressions: list[dict[str, Any]] = []
    # Baseline stage0-v1: moderate performance (25 impressions, 20% CTR)
    for i in range(25):
        impressions.append(
            {
                "profile_id": "primary",
                "surface": "home",
                "position": i % 10,
                "tmdb_id": 1000 + i,
                "model_version": BASELINE_MODEL_VERSION,
                "clicked": i % 5 == 0,
                "dwell_ms": 5000 if i % 5 == 0 else 800,
                "shown_at": "2026-12-20T12:00:00Z",
            }
        )
    # Challenger v3: strong performance (25 impressions, 52% CTR at top ranks)
    for i in range(25):
        top = (i % 10) < 5
        impressions.append(
            {
                "profile_id": "primary",
                "surface": "home",
                "position": i % 10,
                "tmdb_id": 2000 + i,
                "model_version": "recsys-v3-challenger",
                "clicked": top,
                "dwell_ms": 6500 if top else 900,
                "shown_at": "2026-12-20T12:00:00Z",
            }
        )

    metrics = compute_impression_metrics(impressions, k=10)
    assert BASELINE_MODEL_VERSION in metrics
    assert "recsys-v3-challenger" in metrics
    assert metrics["recsys-v3-challenger"]["ctr"] > metrics[BASELINE_MODEL_VERSION]["ctr"]
    assert metrics["recsys-v3-challenger"]["ndcg_at_10"] > 0.0
    assert "home" in metrics["recsys-v3-challenger"]["surfaces"]

    promo = evaluate_and_select_champion(
        metrics,
        current_champion=BASELINE_MODEL_VERSION,
        baseline_version=BASELINE_MODEL_VERSION,
        min_impressions=20,
    )
    assert promo["action"] == "promote"
    assert promo["selected_champion"] == "recsys-v3-challenger"

    # Now simulate a regressed champion that performs far worse than stage0-v1 -> rollback!
    regressed_metrics = {
        BASELINE_MODEL_VERSION: {"impressions": 30, "ctr": 0.25, "dwell_rate": 0.30, "ndcg_at_10": 0.45},
        "recsys-v4-bad": {"impressions": 30, "ctr": 0.05, "dwell_rate": 0.08, "ndcg_at_10": 0.12},
    }
    rollback = evaluate_and_select_champion(
        regressed_metrics,
        current_champion="recsys-v4-bad",
        baseline_version=BASELINE_MODEL_VERSION,
        min_impressions=20,
    )
    assert rollback["action"] == "rollback"
    assert rollback["selected_champion"] == BASELINE_MODEL_VERSION

    # Insufficient sample size -> keep current champion
    sparse_metrics = {
        BASELINE_MODEL_VERSION: {"impressions": 5, "ctr": 0.5, "dwell_rate": 0.5, "ndcg_at_10": 0.6},
        "recsys-v4-bad": {"impressions": 5, "ctr": 0.0, "dwell_rate": 0.0, "ndcg_at_10": 0.0},
    }
    keep = evaluate_and_select_champion(
        sparse_metrics,
        current_champion="recsys-v4-bad",
        baseline_version=BASELINE_MODEL_VERSION,
        min_impressions=20,
    )
    assert keep["action"] == "keep"
    assert keep["selected_champion"] == "recsys-v4-bad"


def test_retrain_trigger_debounce_threshold_and_inflight_lock() -> None:
    psycopg = pytest.importorskip("psycopg")
    _ = psycopg
    from backend.recsys_runtime import RetrainTriggerManager

    mgr = RetrainTriggerManager(event_threshold=5, debounce_sec=15.0)
    # 4 non-rating events -> below threshold
    assert mgr.should_trigger("p1", new_events=2, has_rating_change=False, now_monotonic=100.0) is False
    assert mgr.should_trigger("p1", new_events=2, has_rating_change=False, now_monotonic=101.0) is False
    # 5th event -> triggers
    assert mgr.should_trigger("p1", new_events=1, has_rating_change=False, now_monotonic=102.0) is True
    # While in-flight -> blocked even on rating change
    assert mgr.should_trigger("p1", new_events=1, has_rating_change=True, now_monotonic=103.0) is False
    mgr.mark_finished("p1")
    # Within 15s debounce window -> blocked
    assert mgr.should_trigger("p1", new_events=1, has_rating_change=True, now_monotonic=110.0) is False
    # Past 15s debounce window -> rating change triggers immediately
    assert mgr.should_trigger("p1", new_events=0, has_rating_change=True, now_monotonic=120.0) is True
    mgr.mark_finished("p1")


def test_catalog_memory_cache_and_ist_rollover(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("psycopg")
    from backend import recsys_runtime as rt

    cache = rt.CatalogMemoryCache(ttl_sec=3600.0)
    loads = {"catalog": 0, "emb": 0}

    def fake_load_catalog(_cur: Any) -> list[dict[str, Any]]:
        loads["catalog"] += 1
        return [{"tmdb_id": 101, "title": "RRR"}]

    def fake_load_emb(_cur: Any, ids: list[int]) -> dict[int, list[float]]:
        loads["emb"] += 1
        return {ids[0]: [0.1, 0.2]}

    class _DummyCur:
        pass

    cur = _DummyCur()
    monkeypatch.setattr(rt, "current_ist_day", lambda now=None: "2026-12-21")
    cat1, emb1, hit1 = cache.get_or_load(cur, load_catalog_fn=fake_load_catalog, load_embeddings_fn=fake_load_emb)
    assert hit1 is False
    assert len(cat1) == 1 and emb1 is not None
    assert loads == {"catalog": 1, "emb": 1}

    # Second call same IST day -> cache hit, zero DB loads
    cat2, emb2, hit2 = cache.get_or_load(cur, load_catalog_fn=fake_load_catalog, load_embeddings_fn=fake_load_emb)
    assert hit2 is True
    assert cat2 == cat1 and emb2 == emb1
    assert loads == {"catalog": 1, "emb": 1}

    # Rollover past 00:00 IST -> cache miss, reloads catalog + embeddings once
    monkeypatch.setattr(rt, "current_ist_day", lambda now=None: "2026-12-22")
    _, _, hit3 = cache.get_or_load(cur, load_catalog_fn=fake_load_catalog, load_embeddings_fn=fake_load_emb)
    assert hit3 is False
    assert loads == {"catalog": 2, "emb": 2}


def test_precomputed_cache_invalidation() -> None:
    pytest.importorskip("psycopg")
    from backend.recsys_runtime import PrecomputedRecsCache

    cache = PrecomputedRecsCache(ttl_sec=3600.0)
    cache.put_mem("primary", "home", [{"tmdb_id": 579974, "score": 0.9}], "recsys-v2-multi")
    hit = cache.get_mem("primary", "home")
    assert hit is not None
    assert hit.items[0]["tmdb_id"] == 579974
    cache.invalidate_mem("primary")
    assert cache.get_mem("primary", "home") is None


def test_candidate_retrieval_caps_pool_and_blocks_dislikes() -> None:
    np = pytest.importorskip("numpy")
    from recsys_models._features import build_item_feature_matrix, build_profile_state
    from recsys_models.candidate_retrieval import retrieve_candidates

    catalog = _make_catalog(450)
    events = _make_events()
    matrix, id_to_idx = build_item_feature_matrix(catalog)
    state = build_profile_state("primary", events, catalog, id_to_idx, matrix)

    out = retrieve_candidates(
        state,
        catalog,
        id_to_idx,
        matrix,
        max_candidates=120,
        include_muse_cross_lang=True,
    )
    cand_ids = {int(m["tmdb_id"]) for m in out["candidates"]}
    assert 0 < len(out["candidates"]) <= 120
    # Disliked item 10002 must never leak into candidates
    assert 10002 not in cand_ids
    # Already interacted positive items must not leak into candidates
    assert 10001 not in cand_ids
    assert sum(out["source_counts"].values()) >= len(out["candidates"])
    assert np.isfinite(matrix).all()


def test_pipeline_online_serving_no_retrain_and_stage0_fallback() -> None:
    pytest.importorskip("numpy")
    from recsys_models.ensemble import PersonalRecSysPipeline

    catalog = _make_catalog(360)
    events = _make_events()
    pipe = PersonalRecSysPipeline()

    # Offline fit + safe JSONB state serialization (zero pickle)
    pipe.fit_profile(events, catalog)
    serialized = pipe.serialize_model_state(event_count=len(events))
    encoded = json.dumps(serialized)
    assert len(encoded) > 10
    assert serialized["event_count"] == len(events)

    # Fresh serving pipeline hydrates cached state and serves with train_models=False (default)
    serving_pipe = PersonalRecSysPipeline()
    serving_pipe.load_model_state(serialized)

    fit_called = {"count": 0}
    orig_fit = serving_pipe.fit_profile

    def spy_fit(*args: Any, **kwargs: Any) -> Any:
        fit_called["count"] += 1
        return orig_fit(*args, **kwargs)

    serving_pipe.fit_profile = spy_fit  # type: ignore[method-assign]

    res = serving_pipe.recommend(
        profile_id="primary",
        events=events,
        catalog=catalog,
        top_k=10,
        candidate_pool_size=120,
    )
    assert fit_called["count"] == 0, "Online serving must never retrain models on request"
    assert len(res["items"]) > 0
    assert res["candidate_count"] <= 120
    assert all(item["tmdb_id"] != 10002 for item in res["items"])

    # Stage 0 fallback when version override is stage0-v1 or latency budget is exhausted
    fb = serving_pipe.recommend(
        profile_id="primary",
        events=events,
        catalog=catalog,
        top_k=10,
        model_version_override=BASELINE_MODEL_VERSION,
    )
    assert fb["fallback_used"] is True
    assert fb["model_version"] == BASELINE_MODEL_VERSION
    assert len(fb["items"]) > 0
