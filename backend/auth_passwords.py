"""Salted PBKDF2-SHA256 password hashing and verification for user profiles."""

from __future__ import annotations

import hashlib
import hmac
import secrets

DEFAULT_ITERATIONS = 100_000
_HASH_PREFIX = "pbkdf2_sha256"
_SALT_BYTES = 16
_MAX_PASSWORD_LEN = 128

# Default seeded hash for the 'primary' (Anjani) profile. Never store plaintext in code or tests.
PRIMARY_DEFAULT_HASH = (
    "pbkdf2_sha256$100000$c3a7efc3cc471d914b693d79554ef2a0$"
    "1c0cd65a52d2b5d1c50d006bcbdff6e49584d5e090cf0cdda358294f793918ec"
)


def hash_password(password: str, *, iterations: int = DEFAULT_ITERATIONS) -> str:
    """Hash a non-empty password (any characters/symbols/unicode) with a random salt."""
    if not isinstance(password, str) or len(password) == 0 or len(password) > _MAX_PASSWORD_LEN:
        raise ValueError(f"Password must be a string between 1 and {_MAX_PASSWORD_LEN} characters.")
    iters = int(iterations)
    if iters < 1:
        raise ValueError("Iteration count must be a positive integer.")

    salt = secrets.token_bytes(_SALT_BYTES)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
    return f"{_HASH_PREFIX}${iters}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str | None) -> bool:
    """Constant-time password check against a stored pbkdf2_sha256 hash string."""
    if not isinstance(password, str) or not password or len(password) > _MAX_PASSWORD_LEN:
        return False
    if not isinstance(stored_hash, str) or not stored_hash:
        return False

    parts = stored_hash.split("$")
    if len(parts) != 4:
        return False

    algo, iter_str, salt_hex, dk_hex = parts
    if algo != _HASH_PREFIX:
        return False

    try:
        iters = int(iter_str)
        if iters < 1:
            return False
        salt = bytes.fromhex(salt_hex)
        expected_bytes = bytes.fromhex(dk_hex)
    except ValueError:
        return False

    if not salt or not expected_bytes:
        return False

    computed = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
    return hmac.compare_digest(computed, expected_bytes)
