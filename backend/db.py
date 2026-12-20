"""Psycopg 3 database helper for Neon Lakebase Postgres (pooler-safe)."""

from __future__ import annotations

from collections.abc import Generator
from typing import Any

import psycopg
from fastapi import HTTPException, status
from psycopg.rows import dict_row

from backend.config import get_settings


def _require_database_url() -> str:
    url = get_settings().database_url
    if not url:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="DATABASE_URL is not configured on the server.",
        )
    return url


def get_conn() -> Generator[psycopg.Connection[dict[str, Any]], None, None]:
    """Yield a transactional Neon Postgres connection compatible with PgBouncer pooling."""
    conninfo = _require_database_url()
    # shortcut: per-request connection (no psycopg_pool installed), upgrade to ConnectionPool under high load.
    with psycopg.connect(
        conninfo,
        row_factory=dict_row,
        prepare_threshold=None,
        connect_timeout=10,
    ) as conn:
        yield conn
