"""Unit tests for backend/services/hybrid_rag.py, security headers, and Neon schema parity."""

from __future__ import annotations

import numpy as np
from pathlib import Path
from fastapi.testclient import TestClient

from backend.main import create_app
from backend.services.hybrid_rag import (
    AgenticSelfCritic,
    build_or_tsquery,
    compute_user_taste_centroid,
    reciprocal_rank_fusion,
    retrieve_hybrid_candidates,
)


class _FakeCursor:
    def __init__(self, responses: list[list]) -> None:
        self._responses = list(responses)
        self.queries: list[tuple[str, tuple | None]] = []

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def execute(self, sql: str, params: tuple | None = None) -> None:
        self.queries.append((sql, params))

    def fetchall(self) -> list:
        upper = self.queries[-1][0].upper()
        if "SAVEPOINT" in upper:
            return []
        return self._responses.pop(0) if self._responses else []


class _FakeConn:
    def __init__(self, responses: list[list]) -> None:
        self.cur = _FakeCursor(responses)

    def cursor(self) -> _FakeCursor:
        return self.cur


def test_build_or_tsquery_unicode_and_stopwords() -> None:
    assert build_or_tsquery("the best telugu thriller like RRR") == "best | telugu | thriller | rrr"
    # Preserves Telugu Unicode characters cleanly
    assert "తెలుగు" in build_or_tsquery("తెలుగు thriller")
    assert build_or_tsquery("a an the") == ""


def test_reciprocal_rank_fusion_deterministic() -> None:
    fused = reciprocal_rank_fusion([10, 20, 30], [20, 40, 10], k=60)
    # 10 and 20 tie? 10 = 1/61 + 1/63, 20 = 1/62 + 1/61 -> 20 strictly higher!
    assert fused[0][0] == 20
    assert fused[1][0] == 10
    assert fused[2][0] == 40  # rank 2 (1/62) > rank 3 (1/63)
    assert fused[3][0] == 30


def test_compute_user_taste_centroid_dict_row_positive_only() -> None:
    conn = _FakeConn(
        [
            [
                {"embedding": [1.0, 0.0, 0.0], "w": 2.0},
                {"embedding": [0.0, 1.0, 0.0], "w": 1.0},
                {"embedding": [0.0, 0.0, 1.0], "w": 0.0},  # ignored
            ]
        ]
    )
    vec = compute_user_taste_centroid(conn, "g_test_01")
    assert vec is not None
    assert np.isclose(np.linalg.norm(vec), 1.0, atol=1e-5)
    assert vec[0] > vec[1] and vec[2] == 0.0
    sql_text = conn.cur.queries[0][0]
    assert "stars >= 4" in sql_text
    assert "dislike" not in sql_text


def test_retrieve_hybrid_candidates_handles_dict_row_and_tuples() -> None:
    dense_dict = [
        {"tmdb_id": 101, "cos_sim": 0.91},
        {"tmdb_id": 102, "cos_sim": 0.84},
    ]
    lex_dict = [{"tmdb_id": 102, "lex_score": 0.77}]
    meta_dict = [
        {
            "tmdb_id": 101,
            "title": "Hi Nanna",
            "year": 2023,
            "original_language": "te",
            "lang_code": "te",
            "genres": ["Drama"],
            "moods": ["warm"],
            "platforms": ["Netflix"],
            "director": "Shouryuv",
            "vote_average": 8.1,
            "vote_count": 500,
            "is_dubbed": False,
            "audio_languages": ["te"],
            "metadata": {"is_released": True},
        },
        {
            "tmdb_id": 102,
            "title": "HIT",
            "year": 2020,
            "original_language": "te",
            "lang_code": "te",
            "genres": ["Thriller"],
            "moods": ["intense"],
            "platforms": ["Prime Video"],
            "director": "Sailesh Kolanu",
            "vote_average": 7.7,
            "vote_count": 400,
            "is_dubbed": False,
            "audio_languages": ["te"],
            "metadata": {"is_released": "false"},  # string boolean handled safely
        },
    ]
    conn_dict = _FakeConn([dense_dict, lex_dict, meta_dict])
    out_dict = retrieve_hybrid_candidates(
        conn_dict,
        query_text="HIT thriller",
        query_embedding=[1.0, 0.0],
        lang_scope="te",
        top_k=5,
    )
    assert [r["tmdb_id"] for r in out_dict] == [102, 101]
    assert out_dict[1]["is_released"] is True
    assert out_dict[0]["is_released"] is False

    # Also verify tuple rows continue working without error
    conn_tuple = _FakeConn(
        [
            [(101, 0.91)],
            [(101, 0.5)],
            [(101, "Hi Nanna", 2023, "te", "te", ["Drama"], ["warm"], ["Netflix"], "Shouryuv", 8.1, 500, False, ["te"], {})],
        ]
    )
    out_tuple = retrieve_hybrid_candidates(
        conn_tuple,
        query_text="Hi Nanna",
        query_embedding=[1.0, 0.0],
        lang_scope="te",
        top_k=5,
    )
    assert [r["tmdb_id"] for r in out_tuple] == [101]


def test_agentic_self_critic_invariants() -> None:
    cands = [
        {"tmdb_id": 1, "year": 2023, "is_released": True, "is_dubbed": False, "director": "DirA"},
        {"tmdb_id": 2, "year": 1995, "is_released": True, "is_dubbed": False, "director": "DirB"},  # pre-2000
        {"tmdb_id": 3, "year": 2024, "is_released": False, "is_dubbed": False, "director": "DirC"},  # unreleased
        {"tmdb_id": 4, "year": 2024, "is_released": True, "is_dubbed": False, "director": "DirD"},  # disliked
        {"tmdb_id": 5, "year": 2024, "is_released": True, "is_dubbed": True, "director": "DirE"},  # dub blocked on 'hi'
        {"tmdb_id": 999, "year": 2024, "is_released": True, "is_dubbed": False, "director": "DirF"},  # hallucinated ID
        {"tmdb_id": 6, "year": 2022, "is_released": True, "is_dubbed": False, "director": "DirA"},
        {"tmdb_id": 7, "year": 2021, "is_released": True, "is_dubbed": False, "director": "DirA"},  # exceeds cap=2
    ]
    res = AgenticSelfCritic.verify_and_filter(
        cands,
        valid_catalog_ids={1, 2, 3, 4, 5, 6, 7},
        disliked_ids={4},
        lang_scope="hi",
        max_per_director=2,
        top_k=10,
    )
    assert [r["tmdb_id"] for r in res] == [1, 6]


def test_fastapi_hybrid_search_requires_auth_and_413_has_security_headers() -> None:
    app = create_app()
    client = TestClient(app)
    r_auth = client.get("/api/v1/catalog/hybrid-search?q=RRR")
    assert r_auth.status_code in (401, 403)
    assert r_auth.headers.get("x-content-type-options") == "nosniff"
    assert r_auth.headers.get("cache-control") == "no-store"

    # Oversized body triggers 413 with security headers attached
    r_big = client.post(
        "/api/v1/catalog/smart-search",
        content=b"x" * (4 * 1024 * 1024 + 64),
        headers={"Content-Type": "application/json"},
    )
    assert r_big.status_code == 413
    assert r_big.headers.get("x-content-type-options") == "nosniff"
    assert r_big.headers.get("cache-control") == "no-store"


def test_migration_010_and_schema_parity() -> None:
    root = Path(__file__).resolve().parents[1]
    mig = (root / "neon" / "migrations" / "010_hybrid_rag_parity_and_propensity.sql").read_text(encoding="utf-8")
    schema = (root / "neon" / "schema.sql").read_text(encoding="utf-8")
    assert "is_dubbed" in mig and "is_dubbed" in schema
    assert "audio_languages" in mig and "audio_languages" in schema
    assert "propensity" in mig and "propensity" in schema
    assert "original_title" in mig
    assert "DROP TABLE" not in mig.upper()
    assert "DELETE FROM" not in mig.upper()
