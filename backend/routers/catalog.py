"""Server-side catalog search backed by Neon public.catalog_movies."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, Depends, Query

from backend.auth_deps import Principal, require_any_principal
from backend.db import get_conn

router = APIRouter(prefix="/catalog", tags=["catalog"])


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("/search")
def search_catalog(
    q: str = Query(default="", max_length=120),
    lang: str | None = Query(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$"),
    limit: int = Query(default=24, ge=1, le=100),
    _principal: Principal = Depends(require_any_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if q.strip():
        like = f"%{_escape_like(q.strip())}%"
        clauses.append("(title ILIKE %s ESCAPE '\\' OR director ILIKE %s ESCAPE '\\')")
        params.extend([like, like])
    if lang and lang.upper() != "ALL":
        clauses.append("lang_code = %s")
        params.append(lang.lower())
    where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    params.append(limit)
    with conn.cursor() as cur:
        cur.execute(
            f"""
            SELECT tmdb_id, title, year, original_language, lang_code, genres, moods,
                   platforms, director, vote_average, vote_count, poster_path
            FROM public.catalog_movies
            {where}
            ORDER BY vote_average DESC NULLS LAST, vote_count DESC
            LIMIT %s
            """,
            params,
        )
        return list(cur.fetchall())
