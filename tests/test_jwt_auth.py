"""Tests for RFC 8725 JWT token issuance, verification, and Android TV WebView cookie policy."""

from __future__ import annotations

from pathlib import Path
import pytest

from backend.config import get_settings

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
    at = mint_access_token(profile_id="primary", token_version=1, scopes=["profile:read", "profile:write"])
    claims = verify_access_token(at)
    assert claims["sub"] == "primary"
    assert claims["ver"] == 1

    rmt = mint_remote_token(profile_id="primary", token_version=1)
    rclaims = verify_remote_token(rmt)
    assert rclaims["sub"] == "primary"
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
