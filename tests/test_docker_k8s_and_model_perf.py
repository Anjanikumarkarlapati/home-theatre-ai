from __future__ import annotations

import glob
import time
from pathlib import Path
from typing import Any

import numpy as np
import yaml
from fastapi.testclient import TestClient

from backend.main import create_app
from backend.recsys_runtime import CatalogMemoryCache
from recsys_models.ensemble import PersonalRecSysPipeline
from recsys_models.gbdt_ranker import LinUCBScorer, build_feature_matrix, stage0_blend

REPO_ROOT = Path(__file__).resolve().parents[1]


def test_healthz_liveness_is_zero_db_and_no_store() -> None:
    app = create_app()
    client = TestClient(app)
    res = client.get("/healthz")
    assert res.status_code == 200
    assert res.json().get("status") == "ok"
    assert "no-store" in res.headers.get("cache-control", "")
    assert res.headers.get("x-content-type-options") == "nosniff"


def test_stage0_blend_renormalizes_active_signals_when_neural_cols_flat() -> None:
    rng = np.random.default_rng(7)
    n = 400
    signals = {
        "dense_sim": rng.uniform(0.05, 0.95, n).astype(np.float32),
        "ncf_score": np.full(n, 0.5, dtype=np.float32),
        "lstm_score": np.full(n, 0.5, dtype=np.float32),
        "sasrec_score": np.full(n, 0.5, dtype=np.float32),
        "gan_margin": np.full(n, 0.5, dtype=np.float32),
        "linucb_score": rng.uniform(0.05, 0.95, n).astype(np.float32),
        "bayesian_quality": rng.uniform(0.2, 0.95, n).astype(np.float32),
        "freshness": rng.uniform(0.2, 0.95, n).astype(np.float32),
        "social_buzz": rng.uniform(0.2, 0.95, n).astype(np.float32),
        "director_cast_affinity": rng.uniform(0.05, 0.95, n).astype(np.float32),
        "ott_match": np.ones(n, dtype=np.float32),
        "runtime_fit": rng.uniform(0.2, 0.95, n).astype(np.float32),
    }
    mat = build_feature_matrix(signals)
    blended = stage0_blend(mat)
    assert blended.shape == (n,)
    assert np.all(np.isfinite(blended))
    assert float(np.max(blended) - np.min(blended)) > 0.30


def test_linucb_float32_cached_scoring_matches_fit_and_runs_fast() -> None:
    rng = np.random.default_rng(13)
    X = rng.normal(size=(500, 24)).astype(np.float32)
    id_to_idx = {1000 + i: i for i in range(500)}
    user_state = {
        "labeled_events": [
            {"item_id": 1000, "label": 1.0},
            {"item_id": 1004, "label": 1.0},
            {"item_id": 1009, "label": 1.0},
            {"item_id": 1001, "label": 0.0},
            {"item_id": 1002, "label": 0.0},
        ]
    }
    scorer = LinUCBScorer(alpha=0.25)
    fit_scores = scorer.fit_and_score(X, user_state, id_to_idx)

    hydrated = LinUCBScorer(alpha=0.25)
    assert hydrated.load_state(scorer.serialize_state()) is True

    t0 = time.perf_counter()
    cached_scores = hydrated.score_cached(X)
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert cached_scores is not None
    assert np.allclose(fit_scores, cached_scores, atol=1e-4)
    assert elapsed_ms < 25.0


def test_catalog_memory_cache_reuses_precomputed_vectors() -> None:
    raw_catalog: list[dict[str, Any]] = [
        {
            "tmdb_id": 100 + i,
            "id": 100 + i,
            "title": f"Movie {i}",
            "year": 2022,
            "release_date": "2022-06-15",
            "lang_code": "te" if i % 3 == 0 else ("hi" if i % 3 == 1 else "en"),
            "original_language": "te" if i % 3 == 0 else ("hi" if i % 3 == 1 else "en"),
            "genres": ["Action", "Thriller"] if i % 2 == 0 else ["Drama", "Comedy"],
            "score": 7.8,
            "votes": 5000 + i * 10,
            "is_released": True,
        }
        for i in range(60)
    ]
    cache = CatalogMemoryCache(ttl_sec=300)
    fake_cur = object()
    loaded, embs, hit = cache.get_or_load(
        fake_cur,
        load_catalog_fn=lambda _cur: raw_catalog,
        load_embeddings_fn=lambda _cur, _ids: None,
        use_embeddings=False,
    )
    assert hit is False

    vecs1 = cache.get_or_build_vectors(loaded, embs)
    vecs2 = cache.get_or_build_vectors(loaded, embs)
    assert vecs1 is not None
    assert vecs1 is vecs2
    assert len(vecs1[0]) == len(raw_catalog)

    pipeline = PersonalRecSysPipeline()
    result = pipeline.recommend(
        profile_id="primary",
        events=[
            {"tmdb_id": 100, "event_type": "dislike", "ts": 1_700_000_000},
            {"tmdb_id": 101, "event_type": "like", "ts": 1_700_000_010},
        ],
        catalog=raw_catalog,
        top_k=10,
        train_models=False,
        _precomputed_vecs=vecs1,
    )
    items = result["items"]
    assert len(items) == 10
    assert all((r.get("tmdb_id") or r.get("id")) != 100 for r in items)


def test_docker_and_kubernetes_manifests_parse_and_enforce_lb_autoscale_security() -> None:
    compose = yaml.safe_load((REPO_ROOT / "docker-compose.yml").read_text(encoding="utf-8"))
    assert "lb" in compose["services"]
    assert compose["services"]["lb"]["read_only"] is True
    assert compose["services"]["web"]["deploy"]["endpoint_mode"] == "dnsrr"
    assert compose["services"]["backend"]["deploy"]["endpoint_mode"] == "dnsrr"
    assert compose["services"]["web"]["deploy"]["update_config"]["order"] == "start-first"
    assert compose["services"]["backend"]["deploy"]["update_config"]["order"] == "start-first"

    nginx_conf = (REPO_ROOT / "docker" / "nginx.conf").read_text(encoding="utf-8")
    assert "least_conn;" in nginx_conf
    assert "resolver 127.0.0.11" in nginx_conf
    assert "server_tokens off;" in nginx_conf

    k8s_files = sorted(glob.glob(str(REPO_ROOT / "k8s" / "*.yaml")))
    assert len(k8s_files) >= 14

    kinds: dict[str, list[dict[str, Any]]] = {}
    for path_str in k8s_files:
        docs = list(yaml.safe_load_all(Path(path_str).read_text(encoding="utf-8")))
        assert docs and all(d is not None for d in docs), f"Empty doc in {path_str}"
        for doc in docs:
            kinds.setdefault(doc["kind"], []).append(doc)

    # Restricted PodSecurity + HPA v2 + ResourceQuota + EWMA Ingress + PreferClose Services
    assert len(kinds["HorizontalPodAutoscaler"]) == 2
    for hpa in kinds["HorizontalPodAutoscaler"]:
        assert hpa["apiVersion"] == "autoscaling/v2"
        assert hpa["spec"]["behavior"]["scaleUp"]["selectPolicy"] == "Max"
        assert hpa["spec"]["behavior"]["scaleDown"]["selectPolicy"] == "Min"

    for svc in kinds["Service"]:
        assert svc["spec"]["trafficDistribution"] == "PreferClose"
        assert svc["spec"]["sessionAffinity"] == "None"

    ingress = kinds["Ingress"][0]
    ann = ingress["metadata"]["annotations"]
    assert ann["nginx.ingress.kubernetes.io/load-balance"] == "ewma"
    assert ann["nginx.ingress.kubernetes.io/ssl-redirect"] == "true"

    assert len(kinds["ResourceQuota"]) == 1
    assert len(kinds["LimitRange"]) == 1
    assert len(kinds["PodDisruptionBudget"]) == 2

    for dep in kinds["Deployment"]:
        pod_spec = dep["spec"]["template"]["spec"]
        assert pod_spec["automountServiceAccountToken"] is False
        assert pod_spec["securityContext"]["runAsNonRoot"] is True
        assert pod_spec["securityContext"]["seccompProfile"]["type"] == "RuntimeDefault"
        container = pod_spec["containers"][0]
        assert container["securityContext"]["readOnlyRootFilesystem"] is True
        assert container["securityContext"]["allowPrivilegeEscalation"] is False
        assert container["securityContext"]["capabilities"]["drop"] == ["ALL"]
