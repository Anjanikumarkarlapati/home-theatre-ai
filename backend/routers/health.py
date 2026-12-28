"""Minimal Kubernetes-ready liveness (/healthz) and readiness (/readyz, /health) endpoints."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response, status

from backend.db import get_conn

router = APIRouter(tags=["health"])


@router.get("/healthz")
def liveness_check(response: Response) -> dict[str, str]:
    """Fast process liveness probe (never touches external DB to avoid crash loops)."""
    response.headers["Cache-Control"] = "no-store"
    return {"status": "ok"}


@router.get("/readyz")
@router.get("/health")
def health_check(
    response: Response,
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Readiness probe verifying Neon Postgres connectivity without leaking internals."""
    response.headers["Cache-Control"] = "no-store"
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT 1")
            cur.fetchone()
    except psycopg.Error as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable.",
        ) from exc
    return {"status": "ok"}
