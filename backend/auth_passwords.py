"""Argon2id password hashing with transparent PBKDF2-SHA256 upgrade-on-verify.

Security invariants:
- Zero default password hashes or plaintext passwords exist anywhere in source.
- New passwords are hashed with Argon2id via `pwdlib` (falls back to PBKDF2-SHA256
  only if `pwdlib` is not installed in a minimal stdlib environment).
- Legacy `pbkdf2_sha256$<iters>$<salt>$<dk>` hashes verify in constant time and
  return an upgraded Argon2id hash via `verify_and_upgrade_password()`.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets

DEFAULT_ITERATIONS = 600_000
_LEGACY_PREFIX = "pbkdf2_sha256"
_SALT_BYTES = 16
_MAX_PASSWORD_LEN = 128
_MAX_ITERATIONS = 2_000_000

try:
    from pwdlib import PasswordHash
    from pwdlib.hashers.argon2 import Argon2Hasher

    # OWASP Password Storage Cheat Sheet minimum recommendations for Argon2id
    try:
        _argon2_impl = Argon2Hasher(time_cost=3, memory_cost=65536, parallelism=4)
    except TypeError:
        _argon2_impl = Argon2Hasher()
    _ARGON2_HASHER: PasswordHash | None = PasswordHash((_argon2_impl,))
except ImportError:
    _ARGON2_HASHER = None

_DUMMY_HASH: str | None = None


def _validate_iterations(iterations: int) -> int:
    if isinstance(iterations, bool) or not isinstance(iterations, int):
        raise ValueError("Iteration count must be a positive integer.")
    if iterations < 1 or iterations > _MAX_ITERATIONS:
        raise ValueError(f"Iteration count must be between 1 and {_MAX_ITERATIONS}.")
    return iterations


def is_legacy_hash(stored_hash: str | None) -> bool:
    """Return True if stored_hash uses the legacy PBKDF2-SHA256 format."""
    return isinstance(stored_hash, str) and stored_hash.startswith(f"{_LEGACY_PREFIX}$")


def hash_password_pbkdf2(password: str, *, iterations: int = DEFAULT_ITERATIONS) -> str:
    """Legacy PBKDF2-SHA256 helper retained for test fixtures & minimal stdlib fallback."""
    if not isinstance(password, str) or len(password) == 0 or len(password) > _MAX_PASSWORD_LEN:
        raise ValueError(f"Password must be a string between 1 and {_MAX_PASSWORD_LEN} characters.")
    iters = _validate_iterations(iterations)
    salt = secrets.token_bytes(_SALT_BYTES)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
    return f"{_LEGACY_PREFIX}${iters}${salt.hex()}${dk.hex()}"


def hash_password(password: str, *, iterations: int = DEFAULT_ITERATIONS) -> str:
    """Hash a password (length 1..128) using Argon2id (preferred) or PBKDF2-SHA256 fallback."""
    if not isinstance(password, str) or len(password) == 0 or len(password) > _MAX_PASSWORD_LEN:
        raise ValueError(f"Password must be a string between 1 and {_MAX_PASSWORD_LEN} characters.")
    iters = _validate_iterations(iterations)
    if _ARGON2_HASHER is not None:
        return _ARGON2_HASHER.hash(password)
    return hash_password_pbkdf2(password, iterations=iters)


def get_dummy_hash() -> str:
    """Return a runtime-generated random hash for constant-time missing-account checks."""
    global _DUMMY_HASH
    if _DUMMY_HASH is None:
        _DUMMY_HASH = hash_password(secrets.token_urlsafe(32))
    return _DUMMY_HASH


def dummy_verify_password(password: str) -> None:
    """Spend comparable hashing time when a profile is absent or unpassworded."""
    candidate = password if (isinstance(password, str) and 1 <= len(password) <= _MAX_PASSWORD_LEN) else "x"
    verify_password(candidate, get_dummy_hash())


def _verify_legacy_pbkdf2(password: str, stored_hash: str) -> bool:
    parts = stored_hash.split("$")
    if len(parts) != 4:
        return False
    algo, iter_str, salt_hex, dk_hex = parts
    if algo != _LEGACY_PREFIX:
        return False
    try:
        iters = int(iter_str)
        if iters < 1 or iters > _MAX_ITERATIONS:
            return False
        salt = bytes.fromhex(salt_hex)
        expected_bytes = bytes.fromhex(dk_hex)
    except ValueError:
        return False
    if not salt or not expected_bytes:
        return False
    computed = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
    return hmac.compare_digest(computed, expected_bytes)


def verify_and_upgrade_password(
    password: str,
    stored_hash: str | None,
) -> tuple[bool, str | None]:
    """Verify password and return `(matched, upgraded_hash_or_none)`.

    When a legacy `pbkdf2_sha256$` hash matches and Argon2id is available,
    returns `(True, new_argon2id_hash)` so the caller can persist the upgrade.
    """
    if not isinstance(password, str) or not password or len(password) > _MAX_PASSWORD_LEN:
        return (False, None)
    if not isinstance(stored_hash, str) or not stored_hash:
        return (False, None)

    if is_legacy_hash(stored_hash):
        ok = _verify_legacy_pbkdf2(password, stored_hash)
        if not ok:
            return (False, None)
        if _ARGON2_HASHER is not None:
            return (True, _ARGON2_HASHER.hash(password))
        return (True, None)

    if stored_hash.startswith("$argon2") and _ARGON2_HASHER is not None:
        try:
            ok, updated = _ARGON2_HASHER.verify_and_update(password, stored_hash)
            return (bool(ok), updated if ok else None)
        except Exception:
            return (False, None)

    return (False, None)


def verify_password(password: str, stored_hash: str | None) -> bool:
    """Constant-time password check against Argon2id or legacy pbkdf2_sha256 hashes."""
    matched, _ = verify_and_upgrade_password(password, stored_hash)
    return matched
