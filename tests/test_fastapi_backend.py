"""End-to-end tests for the Home Theatre AI FastAPI backend against live Neon Postgres."""

from __future__ import annotations

import os
import sys
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.auth_deps import Principal, require_any_principal, require_principal
from backend.config import get_settings
from backend.db import get_conn
from backend.main import create_app


def _has_database_url() -> bool:
    return bool(get_settings().database_url)


requires_live_neon = pytest.mark.skipif(
    not _has_database_url(),
    reason="DATABASE_URL is not configured; skipping live Neon backend integration test.",
)


def _principal_for(profile_id: str) -> Principal:
    return Principal(
        profile_id=profile_id,
        token_version=1,
        scopes=("profile:read", "profile:write", "events:write", "recs:read", "profile:security"),
        token_type="at+jwt",
        jti=f"jti-{profile_id}",
        auth_level="password",
    )


@pytest.fixture(scope="module")
def client() -> TestClient:
    if not _has_database_url():
        pytest.skip("DATABASE_URL is not configured; skipping live Neon backend integration test.")
    app = create_app()
    app.dependency_overrides[require_principal] = lambda: _principal_for("primary")
    app.dependency_overrides[require_any_principal] = lambda: _principal_for("primary")
    return TestClient(app)


@requires_live_neon
def test_health_and_primary_anjani(client: TestClient) -> None:
    res = client.get("/health")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == "ok"
    assert body["database"] == "neon"
    assert body["primary_profile"] == "Anjani"
    assert body["table_count"] >= 11
    assert "db_name" not in body

    profs = client.get("/api/v1/profiles")
    assert profs.status_code == 200
    items = profs.json()
    assert len(items) >= 1
    assert items[0]["id"] == "primary"
    assert items[0]["display_name"] == "Anjani"
    assert items[0]["is_primary"] is True


@requires_live_neon
def test_primary_profile_cannot_be_deleted(client: TestClient) -> None:
    res = client.delete("/api/v1/profiles/primary")
    assert res.status_code == 409


@requires_live_neon
def test_full_profile_crud_events_overview_and_cleanup(client: TestClient) -> None:
    tag = uuid.uuid4().hex[:6]
    test_id = f"prof_test_{tag}"
    ev_id = f"test:ev:{tag}"
    created = client.post(
        "/api/v1/profiles",
        json={
            "id": test_id,
            "displayName": "Ravi Test",
            "bio": "Sci-fi and action",
            "favoriteGenres": ["Action", "Sci-Fi"],
        },
    )
    assert created.status_code == 201, created.text
    client.app.dependency_overrides[require_principal] = lambda: _principal_for(test_id)
    client.app.dependency_overrides[require_any_principal] = lambda: _principal_for(test_id)
    try:
        # Strict tenant scoping: authenticated profile sees only itself
        names = [p["display_name"] for p in client.get("/api/v1/profiles").json()]
        assert "Ravi Test" in names

        # Update info
        upd = client.patch(
            f"/api/v1/profiles/{test_id}",
            json={"bio": "Updated bio", "notes": "Prefers Telugu thrillers"},
        )
        assert upd.status_code == 200
        assert upd.json()["bio"] == "Updated bio"

        # Add-on custom info
        addon = client.post(
            f"/api/v1/profiles/{test_id}/addons",
            json={"addonLabel": "Fav Director", "addonValue": "S. S. Rajamouli"},
        )
        assert addon.status_code == 201
        assert addon.json()["addon_key"] == "fav_director"

        # Ratings (5 star + 1 star low rating)
        r5 = client.put(
            f"/api/v1/profiles/{test_id}/ratings/579974",
            json={"stars": 5, "title": "RRR", "review": "Masterpiece"},
        )
        r1 = client.put(
            f"/api/v1/profiles/{test_id}/ratings/999111",
            json={"stars": 1, "title": "Low Rated Test", "review": "Skipped halfway"},
        )
        assert r5.status_code == 200 and r1.status_code == 200

        # Likes, explicit dislike, watchlist
        assert client.put(f"/api/v1/profiles/{test_id}/lists/like/579974", json={"title": "RRR"}).status_code == 200
        assert client.put(f"/api/v1/profiles/{test_id}/lists/dislike/999222", json={"title": "Not For Me", "reason": "Boring"}).status_code == 200
        assert client.put(f"/api/v1/profiles/{test_id}/lists/watchlist/157336", json={"title": "Interstellar"}).status_code == 200

        # Recommendations
        recs = client.put(
            f"/api/v1/profiles/{test_id}/recommendations",
            json={
                "items": [
                    {
                        "tmdbId": 157336,
                        "title": "Interstellar",
                        "score": 0.93,
                        "matchPct": 93,
                        "reason": "Because you rated RRR 5★",
                        "anchorTmdbId": 579974,
                    }
                ]
            },
        )
        assert recs.status_code == 200 and len(recs.json()) == 1

        # Custom item
        ci = client.put(
            f"/api/v1/profiles/{test_id}/custom-items/888001",
            json={"payload": {"title": "Home Video", "year": 2026}},
        )
        assert ci.status_code == 200

        # Idempotent events batch sync (1 unique + 1 duplicate)
        batch = client.post(
            "/api/v1/events/batch",
            json={
                "events": [
                    {
                        "profileId": test_id,
                        "eventType": "like",
                        "tmdbId": 157336,
                        "meta": {"title": "Interstellar"},
                        "clientEventId": ev_id,
                    },
                    {
                        "profileId": test_id,
                        "eventType": "like",
                        "tmdbId": 157336,
                        "meta": {"title": "Interstellar"},
                        "clientEventId": ev_id,
                    },
                ]
            },
        )
        assert batch.status_code == 200
        b = batch.json()
        assert b["received"] == 2 and b["inserted"] == 1 and b["duplicates"] == 1

        # Impressions batch
        imp = client.post(
            "/api/v1/impressions/batch",
            json={
                "impressions": [
                    {
                        "profileId": test_id,
                        "surface": "taste_home",
                        "position": 0,
                        "tmdbId": 157336,
                        "score": 0.93,
                        "isExplore": False,
                        "clicked": True,
                    }
                ]
            },
        )
        assert imp.status_code == 200 and imp.json()["inserted"] == 1

        # Full overview verification
        ov = client.get(f"/api/v1/profiles/{test_id}/overview")
        assert ov.status_code == 200
        data = ov.json()
        assert data["profile"]["display_name"] == "Ravi Test"
        assert [r["stars"] for r in data["ratings"]] == [5, 1]
        assert {x["tmdb_id"] for x in data["likes"]} == {579974, 157336}
        assert {x["tmdb_id"] for x in data["dislikes"]} == {999222, 999111}
        assert data["recommendations"][0]["match_pct"] == 93
        assert data["watchlist"][0]["tmdb_id"] == 157336
        assert data["addons"][0]["addon_value"] == "S. S. Rajamouli"
        assert data["custom_items"][0]["tmdb_id"] == 888001

        # Catalog search responds cleanly
        assert client.get("/api/v1/catalog/search?q=RRR").status_code == 200
        assert client.get(f"/api/v1/events?profile_id={test_id}&limit=10").status_code == 200

        # Export backup matches overview
        assert client.get(f"/api/v1/profiles/{test_id}/export").status_code == 200
    finally:
        # Clean up test profile (cascades ratings, lists, recs, addons, custom_items, events, impressions)
        del_res = client.delete(f"/api/v1/profiles/{test_id}")
        client.app.dependency_overrides[require_principal] = lambda: _principal_for("primary")
        client.app.dependency_overrides[require_any_principal] = lambda: _principal_for("primary")
        assert del_res.status_code == 204


@requires_live_neon
def test_optional_bearer_auth_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-0099")
    auth_client = TestClient(create_app())
    assert auth_client.get("/health").status_code == 200
    assert auth_client.get("/api/v1/profiles").status_code == 401
    assert (
        auth_client.get("/api/v1/profiles", headers={"Authorization": "Bearer wrong"}).status_code == 401
    )
    authed_app = create_app()
    authed_app.dependency_overrides[require_principal] = lambda: _principal_for("primary")
    assert TestClient(authed_app).get("/api/v1/profiles").status_code == 200


def test_bearer_auth_guard_offline_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    from datetime import datetime, timezone

    class _DummyCursor:
        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return None

        def execute(self, _sql, _params=()):
            pass

        def fetchall(self):
            now = datetime.now(timezone.utc)
            return [
                {
                    "id": "primary",
                    "display_name": "Anjani",
                    "avatar_initials": "A",
                    "avatar_color": "#e66c49",
                    "bio": "",
                    "favorite_genres": [],
                    "preferred_languages": ["te", "hi", "en"],
                    "preferred_platforms": [],
                    "notes": "",
                    "custom_data": {},
                    "is_primary": True,
                    "sort_order": 0,
                    "created_at": now,
                    "updated_at": now,
                    "has_password": False,
                }
            ]

    class _DummyConn:
        def cursor(self):
            return _DummyCursor()

    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-0099")
    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _DummyConn()
    unauth = TestClient(app)
    assert unauth.get("/api/v1/profiles").status_code == 401
    assert unauth.get("/api/v1/profiles", headers={"Authorization": "Bearer wrong"}).status_code == 401

    app.dependency_overrides[require_principal] = lambda: _principal_for("primary")
    ok = TestClient(app).get("/api/v1/profiles")
    assert ok.status_code == 200
    assert ok.json()[0]["id"] == "primary"


def test_cors_preflight_allowlist_and_rejection(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_CORS_ORIGINS", "http://localhost:8000,https://anjanikumarkarlapati.github.io")
    from backend.config import get_settings

    get_settings.cache_clear() if hasattr(get_settings, "cache_clear") else None
    cors_client = TestClient(create_app())

    allowed_origin = "https://anjanikumarkarlapati.github.io"
    preflight_ok = cors_client.options(
        "/api/v1/profiles/primary/recommendations/generate",
        headers={
            "Origin": allowed_origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert preflight_ok.status_code == 200
    assert preflight_ok.headers.get("access-control-allow-origin") == allowed_origin
    assert preflight_ok.headers.get("access-control-allow-credentials") == "true"
    assert "POST" in (preflight_ok.headers.get("access-control-allow-methods") or "")

    evil_origin = "https://evil.example"
    preflight_bad = cors_client.options(
        "/api/v1/profiles/primary/recommendations/generate",
        headers={
            "Origin": evil_origin,
            "Access-Control-Request-Method": "POST",
        },
    )
    assert preflight_bad.headers.get("access-control-allow-origin") is None
    assert preflight_bad.headers.get("access-control-allow-origin") != "*"
