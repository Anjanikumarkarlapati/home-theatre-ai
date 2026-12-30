"""Targeted regression tests for Wave 1.1 RAG, Search, Classifier, RecSys, and Data Pipeline upgrades."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.cache import HybridCache, app_cache
from backend.seed_catalog import _clean_str_list
from backend.services.hybrid_rag import AgenticSelfCritic
from backend.services.llm_router import (
    GEMINI_TEXT_MODEL,
    LlmRouter,
    NIM_DEFAULT_TEXT_MODEL,
    _validate_gemini_model,
    _validate_nim_model,
)
from backend.services import movie_search
from recsys_eval import temporal_cv
from recsys_models.agentic_rag import AgenticRAGRecommender
from recsys_models.candidate_retrieval import retrieve_candidates
from recsys_models.gbdt_ranker import CalibratedActionHeads
from recsys_models.social_agent_predictor import _keys_compatible
from tools.enrich_catalog_metadata import extract_fallback_keywords
from tools.export_web_catalog import export_quantized_embeddings


def test_llm_router_model_validation_and_auth_failover_to_nim(monkeypatch: pytest.MonkeyPatch) -> None:
    assert _validate_gemini_model("gemini-3.8-flash") == "gemini-3.8-flash"
    assert _validate_gemini_model("../evil") == GEMINI_TEXT_MODEL
    assert _validate_gemini_model("foo/bar") == GEMINI_TEXT_MODEL
    assert _validate_nim_model("nvidia/nemotron-3.5-lightning-30b-a3b") == "nvidia/nemotron-3.5-lightning-30b-a3b"
    assert _validate_nim_model("nvidia/../../evil") == NIM_DEFAULT_TEXT_MODEL
    assert _validate_nim_model("no-slash-model") == NIM_DEFAULT_TEXT_MODEL

    monkeypatch.setenv("GEMINI_API_KEY_1", "bad-gem-key")
    monkeypatch.setenv("GEMINI_API_KEY_2", "")
    monkeypatch.setenv("GEMINI_API_KEYS", "")
    monkeypatch.setenv("GEMINI_API_KEY", "")
    monkeypatch.setenv("NVIDIA_NIM_API_KEYS", "good-nim-key")
    monkeypatch.setenv("NVIDIA_NIM_API_KEY", "")

    seen: list[str] = []

    def fake_post(url: str, *, headers=None, json=None, timeout=None):
        resp = MagicMock()
        if "generativelanguage.googleapis.com" in url:
            seen.append("gemini")
            resp.status_code = 403
            resp.json.return_value = {"error": {"message": "API key revoked"}}
            return resp
        if "integrate.api.nvidia.com" in url:
            seen.append("nim")
            resp.status_code = 200
            resp.json.return_value = {"choices": [{"message": {"content": "Recovered via NIM"}}]}
            return resp
        raise AssertionError(f"Unexpected URL: {url}")

    router = LlmRouter(cache=HybridCache(redis_url=""), http_post=fake_post)
    out = router.generate_text(system="sys", prompt="hello", role="interactive")
    assert out["ok"] is True
    assert out["provider"] == "nim"
    assert out["text"] == "Recovered via NIM"
    assert seen == ["gemini", "nim"]


def test_movie_search_parses_string_year_and_isolates_personalized_cache() -> None:
    app_cache.clear_memory()
    catalog = [
        {
            "id": 579974,
            "title": "RRR",
            "year": "2022",
            "original_language": "te",
            "lang_code": "te",
            "genres": ["Action", "Drama"],
            "moods": ["epic"],
            "platforms": ["Netflix"],
            "director": "S. S. Rajamouli",
            "cast": "N. T. Rama Rao Jr., Ram Charan",
            "overview": "Two revolutionaries fight against colonial rule.",
            "vote_average": 8.0,
            "vote_count": 1400,
            "is_released": True,
        }
    ]
    items, _, _ = movie_search.search_full_catalog("RRR", catalog)
    assert items and items[0]["year"] == 2022

    # Personalized call with profile_id must NOT write into shared unpersonalized cache
    res = movie_search.run_smart_movie_search(
        "RRR",
        catalog,
        use_llm=False,
        use_internet=False,
        profile_id="user_profile_123",
    )
    assert res["found"] is True
    assert res["items"][0]["year"] == 2022
    assert app_cache.get_json("smart_search:all:0:0:rrr") is None


def test_agentic_rag_diacritics_generic_anchors_word_boundary_moods_and_cache() -> None:
    catalog = [
        {
            "id": 256040,
            "title": "Bāhubali: The Beginning",
            "year": "2015",
            "release_date": "2015-07-10",
            "lang_code": "te",
            "genres": ["Action", "Adventure"],
            "moods": ["epic"],
            "platforms": ["Netflix"],
            "director": "S. S. Rajamouli",
            "cast": "Prabhas, Rana Daggubati",
            "keywords": ["kingdom", "warrior", "waterfall"],
            "overview": "A young man learns of his royal heritage in Mahishmati.",
            "collection_id": 4001,
            "is_released": True,
        },
        {
            "id": 9000031,
            "title": "Epic",
            "year": "2013",
            "release_date": "2013-05-15",
            "lang_code": "en",
            "genres": ["Animation", "Family"],
            "moods": ["family"],
            "platforms": ["JioHotstar"],
            "director": "Chris Wedge",
            "cast": "Amanda Seyfried",
            "keywords": ["forest"],
            "overview": "A teenager is transported to a forest world.",
            "is_released": True,
        },
        {
            "id": 300001,
            "title": "Drushyam",
            "year": "2014",
            "release_date": "2014-07-11",
            "lang_code": "te",
            "genres": ["Thriller", "Drama"],
            "moods": ["thriller"],
            "platforms": ["JioHotstar"],
            "director": "Sripriya",
            "cast": "Venkatesh, Meena",
            "keywords": ["family", "coverup"],
            "overview": "A father protects his family after a crime.",
            "is_released": True,
        },
        {
            "id": 300002,
            "title": "Magadheera",
            "year": "2009",
            "release_date": "2009-07-31",
            "lang_code": "te",
            "genres": ["Action", "Adventure"],
            "moods": ["epic"],
            "platforms": ["Netflix"],
            "director": "S. S. Rajamouli",
            "cast": "Ram Charan, Kajal Aggarwal",
            "keywords": ["kingdom", "warrior"],
            "overview": "A reincarnated warrior fights for love and honor.",
            "is_released": True,
        },
    ]
    rag = AgenticRAGRecommender()

    # 1. Diacritic & vowel folding resolves "Bāhubali: The Beginning" and NEVER false-matches "Epic"
    c1 = rag.parse_intent("like bahuabli epic action", catalog)
    anchor_ids = c1["anchor_ids"]
    assert 256040 in anchor_ids
    assert 9000031 not in anchor_ids

    # 2. Word-boundary mood parsing does not match "fun" in "funeral" or "love" in "glove"
    c2 = rag.parse_intent("funeral drama about glove making", catalog)
    assert c2["moods"] == ["drama"]

    # 3. Telugu "Drushyam" is not hijacked into "Drishyam"
    c3 = rag.parse_intent("like drushyam thriller", catalog)
    assert 300001 in c3["anchor_ids"]

    # 4. Semantic cache hit on repeat offline recommend()
    mat = np.eye(len(catalog), dtype=np.float32)
    id_to_idx = {m["id"]: i for i, m in enumerate(catalog)}
    ens = np.full(len(catalog), 0.7, dtype=np.float32)
    r1 = rag.recommend("like baahubali", catalog, mat, id_to_idx, ens, set(), top_k=3)
    r2 = rag.recommend("like baahubali", catalog, mat, id_to_idx, ens, set(), top_k=3)
    assert r1["critique_trace"]["cache_hit"] is False
    assert r2["critique_trace"]["cache_hit"] is True


def test_candidate_retrieval_small_catalog_honors_blocked_ids_and_filters() -> None:
    catalog = [
        {"id": 1, "lang_code": "te", "platforms": ["Netflix"], "runtime": 120},
        {"id": 2, "lang_code": "te", "platforms": ["Netflix"], "runtime": 120},
        {"id": 3, "lang_code": "hi", "platforms": ["Prime Video"], "runtime": 150},
    ]
    id_to_idx = {1: 0, 2: 1, 3: 2}
    mat = np.eye(3, dtype=np.float32)
    state = {"excluded_ids": {2}, "neg_ids": set(), "pos_ids": set(), "labeled_count": 0}
    idxs, _ = retrieve_candidates(
        state,
        catalog,
        id_to_idx,
        mat,
        filters={"lang": "te", "platform": "Netflix"},
        max_candidates=50,
        include_muse_cross_lang=False,
    )
    assert idxs == [0]


def test_hybrid_rag_critic_splits_multi_director_cap() -> None:
    cands = [
        {"tmdb_id": 1, "year": 2023, "is_released": True, "director": "Raj Nidimoru, Krishna D.K."},
        {"tmdb_id": 2, "year": 2022, "is_released": True, "director": "Raj Nidimoru"},
        {"tmdb_id": 3, "year": 2021, "is_released": True, "director": "Raj Nidimoru, Krishna D.K."},
    ]
    res = AgenticSelfCritic.verify_and_filter(
        cands, valid_catalog_ids={1, 2, 3}, max_per_director=2, top_k=5
    )
    assert [r["tmdb_id"] for r in res] == [1, 2]


def test_calibrated_action_heads_parse_ts_no_name_error() -> None:
    heads = CalibratedActionHeads()
    n = 60
    X = np.random.default_rng(42).normal(size=(n, 12)).astype(np.float32)
    id_to_idx = {1000 + i: i for i in range(n)}
    events = [
        {"tmdb_id": 1000 + (i % 30), "event_type": "dislike", "occurred_at": "2026-10-01T10:00:00Z"}
        for i in range(60)
    ] + [
        {"tmdb_id": 1030 + (i % 30), "event_type": "watch", "occurred_at": "2026-10-01T10:00:00Z"}
        for i in range(60)
    ]
    impressions = [
        {"tmdb_id": 1000 + (i % n), "shown_at": "2026-09-01T10:00:00Z", "clicked": (i % n) >= 30}
        for i in range(520)
    ]
    report = heads.fit(
        X,
        events,
        impressions,
        id_to_idx,
        candidate_metrics={"ndcg_at_k": 0.72, "calibration_kl": 0.05, "ild": 0.45},
        baseline_metrics={"ndcg_at_k": 0.65, "calibration_kl": 0.05, "ild": 0.45},
    )
    assert report["active"] is True
    assert "finish" in report["trained_heads"]


def test_social_predictor_sequel_keys_not_conflated() -> None:
    assert _keys_compatible("pushpa", "pushpa2therule") is False
    assert _keys_compatible("kgfchapter1", "kgfchapter2") is False
    assert _keys_compatible("baahubali", "baahubali2") is False
    assert _keys_compatible("kalki2898ad", "kalki2898ad") is True


def test_temporal_cv_excludes_train_items_scales_mae_and_computes_ece() -> None:
    catalog = [
        {"id": 100 + i, "genres": ["Thriller"], "popularity": 10.0, "lang_code": "te" if i % 2 == 0 else "en"}
        for i in range(15)
    ]
    events = [
        {"type": "rate", "itemId": 100 + i, "value": 5.0 if i % 2 == 0 else 2.0, "ts": 1000 + i * 100}
        for i in range(10)
    ]

    # Scorer returns [0, 1] probability predictions; previously MAE compared 5.0 vs 0.9 (~4.1!)
    def prob_scorer(train_ev, items):
        return {m["id"]: (0.9 if (m["id"] - 100) % 2 == 0 else 0.25) for m in items}

    res = temporal_cv(events, catalog, prob_scorer, min_train=4, k=5)
    assert res["mode"] == "real"
    assert res["rating_mae"] < 0.6
    assert "calibration_ece" in res
    assert "slice_ece" in res and "te" in res["slice_ece"]


def test_seed_catalog_string_cast_fallback_keywords_and_quantized_embeddings(tmp_path: Path) -> None:
    assert _clean_str_list("Prabhas, Rana Daggubati, Anushka Shetty") == [
        "Prabhas",
        "Rana Daggubati",
        "Anushka Shetty",
    ]
    kws = extract_fallback_keywords(
        {"overview": "An undercover detective investigates a murder conspiracy and bank heist in Hyderabad."}
    )
    assert "murder mystery" in kws and "investigation" in kws and "heist" in kws

    emb_cache = tmp_path / ".embedding_cache.json"
    vec = [0.1] * 768
    emb_cache.write_text(json.dumps({"579974": vec}), encoding="utf-8")
    sizes = export_quantized_embeddings([{"id": 579974, "title": "RRR"}], tmp_path / "out", emb_cache)
    assert sizes.get("embeddings.bin") == 768
    assert (tmp_path / "out" / "embeddings-index.json").exists()
