"""Optional CLI loader: upsert local .catalog_cache.json (and embeddings) into Neon."""

from __future__ import annotations

import json
import math
import re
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

_STR_LIST_SPLIT_RE = re.compile(r"[,•|;]+")


def _clean_str_list(raw: Any, *, limit: int = 30, item_max: int = 80) -> list[str]:
    if isinstance(raw, str):
        items: Any = [part.strip() for part in _STR_LIST_SPLIT_RE.split(raw) if part.strip()]
    elif isinstance(raw, (list, tuple, set)):
        items = raw
    else:
        return []
    out: list[str] = []
    seen: set[str] = set()
    for entry in items:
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


MIN_RELEASE_YEAR = 2000
_DUBBED_TELUGU_BUCKETS = frozenset({"telugu_dubbed_ml", "telugu_dubbed_ta"})
_STANDARD_LIST_BUCKETS = (
    "fresh_ott",
    "social_trending",
    "classics_2000s",
    "edge_of_seat",
    "new_arrivals",
    "genre_expansion",
    "telugu_dubbed_ml",
    "telugu_dubbed_ta",
    "underrated_gems_te_ml_ta",
)


def extract_release_year(movie: dict[str, Any]) -> int | None:
    """Return parsed release year or None when missing/invalid."""
    year_raw = str(movie.get("year") or (movie.get("release_date") or "")[:4]).strip()
    if not year_raw.isdigit():
        return None
    parsed = int(year_raw)
    return parsed if 1880 <= parsed <= 2100 else None


def resolve_dubbed_flags(
    movie: dict[str, Any],
    *,
    bucket_name: str = "",
) -> tuple[bool, list[str]]:
    """Compute canonical ``(is_dubbed, audio_languages)`` for catalog_movies."""
    orig_lang = str(movie.get("original_language") or movie.get("lang_code") or "").strip().lower()[:12]
    dub_lang = str(movie.get("dub_lang") or "").strip().lower()[:12]
    flagged_dub = bool(movie.get("is_dubbed") or movie.get("is_dub"))

    is_dubbed = (
        bucket_name in _DUBBED_TELUGU_BUCKETS
        or (orig_lang in ("ml", "ta") and flagged_dub)
        or flagged_dub
    )

    audio_langs: list[str] = []
    seen: set[str] = set()

    def _add(code: str) -> None:
        c = str(code or "").strip().lower()[:12]
        if c and c not in seen:
            seen.add(c)
            audio_langs.append(c)

    raw_audio = movie.get("audio_languages")
    if isinstance(raw_audio, (list, tuple, set)):
        for entry in raw_audio:
            _add(str(entry))
    _add(orig_lang)
    if bucket_name in _DUBBED_TELUGU_BUCKETS:
        _add("te")
    elif is_dubbed:
        _add(dub_lang or ("te" if orig_lang in ("ml", "ta") else ""))

    return is_dubbed, audio_langs


def build_metadata(movie: dict[str, Any]) -> dict[str, Any]:
    """Build JSONB metadata payload for fields not stored as top-level columns."""
    is_dubbed, audio_langs = resolve_dubbed_flags(movie)
    meta: dict[str, Any] = {
        "keywords": _clean_str_list(movie.get("keywords"), limit=40, item_max=60),
        "cast": _clean_str_list(movie.get("cast"), limit=20, item_max=80),
        "runtime": _clean_runtime(movie.get("runtime")),
        "overview": str(movie.get("overview") or "")[:1200],
        "release_date": str(movie.get("release_date") or "")[:20],
        "original_title": str(movie.get("original_title") or "")[:200],
        "is_dub": bool(is_dubbed),
        "is_dubbed": bool(is_dubbed),
        "audio_languages": audio_langs,
        "is_gem": bool(movie.get("is_gem", False)),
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


def collect_movies(catalog: dict[str, Any], *, min_year: int = MIN_RELEASE_YEAR) -> dict[int, dict[str, Any]]:
    """Collect and deduplicate catalog entries across all buckets (strictly enforcing year >= min_year).

    Dubbed and gem buckets are OR-merged onto existing entries so titles present in both
    ``fresh_ott`` and ``telugu_dubbed_ml``/``telugu_dubbed_ta`` always retain ``is_dubbed=True``
    and ``'te'`` inside ``audio_languages``.
    """
    by_id: dict[int, dict[str, Any]] = {}
    tagged_entries: list[tuple[str, dict[str, Any]]] = []

    for key in _STANDARD_LIST_BUCKETS:
        val = catalog.get(key)
        if isinstance(val, list):
            for entry in val:
                if isinstance(entry, dict):
                    tagged_entries.append((key, entry))
    for mapping_key in ("mood_rails", "monthly"):
        mp = catalog.get(mapping_key)
        if isinstance(mp, dict):
            for lst in mp.values():
                if isinstance(lst, list):
                    for entry in lst:
                        if isinstance(entry, dict):
                            tagged_entries.append((mapping_key, entry))
    if isinstance(catalog.get("hero"), dict):
        tagged_entries.append(("hero", catalog["hero"]))

    for bucket_name, raw in tagged_entries:
        try:
            mid = int(raw.get("id") or 0)
        except (TypeError, ValueError):
            continue
        if mid <= 0:
            continue
        year = extract_release_year(raw)
        if year is None or year < min_year:
            continue

        is_dubbed, audio_langs = resolve_dubbed_flags(raw, bucket_name=bucket_name)
        is_gem = bool(raw.get("is_gem", False) or bucket_name == "underrated_gems_te_ml_ta")

        if mid not in by_id:
            merged = dict(raw)
            merged["year"] = year
            merged["is_dub"] = is_dubbed
            merged["is_dubbed"] = is_dubbed
            merged["audio_languages"] = audio_langs
            if is_gem:
                merged["is_gem"] = True
            by_id[mid] = merged
        else:
            existing = by_id[mid]
            existing_dub = bool(existing.get("is_dubbed") or existing.get("is_dub"))
            combined_dub = existing_dub or is_dubbed
            existing["is_dub"] = combined_dub
            existing["is_dubbed"] = combined_dub
            merged_audio: list[str] = list(existing.get("audio_languages") or [])
            seen_audio = {str(x).lower() for x in merged_audio}
            for code in audio_langs:
                if code.lower() not in seen_audio:
                    merged_audio.append(code)
                    seen_audio.add(code.lower())
            existing["audio_languages"] = merged_audio
            if is_gem:
                existing["is_gem"] = True
            if not existing.get("original_language") and raw.get("original_language"):
                existing["original_language"] = raw["original_language"]
            if not existing.get("lang_code") and raw.get("lang_code"):
                existing["lang_code"] = raw["lang_code"]
    return by_id


_collect_movies = collect_movies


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

    rows_to_upsert: list[tuple[Any, ...]] = []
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
        rows_to_upsert.append((mid, provider, dims, content_hash, _format_pgvector(normed)))

    if not rows_to_upsert:
        return 0

    try:
        cur.execute("SAVEPOINT sp_seed_embeddings")
        emb_sql = """
            INSERT INTO public.catalog_embeddings (tmdb_id, provider, dims, content_hash, embedding)
            VALUES (%s, %s, %s, %s, %s::halfvec)
            ON CONFLICT (tmdb_id) DO UPDATE
            SET provider = EXCLUDED.provider,
                dims = EXCLUDED.dims,
                content_hash = EXCLUDED.content_hash,
                embedding = EXCLUDED.embedding,
                updated_at = now()
            """
        if hasattr(cur, "executemany"):
            cur.executemany(emb_sql, rows_to_upsert)
        else:
            for row in rows_to_upsert:
                cur.execute(emb_sql, row)
        cur.execute("RELEASE SAVEPOINT sp_seed_embeddings")
        return len(rows_to_upsert)
    except psycopg.Error:
        try:
            cur.execute("ROLLBACK TO SAVEPOINT sp_seed_embeddings")
            cur.execute("RELEASE SAVEPOINT sp_seed_embeddings")
        except psycopg.Error:
            pass
        return 0


def _merge_tmdb_enrich_cache(movies: dict[int, dict[str, Any]], enrich_path: Path) -> int:
    """Merge cached TMDB enrichment (runtime, keywords, cast, director, collection) before DB seed."""
    if not enrich_path.exists():
        return 0
    try:
        raw = json.loads(enrich_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return 0
    if not isinstance(raw, dict):
        return 0
    merged = 0
    for mid, m in movies.items():
        meta = raw.get(str(mid))
        if not isinstance(meta, dict) or meta.get("not_found"):
            continue
        changed = False
        if not m.get("runtime") and meta.get("runtime"):
            m["runtime"] = int(meta["runtime"])
            changed = True
        if not m.get("keywords") and meta.get("keywords"):
            m["keywords"] = list(meta["keywords"])
            changed = True
        if not m.get("director") and meta.get("director"):
            m["director"] = str(meta["director"])
            changed = True
        if not m.get("cast") and meta.get("cast"):
            m["cast"] = meta["cast"]
            changed = True
        if not m.get("collection_id") and meta.get("collection_id") is not None:
            m["collection_id"] = int(meta["collection_id"])
            if meta.get("collection_name"):
                m["collection_name"] = str(meta["collection_name"])
            changed = True
        if changed:
            merged += 1
    return merged


def main() -> None:
    cache_path = ROOT / ".catalog_cache.json"
    if not cache_path.exists():
        print("No .catalog_cache.json found; nothing to seed.")
        return
    dsn = get_settings().database_url
    if not dsn:
        raise SystemExit("DATABASE_URL is not set.")
    movies = collect_movies(json.loads(cache_path.read_text(encoding="utf-8")), min_year=MIN_RELEASE_YEAR)
    _merge_tmdb_enrich_cache(movies, ROOT / "data" / "tmdb_metadata_cache.json")
    emb_cache_path = ROOT / ".embedding_cache.json"
    movie_rows: list[tuple[Any, ...]] = []
    for mid, m in movies.items():
        year = extract_release_year(m)
        if year is None or year < MIN_RELEASE_YEAR:
            continue
        is_dubbed, audio_langs = resolve_dubbed_flags(m)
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
        platforms = _clean_str_list(m.get("platforms"), limit=20, item_max=60)
        is_ott_available = len(platforms) > 0
        raw_col_id = m.get("collection_id")
        if raw_col_id is None and isinstance(m.get("belongs_to_collection"), dict):
            raw_col_id = m["belongs_to_collection"].get("id")
        collection_id = (
            int(raw_col_id)
            if isinstance(raw_col_id, int) and not isinstance(raw_col_id, bool) and raw_col_id > 0
            else None
        )
        raw_col_name = m.get("collection_name")
        if not raw_col_name and isinstance(m.get("belongs_to_collection"), dict):
            raw_col_name = m["belongs_to_collection"].get("name")
        collection_name = str(raw_col_name).strip()[:160] if raw_col_name else None
        raw_first_seen = str(m.get("ott_first_seen_at") or "").strip()[:32]
        ott_first_seen = raw_first_seen if (is_ott_available and raw_first_seen) else None
        movie_rows.append(
            (
                mid,
                str(m.get("title") or "Untitled")[:200],
                year,
                str(m.get("original_language") or "")[:12],
                str(m.get("lang_code") or m.get("original_language") or "").lower()[:12],
                _clean_str_list(m.get("genres"), limit=15, item_max=48),
                _clean_str_list(m.get("moods"), limit=15, item_max=48),
                platforms,
                director,
                vote_avg,
                vote_count,
                str(m.get("poster_path") or "")[:200],
                bool(is_dubbed),
                audio_langs,
                Jsonb(build_metadata(m)),
                collection_id,
                collection_name,
                ott_first_seen,
                is_ott_available,
            )
        )

    with psycopg.connect(dsn, prepare_threshold=None) as conn:
        with conn.cursor() as cur:
            if movie_rows:
                movie_sql = """
                    INSERT INTO public.catalog_movies (
                      tmdb_id, title, year, original_language, lang_code,
                      genres, moods, platforms, director, vote_average, vote_count,
                      poster_path, is_dubbed, audio_languages, metadata,
                      collection_id, collection_name, ott_first_seen_at, is_ott_available
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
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
                        is_dubbed = EXCLUDED.is_dubbed,
                        audio_languages = EXCLUDED.audio_languages,
                        metadata = EXCLUDED.metadata,
                        collection_id = COALESCE(EXCLUDED.collection_id, public.catalog_movies.collection_id),
                        collection_name = COALESCE(EXCLUDED.collection_name, public.catalog_movies.collection_name),
                        ott_first_seen_at = COALESCE(public.catalog_movies.ott_first_seen_at, EXCLUDED.ott_first_seen_at),
                        is_ott_available = EXCLUDED.is_ott_available,
                        updated_at = now()
                    """
                if hasattr(cur, "executemany"):
                    cur.executemany(movie_sql, movie_rows)
                else:
                    for row in movie_rows:
                        cur.execute(movie_sql, row)
            emb_count = seed_embeddings_from_cache(cur, movies, emb_cache_path)
        conn.commit()
    print(f"Seeded {len(movie_rows)} catalog movies and {emb_count} embeddings into Neon.")


if __name__ == "__main__":
    main()
