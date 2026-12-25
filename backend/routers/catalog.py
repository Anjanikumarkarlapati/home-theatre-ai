"""Server-side catalog search backed by Neon public.catalog_movies, HybridCache, Gemini LLM, and TMDB."""

from __future__ import annotations

from typing import Any

import psycopg
from fastapi import APIRouter, Depends, Query, Request

from backend.auth_deps import (
    Principal,
    extract_client_ip,
    require_any_principal,
    smart_search_rate_limiter,
)
from backend.db import get_conn
from backend.recsys_runtime import catalog_cache
from backend.routers.recommendations import _load_catalog, _load_embeddings
from backend.schemas import SmartSearchRequest, SmartSearchResponse
from backend.services.movie_search import (
    hybrid_search_catalog as run_hybrid_search_catalog,
    run_smart_movie_search,
    search_full_catalog,
)

router = APIRouter(prefix="/catalog", tags=["catalog"])


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _can_use_llm(principal: Principal, requested: bool) -> bool:
    if not requested:
        return False
    if principal.auth_level == "open":
        return False
    return principal.has_scope("concierge:llm") or principal.has_scope("remote:control")


def _load_full_catalog(conn: psycopg.Connection[dict[str, Any]]) -> list[dict[str, Any]]:
    with conn.cursor() as cur:
        catalog, _, _ = catalog_cache.get_or_load(
            cur,
            load_catalog_fn=_load_catalog,
            load_embeddings_fn=_load_embeddings,
            use_embeddings=False,
        )
        return catalog


@router.get("/search")
def search_catalog(
    q: str = Query(default="", max_length=120),
    lang: str | None = Query(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$"),
    limit: int = Query(default=24, ge=1, le=100),
    _principal: Principal = Depends(require_any_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    """Case-insensitive partial/typo-tolerant search across the entire catalog_movies table."""
    if q.strip():
        try:
            full_catalog = _load_full_catalog(conn)
        except Exception:
            full_catalog = []
        if full_catalog:
            items, _, _ = search_full_catalog(q, full_catalog, lang=lang, limit=limit)
            if items:
                return items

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


@router.post("/smart-search", response_model=SmartSearchResponse)
def smart_search_post(
    body: SmartSearchRequest,
    request: Request,
    principal: Principal = Depends(require_any_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> SmartSearchResponse:
    """Full-DB case-insensitive + fuzzy + Gemini LLM + TMDB internet movie search."""
    smart_search_rate_limiter.hit_db(conn, extract_client_ip(request), principal.profile_id)
    full_catalog = _load_full_catalog(conn)
    payload = run_smart_movie_search(
        body.query,
        full_catalog,
        lang=body.lang,
        limit=body.limit,
        use_llm=_can_use_llm(principal, body.use_llm),
        use_internet=body.use_internet,
    )
    return SmartSearchResponse(**payload)


@router.get("/smart-search", response_model=SmartSearchResponse)
def smart_search_get(
    request: Request,
    q: str = Query(..., min_length=1, max_length=200),
    lang: str | None = Query(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$"),
    limit: int = Query(default=24, ge=1, le=50),
    use_llm: bool = Query(default=True, alias="useLlm"),
    use_internet: bool = Query(default=True, alias="useInternet"),
    principal: Principal = Depends(require_any_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> SmartSearchResponse:
    """GET variant of full-DB smart movie search."""
    smart_search_rate_limiter.hit_db(conn, extract_client_ip(request), principal.profile_id)
    full_catalog = _load_full_catalog(conn)
    payload = run_smart_movie_search(
        q,
        full_catalog,
        lang=lang,
        limit=limit,
        use_llm=_can_use_llm(principal, use_llm),
        use_internet=use_internet,
    )
    return SmartSearchResponse(**payload)


@router.get("/hybrid-search")
def hybrid_search_catalog(
    request: Request,
    q: str = Query(default="", max_length=200),
    lang: str | None = Query(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$"),
    limit: int = Query(default=20, ge=1, le=50),
    principal: Principal = Depends(require_any_principal),
) -> dict[str, Any]:
    """Authenticated Hybrid RAG search (halfvec(768) centroid + GIN tsvector + RRF + Self-Critic)."""
    conn_factory = request.app.dependency_overrides.get(get_conn, get_conn)
    resource = conn_factory()
    if hasattr(resource, "__next__"):
        try:
            conn = next(resource)
            return run_hybrid_search_catalog(
                conn,
                q,
                profile_id=principal.profile_id,
                lang=lang,
                limit=limit,
            )
        finally:
            resource.close()
    return run_hybrid_search_catalog(
        resource,
        q,
        profile_id=principal.profile_id,
        lang=lang,
        limit=limit,
    )
