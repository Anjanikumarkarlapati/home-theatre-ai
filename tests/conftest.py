"""Global pytest safety harness: block implicit .env loading and unapproved live Neon connections."""

from __future__ import annotations

import os
import secrets
from urllib.parse import urlparse

import pytest

os.environ.setdefault("HT_DISABLE_DOTENV", "1")
os.environ.setdefault("HT_ENV", "test")
os.environ.setdefault("HT_JWT_SECRET", secrets.token_urlsafe(48))

_LIVE_DB_OPT_IN = os.getenv("HT_LIVE_NEON_TESTS", "").strip() == "1"


def _is_neon_dsn(dsn: str) -> bool:
    if not dsn:
        return False
    lower = dsn.lower()
    if "neon.tech" in lower:
        return True
    try:
        host = (urlparse(dsn).hostname or "").lower()
        return host.endswith(".neon.tech")
    except Exception:
        return False


@pytest.fixture(autouse=True)
def _block_unapproved_live_neon(monkeypatch: pytest.MonkeyPatch) -> None:
    """Prevent unit tests from accidentally opening connections to live Neon Postgres."""
    if _LIVE_DB_OPT_IN:
        return
    try:
        import psycopg
    except ImportError:
        return

    real_connect = psycopg.connect

    def _guarded_connect(conninfo: str = "", *args: object, **kwargs: object):
        target = str(conninfo or "") + " " + str(kwargs.get("host") or "")
        if _is_neon_dsn(target):
            raise RuntimeError(
                "Blocked live Neon Postgres connection during pytest (set HT_LIVE_NEON_TESTS=1 to opt in)."
            )
        return real_connect(conninfo, *args, **kwargs)

    monkeypatch.setattr(psycopg, "connect", _guarded_connect)
