"""Tests for Argon2id password hashing and PBKDF2 upgrade-on-verify (zero default hash)."""

from __future__ import annotations

import hashlib
import os

import backend.auth_passwords as auth_passwords


def test_default_password_hash_is_purged() -> None:
    assert not hasattr(auth_passwords, "PRIMARY_DEFAULT_HASH")


def test_hash_verify_and_pbkdf2_upgrade_on_verify() -> None:
    hashed = auth_passwords.hash_password("strong-pass-123")
    assert auth_passwords.verify_password("strong-pass-123", hashed) is True
    assert auth_passwords.verify_password("wrong-pass", hashed) is False

    # Construct a legacy PBKDF2-SHA256 hash and ensure verify_and_upgrade verifies + flags upgrade
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", b"legacy-pass-99", salt, 100000)
    legacy_hash = f"pbkdf2_sha256$100000${salt.hex()}${dk.hex()}"

    ok, upgraded = auth_passwords.verify_and_upgrade_password("legacy-pass-99", legacy_hash)
    assert ok is True
    if auth_passwords._ARGON2_HASHER is not None:
        assert upgraded is not None and upgraded.startswith("$argon2")
    assert auth_passwords.verify_password("wrong-legacy", legacy_hash) is False


def test_dummy_verify_and_iteration_validation() -> None:
    import pytest

    auth_passwords.dummy_verify_password("missing-user-attempt")
    dummy_h = auth_passwords.get_dummy_hash()
    assert dummy_h.startswith("$argon2") or dummy_h.startswith("pbkdf2_sha256$")
    for bad in (0, -1, 2_000_001, True):
        with pytest.raises(ValueError):
            auth_passwords.hash_password("valid", iterations=bad)  # type: ignore[arg-type]
