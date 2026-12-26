"""Tests for salted PBKDF2-SHA256 profile password hashing and API endpoints."""

from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.auth_passwords import hash_password, verify_password
from backend.auth_deps import Principal, require_principal
from backend.db import get_conn
from backend.main import create_app


class _FakeCursor:
    def __init__(self, store: dict[str, dict[str, Any]]) -> None:
        self._store = store
        self._last_row: dict[str, Any] | None = None

    def __enter__(self) -> "_FakeCursor":
        return self

    def __exit__(self, *args: object) -> None:
        return None

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> None:
        q = " ".join(sql.split()).upper()
        if "FROM PUBLIC.V_PROFILE_SUMMARY WHERE ID = %S" in q:
            profile_id = str(params[0])
            row = self._store.get(profile_id)
            if row is None:
                self._last_row = None
            else:
                self._last_row = {
                    k: v for k, v in row.items() if k != "password_hash"
                }
                self._last_row["has_password"] = row.get("password_hash") is not None
        elif q.startswith("UPDATE PUBLIC.PROFILES SET PASSWORD_HASH = %S"):
            pw_hash, profile_id = params[0], str(params[1])
            now = datetime.now(timezone.utc)
            if profile_id in self._store:
                self._store[profile_id]["password_hash"] = pw_hash
                self._store[profile_id]["password_updated_at"] = now
                self._store[profile_id]["token_version"] = int(self._store[profile_id].get("token_version", 1)) + 1
            self._last_row = {"password_updated_at": now}
        elif q.startswith("SELECT COALESCE(MAX(SORT_ORDER), 0)"):
            self._last_row = {"max_order": len(self._store), "cnt": len(self._store)}
        elif q.startswith("INSERT INTO PUBLIC.PROFILES"):
            (
                profile_id,
                display_name,
                avatar_initials,
                avatar_color,
                bio,
                favorite_genres,
                preferred_languages,
                preferred_platforms,
                notes,
                custom_data,
                pw_hash,
                pw_updated_at,
                sort_order,
            ) = params
            now = datetime.now(timezone.utc)
            self._store[str(profile_id)] = {
                "id": str(profile_id),
                "display_name": display_name,
                "avatar_initials": avatar_initials,
                "avatar_color": avatar_color,
                "bio": bio,
                "favorite_genres": favorite_genres,
                "preferred_languages": preferred_languages,
                "preferred_platforms": preferred_platforms,
                "notes": notes,
                "custom_data": custom_data.obj if hasattr(custom_data, "obj") else dict(custom_data),
                "is_primary": False,
                "sort_order": sort_order,
                "created_at": now,
                "updated_at": now,
                "ratings_count": 0,
                "likes_count": 0,
                "dislikes_count": 0,
                "recommendations_count": 0,
                "watchlist_count": 0,
                "watched_count": 0,
                "addons_count": 0,
                "password_hash": pw_hash,
                "password_updated_at": pw_updated_at,
                "token_version": 1,
            }
            self._last_row = None
        elif "FROM PUBLIC.PROFILES WHERE ID = %S" in q:
            profile_id = str(params[0])
            row = self._store.get(profile_id)
            if row is None:
                self._last_row = None
            else:
                self._last_row = {
                    "id": row["id"],
                    "is_primary": row["is_primary"],
                    "password_hash": row.get("password_hash"),
                }
        elif (
            "DELETE FROM PUBLIC.REFRESH_TOKENS" in q
            or "UPDATE PUBLIC.REFRESH_TOKENS" in q
            or "UPDATE PUBLIC.PROFILE_SESSIONS" in q
        ):
            self._last_row = None
        else:
            raise AssertionError(f"Unexpected SQL in fake cursor: {sql}")

    def fetchone(self) -> dict[str, Any] | None:
        return dict(self._last_row) if self._last_row is not None else None


class _FakeConn:
    def __init__(self, store: dict[str, dict[str, Any]]) -> None:
        self.store = store
        self.committed = False

    def cursor(self) -> _FakeCursor:
        return _FakeCursor(self.store)

    def commit(self) -> None:
        self.committed = True


def _make_profile_row(profile_id: str, display_name: str, *, is_primary: bool = False, password_hash: str | None = None) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    return {
        "id": profile_id,
        "display_name": display_name,
        "avatar_initials": display_name[0].upper(),
        "avatar_color": "#e66c49",
        "bio": "",
        "favorite_genres": [],
        "preferred_languages": ["te", "hi", "en"],
        "preferred_platforms": [],
        "notes": "",
        "custom_data": {},
        "is_primary": is_primary,
        "sort_order": 0 if is_primary else 1,
        "created_at": now,
        "updated_at": now,
        "ratings_count": 0,
        "likes_count": 0,
        "dislikes_count": 0,
        "recommendations_count": 0,
        "watchlist_count": 0,
        "watched_count": 0,
        "addons_count": 0,
        "password_hash": password_hash,
    }


def _client_with_fake_db(
    store: dict[str, dict[str, Any]],
    principal_id: str = "guest",
    *,
    scopes: tuple[str, ...] = ("profile:read", "profile:write", "profile:security", "concierge:llm"),
    auth_level: str = "password",
) -> tuple[TestClient, _FakeConn]:
    app = create_app()
    fake_conn = _FakeConn(store)

    def _override_conn():
        yield fake_conn

    def _override_principal() -> Principal:
        return Principal(
            profile_id=principal_id,
            token_type="at+jwt",
            token_version=1,
            scopes=scopes,
            jti="test-jti",
            auth_level=auth_level,
        )

    app.dependency_overrides[get_conn] = _override_conn
    app.dependency_overrides[require_principal] = _override_principal
    return TestClient(app), fake_conn


def test_hash_and_verify_any_chars_unicode_and_unique_salts() -> None:
    samples = [
        "x",
        "a!@#$%^&*()_+-=[]{}|;':\",./<>?",
        "cinéma 🎬 తెలుగు",
        "  leading and trailing spaces  ",
    ]
    for pw in samples:
        h1 = hash_password(pw)
        h2 = hash_password(pw)
        assert h1 != h2, "Each call must use a unique random salt"
        assert h1.startswith("$argon2") or h1.startswith("pbkdf2_sha256$600000$")
        assert verify_password(pw, h1) is True
        assert verify_password(pw, h2) is True
        assert verify_password(pw + "wrong", h1) is False


def test_hash_rejects_empty_and_overlong_passwords() -> None:
    with pytest.raises(ValueError):
        hash_password("")
    with pytest.raises(ValueError):
        hash_password("a" * 129)
    with pytest.raises(ValueError):
        hash_password("valid", iterations=0)
    with pytest.raises(ValueError):
        hash_password("valid", iterations=-5)
    with pytest.raises(ValueError):
        hash_password("valid", iterations=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        hash_password("valid", iterations=2_000_001)


def test_verify_handles_malformed_and_empty_hashes() -> None:
    assert verify_password("secret", None) is False
    assert verify_password("secret", "") is False
    assert verify_password("secret", "not-a-valid-hash") is False
    assert verify_password("secret", "argon2$100000$abcd$ef01") is False
    assert verify_password("secret", "pbkdf2_sha256$notanint$abcd$ef01") is False
    assert verify_password("secret", "pbkdf2_sha256$1000$zz$ef01") is False
    assert verify_password("", hash_password("secret")) is False


def test_password_api_routes_set_verify_and_never_expose_hash() -> None:
    from backend.auth_deps import login_ip_rate_limiter, login_rate_limiter

    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()
    store = {
        "primary": _make_profile_row("primary", "Anjani", is_primary=True, password_hash=None),
        "guest": _make_profile_row("guest", "Guest", is_primary=False, password_hash=None),
    }
    client, fake_conn = _client_with_fake_db(store, principal_id="guest")

    # Non-primary with no password set returns verified=True, has_password=False
    res_open = client.post("/api/v1/profiles/guest/verify-password", json={"password": "anything"})
    assert res_open.status_code == 200
    assert res_open.json() == {"profile_id": "guest", "verified": True, "has_password": False}
    assert "password_hash" not in res_open.text

    # Set 8-char symbol/Unicode password on guest (with whitespace preserved)
    chosen = " 1!β234 "
    res_set = client.put(
        "/api/v1/profiles/guest/password",
        json={"password": chosen, "confirm_password": chosen},
    )
    assert res_set.status_code == 200
    body = res_set.json()
    assert body["profile_id"] == "guest"
    assert body["has_password"] is True
    assert body["password_updated_at"] is not None
    assert fake_conn.committed is True
    assert store["guest"]["password_hash"] is not None
    assert chosen not in store["guest"]["password_hash"]
    assert "password_hash" not in res_set.text

    # Exact match -> 200
    res_ok = client.post("/api/v1/profiles/guest/verify-password", json={"password": chosen})
    assert res_ok.status_code == 200
    assert res_ok.json() == {"profile_id": "guest", "verified": True, "has_password": True}
    assert "password_hash" not in res_ok.text

    # Stripped version should NOT match (whitespace preserved)
    res_stripped = client.post("/api/v1/profiles/guest/verify-password", json={"password": chosen.strip()})
    assert res_stripped.status_code == 401

    # Wrong password -> 401
    res_bad = client.post("/api/v1/profiles/guest/verify-password", json={"password": "wrong"})
    assert res_bad.status_code == 401
    assert "password_hash" not in res_bad.text
    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()


def test_confirm_password_mismatch_and_profile_create_password() -> None:
    from backend.auth_deps import login_ip_rate_limiter, login_rate_limiter

    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()
    store = {
        "primary": _make_profile_row("primary", "Anjani", is_primary=True, password_hash=None),
        "guest": _make_profile_row("guest", "Guest", is_primary=False, password_hash=None),
    }
    client, _ = _client_with_fake_db(store, principal_id="guest")

    # Mismatched confirm_password on PUT /password -> 422
    res_mismatch = client.put(
        "/api/v1/profiles/guest/password",
        json={"password": "StrongPassword!1", "confirm_password": "DifferentPassword!1"},
    )
    assert res_mismatch.status_code == 422
    assert store["guest"]["password_hash"] is None

    # Matching confirm_password on PUT /password -> 200 + token_version bump
    res_match = client.put(
        "/api/v1/profiles/guest/password",
        json={"password": "StrongPassword!1", "confirmPassword": "StrongPassword!1"},
    )
    assert res_match.status_code == 200
    assert store["guest"]["token_version"] == 2
    assert store["guest"]["password_updated_at"] is not None

    # Changing existing password requires current_password
    res_no_cur = client.put(
        "/api/v1/profiles/guest/password",
        json={"password": "NextPassword!2", "confirm_password": "NextPassword!2"},
    )
    assert res_no_cur.status_code == 400

    # Profile creation rejects mismatched confirm_password -> 422
    res_create_bad = client.post(
        "/api/v1/profiles",
        json={"displayName": "Family", "password": "FamilyPass!1", "confirmPassword": "Nope"},
    )
    assert res_create_bad.status_code == 422

    # Profile creation rejects confirm_password without password -> 422
    res_create_orphan = client.post(
        "/api/v1/profiles",
        json={"displayName": "Family", "confirm_password": "FamilyPass!1"},
    )
    assert res_create_orphan.status_code == 422

    # Profile creation with matching password + confirm_password -> 201, hashed, no leak
    res_create_ok = client.post(
        "/api/v1/profiles",
        json={
            "id": "family",
            "displayName": "Family",
            "password": "FamilyPass!1",
            "confirm_password": "FamilyPass!1",
        },
    )
    assert res_create_ok.status_code == 201
    created = res_create_ok.json()
    assert created["id"] == "family"
    assert created["has_password"] is True
    assert created["password_updated_at"] is not None
    assert "password_hash" not in res_create_ok.text
    assert store["family"]["password_hash"] != "FamilyPass!1"
    assert verify_password("FamilyPass!1", store["family"]["password_hash"]) is True
    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()


def test_open_token_scope_restrictions_and_initial_password_setup() -> None:
    from backend.auth_deps import login_ip_rate_limiter, login_rate_limiter

    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()
    store = {
        "primary": _make_profile_row("primary", "Anjani", is_primary=True, password_hash=None),
        "guest": _make_profile_row("guest", "Guest", is_primary=False, password_hash=None),
    }
    client, _ = _client_with_fake_db(
        store,
        principal_id="guest",
        scopes=("profile:read", "profile:write", "events:write", "recs:read"),
        auth_level="open",
    )

    # Open session cannot create or delete profiles
    assert client.post("/api/v1/profiles", json={"displayName": "Rogue"}).status_code == 403
    assert client.delete("/api/v1/profiles/guest").status_code == 403

    # Open session CAN set the initial password on its own unpassworded profile
    init_res = client.put(
        "/api/v1/profiles/guest/password",
        json={"password": "InitialPassword!1", "confirm_password": "InitialPassword!1"},
    )
    assert init_res.status_code == 200
    assert verify_password("InitialPassword!1", store["guest"]["password_hash"]) is True

    # Once a password exists, open session CANNOT rotate/overwrite it even if it knows current_password
    rot_res = client.put(
        "/api/v1/profiles/guest/password",
        json={
            "password": "HijackPassword!2",
            "confirm_password": "HijackPassword!2",
            "current_password": "InitialPassword!1",
        },
    )
    assert rot_res.status_code == 403
    assert verify_password("InitialPassword!1", store["guest"]["password_hash"]) is True
    login_rate_limiter.clear_all()
    login_ip_rate_limiter.clear_all()
