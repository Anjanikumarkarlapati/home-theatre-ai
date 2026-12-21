"""Unit tests for /recommendations/generate, /concierge, and seed_catalog enrichment."""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import psycopg
import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend import seed_catalog
from backend.auth_deps import Principal, require_principal
from backend.auth_tokens import mint_access_token
from backend.config import get_settings
from backend.db import get_conn
from backend.main import create_app
from backend.routers import recommendations as rec_router
from embeddings import DEFAULT_DIMS, DEFAULT_PROVIDER, _text_hash, build_item_text


class _FakeCursor:
    def __init__(self, conn: "_FakeConn") -> None:
        self.conn = conn
        self._last_rows: list[dict[str, Any]] = []

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *_args: Any) -> None:
        return None

    def execute(self, sql: str, params: Any = None) -> None:
        self.conn.queries.append((sql, params))
        norm = " ".join(sql.split()).lower()

        if "savepoint" in norm:
            self._last_rows = []
            return
        if "from public.profiles where id = %s" in norm:
            pid = params[0] if params else None
            self._last_rows = [{"id": pid}] if pid in self.conn.profiles else []
            return
        if "from public.user_events" in norm:
            self._last_rows = list(self.conn.events)
            return
        if "from public.catalog_movies" in norm:
            self._last_rows = list(self.conn.catalog_rows)
            return
        if "from public.catalog_embeddings" in norm:
            if self.conn.embeddings_error is not None:
                raise self.conn.embeddings_error
            self._last_rows = list(self.conn.embedding_rows)
            return
        if "delete from public.profile_recommendations" in norm:
            self.conn.deleted_profiles.append(params[0])
            self._last_rows = []
            return
        if "insert into public.profile_recommendations" in norm:
            self.conn.upserted_recs.append(params)
            self._last_rows = []
            return
        if "insert into public.catalog_embeddings" in norm:
            if self.conn.embeddings_error is not None:
                raise self.conn.embeddings_error
            self.conn.upserted_embeddings.append(params)
            self._last_rows = []
            return
        self._last_rows = []

    def fetchone(self) -> dict[str, Any] | None:
        return self._last_rows[0] if self._last_rows else None

    def fetchall(self) -> list[dict[str, Any]]:
        return list(self._last_rows)


class _FakeConn:
    def __init__(
        self,
        *,
        profiles: set[str] | None = None,
        events: list[dict[str, Any]] | None = None,
        catalog_rows: list[dict[str, Any]] | None = None,
        embedding_rows: list[dict[str, Any]] | None = None,
        embeddings_error: Exception | None = None,
    ) -> None:
        self.profiles = profiles if profiles is not None else {"primary"}
        self.events = events if events is not None else []
        self.catalog_rows = catalog_rows if catalog_rows is not None else []
        self.embedding_rows = embedding_rows if embedding_rows is not None else []
        self.embeddings_error = embeddings_error
        self.queries: list[tuple[str, Any]] = []
        self.deleted_profiles: list[str] = []
        self.upserted_recs: list[Any] = []
        self.upserted_embeddings: list[Any] = []
        self.committed = False

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self)

    def commit(self) -> None:
        self.committed = True


class _FakePipeline:
    def __init__(self, result: dict[str, Any] | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self.result = result or {
            "profile_id": "primary",
            "model_version": "ensemble-v1",
            "cold_start_stage": "warm",
            "active_models": ["two_tower_ncf", "linucb", "calibrated_mmr"],
            "latency_ms": 12.4,
            "parsed_constraints": {"mood": "thriller", "lang": "te"},
            "critique_trace": {"grounded": True, "dropped_hallucinations": 0},
            "items": [
                {
                    "tmdb_id": 579974,
                    "title": "RRR",
                    "score": 0.94,
                    "match_pct": 94,
                    "why": "Matches Telugu high-energy action taste.",
                    "anchor_tmdb_id": 256040,
                    "model_scores": {"two_tower_ncf": 0.91, "linucb": 0.03},
                }
            ],
        }

    def recommend(self, **kwargs: Any) -> dict[str, Any]:
        self.calls.append(kwargs)
        out = dict(self.result)
        out["profile_id"] = kwargs["profile_id"]
        return out


def _sample_catalog_rows() -> list[dict[str, Any]]:
    return [
        {
            "tmdb_id": 579974,
            "title": "RRR",
            "year": 2022,
            "original_language": "te",
            "lang_code": "te",
            "genres": ["Action", "Drama"],
            "moods": ["thriller", "epic"],
            "platforms": ["Netflix"],
            "director": "S. S. Rajamouli",
            "vote_average": 8.2,
            "vote_count": 1200,
            "poster_path": "/rrr.jpg",
            "metadata": {
                "keywords": ["rebellion", "friendship"],
                "cast": ["N. T. Rama Rao Jr.", "Ram Charan"],
                "runtime": 182,
                "overview": "Two revolutionaries fight against colonial rule.",
                "release_date": "2022-03-24",
                "is_released": True,
            },
        }
    ]


def _make_client(
    monkeypatch: pytest.MonkeyPatch,
    conn: _FakeConn,
    pipeline: _FakePipeline | None = None,
    *,
    require_real_jwt: bool = False,
) -> tuple[TestClient, _FakePipeline]:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-recsys-secret-key-at-least-32-bytes!")
    pipe = pipeline or _FakePipeline()
    monkeypatch.setattr(rec_router, "_get_pipeline", lambda: pipe)
    app = create_app()
    app.dependency_overrides[get_conn] = lambda: conn
    if not require_real_jwt:
        app.dependency_overrides[require_principal] = lambda: Principal(
            profile_id="primary",
            token_version=1,
            scopes=("profile:read", "profile:write", "recs:read", "concierge:llm"),
            token_type="at+jwt",
            jti="test-recsys-jti",
            auth_level="password",
        )
    return TestClient(app), pipe


def test_generate_recommendations_filtered_parameterizes_without_poisoning_cache(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.auth_deps import recs_rate_limiter
    from backend.recsys_runtime import reset_runtime_caches

    reset_runtime_caches()
    recs_rate_limiter.clear_all()
    vec = [0.0] * DEFAULT_DIMS
    vec[0] = 1.0
    conn = _FakeConn(
        events=[
            {
                "id": "ev-1",
                "profile_id": "primary",
                "event_type": "like",
                "tmdb_id": 256040,
                "media_type": "movie",
                "value": 1,
                "meta": {"title": "Baahubali"},
                "device_class": "web",
                "client_event_id": "c1",
                "created_at": datetime(2026, 10, 1, tzinfo=timezone.utc),
            }
        ],
        catalog_rows=_sample_catalog_rows(),
        embedding_rows=[
            {
                "tmdb_id": 579974,
                "dims": DEFAULT_DIMS,
                "embedding_text": "[" + ",".join(str(x) for x in vec) + "]",
            }
        ],
    )
    client, pipe = _make_client(monkeypatch, conn)

    res = client.post(
        "/api/v1/profiles/primary/recommendations/generate",
        json={"lang": "TE", "platform": "Netflix", "maxRuntime": 200, "topK": 10},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["profile_id"] == "primary"
    assert body["model_version"] == "ensemble-v1"
    assert body["cold_start_stage"] == "warm"
    assert body["active_models"] == ["two_tower_ncf", "linucb", "calibrated_mmr"]
    assert body["persisted_count"] == 0
    assert body["served_from_cache"] is False
    assert body["items"][0]["tmdb_id"] == 579974
    assert body["items"][0]["match_pct"] == 94

    # Filtered slices must NOT overwrite the unfiltered home recommendation cache
    # (recs_rate_limiter.hit_db legitimately commits auth_rate_limits on conn).
    assert conn.deleted_profiles == []
    assert conn.upserted_recs == []
    assert not any(
        "delete from public.profile_recommendations" in q[0].lower()
        or "insert into public.profile_recommendations" in q[0].lower()
        for q in conn.queries
    )

    # Verify embeddings + filters forwarded to pipeline
    call = pipe.calls[0]
    assert call["filters"] == {"lang": "te", "platform": "Netflix", "max_runtime": 200}
    assert call["embeddings"] is not None and 579974 in call["embeddings"]
    assert len(call["embeddings"][579974]) == DEFAULT_DIMS
    assert call["top_k"] == 10
    assert call["query"] is None
    assert call["use_llm"] is False

    # Verify SQL parameterization for full-catalog scan (preserves cross-language Muse candidates)
    cat_sql, cat_params = next((q for q in conn.queries if "from public.catalog_movies" in q[0].lower()))
    assert "year >= %s" in cat_sql
    assert "limit %s" in cat_sql.lower()
    assert "Netflix" not in cat_sql
    assert cat_params == (2000, 10000)

    # Verify user_events query is bounded with LIMIT
    ev_sql, ev_params = next((q for q in conn.queries if "from public.user_events" in q[0].lower()))
    assert "limit %s" in ev_sql.lower()
    assert ev_params == ("primary", 10000)


def test_generate_recommendations_persists_and_parameterizes(monkeypatch: pytest.MonkeyPatch) -> None:
    from contextlib import contextmanager

    from backend.auth_deps import recs_rate_limiter
    from backend.recsys_runtime import reset_runtime_caches

    reset_runtime_caches()
    recs_rate_limiter.clear_all()
    vec = [0.0] * DEFAULT_DIMS
    vec[0] = 1.0
    conn = _FakeConn(
        events=[
            {
                "id": "ev-1",
                "profile_id": "primary",
                "event_type": "like",
                "tmdb_id": 256040,
                "media_type": "movie",
                "value": 1,
                "meta": {"title": "Baahubali"},
                "device_class": "web",
                "client_event_id": "c1",
                "created_at": datetime(2026, 10, 1, tzinfo=timezone.utc),
            }
        ],
        catalog_rows=_sample_catalog_rows(),
        embedding_rows=[
            {
                "tmdb_id": 579974,
                "dims": DEFAULT_DIMS,
                "embedding_text": "[" + ",".join(str(x) for x in vec) + "]",
            }
        ],
    )
    bg_conn = _FakeConn()

    @contextmanager
    def _fake_bg_conn():
        yield bg_conn

    monkeypatch.setattr(rec_router, "open_fresh_connection", _fake_bg_conn)
    client, pipe = _make_client(monkeypatch, conn)

    res = client.post(
        "/api/v1/profiles/primary/recommendations/generate",
        json={"topK": 10, "forceRefresh": True},
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["profile_id"] == "primary"
    assert body["model_version"] == "ensemble-v1"
    assert body["persisted_count"] == 1
    assert body["served_from_cache"] is False
    assert body["items"][0]["tmdb_id"] == 579974

    # Verify async background persistence uses an independent DB connection & commits
    assert bg_conn.committed is True
    assert bg_conn.deleted_profiles == ["primary"]
    assert len(bg_conn.upserted_recs) == 1
    assert bg_conn.upserted_recs[0][1] == 579974
    assert pipe.calls[0]["filters"] is None
    assert pipe.calls[0]["embeddings"] is not None and 579974 in pipe.calls[0]["embeddings"]
    assert pipe.calls[0]["top_k"] == 10
    cat_sql, cat_params = next((q for q in conn.queries if "from public.catalog_movies" in q[0].lower()))
    assert "year >= %s" in cat_sql
    assert cat_params == (2000, 10000)
    reset_runtime_caches()


def test_generate_recommendations_404_when_profile_missing(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = _FakeConn(profiles={"primary"})
    client, _ = _make_client(monkeypatch, conn, require_real_jwt=True)
    token, _ = mint_access_token(
        profile_id="unknown_user",
        token_version=1,
        scopes=("profile:read", "recs:read"),
        settings=get_settings(),
    )
    res = client.post(
        "/api/v1/profiles/unknown_user/recommendations/generate",
        json={},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert res.status_code == 401
    # Authenticated principal for missing profile returns 404 via direct override
    client.app.dependency_overrides[require_principal] = lambda: Principal(
        profile_id="unknown_user",
        token_version=1,
        scopes=("profile:read", "recs:read"),
        token_type="at+jwt",
        jti="j-missing",
        auth_level="password",
    )
    res2 = client.post("/api/v1/profiles/unknown_user/recommendations/generate", json={})
    assert res2.status_code == 404
    assert res2.json()["detail"] == "Profile not found."


def test_generate_recommendations_graceful_pgvector_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = _FakeConn(
        catalog_rows=_sample_catalog_rows(),
        embeddings_error=psycopg.errors.UndefinedTable('relation "public.catalog_embeddings" does not exist'),
    )
    client, pipe = _make_client(monkeypatch, conn)

    res = client.post("/api/v1/profiles/primary/recommendations/generate", json={"topK": 5})
    assert res.status_code == 200, res.text
    assert pipe.calls[0]["embeddings"] is None
    assert any("rollback to savepoint" in sql.lower() for sql, _ in conn.queries)


def test_concierge_happy_path_and_sql_injection_safety(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = _FakeConn(catalog_rows=_sample_catalog_rows())
    client, pipe = _make_client(monkeypatch, conn)

    payload = {
        "query": "Telugu thriller'; DROP TABLE public.profiles; --",
        "lang": "te",
        "platform": "Netflix' OR '1'='1",
        "maxRuntime": 180,
        "topK": 8,
        "useLlm": False,
    }
    res = client.post("/api/v1/profiles/primary/concierge", json=payload)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["parsed_constraints"] == {"mood": "thriller", "lang": "te"}
    assert body["critique_trace"] == {"grounded": True, "dropped_hallucinations": 0}
    assert body["active_models"] == ["two_tower_ncf", "linucb", "calibrated_mmr"]
    assert body["model_version"] == "ensemble-v1"
    assert body["items"][0]["tmdb_id"] == 579974
    assert pipe.calls[0]["query"] == payload["query"]
    assert pipe.calls[0]["use_llm"] is False

    # Ensure untrusted values never appear inside SQL text
    for sql, _params in conn.queries:
        assert "DROP TABLE" not in sql
        assert "OR '1'='1" not in sql


def test_auth_and_pydantic_bounds(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = _FakeConn(catalog_rows=_sample_catalog_rows())
    client, _ = _make_client(monkeypatch, conn, require_real_jwt=True)

    # Missing/wrong token -> 401
    assert client.post("/api/v1/profiles/primary/recommendations/generate", json={}).status_code == 401
    assert (
        client.post(
            "/api/v1/profiles/primary/concierge",
            json={"query": "action"},
            headers={"Authorization": "Bearer wrong"},
        ).status_code
        == 401
    )

    valid_token, _ = mint_access_token(
        profile_id="primary",
        token_version=1,
        scopes=("profile:read", "profile:write", "recs:read", "concierge:llm"),
        settings=get_settings(),
    )
    headers = {"Authorization": f"Bearer {valid_token}"}
    # Bounds checks -> 422
    assert (
        client.post(
            "/api/v1/profiles/primary/recommendations/generate",
            json={"topK": 500},
            headers=headers,
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/profiles/primary/recommendations/generate",
            json={"maxRuntime": 0},
            headers=headers,
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/profiles/primary/concierge",
            json={"query": "x" * 401},
            headers=headers,
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/profiles/bad$id!/concierge",
            json={"query": "action"},
            headers=headers,
        ).status_code
        == 422
    )
    # Valid token -> 200 (after fake DB returns matching token_version)
    client.app.dependency_overrides[require_principal] = lambda: Principal(
        profile_id="primary",
        token_version=1,
        scopes=("profile:read", "profile:write", "recs:read", "concierge:llm"),
        token_type="at+jwt",
        jti="j-valid",
        auth_level="password",
    )
    assert (
        client.post(
            "/api/v1/profiles/primary/concierge",
            json={"query": "action thriller"},
            headers=headers,
        ).status_code
        == 200
    )


def test_db_error_does_not_leak_dsn_or_sql(monkeypatch: pytest.MonkeyPatch) -> None:
    class _BrokenConn(_FakeConn):
        def cursor(self) -> Any:
            raise psycopg.OperationalError("connection failed postgresql://secret:pw@host/db SELECT * FROM profiles")

    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-recsys-secret-key-at-least-32-bytes!")
    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _BrokenConn()
    app.dependency_overrides[require_principal] = lambda: Principal(
        profile_id="primary",
        token_version=1,
        scopes=("profile:read", "profile:write", "recs:read"),
        token_type="at+jwt",
        jti="j-broken",
        auth_level="password",
    )
    client = TestClient(app, raise_server_exceptions=False)
    res = client.post("/api/v1/profiles/primary/recommendations/generate", json={})
    assert res.status_code == 500
    text = res.text.lower()
    assert "secret" not in text
    assert "postgresql://" not in text
    assert "select *" not in text


def test_seed_catalog_metadata_and_embeddings(tmp_path: Path) -> None:
    movie = {
        "id": 579974,
        "title": "RRR",
        "original_language": "te",
        "genres": ["Action", "Drama"],
        "moods": ["epic"],
        "keywords": ["rebellion", {"name": "friendship"}, "rebellion"],
        "cast": [{"name": "NTR Jr."}, "Ram Charan"],
        "director": "S. S. Rajamouli",
        "runtime": 182,
        "vote_count": 1200,
        "overview": "Epic drama.",
        "release_date": "2022-03-24",
    }
    meta = seed_catalog.build_metadata(movie)
    assert meta["keywords"] == ["rebellion", "friendship"]
    assert meta["cast"] == ["NTR Jr.", "Ram Charan"]
    assert meta["runtime"] == 182
    assert meta["overview"] == "Epic drama."

    # Missing embedding cache -> 0 upserts cleanly
    conn = _FakeConn()
    assert seed_catalog.seed_embeddings_from_cache(conn.cursor(), {579974: movie}, tmp_path / "missing.json") == 0

    # Valid cache entry -> 1 normalized halfvec upsert
    vec = np.zeros(DEFAULT_DIMS, dtype=np.float32)
    vec[0] = 3.0
    vec[1] = 4.0
    content_hash = _text_hash(DEFAULT_PROVIDER, DEFAULT_DIMS, build_item_text(movie))
    cache_file = tmp_path / ".embedding_cache.json"
    cache_file.write_text(
        json.dumps({content_hash: vec.tolist(), "bad": [1.0, 2.0]}),
        encoding="utf-8",
    )
    count = seed_catalog.seed_embeddings_from_cache(conn.cursor(), {579974: movie}, cache_file)
    assert count == 1
    assert len(conn.upserted_embeddings) == 1
    assert conn.upserted_embeddings[0][0] == 579974
    assert conn.upserted_embeddings[0][4].startswith("[0.600000,0.800000,")
