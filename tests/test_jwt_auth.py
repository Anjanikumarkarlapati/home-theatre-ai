"""Tests for RFC 8725 JWT auth, distinct audiences, rate limiting, CSRF, headers, and scoping."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.auth_deps import (
    Principal,
    SlidingWindowRateLimiter,
    login_rate_limiter,
    open_session_rate_limiter,
    pair_rate_limiter,
    require_principal,
)
from backend.config import get_settings
from backend.db import get_conn
from backend.main import create_app

ROOT = Path(__file__).resolve().parents[1]


def test_jwt_secret_fails_closed_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", "too-short")
    with pytest.raises(RuntimeError):
        get_settings()


def test_jwt_mint_and_verify_access_and_remote_tokens(monkeypatch: pytest.MonkeyPatch) -> None:
    pytest.importorskip("jwt")
    from backend.auth_tokens import (
        JWTAuthError,
        mint_access_token,
        mint_remote_token,
        verify_access_token,
        verify_remote_token,
    )

    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-0001")
    at, _ = mint_access_token(
        profile_id="primary",
        token_version=1,
        scopes=["profile:read", "profile:write"],
        auth_level="password",
    )
    claims = verify_access_token(at)
    assert claims["sub"] == "primary"
    assert claims["ver"] == 1
    assert claims["auth_level"] == "password"

    rmt = mint_remote_token(profile_id="primary", token_version=1)
    rclaims = verify_remote_token(rmt)
    assert rclaims["sub"] == "primary"
    assert rclaims["auth_level"] == "remote"
    assert rclaims["aud"] != claims["aud"], "at+jwt and rmt+jwt must use distinct audiences"
    assert "remote:control" in rclaims["scope"]

    # Cross-type token confusion must be rejected (RFC 8725)
    with pytest.raises(JWTAuthError):
        verify_access_token(rmt)
    with pytest.raises(JWTAuthError):
        verify_remote_token(at)


def test_android_tv_enables_third_party_cookies_and_https_policy() -> None:
    java_src = (ROOT / "android-tv-app" / "src" / "com" / "hometheatre" / "ai" / "tv" / "MainActivity.java").read_text("utf-8")
    assert "setAcceptCookie(true)" in java_src
    assert "setAcceptThirdPartyCookies(webView, true)" in java_src
    assert "MIXED_CONTENT_NEVER_ALLOW" in java_src


def test_csrf_fails_closed_without_origin_in_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "production")
    monkeypatch.setenv("HT_JWT_SECRET", "prod-secret-key-at-least-32-bytes-long-0002")
    monkeypatch.setenv("HT_CORS_ORIGINS", "https://anjanikumarkarlapati.github.io")
    app = create_app()
    client = TestClient(app)

    # OpenAPI docs must be disabled in production
    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404

    # Missing Origin/Referer must be rejected (403) in production even with X-Requested-With
    res = client.post(
        "/api/v1/auth/refresh",
        headers={"X-Requested-With": "HomeTheatreAI"},
    )
    assert res.status_code == 403
    assert res.headers.get("x-content-type-options") == "nosniff"
    assert res.headers.get("x-frame-options") == "DENY"
    assert res.headers.get("cache-control") == "no-store"
    assert "max-age=31536000" in (res.headers.get("strict-transport-security") or "")


def test_bounded_rate_limiter_enforces_429_and_evicts_old_keys() -> None:
    limiter = SlidingWindowRateLimiter(max_attempts=3, window_seconds=60, namespace="test", max_keys=4)
    for i in range(3):
        limiter.record_failure("10.0.0.1", "primary", now=100.0 + i)
    with pytest.raises(HTTPException) as exc:
        limiter.check("10.0.0.1", "primary", now=105.0)
    assert exc.value.status_code == 429
    assert int(exc.value.headers["Retry-After"]) >= 1

    # Filling beyond max_keys must stay bounded
    for i in range(10):
        limiter.record_failure(f"10.0.1.{i}", "primary", now=200.0 + i)
    assert len(limiter._attempts) <= 4


def test_open_session_and_pair_rate_limiting_and_event_scoping(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HT_ENV", "test")
    monkeypatch.setenv("HT_JWT_SECRET", "test-secret-key-at-least-32-bytes-long-0003")
    login_rate_limiter.clear_all()
    open_session_rate_limiter.clear_all()
    pair_rate_limiter.clear_all()

    class _DummyCursor:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return None

        def execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
            self._sql = " ".join(sql.split()).upper()

        def fetchone(self):
            if "FROM PUBLIC.PROFILES" in self._sql:
                return {"id": "kids", "password_hash": None, "token_version": 1}
            if "UPDATE PUBLIC.PAIRING_CODES" in self._sql:
                return None
            return None

    class _DummyConn:
        def cursor(self):
            return _DummyCursor()

        def commit(self):
            pass

    app = create_app()
    app.dependency_overrides[get_conn] = lambda: _DummyConn()
    client = TestClient(app)

    # /open-session enforces rate limit (15 / 300s)
    statuses = []
    for _ in range(16):
        r = client.post(
            "/api/v1/auth/open-session",
            json={"profile_id": "kids"},
            headers={"X-Requested-With": "HomeTheatreAI"},
        )
        statuses.append(r.status_code)
    assert 429 in statuses

    # /pair enforces rate limit on repeated invalid pairing codes (10 / 900s)
    pair_statuses = []
    for _ in range(11):
        r = client.post(
            "/api/v1/auth/pair",
            json={"code": "BAD123"},
            headers={"X-Requested-With": "HomeTheatreAI"},
        )
        pair_statuses.append(r.status_code)
    assert 429 in pair_statuses

    # Events batch rejects submitting "primary" when authenticated as "guest"
    app.dependency_overrides[require_principal] = lambda: Principal(
        profile_id="guest",
        token_version=1,
        scopes=("profile:read", "profile:write", "events:write"),
        token_type="at+jwt",
        jti="j1",
        auth_level="open",
    )
    spoof = client.post(
        "/api/v1/events/batch",
        json={
            "events": [
                {
                    "profileId": "primary",
                    "eventType": "like",
                    "tmdbId": 579974,
                    "clientEventId": "spoof-1",
                }
            ]
        },
    )
    assert spoof.status_code == 403
    login_rate_limiter.clear_all()
    open_session_rate_limiter.clear_all()
    pair_rate_limiter.clear_all()
