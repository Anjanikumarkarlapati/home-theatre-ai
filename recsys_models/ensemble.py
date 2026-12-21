"""PersonalRecSysPipeline orchestrating all neural, sequential, adversarial, GBDT, and RAG stages.

Shared contract with ``backend/routers/recommendations.py``:
    pipeline = PersonalRecSysPipeline()
    pipeline.fit_profile(events, catalog, embeddings=None, *, seed=42) -> dict
    pipeline.recommend(profile_id, events, catalog, embeddings=None, filters=None, top_k=20, query=None, use_llm=False) -> dict
"""

from __future__ import annotations

import math
import time
from datetime import date
from typing import Any, Mapping

import numpy as np

from recommender import is_modern_release, is_released, mmr_rerank, why_text
from recsys_eval import temporal_cv

from ._features import (
    build_catalog_embeddings,
    build_profile_vector,
    build_user_state,
    extract_director_cast_affinity,
    extract_ott_match,
    extract_runtime_fit,
    extract_static_signals,
    filter_recommendable_catalog,
    item_id,
    item_lang,
    item_platforms,
    item_runtime,
    parse_ts,
    seed_everything,
)
from .agentic_rag import AgenticRAGRecommender
from .gan_hard_negatives import AdversarialHardNegativeSampler
from .gbdt_ranker import (
    MIN_GBDT_EVENTS,
    GBDTMetaRanker,
    LinUCBScorer,
    build_feature_matrix,
    stage0_blend,
)
from .muse_agent import compute_muse_discoveries
from .sasrec_transformer import SASRecModel
from .sequential_rnn import LSTMSequenceModel
from .two_tower_ncf import TwoTowerNCFModel

__all__ = ["MODEL_VERSION", "PersonalRecSysPipeline", "run_ablation"]

MODEL_VERSION = "recsys-v2-multi"
_COLD_THRESHOLD = 3


def _find_anchor_id(
    movie: Mapping[str, Any],
    pos_indices: list[int],
    item_matrix: np.ndarray,
    catalog: list[dict[str, Any]],
    movie_idx: int,
) -> int | None:
    if not pos_indices or movie_idx >= item_matrix.shape[0]:
        return None
    sims = item_matrix[pos_indices] @ item_matrix[movie_idx]
    best_pos = int(np.argmax(sims))
    if float(sims[best_pos]) < 0.05:
        return None
    aid = item_id(catalog[pos_indices[best_pos]])
    return aid if aid > 0 else None


class PersonalRecSysPipeline:
    """Multi-model CPU-fast personal recommendation pipeline with honest cold-start gating."""

    def __init__(self, *, emb_dim: int = 64, min_gbdt_events: int = MIN_GBDT_EVENTS) -> None:
        self.emb_dim = int(emb_dim)
        self.min_gbdt_events = int(min_gbdt_events)
        self.ncf = TwoTowerNCFModel()
        self.lstm = LSTMSequenceModel(max_len=30)
        self.sasrec = SASRecModel(max_len=30)
        self.gan = AdversarialHardNegativeSampler(emb_dim=emb_dim)
        self.linucb = LinUCBScorer()
        self.gbdt = GBDTMetaRanker(min_events=min_gbdt_events)
        self.rag = AgenticRAGRecommender()
        self._last_fit: dict[str, Any] | None = None

    def _compute_all_signals(
        self,
        state: Mapping[str, Any],
        catalog: list[dict[str, Any]],
        ids: list[int],
        id_to_idx: Mapping[int, int],
        item_matrix: np.ndarray,
        *,
        filters: Mapping[str, Any] | None = None,
        today: date | str | None = None,
        train_models: bool = True,
        seed: int = 42,
    ) -> dict[str, Any]:
        n = len(catalog)
        labeled_count = int(state["labeled_count"])
        static = extract_static_signals(catalog, today=today)
        ott_match = extract_ott_match(state, catalog, id_to_idx, filters=filters)
        runtime_fit = extract_runtime_fit(state, catalog, id_to_idx, filters=filters)
        dir_cast_aff = extract_director_cast_affinity(state, catalog, id_to_idx)

        if labeled_count < _COLD_THRESHOLD or n == 0:
            zeros = np.full(n, 0.5, dtype=np.float32)
            signals = {
                "dense_sim": zeros,
                "ncf_score": zeros,
                "lstm_score": zeros,
                "sasrec_score": zeros,
                "gan_margin": zeros,
                "linucb_score": zeros,
                "bayesian_quality": static["bayesian_quality"],
                "freshness": static["freshness"],
                "social_buzz": static["social_buzz"],
                "director_cast_affinity": dir_cast_aff,
                "ott_match": ott_match,
                "runtime_fit": runtime_fit,
            }
            feat_mat = build_feature_matrix(signals)
            # Cold-start: pure quality + freshness + buzz + filter affinity
            cold_scores = np.clip(
                0.55 * static["bayesian_quality"]
                + 0.25 * static["freshness"]
                + 0.12 * static["social_buzz"]
                + 0.05 * ott_match
                + 0.03 * runtime_fit,
                0.0,
                1.0,
            ).astype(np.float32)
            return {
                "stage": "cold",
                "active_models": ["bayesian_quality", "freshness", "mmr"],
                "signals": signals,
                "feature_matrix": feat_mat,
                "scores": cold_scores,
                "fit_summary": {"stage": "cold", "labeled_count": labeled_count},
            }

        user_vec = build_profile_vector(state, id_to_idx, item_matrix)
        dense_sim = np.clip(0.5 * ((item_matrix @ user_vec) + 1.0), 0.0, 1.0).astype(np.float32)

        pos_idxs = [id_to_idx[mid] for mid in state["pos_ids"] if mid in id_to_idx]
        neg_idxs = [id_to_idx[mid] for mid in state["neg_ids"] if mid in id_to_idx]

        fit_details: dict[str, Any] = {"labeled_count": labeled_count}
        hard_negs: np.ndarray | None = None

        if train_models:
            seed_everything(seed)
            pos_embs = item_matrix[pos_idxs] if pos_idxs else np.zeros((0, item_matrix.shape[1]), dtype=np.float32)
            neg_embs = item_matrix[neg_idxs] if neg_idxs else None
            fit_details["gan"] = self.gan.fit(pos_embs, neg_embs, user_vec, steps=12, seed=seed)
            if self.gan.trained:
                hard_negs = self.gan.sample_hard_negatives(n=12, seed=seed)
            fit_details["ncf"] = self.ncf.fit(
                item_matrix, user_vec, state, id_to_idx, hard_neg_vecs=hard_negs, seed=seed
            )
            fit_details["lstm"] = self.lstm.fit(item_matrix, state, id_to_idx, seed=seed)
            fit_details["sasrec"] = self.sasrec.fit(item_matrix, state, id_to_idx, seed=seed)

        gan_margin = self.gan.discriminator_margin_scores(item_matrix, user_vec)
        ncf_score = self.ncf.score(item_matrix, user_vec)
        lstm_score = self.lstm.score(item_matrix, state, id_to_idx)
        sasrec_score = self.sasrec.score(item_matrix, state, id_to_idx)
        linucb_score = self.linucb.fit_and_score(item_matrix, state, id_to_idx)

        signals = {
            "dense_sim": dense_sim,
            "ncf_score": ncf_score,
            "lstm_score": lstm_score,
            "sasrec_score": sasrec_score,
            "gan_margin": gan_margin,
            "linucb_score": linucb_score,
            "bayesian_quality": static["bayesian_quality"],
            "freshness": static["freshness"],
            "social_buzz": static["social_buzz"],
            "director_cast_affinity": dir_cast_aff,
            "ott_match": ott_match,
            "runtime_fit": runtime_fit,
        }
        feat_mat = build_feature_matrix(signals)

        if train_models:
            fit_details["gbdt"] = self.gbdt.fit(feat_mat, state, id_to_idx, seed=seed)

        active_models = [
            "dense_sim",
            "two_tower_ncf",
            "lstm_seq",
            "sasrec_transformer",
            "gan_hard_neg",
            "linucb",
            "bayesian_quality",
            "freshness",
            "mmr",
        ]
        if self.gbdt.active and labeled_count >= self.min_gbdt_events:
            stage = "multi_model_gbdt"
            active_models.append(f"gbdt_meta_ranker:{self.gbdt.backend_name}")
            scores = self.gbdt.predict(feat_mat)
        else:
            stage = "stage0_hybrid"
            scores = stage0_blend(feat_mat)

        fit_details["stage"] = stage
        fit_details["active_models"] = active_models
        return {
            "stage": stage,
            "active_models": active_models,
            "signals": signals,
            "feature_matrix": feat_mat,
            "scores": scores,
            "fit_summary": fit_details,
        }

    def fit_profile(
        self,
        events: list[dict[str, Any]],
        catalog: list[dict[str, Any]],
        embeddings: dict[int, Any] | np.ndarray | None = None,
        *,
        seed: int = 42,
        today: date | str | None = None,
    ) -> dict[str, Any]:
        """Train all active profile models deterministically on CPU."""
        t0 = time.perf_counter()
        state = build_user_state(events)
        ids, id_to_idx, item_matrix = build_catalog_embeddings(catalog, embeddings, dim=self.emb_dim)
        res = self._compute_all_signals(
            state,
            catalog,
            ids,
            id_to_idx,
            item_matrix,
            today=today,
            train_models=True,
            seed=seed,
        )
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self._last_fit = {
            "stage": res["stage"],
            "active_models": res["active_models"],
            "latency_ms": round(elapsed_ms, 2),
            "catalog_size": len(catalog),
            "labeled_count": state["labeled_count"],
            "gbdt_backend": self.gbdt.backend_name,
            "gbdt_active": self.gbdt.active,
            "details": res["fit_summary"],
        }
        return self._last_fit

    def recommend(
        self,
        profile_id: str,
        events: list[dict[str, Any]],
        catalog: list[dict[str, Any]],
        embeddings: dict[int, Any] | np.ndarray | None = None,
        filters: Mapping[str, Any] | None = None,
        top_k: int = 20,
        query: str | None = None,
        use_llm: bool = False,
        *,
        seed: int = 42,
        today: date | str | None = None,
        _precomputed_vecs: tuple[list[int], dict[int, int], np.ndarray] | None = None,
    ) -> dict[str, Any]:
        """Rank recommendable items for ``profile_id`` adhering to the shared API contract."""
        t0 = time.perf_counter()
        k = max(1, int(top_k))
        safe_catalog = filter_recommendable_catalog(catalog, today=today)
        state = build_user_state(events)

        if _precomputed_vecs is not None and len(_precomputed_vecs[0]) == len(safe_catalog):
            ids, id_to_idx, item_matrix = _precomputed_vecs
        else:
            ids, id_to_idx, item_matrix = build_catalog_embeddings(safe_catalog, embeddings, dim=self.emb_dim)

        if not safe_catalog:
            return {
                "profile_id": str(profile_id),
                "model_version": MODEL_VERSION,
                "cold_start_stage": "cold",
                "active_models": ["bayesian_quality", "freshness", "mmr"],
                "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
                "parsed_constraints": None,
                "critique_trace": None,
                "items": [],
                "muse_discoveries": [],
            }

        res = self._compute_all_signals(
            state,
            safe_catalog,
            ids,
            id_to_idx,
            item_matrix,
            filters=filters,
            today=today,
            train_models=True,
            seed=seed,
        )
        scores = res["scores"]
        signals = res["signals"]
        active_models = list(res["active_models"])
        excluded_ids = set(state["excluded_ids"])
        pos_idxs = [id_to_idx[mid] for mid in state["pos_ids"] if mid in id_to_idx]

        parsed_constraints: dict[str, Any] | None = None
        critique_trace: dict[str, Any] | None = None
        final_rows: list[tuple[int, float, str, int | None, dict[str, float]]] = []

        if query and str(query).strip():
            active_models.append("agentic_rag")
            rag_out = self.rag.recommend(
                str(query),
                safe_catalog,
                item_matrix,
                id_to_idx,
                scores,
                excluded_ids,
                filters=filters,
                top_k=k,
                use_llm=use_llm,
                today=today,
            )
            parsed_constraints = rag_out["parsed_constraints"]
            critique_trace = rag_out["critique_trace"]
            explanations = rag_out["explanations"]
            primary_anchor = rag_out["primary_anchor_id"]
            for idx, rag_score, rag_parts in rag_out["accepted"]:
                m = safe_catalog[idx]
                mid = item_id(m)
                ms = {name: round(float(signals[name][idx]), 4) for name in signals}
                ms.update(rag_parts)
                anchor_id = primary_anchor or _find_anchor_id(m, pos_idxs, item_matrix, safe_catalog, idx)
                final_rows.append((idx, rag_score, explanations.get(mid, why_text(m, today)), anchor_id, ms))
        else:
            f = filters or {}
            req_lang = str(f.get("lang") or "").strip().lower()
            if req_lang in ("all", "any"):
                req_lang = ""
            req_plat = str(f.get("platform") or "").strip().lower()
            if req_plat in ("all", "any"):
                req_plat = ""
            req_rt = 0.0
            if f.get("max_runtime") is not None:
                try:
                    req_rt = float(f["max_runtime"])
                except (TypeError, ValueError):
                    req_rt = 0.0

            eligible_indices: list[int] = []
            for idx, m in enumerate(safe_catalog):
                mid = item_id(m)
                if mid in excluded_ids:
                    continue
                if req_lang and item_lang(m) != req_lang:
                    continue
                if req_plat:
                    plats = [p.lower() for p in item_platforms(m)]
                    if not any(req_plat in p for p in plats):
                        continue
                if req_rt > 0:
                    rt = item_runtime(m)
                    if rt > 0 and rt > req_rt:
                        continue
                eligible_indices.append(idx)

            # Fast pre-slice before MMR so reranking stays well under CPU budget
            eligible_indices.sort(key=lambda i: -float(scores[i]))
            cand_indices = eligible_indices[: max(k * 3, 60)]
            cand_movies = [safe_catalog[i] for i in cand_indices]
            idx_by_id = {item_id(safe_catalog[i]): i for i in cand_indices}
            score_by_id = {item_id(safe_catalog[i]): float(scores[i]) for i in cand_indices}

            reranked = mmr_rerank(
                cand_movies,
                lambda_param=0.72,
                limit=k,
                score_fn=lambda mv: score_by_id.get(item_id(mv), 0.0),
                today=today,
                exclude_ids=excluded_ids,
            )
            for m in reranked:
                mid = item_id(m)
                idx = idx_by_id[mid]
                sc = float(scores[idx])
                ms = {name: round(float(signals[name][idx]), 4) for name in signals}
                anchor_id = _find_anchor_id(m, pos_idxs, item_matrix, safe_catalog, idx)
                why = why_text(m, today)
                if anchor_id is not None and res["stage"] != "cold":
                    a_idx = id_to_idx.get(anchor_id)
                    if a_idx is not None:
                        a_title = str(safe_catalog[a_idx].get("title") or "").strip()
                        if a_title and len(a_title) <= 28:
                            why = f"Like {a_title} · {why}"
                final_rows.append((idx, sc, why, anchor_id, ms))

        items_out: list[dict[str, Any]] = []
        for idx, sc, why, anchor_id, ms in final_rows:
            m = safe_catalog[idx]
            mid = item_id(m)
            # Final hard safety check
            if mid <= 0 or not is_modern_release(m) or not is_released(m.get("release_date"), today):
                continue
            match_pct = int(max(0, min(100, round(sc * 100.0))))
            items_out.append(
                {
                    "tmdb_id": mid,
                    "title": str(m.get("title") or ""),
                    "score": round(float(sc), 5),
                    "match_pct": match_pct,
                    "why": str(why)[:240],
                    "anchor_tmdb_id": anchor_id,
                    "model_scores": ms,
                }
            )

        muse_discoveries = compute_muse_discoveries(
            safe_catalog,
            events,
            items_out,
            top_k=min(6, max(1, k)),
            user_state=state,
            embeddings=embeddings,
            today=today,
        )

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return {
            "profile_id": str(profile_id),
            "model_version": MODEL_VERSION,
            "cold_start_stage": res["stage"],
            "active_models": active_models,
            "latency_ms": round(elapsed_ms, 2),
            "parsed_constraints": parsed_constraints,
            "critique_trace": critique_trace,
            "items": items_out,
            "muse_discoveries": muse_discoveries,
        }


def run_ablation(
    events: list[dict[str, Any]],
    catalog: list[dict[str, Any]],
    embeddings: dict[int, Any] | np.ndarray | None = None,
    *,
    min_train: int = 5,
    k: int = 10,
    seed: int = 42,
    today: date | str | None = None,
) -> dict[str, Any]:
    """Chronological expanding-window ablation via ``recsys_eval.temporal_cv``.

    Zero temporal leakage: ``temporal_cv`` strictly passes ``ordered[:t]`` into each scorer.
    """
    safe_catalog = filter_recommendable_catalog(catalog, today=today)
    ids, id_to_idx, item_matrix = build_catalog_embeddings(safe_catalog, embeddings, dim=64)
    static = extract_static_signals(safe_catalog, today=today)

    # Normalize events to recsys_eval expected keys while preserving exact timestamps
    cv_events: list[dict[str, Any]] = []
    for i, ev in enumerate(events):
        mid = ev.get("itemId") or ev.get("tmdb_id") or ev.get("tmdbId")
        etype = ev.get("type") or ev.get("event_type") or ev.get("eventType")
        ts = ev.get("ts") if ev.get("ts") is not None else ev.get("created_at")
        if mid and etype:
            row = dict(ev)
            row["itemId"] = int(mid)
            row["type"] = str(etype)
            row["ts"] = i if ts is None else int(parse_ts(ts))
            cv_events.append(row)

    # Ensure catalog items expose "id" for recsys_eval.temporal_cv
    eval_catalog = []
    for m in safe_catalog:
        copy = dict(m)
        copy["id"] = item_id(m)
        eval_catalog.append(copy)

    def stage0_baseline_scorer(train_ev: list[dict[str, Any]], cat_items: list[dict[str, Any]]) -> dict[int, float]:
        st = build_user_state(train_ev)
        uvec = build_profile_vector(st, id_to_idx, item_matrix)
        dense = np.clip(0.5 * ((item_matrix @ uvec) + 1.0), 0.0, 1.0)
        sc = 0.45 * dense + 0.35 * static["bayesian_quality"] + 0.20 * static["freshness"]
        return {ids[i]: float(sc[i]) for i in range(len(ids))}

    def multi_model_scorer(train_ev: list[dict[str, Any]], cat_items: list[dict[str, Any]]) -> dict[int, float]:
        pipe = PersonalRecSysPipeline(emb_dim=64)
        st = build_user_state(train_ev)
        out = pipe._compute_all_signals(
            st,
            safe_catalog,
            ids,
            id_to_idx,
            item_matrix,
            today=today,
            train_models=True,
            seed=seed,
        )
        sc = out["scores"]
        return {ids[i]: float(sc[i]) for i in range(len(ids))}

    base_metrics = temporal_cv(cv_events, eval_catalog, stage0_baseline_scorer, min_train=min_train, k=k)
    mm_metrics = temporal_cv(cv_events, eval_catalog, multi_model_scorer, min_train=min_train, k=k)

    deltas = {}
    for metric in ("ndcg_at_k", "hit_rate_at_k", "calibration_kl", "ild", "catalog_coverage"):
        deltas[metric] = round(float(mm_metrics.get(metric, 0.0)) - float(base_metrics.get(metric, 0.0)), 4)

    return {
        "mode": mm_metrics.get("mode", "fixture_only"),
        "stage0_baseline": base_metrics,
        "multi_model_ensemble": mm_metrics,
        "delta": deltas,
    }
