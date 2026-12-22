"""Minimal health endpoint verifying API and database connectivity."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, Depends

from backend.db import get_conn

router = APIRouter(tags=["health"])


@router.get("/health")
def health_check(conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn)) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute("SELECT 1")
        cur.fetchone()
    return {"status": "ok"}
