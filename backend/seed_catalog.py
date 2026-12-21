"""Optional CLI loader: upsert local .catalog_cache.json (and embeddings) into Neon."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np
import psycopg
from psycopg.types.json import Jsonb

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.config import get_settings
from embeddings import DEFAULT_DIMS, DEFAULT_PROVIDER, _l2_normalize, _text_hash, build_item_text


def _clean_str_list(raw: Any, *, limit: int = 30, item_max: int = 80) -> list[str]:
    if not isinstance(raw, (list, tuple, set)):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for entry in raw:
        if isinstance(entry, dict):
            text = str(entry.get("name") or entry.get("title") or "").strip()
        else:
            text = str(entry or "").strip()
        if not text:
            continue
        clipped = text[:item_max]
        key = clipped.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(clipped)
        if len(out) >= limit:
            break
    return out


def _clean_runtime(raw: Any) -> int | None:
    try:
        val = int(raw)
    except (TypeError, ValueError):
        return None
    return val if 1 <= val <= 1000 else None


def build_metadata(movie: dict[str, Any]) -> dict[str, Any]:
    """Build JSONB metadata payload for fields not stored as top-level columns."""
    meta: dict[str, Any] = {
        "keywords": _clean_str_list(movie.get("keywords"), limit=40, item_max=60),
        "cast": _clean_str_list(movie.get("cast"), limit=20, item_max=80),
        "runtime": _clean_runtime(movie.get("runtime")),
        "overview": str(movie.get("overview") or "")[:1200],
        "release_date": str(movie.get("release_date") or "")[:20],
        "original_title": str(movie.get("original_title") or "")[:200],
        "is_dub": bool(movie.get("is_dub", False)),
        "is_family_safe": bool(movie.get("is_family_safe", True)),
        "is_released": bool(movie.get("is_released", True)),
    }
    if isinstance(movie.get("mood_scores"), dict):
        meta["mood_scores"] = {
            str(k)[:32]: round(float(v), 4)
            for k, v in movie["mood_scores"].items()
            if isinstance(v, (int, float)) and math.isfinite(float(v))
        }
    if isinstance(movie.get("edge_score"), (int, float)) and math.isfinite(float(movie["edge_score"])):
        meta["edge_score"] = round(float(movie["edge_score"]), 2)
    return meta


def _collect_movies(catalog: dict[str, Any]) -> dict[int, dict[str, Any]]:
    by_id: dict[int, dict[str, Any]] = {}
    buckets: list[Any] = []
    for key in ("fresh_ott", "social_trending", "classics_2000s", "edge_of_seat", "new_arrivals", "genre_expansion"):
        val = catalog.get(key)
        if isinstance(val, list):
            buckets.extend(val)
    for mapping_key in ("mood_rails", "monthly"):
        mp = catalog.get(mapping_key)
        if isinstance(mp, dict):
            for lst in mp.values():
                if isinstance(lst, list):
                    buckets.extend(lst)
    if isinstance(catalog.get("hero"), dict):
        buckets.append(catalog["hero"])
    for m in buckets:
        if not isinstance(m, dict):
            continue
        mid = int(m.get("id") or 0)
        if mid > 0 and mid not in by_id:
            by_id[mid] = m
    return by_id


def _format_pgvector(vec: np.ndarray) -> str:
    return "[" + ",".join(f"{float(x):.6f}" for x in vec.tolist()) + "]"


def seed_embeddings_from_cache(
    cur: psycopg.Cursor[Any],
    movies: dict[int, dict[str, Any]],
    cache_path: Path,
    *,
    provider: str = DEFAULT_PROVIDER,
    dims: int = DEFAULT_DIMS,
) -> int:
    """Upsert matching cached embeddings into public.catalog_embeddings if cache exists."""
    if not cache_path.exists():
        return 0
    try:
        raw_cache = json.loads(cache_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0
    if not isinstance(raw_cache, dict) or not raw_cache:
        return 0

    upserted = 0
    try:
        cur.execute("SAVEPOINT sp_seed_embeddings")
        for mid, movie in movies.items():
            text = build_item_text(movie)
            if not text:
                continue
            content_hash = _text_hash(provider, dims, text)
            cached = raw_cache.get(content_hash)
            if not isinstance(cached, list) or len(cached) != dims:
                continue
            arr = np.asarray(cached, dtype=np.float32)
            if not np.all(np.isfinite(arr)):
                continue
            normed = _l2_normalize(arr)
            cur.execute(
                """
                INSERT INTO public.catalog_embeddings (tmdb_id, provider, dims, content_hash, embedding)
                VALUES (%s, %s, %s, %s, %s::halfvec)
                ON CONFLICT (tmdb_id) DO UPDATE
                SET provider = EXCLUDED.provider,
                    dims = EXCLUDED.dims,
                    content_hash = EXCLUDED.content_hash,
                    embedding = EXCLUDED.embedding,
                    updated_at = now()
                """,
                (mid, provider, dims, content_hash, _format_pgvector(normed)),
            )
            upserted += 1
        cur.execute("RELEASE SAVEPOINT sp_seed_embeddings")
    except psycopg.Error:
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_seed_embeddings")
            cur.execute("RELEASE SAVEPOINT sp_seed_embeddings")
        except psycopg.Error:
            pass
        return 0
    return upserted


def main() -> None:
    cache_path = ROOT / ".catalog_cache.json"
    if not cache_path.exists():
        print("No .catalog_cache.json found; nothing to seed.")
        return
    dsn = get_settings().database_url
    if not dsn:
        raise SystemExit("DATABASE_URL is not set.")
    movies = _collect_movies(json.loads(cache_path.read_text(encoding="utf-8")))
    emb_cache_path = ROOT / ".embedding_cache.json"
    with psycopg.connect(dsn, prepare_threshold=None) as conn:
        with conn.cursor() as cur:
            for mid, m in movies.items():
                year_raw = str(m.get("year") or (m.get("release_date") or "")[:4]).strip()
                parsed_year = int(year_raw) if year_raw.isdigit() else None
                year = parsed_year if (parsed_year is not None and 1880 <= parsed_year <= 2100) else None
                vote_count = max(0, int(m.get("vote_count") or 0))
                director = str(m.get("director") or "").strip()[:160]
                vote_avg_raw = m.get("vote_average")
                vote_avg: float | None = None
                if vote_avg_raw is not None:
                    try:
                        cand_avg = float(vote_avg_raw)
                        if math.isfinite(cand_avg):
                            vote_avg = max(0.0, min(10.0, round(cand_avg, 2)))
                    except (TypeError, ValueError):
                        vote_avg = None
                cur.execute(
                    """
                    INSERT INTO public.catalog_movies (
                      tmdb_id, title, year, original_language, lang_code,
                      genres, moods, platforms, director, vote_average, vote_count, poster_path, metadata
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    ON CONFLICT (tmdb_id) DO UPDATE
                    SET title = EXCLUDED.title,
                        year = EXCLUDED.year,
                        original_language = EXCLUDED.original_language,
                        lang_code = EXCLUDED.lang_code,
                        genres = EXCLUDED.genres,
                        moods = EXCLUDED.moods,
                        platforms = EXCLUDED.platforms,
                        director = EXCLUDED.director,
                        vote_average = EXCLUDED.vote_average,
                        vote_count = EXCLUDED.vote_count,
                        poster_path = EXCLUDED.poster_path,
                        metadata = EXCLUDED.metadata,
                        updated_at = now()
                    """,
                    (
                        mid,
                        str(m.get("title") or "Untitled")[:200],
                        year,
                        str(m.get("original_language") or "")[:12],
                        str(m.get("lang_code") or m.get("original_language") or "").lower()[:12],
                        _clean_str_list(m.get("genres"), limit=15, item_max=48),
                        _clean_str_list(m.get("moods"), limit=15, item_max=48),
                        _clean_str_list(m.get("platforms"), limit=20, item_max=60),
                        director,
                        vote_avg,
                        vote_count,
                        str(m.get("poster_path") or "")[:200],
                        Jsonb(build_metadata(m)),
                    ),
                )
            emb_count = seed_embeddings_from_cache(cur, movies, emb_cache_path)
        conn.commit()
    print(f"Seeded {len(movies)} catalog movies and {emb_count} embeddings into Neon.")


if __name__ == "__main__":
    main()
