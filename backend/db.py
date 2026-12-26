"""Psycopg 3 database helper for Neon Lakebase Postgres (pooler-safe + fresh background connections)."""

from __future__ import annotations

from collections.abc import Generator
from contextlib import contextmanager
import threading
from typing import Any

import psycopg
from fastapi import HTTPException, status
from psycopg.rows import dict_row

from backend.config import get_settings

try:
    from psycopg_pool import ConnectionPool
except ImportError:
    ConnectionPool = None  # type: ignore[assignment,misc]

_pool_lock = threading.Lock()
_pool: Any = None
_pool_conninfo: str | None = None


def _require_database_url() -> str:
    url = get_settings().database_url
    if not url:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="DATABASE_URL is not configured on the server.",
        )
    return url


def _get_pool(conninfo: str) -> Any:
    global _pool, _pool_conninfo
    if ConnectionPool is None:
        return None
    with _pool_lock:
        if _pool is not None and _pool_conninfo == conninfo:
            return _pool
        if _pool is not None:
            try:
                _pool.close()
            except Exception:
                pass
        _pool = ConnectionPool(
            conninfo=conninfo,
            min_size=1,
            max_size=8,
            timeout=5.0,
            max_idle=240,
            max_lifetime=1800,
            kwargs={
                "row_factory": dict_row,
                "prepare_threshold": None,
                "connect_timeout": 10,
            },
            open=True,
        )
        _pool_conninfo = conninfo
        return _pool


def close_pool() -> None:
    global _pool, _pool_conninfo
    with _pool_lock:
        if _pool is not None:
            try:
                _pool.close()
            except Exception:
                pass
            _pool = None
            _pool_conninfo = None


def get_conn() -> Generator[psycopg.Connection[dict[str, Any]], None, None]:
    """Yield a transactional Neon Postgres connection compatible with PgBouncer pooling."""
    conninfo = _require_database_url()
    pool = _get_pool(conninfo)
    if pool is not None:
        with pool.connection() as conn:
            yield conn
        return

    with psycopg.connect(
        conninfo,
        row_factory=dict_row,
        prepare_threshold=None,
        connect_timeout=10,
    ) as conn:
        yield conn


@contextmanager
def open_fresh_connection() -> Generator[psycopg.Connection[dict[str, Any]], None, None]:
    """Open an independent connection for FastAPI BackgroundTasks (never reuse request get_conn)."""
    conninfo = get_settings().database_url
    if not conninfo:
        raise RuntimeError("DATABASE_URL is not configured.")
    pool = _get_pool(conninfo)
    if pool is not None:
        with pool.connection() as conn:
            yield conn
        return
    with psycopg.connect(
        conninfo,
        row_factory=dict_row,
        prepare_threshold=None,
        connect_timeout=10,
    ) as conn:
        yield conn
