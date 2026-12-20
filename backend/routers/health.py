"""Health endpoint verifying live Neon Lakebase Postgres connectivity."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, status

from backend.db import get_conn

router = APIRouter(tags=["health"])


@router.get("/health")
def health_check(conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn)) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute("SELECT current_database() AS db, version() AS version")
        info = cur.fetchone() or {}
        cur.execute(
            """
            SELECT count(*)::int AS table_count
            FROM information_schema.tables
            WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
            """
        )
        tables = cur.fetchone() or {}
        cur.execute(
            """
            SELECT id, display_name
            FROM public.profiles
            WHERE is_primary = TRUE
            LIMIT 1
            """
        )
        primary = cur.fetchone()
    if not primary:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Primary profile is missing from database.",
        )
    return {
        "status": "ok",
        "database": "neon",
        "db_name": info.get("db"),
        "table_count": tables.get("table_count", 0),
        "primary_profile": primary["display_name"],
        "primary_profile_id": primary["id"],
    }
