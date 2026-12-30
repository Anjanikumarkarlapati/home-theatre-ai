"""Wave 1.2 API engineering, security, REA, and Neon migration 019 regression tests."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.auth_deps import Principal, SlidingWindowRateLimiter, require_any_principal
from backend.cache import app_cache
from backend.db import get_conn
from backend.main import create_app
from backend.microservices import create_service_app


class _NoDbCallConn:
    """Fails the test if hit_db tries to touch Postgres after Redis already handled the increment."""

    def cursor(self) -> Any:
        raise AssertionError("Postgres should not be called when Redis incr_window succeeded")

    def commit(self) -> None:
        raise AssertionError("Postgres commit should not be called when Redis incr_window succeeded")


def test_hit_db_skips_postgres_when_redis_handles_increment(monkeypatch: pytest.MonkeyPatch) -> None:
    limiter = SlidingWindowRateLimiter(max_attempts=5, window_seconds=60, namespace="wave12_redis_skip")
    monkeypatch.setattr(app_cache, "incr_window", lambda _k, _w: 1)
    limiter.hit_db(_NoDbCallConn(), "198.51.100.1", "primary")


def test_fastapi_monolith_and_microservices_emit_api_version_and_catalog_cache_headers() -> None:
    monolith = create_app()
    m_client = TestClient(monolith)
    hz = m_client.get("/healthz", headers={"X-Request-Id": "req-wave12-1"})
    assert hz.status_code == 200
    assert hz.headers["X-Request-Id"] == "req-wave12-1"
    assert hz.headers["X-API-Version"] == "2026-12"

    # RecSys microservice must NOT force Cache-Control: no-store on /api/v1/catalog/similar/{id}
    recsys = create_service_app("recsys")
    principal = Principal(
        profile_id="primary",
        token_version=1,
        scopes=("profile:read", "recs:read"),
        token_type="at+jwt",
        jti="jti-wave12",
        auth_level="password",
    )

    class _DummyConn:
        def cursor(self) -> Any:
            return self

        def __enter__(self) -> Any:
            return self

        def __exit__(self, *_args: object) -> bool:
            return False

        def execute(self, *_a: Any, **_kw: Any) -> None:
            raise RuntimeError("trigger static catalog fallback")

    recsys.dependency_overrides[require_any_principal] = lambda: principal
    recsys.dependency_overrides[get_conn] = lambda: _DummyConn()
    r_client = TestClient(recsys)
    sim = r_client.get("/api/v1/catalog/similar/579974")
    assert sim.status_code == 200
    assert sim.headers["X-API-Version"] == "2026-12"
    assert "public" in sim.headers.get("Cache-Control", "")
    assert "X-RateLimit-Limit" in sim.headers
    assert "X-RateLimit-Remaining" in sim.headers


def test_migration_019_enforces_rls_on_all_remaining_tables_and_security_definer() -> None:
    mig = (ROOT / "neon" / "migrations" / "019_rls_indexes_and_audit_definer.sql").read_text(encoding="utf-8")
    assert "SECURITY DEFINER" in mig
    assert "SET search_path = public, pg_temp" in mig
    assert "idx_custom_items_profile_added" in mig
    assert "idx_profile_recs_surface_rank" in mig
    for tbl in (
        "profiles",
        "profile_ratings",
        "profile_movie_lists",
        "profile_recommendations",
        "profile_in_progress",
        "profile_pending_shares",
        "profile_share_history",
        "custom_items",
        "user_events",
        "impressions",
        "profile_sessions",
        "pairing_codes",
        "profile_model_state",
        "catalog_movies",
        "catalog_embeddings",
        "model_registry",
        "auth_rate_limits",
        "llm_distributed_state",
        "shared_link_cache",
        "profile_state_audit_log",
        "schema_migrations",
    ):
        assert tbl in mig


def test_android_tv_main_activity_and_manifest_hardened_and_synced() -> None:
    java = (ROOT / "android-tv-app" / "src" / "com" / "hometheatre" / "ai" / "tv" / "MainActivity.java").read_text(encoding="utf-8")
    manifest = (ROOT / "android-tv-app" / "AndroidManifest.xml").read_text(encoding="utf-8")
    version_file = (ROOT / "android-tv-app" / "VERSION").read_text(encoding="utf-8").strip()

    assert "isTrustedHubUri" in java
    assert "PAGES_PATH_PREFIX" in java
    assert '"/home-theatre-ai"' in java
    assert "return true;" in java
    assert version_file == "v3.3.4"
    assert 'android:versionCode="11"' in manifest
    assert 'android:versionName="3.3.4"' in manifest
    for pkg in (
        "com.apple.atve.androidtv.appletv",
        "com.lionsgateplay.videoapp",
        "com.lionsgateplay.tv",
        "com.mubi",
        "com.vodafone.vodafoneplay",
        "com.mmtv.manoramamax",
        "com.mxtech.videoplayer.ad",
        "com.google.android.videos",
    ):
        assert pkg in java
        assert pkg in manifest


def test_postman_collection_valid_json_and_covers_all_domains() -> None:
    raw = (ROOT / "postman" / "cineq-api.postman_collection.json").read_text(encoding="utf-8")
    data = json.loads(raw)
    assert data["info"]["schema"].endswith("v2.1.0/collection.json")
    assert len(data["item"]) == 6
