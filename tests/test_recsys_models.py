"""Comprehensive unit, safety, leakage, latency, and ablation tests for recsys_models."""

from __future__ import annotations

import json
import sys
import time
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pytest
import torch

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from recsys_models import (
    FEATURE_NAMES,
    GEMINI_MODEL,
    MIN_GBDT_EVENTS,
    MODEL_VERSION,
    AdversarialHardNegativeSampler,
    AgenticRAGRecommender,
    GBDTMetaRanker,
    LinUCBScorer,
    LSTMSequenceEncoder,
    LSTMSequenceModel,
    PersonalRecSysPipeline,
    SASRecEncoder,
    SASRecModel,
    TwoTowerNCF,
    TwoTowerNCFModel,
    run_ablation,
)
from recsys_models._features import (
    build_catalog_embeddings,
    build_profile_vector,
    build_user_state,
    flatten_catalog_cache,
)

TODAY = date(2026, 12, 20)


def _make_synthetic_catalog(n: int = 80) -> list[dict]:
    langs = ["te", "hi", "en"]
    genres_pool = [
        ["Action", "Thriller"],
        ["Drama", "Mystery"],
        ["Comedy", "Family"],
        ["Sci-Fi", "Thriller"],
        ["Romance", "Drama"],
        ["Horror", "Mystery"],
    ]
    moods_pool = ["thriller", "action", "comedy", "scifi", "romance", "horror"]
    plats_pool = [["Netflix"], ["Prime Video"], ["Hotstar"], ["Aha"], ["Zee5"]]
    catalog: list[dict] = []
    for i in range(1, n + 1):
        g_idx = i % len(genres_pool)
        yr = 2002 + (i % 24)
        mo = 1 + (i % 12)
        dy = 1 + (i % 27)
        catalog.append(
            {
                "id": 1000 + i,
                "title": f"Movie Alpha {i}" if i == 1 else (f"Movie Beta {i}" if i == 2 else f"Title {i}"),
                "original_language": langs[i % len(langs)],
                "lang_code": langs[i % len(langs)],
                "genres": genres_pool[g_idx],
                "genre_ids": [28 + g_idx, 53],
                "moods": [moods_pool[g_idx]],
                "platforms": plats_pool[i % len(plats_pool)],
                "director": f"Director {i % 15}",
                "cast": [f"Actor {i % 10}", f"Star {(i + 3) % 10}"],
                "keywords": ["twist" if g_idx in (0, 3) else "family"],
                "overview": f"A gripping {moods_pool[g_idx]} story directed by Director {i % 15}.",
                "release_date": f"{yr:04d}-{mo:02d}-{dy:02d}",
                "vote_average": round(5.8 + (i % 30) * 0.12, 1),
                "vote_count": 40 + (i * 17) % 500,
                "popularity": 5.0 + (i % 50),
                "runtime": 95 + (i % 7) * 15,
            }
        )
    # Inject a pre-2000 title and an unreleased future title to test hard safety floors
    catalog.append(
        {
            "id": 9001,
            "title": "Old Classic 1995",
            "original_language": "en",
            "lang_code": "en",
            "genres": ["Drama"],
            "moods": ["drama"],
            "platforms": ["Netflix"],
            "director": "Old Dir",
            "release_date": "1995-05-10",
            "vote_average": 9.4,
            "vote_count": 5000,
            "popularity": 90.0,
            "runtime": 120,
        }
    )
    future_date = (TODAY + timedelta(days=45)).isoformat()
    catalog.append(
        {
            "id": 9002,
            "title": "Unreleased Future Epic",
            "original_language": "te",
            "lang_code": "te",
            "genres": ["Action", "Thriller"],
            "moods": ["thriller"],
            "platforms": ["Netflix"],
            "director": "Future Dir",
            "release_date": future_date,
            "vote_average": 9.8,
            "vote_count": 1000,
            "popularity": 99.0,
            "runtime": 140,
        }
    )
    return catalog


def _make_events(catalog: list[dict], count: int) -> list[dict]:
    events: list[dict] = []
    base_ts = 1_760_000_000
    for i in range(count):
        mid = catalog[i]["id"]
        if i % 5 == 4:
            events.append({"itemId": mid, "type": "dislike", "ts": base_ts + i * 3600})
        elif i % 4 == 1:
            events.append({"itemId": mid, "type": "rate", "value": 5, "ts": base_ts + i * 3600})
        elif i % 3 == 0:
            events.append({"itemId": mid, "type": "watch", "ts": base_ts + i * 3600})
        else:
            events.append({"itemId": mid, "type": "like", "ts": base_ts + i * 3600})
    return events


def test_two_tower_ncf_module_and_wrapper():
    catalog = _make_synthetic_catalog(40)
    ids, id_to_idx, mat = build_catalog_embeddings(catalog, dim=32)
    events = _make_events(catalog, 10)
    state = build_user_state(events)
    uvec = build_profile_vector(state, id_to_idx, mat)

    net = TwoTowerNCF(item_dim=32, user_dim=32, hidden_dim=32, emb_dim=16)
    logits, cos = net(torch.from_numpy(uvec).unsqueeze(0), torch.from_numpy(mat[:5]))
    assert logits.shape == (5,)
    assert cos.shape == (5,)
    assert torch.all(torch.isfinite(logits))

    model = TwoTowerNCFModel(emb_dim=16, hidden_dim=32, epochs=8)
    info = model.fit(mat, uvec, state, id_to_idx, seed=42)
    assert info["trained"] is True
    scores_a = model.score(mat, uvec)
    assert scores_a.shape == (len(catalog),)
    assert np.all((scores_a >= 0.0) & (scores_a <= 1.0))

    # Determinism check
    model2 = TwoTowerNCFModel(emb_dim=16, hidden_dim=32, epochs=8)
    model2.fit(mat, uvec, state, id_to_idx, seed=42)
    scores_b = model2.score(mat, uvec)
    assert np.allclose(scores_a, scores_b, atol=1e-5)


def test_lstm_sequence_encoder_and_model():
    catalog = _make_synthetic_catalog(40)
    _, id_to_idx, mat = build_catalog_embeddings(catalog, dim=32)
    events = _make_events(catalog, 12)
    state = build_user_state(events)

    enc = LSTMSequenceEncoder(item_dim=32, hidden_dim=24, max_len=30)
    seq_t = torch.from_numpy(mat[:6]).unsqueeze(0)
    out = enc(seq_t, torch.tensor([6]))
    assert out.shape == (1, 32)
    assert torch.isclose(out.norm(dim=-1), torch.ones(1), atol=1e-4).all()

    model = LSTMSequenceModel(hidden_dim=24, max_len=30, epochs=6)
    info = model.fit(mat, state, id_to_idx, seed=7)
    assert info["trained"] is True
    scores = model.score(mat, state, id_to_idx)
    assert scores.shape == (len(catalog),)
    assert np.all((scores >= 0.0) & (scores <= 1.0))


def test_sasrec_causal_mask_prevents_future_leakage():
    torch.manual_seed(0)
    enc = SASRecEncoder(item_dim=16, d_model=16, nhead=4, num_layers=1, max_len=30, dropout=0.0)
    enc.eval()

    x1 = torch.randn(1, 8, 16)
    x2 = x1.clone()
    x2[:, 5:, :] = torch.randn(1, 3, 16) * 10.0  # drastically change future positions 5..7

    with torch.no_grad():
        y1 = enc.forward_sequence(x1)
        y2 = enc.forward_sequence(x2)
    # Positions 0..4 MUST remain identical despite perturbing 5..7
    assert torch.allclose(y1[:, :5, :], y2[:, :5, :], atol=1e-5)

    # Full wrapper test
    catalog = _make_synthetic_catalog(40)
    _, id_to_idx, mat = build_catalog_embeddings(catalog, dim=32)
    events = _make_events(catalog, 12)
    state = build_user_state(events)
    model = SASRecModel(d_model=32, nhead=4, max_len=30, epochs=6)
    info = model.fit(mat, state, id_to_idx, seed=11)
    assert info["trained"] is True
    scores = model.score(mat, state, id_to_idx)
    assert scores.shape == (len(catalog),)
    assert np.all((scores >= 0.0) & (scores <= 1.0))


def test_gan_hard_negatives_and_margin_scores():
    catalog = _make_synthetic_catalog(40)
    _, id_to_idx, mat = build_catalog_embeddings(catalog, dim=32)
    events = _make_events(catalog, 12)
    state = build_user_state(events)
    uvec = build_profile_vector(state, id_to_idx, mat)
    pos_embs = mat[[id_to_idx[mid] for mid in state["pos_ids"] if mid in id_to_idx]]
    neg_embs = mat[[id_to_idx[mid] for mid in state["neg_ids"] if mid in id_to_idx]]

    sampler = AdversarialHardNegativeSampler(emb_dim=32)
    info = sampler.fit(pos_embs, neg_embs, uvec, steps=10, seed=42)
    assert info["trained"] is True

    hard_negs = sampler.sample_hard_negatives(n=8, seed=42)
    assert hard_negs.shape == (8, 32)
    # Hard negatives should be unit-normalized and sit near the positive centroid (not random noise far away)
    norms = np.linalg.norm(hard_negs, axis=1)
    assert np.allclose(norms, 1.0, atol=1e-4)
    mean_cos = float((hard_negs @ uvec).mean())
    assert mean_cos > 0.25

    margins = sampler.discriminator_margin_scores(mat, uvec)
    assert margins.shape == (len(catalog),)
    assert np.all((margins >= 0.0) & (margins <= 1.0))


def test_gbdt_ranker_fallback_and_cold_start_gate():
    rng = np.random.default_rng(42)
    catalog = _make_synthetic_catalog(50)
    id_to_idx = {m["id"]: i for i, m in enumerate(catalog)}
    feat_mat = rng.uniform(0.0, 1.0, size=(len(catalog), len(FEATURE_NAMES))).astype(np.float32)

    ranker = GBDTMetaRanker(min_events=MIN_GBDT_EVENTS)

    # Below 15 events -> gated off cleanly
    few_state = build_user_state(_make_events(catalog, 10))
    info_few = ranker.fit(feat_mat, few_state, id_to_idx, seed=42)
    assert info_few["active"] is False
    assert info_few["backend"] == "stage0_gate"

    # >= 15 events -> trains xgboost (if installed) or hist_gbdt fallback
    rich_state = build_user_state(_make_events(catalog, 20))
    info_rich = ranker.fit(feat_mat, rich_state, id_to_idx, seed=42)
    assert info_rich["active"] is True
    assert info_rich["backend"] in ("xgboost", "hist_gbdt", "ridge")
    if not GBDTMetaRanker.has_xgboost():
        assert info_rich["backend"] == "hist_gbdt"
    preds = ranker.predict(feat_mat)
    assert preds.shape == (len(catalog),)
    assert np.all((preds >= 0.0) & (preds <= 1.0))

    # LinUCB sanity check
    _, _, mat = build_catalog_embeddings(catalog, dim=32)
    linucb = LinUCBScorer()
    ucb_scores = linucb.fit_and_score(mat, rich_state, id_to_idx)
    assert ucb_scores.shape == (len(catalog),)
    assert np.all((ucb_scores >= 0.0) & (ucb_scores <= 1.0))


def test_pipeline_cold_start_stages_and_contract():
    catalog = _make_synthetic_catalog(60)
    pipe = PersonalRecSysPipeline()

    # Stage 1: cold (<3)
    res_cold = pipe.recommend("p1", _make_events(catalog, 2), catalog, top_k=10, today=TODAY)
    assert res_cold["profile_id"] == "p1"
    assert res_cold["model_version"] == MODEL_VERSION
    assert res_cold["cold_start_stage"] == "cold"
    assert res_cold["parsed_constraints"] is None
    assert res_cold["critique_trace"] is None
    assert len(res_cold["items"]) == 10

    # Stage 2: stage0_hybrid (3..14)
    res_mid = pipe.recommend("p1", _make_events(catalog, 8), catalog, top_k=10, today=TODAY)
    assert res_mid["cold_start_stage"] == "stage0_hybrid"
    assert "two_tower_ncf" in res_mid["active_models"]
    assert "sasrec_transformer" in res_mid["active_models"]

    # Stage 3: multi_model_gbdt (>=15)
    ev20 = _make_events(catalog, 20)
    fit_info = pipe.fit_profile(ev20, catalog, seed=42, today=TODAY)
    assert fit_info["stage"] == "multi_model_gbdt"
    res_rich = pipe.recommend("p1", ev20, catalog, top_k=10, today=TODAY)
    assert res_rich["cold_start_stage"] == "multi_model_gbdt"
    assert any(m.startswith("gbdt_meta_ranker:") for m in res_rich["active_models"])

    # Exact item schema verification
    required_keys = {"tmdb_id", "title", "score", "match_pct", "why", "anchor_tmdb_id", "model_scores"}
    for item in res_rich["items"]:
        assert required_keys.issubset(item.keys())
        assert isinstance(item["tmdb_id"], int)
        assert isinstance(item["match_pct"], int) and 0 <= item["match_pct"] <= 100
        assert isinstance(item["model_scores"], dict)
        assert set(FEATURE_NAMES).issubset(item["model_scores"].keys())


def test_hard_safety_floors_and_exclusions():
    catalog = _make_synthetic_catalog(50)
    events = [
        {"itemId": 1001, "type": "watch", "ts": 100},
        {"itemId": 1002, "type": "dislike", "ts": 200},
        {"itemId": 1003, "type": "ignore", "ts": 300},
        {"itemId": 1004, "type": "like", "ts": 400},
        {"itemId": 1005, "type": "like", "ts": 500},
        {"itemId": 1006, "type": "rate", "value": 1, "ts": 600},
        # Test undo: watch then unwatch should make 1007 eligible again
        {"itemId": 1007, "type": "watch", "ts": 700},
        {"itemId": 1007, "type": "unwatch", "ts": 800},
    ]
    pipe = PersonalRecSysPipeline()
    res = pipe.recommend("safe", events, catalog, top_k=50, today=TODAY)
    returned_ids = {it["tmdb_id"] for it in res["items"]}

    assert 9001 not in returned_ids  # pre-2000 excluded
    assert 9002 not in returned_ids  # unreleased future excluded
    assert 1001 not in returned_ids  # seen excluded
    assert 1002 not in returned_ids  # disliked excluded
    assert 1003 not in returned_ids  # ignored excluded
    assert 1006 not in returned_ids  # 1-star rating excluded
    assert 1007 in returned_ids      # unwatched restored


def test_external_768_dim_embeddings_supported():
    catalog = _make_synthetic_catalog(30)
    rng = np.random.default_rng(123)
    ext_embs = {m["id"]: rng.standard_normal(768).astype(np.float32) for m in catalog}
    pipe = PersonalRecSysPipeline()
    res = pipe.recommend(
        "emb_user",
        _make_events(catalog, 16),
        catalog,
        embeddings=ext_embs,
        top_k=8,
        today=TODAY,
        train_models=True,
    )
    assert len(res["items"]) == 8
    assert res["cold_start_stage"] == "multi_model_gbdt"


def test_agentic_rag_4_step_critique_and_gemini_header():
    catalog = _make_synthetic_catalog(60)
    events = _make_events(catalog, 10)
    pipe = PersonalRecSysPipeline()

    # Query with mood + language + platform + max runtime + anchor title
    query = "dark telugu thriller like Movie Alpha 1 on Netflix under 150 minutes"
    res = pipe.recommend("rag_user", events, catalog, top_k=10, query=query, use_llm=False, today=TODAY)
    assert res["parsed_constraints"] is not None
    assert "thriller" in res["parsed_constraints"]["moods"]
    assert "te" in res["parsed_constraints"]["languages"]
    assert "Netflix" in res["parsed_constraints"]["platforms"]
    assert res["parsed_constraints"]["max_runtime"] == 150
    assert any(a["tmdb_id"] == 1001 for a in res["parsed_constraints"]["anchors"])

    trace = res["critique_trace"]
    assert trace is not None
    assert trace["llm_used"] is False
    valid_ids = {m["id"] for m in catalog}
    for it in res["items"]:
        assert it["tmdb_id"] in valid_ids
        assert it["tmdb_id"] not in (9001, 9002)

    # Verify optional Gemini call uses x-goog-api-key header (NEVER query param) & drops hallucinated IDs
    rag = AgenticRAGRecommender()
    _, id_to_idx, mat = build_catalog_embeddings(catalog, dim=32)
    dummy_scores = np.full(len(catalog), 0.7, dtype=np.float32)
    fake_resp = MagicMock()
    fake_resp.raise_for_status.return_value = None
    fake_resp.json.return_value = {
        "candidates": [
            {
                "content": {
                    "parts": [
                        {
                            "text": json.dumps(
                                {
                                    "1004": "Grounded Telugu thriller on Netflix.",
                                    "999999": "Hallucinated movie should be ignored!",
                                }
                            )
                        }
                    ]
                }
            }
        ]
    }

    with patch.dict("os.environ", {"GEMINI_API_KEY": "test-secret-key-do-not-leak"}, clear=False):
        with patch("recsys_models.agentic_rag.requests.post", return_value=fake_resp) as mock_post:
            rag_out = rag.recommend(
                "thriller under 160 min",
                catalog,
                mat,
                id_to_idx,
                dummy_scores,
                set(),
                top_k=5,
                use_llm=True,
                today=TODAY,
            )
            assert mock_post.called
            call_url = mock_post.call_args.args[0]
            call_headers = mock_post.call_args.kwargs["headers"]
            assert GEMINI_MODEL in call_url
            assert "key=" not in call_url
            assert "test-secret-key-do-not-leak" not in call_url
            assert call_headers.get("x-goog-api-key") == "test-secret-key-do-not-leak"
            assert 999999 not in rag_out["explanations"]


def test_temporal_leakage_and_ablation():
    catalog = _make_synthetic_catalog(50)
    base_events = _make_events(catalog, 12)
    future_events = [
        {"itemId": catalog[30]["id"], "type": "like", "ts": 1_800_000_000},
        {"itemId": catalog[31]["id"], "type": "rate", "value": 5, "ts": 1_800_003_600},
    ]

    # Same cutoff history -> identical scores regardless of future events existing elsewhere
    pipe = PersonalRecSysPipeline()
    r1 = pipe.recommend("t", base_events, catalog, top_k=10, seed=42, today=TODAY)
    cutoff_events = [e for e in (base_events + future_events) if e["ts"] < 1_790_000_000]
    r2 = pipe.recommend("t", cutoff_events, catalog, top_k=10, seed=42, today=TODAY)
    assert [x["tmdb_id"] for x in r1["items"]] == [x["tmdb_id"] for x in r2["items"]]

    # Full ablation via recsys_eval.temporal_cv
    ablation = run_ablation(base_events + future_events, catalog, min_train=5, k=10, seed=42, today=TODAY)
    assert ablation["mode"] == "real"
    assert ablation["stage0_baseline"]["evaluated_steps"] > 0
    assert ablation["multi_model_ensemble"]["evaluated_steps"] == ablation["stage0_baseline"]["evaluated_steps"]


def test_verifier_regressions_iso_ts_intent_boundaries_and_critique_passed():
    catalog = _make_synthetic_catalog(30)

    # 1) run_ablation must accept ISO-8601 created_at timestamps from Neon user_events without crashing
    iso_events = [
        {
            "tmdb_id": catalog[i]["id"],
            "event_type": "like" if i % 2 == 0 else "watch",
            "created_at": f"2026-10-{i + 1:02d}T12:00:00Z",
        }
        for i in range(10)
    ]
    abl = run_ablation(iso_events, catalog, min_train=4, k=5, seed=42, today=TODAY)
    assert abl["mode"] == "real"
    assert abl["stage0_baseline"]["evaluated_steps"] == 6

    # 2) Word-boundary intent parsing must NOT false-match substrings like "te " in "cute " or "aha" in "maharaja"
    rag = AgenticRAGRecommender()
    parsed = rag.parse_intent("like a cute comedy about Maharaja when I am open to sushi", catalog)
    assert parsed["languages"] == []
    assert parsed["platforms"] == []
    assert "comedy" in parsed["moods"]

    # Explicit standalone tokens and disney+ still match
    parsed_explicit = rag.parse_intent("hi thriller on disney+", catalog)
    assert "hi" in parsed_explicit["languages"]
    assert "Hotstar" in parsed_explicit["platforms"]

    # 3) self_critique must set trace["passed"] = False when any hallucinated entry is dropped
    _, trace = rag.self_critique(
        [(99999, 0.99, {}), (0, 0.80, {})],
        catalog,
        parsed,
        set(),
        top_k=5,
        today=TODAY,
    )
    assert trace["dropped_hallucinated"] == 1
    assert trace["passed"] is False


def test_real_catalog_cache_cpu_latency_budget():
    cache_path = ROOT / ".catalog_cache.json"
    if not cache_path.exists():
        pytest.skip(".catalog_cache.json not present")
    raw = json.loads(cache_path.read_text(encoding="utf-8"))
    catalog = flatten_catalog_cache(raw)
    assert len(catalog) > 500
    events = _make_events(catalog, 22)

    pipe = PersonalRecSysPipeline()
    t0 = time.perf_counter()
    fit_res = pipe.fit_profile(events, catalog, seed=42, today=TODAY)
    fit_ms = (time.perf_counter() - t0) * 1000.0
    assert fit_res["stage"] == "multi_model_gbdt"
    assert fit_ms < 5000.0, f"fit_profile took {fit_ms:.1f}ms (over budget)"

    rec_res = pipe.recommend("real_user", events, catalog, top_k=20, today=TODAY)
    assert len(rec_res["items"]) == 20
    assert all(it["tmdb_id"] > 0 for it in rec_res["items"])
