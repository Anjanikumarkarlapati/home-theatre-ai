"""Server-side catalog search backed by Neon public.catalog_movies, HybridCache, Gemini LLM, and TMDB."""

from __future__ import annotations

import json
import math
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Path as FastApiPath, Query, Request, Response

from backend.auth_deps import (
    Principal,
    catalog_read_rate_limiter,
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
    order_invariant_fuzzy_score,
    resolve_effective_min_year,
    run_smart_movie_search,
    search_full_catalog,
)

router = APIRouter(prefix="/catalog", tags=["catalog"])

_MIN_RELEASE_YEAR = 2000
_SIMILAR_CACHE_TTL_SEC = 600.0
_SIMILAR_CACHE_MAX = 256
_SIMILAR_LOCK = threading.RLock()
_SIMILAR_RESPONSE_CACHE: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()
_STATIC_CATALOG_CACHE: list[dict[str, Any]] | None = None
_STATIC_CATALOG_PATH = Path(__file__).resolve().parents[2] / "web" / "public" / "data" / "catalog.json"

_OTT_ALLOWED_HOSTS: dict[str, tuple[str, ...]] = {
    "netflix": ("netflix.com",),
    "prime": ("primevideo.com", "amazon.in", "amazon.com"),
    "hotstar": ("hotstar.com", "jiocinema.com"),
    "aha": ("aha.video",),
    "zee5": ("zee5.com",),
    "sonyliv": ("sonyliv.com",),
    "sunnxt": ("sunnxt.com",),
    "etvwin": ("etvwin.com",),
    "apple": ("tv.apple.com", "apple.com"),
    "lionsgate": ("lionsgateplay.com",),
    "mubi": ("mubi.com",),
    "manoramamax": ("manoramamax.com",),
    "mxplayer": ("mxplayer.in", "amazon.in"),
    "youtube": ("youtube.com", "youtu.be"),
    "googleplay": ("play.google.com",),
}


def _normalize_ott_key(raw: str | None) -> str:
    s = (raw or "").strip().lower()
    if not s:
        return ""
    if "netflix" in s:
        return "netflix"
    if "prime" in s or "amazon" in s:
        return "prime"
    if "hotstar" in s or "jio" in s or "disney" in s:
        return "hotstar"
    if s == "aha" or "aha video" in s:
        return "aha"
    if "zee5" in s or "zee 5" in s:
        return "zee5"
    if "sony" in s:
        return "sonyliv"
    if "sun nxt" in s or "sunnxt" in s:
        return "sunnxt"
    if "etv" in s:
        return "etvwin"
    if "apple" in s:
        return "apple"
    if "lionsgate" in s:
        return "lionsgate"
    if "mubi" in s:
        return "mubi"
    if "manorama" in s:
        return "manoramamax"
    if "mx player" in s or "mxplayer" in s:
        return "mxplayer"
    if "google play" in s:
        return "googleplay"
    if "youtube" in s:
        return "youtube"
    return s


def _is_verified_ott_url(url: str | None, platform_key: str) -> bool:
    if not url or not url.startswith("https://"):
        return False
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    allowed = _OTT_ALLOWED_HOSTS.get(platform_key)
    if not host or not allowed:
        return False
    return any(host == dom or host.endswith("." + dom) for dom in allowed)


def _load_static_catalog_cached() -> list[dict[str, Any]]:
    global _STATIC_CATALOG_CACHE
    if _STATIC_CATALOG_CACHE is not None:
        return _STATIC_CATALOG_CACHE
    if not _STATIC_CATALOG_PATH.exists():
        return []
    try:
        raw = json.loads(_STATIC_CATALOG_PATH.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            _STATIC_CATALOG_CACHE = [m for m in raw if isinstance(m, dict)]
            return _STATIC_CATALOG_CACHE
    except Exception:
        return []
    return []


def _parse_year(movie: dict[str, Any]) -> int:
    for field in ("year", "release_date"):
        val = str(movie.get(field) or "").strip()
        if len(val) >= 4 and val[:4].isdigit():
            return int(val[:4])
    return 0


def _parse_numeric(raw: Any, default: float) -> float:
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if math.isfinite(val) else default
    if not raw:
        return default
    s = str(raw).strip().replace(",", "")
    num = []
    dot_seen = False
    for ch in s:
        if ch.isdigit():
            num.append(ch)
        elif ch == "." and not dot_seen:
            dot_seen = True
            num.append(ch)
        elif num:
            break
    try:
        return float("".join(num)) if num else default
    except ValueError:
        return default


def _normalize_str_set(raw: Any) -> set[str]:
    if isinstance(raw, list):
        return {str(v).strip().lower() for v in raw if str(v).strip()}
    if isinstance(raw, str):
        return {p.strip().lower() for p in raw.split(",") if p.strip()}
    return set()


def _verified_actions(movie: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for act in movie.get("actions") or []:
        if not isinstance(act, dict):
            continue
        key = _normalize_ott_key(str(act.get("platform") or act.get("label") or ""))
        url = str(act.get("launch_url") or act.get("url") or "").strip()
        if not key or key in seen:
            continue
        if _is_verified_ott_url(url, key):
            seen.add(key)
            out.append(
                {
                    "platform": key,
                    "label": str(act.get("label") or key),
                    "launch_url": url,
                    "verified": True,
                }
            )
    return out


_SIMILAR_INDEX_KEY: tuple[int, int] | None = None
_SIMILAR_INDEX_ENTRIES: list[dict[str, Any]] = []
_SIMILAR_INDEX_BY_ID: dict[int, dict[str, Any]] = {}


def _get_or_build_similar_index(
    catalog: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[int, dict[str, Any]]]:
    global _SIMILAR_INDEX_KEY, _SIMILAR_INDEX_ENTRIES, _SIMILAR_INDEX_BY_ID
    sig = (id(catalog), len(catalog))
    with _SIMILAR_LOCK:
        if _SIMILAR_INDEX_KEY == sig and _SIMILAR_INDEX_ENTRIES:
            return _SIMILAR_INDEX_ENTRIES, _SIMILAR_INDEX_BY_ID

    entries: list[dict[str, Any]] = []
    by_id: dict[int, dict[str, Any]] = {}
    for m in catalog:
        raw_id = m.get("id") or m.get("tmdb_id")
        try:
            mid = int(raw_id)
        except (TypeError, ValueError):
            continue
        yr = _parse_year(m)
        raw_score = _parse_numeric(m.get("score") or m.get("vote_average"), 6.5)
        raw_votes = _parse_numeric(m.get("votes") or m.get("vote_count"), 0.0)
        entry = {
            "id": mid,
            "movie": m,
            "year": yr,
            "is_released": m.get("is_released") is not False,
            "lang": str(m.get("original_language") or m.get("lang_code") or "").strip().lower(),
            "genres": frozenset(_normalize_str_set(m.get("genres"))),
            "moods": frozenset(_normalize_str_set(m.get("moods"))),
            "cast": frozenset(_normalize_str_set(m.get("cast"))),
            "keywords": frozenset(_normalize_str_set(m.get("keywords"))),
            "collection_id": int(m["collection_id"]) if isinstance(m.get("collection_id"), (int, float)) and int(m["collection_id"]) > 0 else 0,
            "directors": frozenset(p.strip().lower() for p in str(m.get("director") or "").split(",") if p.strip()),
            "director": str(m.get("director") or "").strip().lower(),
            "title_tokens": frozenset(
                tok
                for tok in str(m.get("title") or "").lower().replace(":", " ").replace("-", " ").split()
                if len(tok) >= 4
            ),
            "raw_score": raw_score,
            "quality": (min(10.0, raw_score) / 10.0) * (0.65 + 0.35 * min(1.0, math.log1p(max(0.0, raw_votes)) / 8.5)),
        }
        by_id[mid] = entry
        if entry["is_released"] and yr >= _MIN_RELEASE_YEAR:
            entries.append(entry)

    with _SIMILAR_LOCK:
        _SIMILAR_INDEX_KEY = sig
        _SIMILAR_INDEX_ENTRIES = entries
        _SIMILAR_INDEX_BY_ID = by_id
    return entries, by_id


def clear_similar_cache() -> None:
    global _SIMILAR_INDEX_KEY
    with _SIMILAR_LOCK:
        _SIMILAR_RESPONSE_CACHE.clear()
        _SIMILAR_INDEX_KEY = None


def rank_similar_catalog_movies(
    anchor_id: int,
    catalog: list[dict[str, Any]],
    *,
    limit: int = 18,
    lang: str | None = None,
    exclude_ids: set[int] | None = None,
) -> dict[str, Any] | None:
    """Millisecond deterministic multi-signal similarity ranker over the full catalog."""
    t0 = time.perf_counter()
    entries, by_id = _get_or_build_similar_index(catalog)
    anchor_entry = by_id.get(anchor_id)
    if anchor_entry is None:
        return None

    anchor = anchor_entry["movie"]
    anchor_genres = anchor_entry["genres"]
    anchor_moods = anchor_entry["moods"]
    anchor_cast = anchor_entry["cast"]
    anchor_keywords = anchor_entry["keywords"]
    anchor_col_id = anchor_entry["collection_id"]
    anchor_dirs = anchor_entry["directors"]
    anchor_lang = anchor_entry["lang"]
    anchor_year = anchor_entry["year"]
    anchor_title_tokens = anchor_entry["title_tokens"]

    lang_filter = (lang or "").strip().lower()
    if lang_filter == "all":
        lang_filter = ""
    blocked = set(exclude_ids or ())
    blocked.add(anchor_id)

    scored: list[tuple[float, float, dict[str, Any], list[str]]] = []
    for cand in entries:
        mid = cand["id"]
        if mid in blocked:
            continue
        cand_lang = cand["lang"]
        if lang_filter and cand_lang != lang_filter:
            continue

        c_genres = cand["genres"]
        g_inter = len(anchor_genres & c_genres) if (anchor_genres and c_genres) else 0
        g_union = len(anchor_genres) + len(c_genres) - g_inter
        genre_sim = (g_inter / g_union) if g_union else 0.0

        c_moods = cand["moods"]
        m_inter = len(anchor_moods & c_moods) if (anchor_moods and c_moods) else 0
        m_union = len(anchor_moods) + len(c_moods) - m_inter
        mood_sim = (m_inter / m_union) if m_union else 0.0

        same_dir = 1.0 if (anchor_dirs and not anchor_dirs.isdisjoint(cand["directors"])) else 0.0
        shared_cast = len(anchor_cast & cand["cast"]) if (anchor_cast and cand["cast"]) else 0
        cast_sim = 1.0 if shared_cast >= 2 else (0.5 if shared_cast == 1 else 0.0)
        kw_inter = len(anchor_keywords & cand["keywords"]) if (anchor_keywords and cand["keywords"]) else 0
        kw_union = len(anchor_keywords) + len(cand["keywords"]) - kw_inter
        kw_sim = (kw_inter / kw_union) if kw_union else 0.0

        same_col = anchor_col_id > 0 and anchor_col_id == cand["collection_id"]
        franchise_sim = (
            1.0
            if same_col or (genre_sim > 0.2 and anchor_title_tokens and not anchor_title_tokens.isdisjoint(cand["title_tokens"]))
            else 0.0
        )
        lang_bonus = 0.12 if (anchor_lang and anchor_lang == cand_lang) else 0.0
        year_prox = max(0.0, 1.0 - abs(cand["year"] - anchor_year) / 22.0) if anchor_year >= _MIN_RELEASE_YEAR else 0.5

        total = (
            0.30 * genre_sim
            + 0.22 * mood_sim
            + 0.14 * same_dir
            + 0.09 * cast_sim
            + 0.08 * kw_sim
            + 0.07 * franchise_sim
            + 0.04 * year_prox
            + 0.06 * cand["quality"]
            + lang_bonus
        )

        scored.append((total, cand["raw_score"], cand, [str(int(same_dir)), str(shared_cast)]))

    scored.sort(key=lambda row: (-row[0], -row[1]))

    items: list[dict[str, Any]] = []
    for sim_score, _, cand_entry, flags in scored[:limit]:
        cand = cand_entry["movie"]
        reasons: list[str] = []
        if flags[0] == "1":
            reasons.append(f"Same director ({cand.get('director')})")
        if int(flags[1]) > 0:
            reasons.append("Shared cast")
        shared_g = sorted(anchor_genres & cand_entry["genres"])
        if shared_g:
            reasons.append(" · ".join(g.title() for g in shared_g[:2]))
        shared_m = sorted(anchor_moods & cand_entry["moods"])
        if shared_m and len(reasons) < 2:
            reasons.append(f"Matching {shared_m[0]} tone")
        actions = _verified_actions(cand)
        primary_ott = next((a for a in actions if a["platform"] != "youtube"), actions[0] if actions else None)
        items.append(
            {
                "id": cand_entry["id"],
                "title": cand.get("title"),
                "year": cand_entry["year"],
                "original_language": cand.get("original_language") or cand.get("lang_code"),
                "genres": cand.get("genres") or [],
                "moods": cand.get("moods") or [],
                "director": cand.get("director"),
                "score": cand.get("score") or cand.get("vote_average"),
                "poster": cand.get("poster") or cand.get("poster_path"),
                "platforms": cand.get("platforms") or [],
                "actions": actions,
                "primary_ott": primary_ott,
                "match_pct": min(99, max(55, int(round(sim_score * 100)))),
                "reasons": reasons[:2],
            }
        )

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "anchor": {
            "id": anchor_id,
            "title": anchor.get("title"),
            "year": anchor_year,
            "original_language": anchor_lang,
        },
        "items": items,
        "count": len(items),
        "elapsed_ms": elapsed_ms,
        "cached": False,
    }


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
    request: Request,
    response: Response,
    q: str = Query(default="", max_length=120),
    lang: str | None = Query(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$"),
    limit: int = Query(default=24, ge=1, le=100),
    principal: Principal = Depends(require_any_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> list[dict[str, Any]]:
    """Case-insensitive partial/typo-tolerant search across the entire catalog_movies table."""
    catalog_read_rate_limiter.hit(extract_client_ip(request), principal.profile_id, request=request)
    response.headers["Cache-Control"] = "public, max-age=120"
    if q.strip():
        try:
            full_catalog = _load_full_catalog(conn)
        except Exception:
            full_catalog = []
        if full_catalog:
            items, _, _ = search_full_catalog(q, full_catalog, lang=lang, limit=limit)
            if items:
                return items

    clauses: list[str] = ["year >= %s"]
    params: list[Any] = [_MIN_RELEASE_YEAR]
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
    smart_search_rate_limiter.hit_db(conn, extract_client_ip(request), principal.profile_id, request=request)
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
    smart_search_rate_limiter.hit_db(conn, extract_client_ip(request), principal.profile_id, request=request)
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
    catalog_read_rate_limiter.hit(extract_client_ip(request), principal.profile_id, request=request)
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


@router.get("/similar/{movie_id}")
def similar_catalog_movies(
    request: Request,
    response: Response,
    movie_id: int = FastApiPath(..., ge=1, le=999_999_999),
    lang: str | None = Query(default=None, max_length=12, pattern=r"^[a-zA-Z-]{1,12}$"),
    limit: int = Query(default=18, ge=1, le=40),
    exclude: str = Query(default="", max_length=600),
    principal: Principal = Depends(require_any_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Millisecond similar-movie ranking endpoint backed by RAM-cached catalog + bounded LRU cache."""
    catalog_read_rate_limiter.hit(extract_client_ip(request), principal.profile_id, request=request)
    t0 = time.perf_counter()
    exclude_ids: set[int] = set()
    if exclude.strip():
        for raw_tok in exclude.split(",")[:100]:
            tok = raw_tok.strip()
            if tok.isdigit():
                exclude_ids.add(int(tok))

    norm_lang = (lang or "all").strip().lower() or "all"
    exclude_key = ",".join(str(i) for i in sorted(exclude_ids))
    cache_key = f"{movie_id}:{norm_lang}:{limit}:{exclude_key}"
    now = time.monotonic()

    with _SIMILAR_LOCK:
        cached_entry = _SIMILAR_RESPONSE_CACHE.get(cache_key)
        if cached_entry is not None and (now - cached_entry[0]) <= _SIMILAR_CACHE_TTL_SEC:
            _SIMILAR_RESPONSE_CACHE.move_to_end(cache_key)
            hit_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            payload = dict(cached_entry[1])
            payload["cached"] = True
            payload["elapsed_ms"] = hit_ms
            response.headers["Cache-Control"] = "public, max-age=300"
            response.headers["Server-Timing"] = f"similar;dur={hit_ms}"
            response.headers["X-Response-Time-Ms"] = str(hit_ms)
            response.headers["X-Cache"] = "HIT"
            return payload

    catalog: list[dict[str, Any]] = []
    try:
        catalog = _load_full_catalog(conn)
    except Exception:
        catalog = []
    if not catalog:
        catalog = _load_static_catalog_cached()

    result = rank_similar_catalog_movies(
        movie_id,
        catalog,
        limit=limit,
        lang=None if norm_lang == "all" else norm_lang,
        exclude_ids=exclude_ids,
    )
    if result is None:
        # Try static catalog fallback if DB catalog lacked the anchor ID
        static_catalog = _load_static_catalog_cached()
        if static_catalog and static_catalog is not catalog:
            result = rank_similar_catalog_movies(
                movie_id,
                static_catalog,
                limit=limit,
                lang=None if norm_lang == "all" else norm_lang,
                exclude_ids=exclude_ids,
            )
    if result is None:
        raise HTTPException(status_code=404, detail="Movie not found in catalog.")

    with _SIMILAR_LOCK:
        _SIMILAR_RESPONSE_CACHE[cache_key] = (now, result)
        _SIMILAR_RESPONSE_CACHE.move_to_end(cache_key)
        while len(_SIMILAR_RESPONSE_CACHE) > _SIMILAR_CACHE_MAX:
            _SIMILAR_RESPONSE_CACHE.popitem(last=False)

    total_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    result["elapsed_ms"] = total_ms
    response.headers["Cache-Control"] = "public, max-age=300"
    response.headers["Server-Timing"] = f"similar;dur={total_ms}"
    response.headers["X-Response-Time-Ms"] = str(total_ms)
    response.headers["X-Cache"] = "MISS"
    return result


_ACTOR_GENRE_BUCKETS: tuple[tuple[str, str, frozenset[str]], ...] = (
    ("action", "Action & Adventure", frozenset({"action", "adventure", "war"})),
    ("thriller", "Thriller, Crime & Mystery", frozenset({"thriller", "crime", "mystery"})),
    ("drama", "Drama & Biopic", frozenset({"drama", "history", "biography", "music", "western"})),
    ("comedy", "Comedy & Family", frozenset({"comedy", "family", "animation"})),
    ("romance", "Romance", frozenset({"romance"})),
    ("scifi_fantasy", "Sci-Fi & Fantasy", frozenset({"science fiction", "sci-fi", "fantasy"})),
    ("horror", "Horror", frozenset({"horror"})),
    ("documentary", "Documentary", frozenset({"documentary"})),
)


def _classify_actor_genre_bucket(genres: list[str]) -> tuple[str, str]:
    norm = [g.strip().lower() for g in genres if g and g.strip()]
    for key, label, aliases in _ACTOR_GENRE_BUCKETS:
        if any(g in aliases for g in norm):
            return key, label
    return "other", "Other & Special"


@router.get("/actor-filmography")
def actor_filmography_by_genre(
    request: Request,
    response: Response,
    name: str = Query(..., min_length=2, max_length=120),
    allow_pre_2000: bool = Query(default=False, alias="allowPre2000"),
    principal: Principal = Depends(require_any_principal),
    conn: psycopg.Connection[dict[str, Any]] = Depends(get_conn),
) -> dict[str, Any]:
    """Return 100% of an actor's released catalog filmography partitioned by primary genre."""
    catalog_read_rate_limiter.hit(extract_client_ip(request), principal.profile_id, request=request)
    actor_query = name.strip()
    effective_min_year, _ = resolve_effective_min_year(actor_query, allow_pre_2000=allow_pre_2000)

    catalog: list[dict[str, Any]] = []
    try:
        catalog = _load_full_catalog(conn)
    except Exception:
        catalog = []
    if not catalog:
        catalog = _load_static_catalog_cached()

    matched: list[dict[str, Any]] = []
    canonical_actor = actor_query
    best_name_score = 0.0
    seen_ids: set[int] = set()

    for mv in catalog:
        if mv.get("is_released") is False:
            continue
        yr = _parse_year(mv)
        if yr < effective_min_year:
            continue
        raw_id = mv.get("id") or mv.get("tmdb_id")
        try:
            mid = int(raw_id)
        except (TypeError, ValueError):
            continue
        if mid in seen_ids:
            continue

        cast_list = mv.get("cast")
        if isinstance(cast_list, str):
            cast_members = [c.strip() for c in cast_list.split(",") if c.strip()]
        elif isinstance(cast_list, list):
            cast_members = [str(c).strip() for c in cast_list if str(c).strip()]
        else:
            cast_members = []

        best_member_score = 0.0
        matched_member = ""
        for member in cast_members:
            sc = order_invariant_fuzzy_score(actor_query, member)
            if sc > best_member_score:
                best_member_score = sc
                matched_member = member
        if best_member_score < 0.78:
            continue

        if best_member_score > best_name_score and matched_member:
            best_name_score = best_member_score
            canonical_actor = matched_member
        seen_ids.add(mid)
        matched.append(mv)

    matched.sort(
        key=lambda m: (
            -_parse_year(m),
            -_parse_numeric(m.get("score") or m.get("vote_average"), 0.0),
        )
    )

    buckets_map: dict[str, dict[str, Any]] = {}
    for mv in matched:
        raw_genres = mv.get("genres")
        genres_list = (
            [str(g) for g in raw_genres]
            if isinstance(raw_genres, list)
            else [g.strip() for g in str(raw_genres or "").split(",") if g.strip()]
        )
        key, label = _classify_actor_genre_bucket(genres_list)
        if key not in buckets_map:
            buckets_map[key] = {"key": key, "label": label, "movies": []}
        buckets_map[key]["movies"].append(
            {
                "id": int(mv.get("id") or mv.get("tmdb_id")),
                "title": mv.get("title"),
                "year": _parse_year(mv),
                "original_language": mv.get("original_language") or mv.get("lang_code"),
                "genres": genres_list,
                "director": mv.get("director"),
                "score": mv.get("score") or mv.get("vote_average"),
                "poster": mv.get("poster") or mv.get("poster_path"),
                "platforms": mv.get("platforms") or [],
            }
        )

    order_index = {k: idx for idx, (k, _, _) in enumerate(_ACTOR_GENRE_BUCKETS)}
    by_genre = sorted(
        buckets_map.values(),
        key=lambda b: (-len(b["movies"]), order_index.get(b["key"], 99)),
    )

    response.headers["Cache-Control"] = "public, max-age=300"
    response.headers["X-Total-Count"] = str(len(matched))
    response.headers["X-Min-Release-Year"] = str(effective_min_year)
    return {
        "actorName": canonical_actor,
        "totalCount": len(matched),
        "minReleaseYear": effective_min_year,
        "byGenre": by_genre,
    }


