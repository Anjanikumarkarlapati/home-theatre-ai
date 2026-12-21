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

from backend.auth_passwords import PRIMARY_DEFAULT_HASH, hash_password, verify_password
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
        elif q.startswith("UPDATE PUBLIC.PROFILES SET PASSWORD_HASH = %S WHERE ID = %S"):
            pw_hash, profile_id = params[0], str(params[1])
            if profile_id in self._store:
                self._store[profile_id]["password_hash"] = pw_hash
            self._last_row = None
        elif "SELECT ID, IS_PRIMARY, PASSWORD_HASH FROM PUBLIC.PROFILES WHERE ID = %S" in q:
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


def _client_with_fake_db(store: dict[str, dict[str, Any]]) -> tuple[TestClient, _FakeConn]:
    app = create_app()
    fake_conn = _FakeConn(store)

    def _override_conn():
        yield fake_conn

    app.dependency_overrides[get_conn] = _override_conn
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
        assert h1.startswith("pbkdf2_sha256$100000$")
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


def test_verify_handles_malformed_and_empty_hashes() -> None:
    assert verify_password("secret", None) is False
    assert verify_password("secret", "") is False
    assert verify_password("secret", "not-a-valid-hash") is False
    assert verify_password("secret", "argon2$100000$abcd$ef01") is False
    assert verify_password("secret", "pbkdf2_sha256$notanint$abcd$ef01") is False
    assert verify_password("secret", "pbkdf2_sha256$1000$zz$ef01") is False
    assert verify_password("", hash_password("secret")) is False


def test_primary_default_hash_format() -> None:
    parts = PRIMARY_DEFAULT_HASH.split("$")
    assert len(parts) == 4
    assert parts[0] == "pbkdf2_sha256"
    assert int(parts[1]) == 100_000
    assert len(bytes.fromhex(parts[2])) == 16
    assert len(bytes.fromhex(parts[3])) == 32


def test_password_api_routes_set_verify_and_never_expose_hash() -> None:
    store = {
        "primary": _make_profile_row("primary", "Anjani", is_primary=True, password_hash=None),
        "guest": _make_profile_row("guest", "Guest", is_primary=False, password_hash=None),
    }
    client, fake_conn = _client_with_fake_db(store)

    # Non-primary with no password set returns verified=True, has_password=False
    res_open = client.post("/api/v1/profiles/guest/verify-password", json={"password": "anything"})
    assert res_open.status_code == 200
    assert res_open.json() == {"profile_id": "guest", "verified": True, "has_password": False}
    assert "password_hash" not in res_open.text

    # Primary with NULL hash falls back to PRIMARY_DEFAULT_HASH (wrong password -> 401)
    res_prim_bad = client.post("/api/v1/profiles/primary/verify-password", json={"password": "definitely-wrong-pw"})
    assert res_prim_bad.status_code == 401
    assert "password_hash" not in res_prim_bad.text

    # Set arbitrary short/symbol password on guest (with whitespace preserved)
    chosen = " 1!β "
    res_set = client.put("/api/v1/profiles/guest/password", json={"password": chosen})
    assert res_set.status_code == 200
    assert res_set.json() == {"profile_id": "guest", "has_password": True}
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

    # Unknown profile -> 404
    assert client.post("/api/v1/profiles/missing/verify-password", json={"password": "x"}).status_code == 404
    assert client.put("/api/v1/profiles/missing/password", json={"password": "x"}).status_code == 404
