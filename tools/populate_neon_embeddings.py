"""Populate live Neon public.catalog_embeddings (halfvec(768)) using gemini-embedding-001.

- Reads all movies from public.catalog_movies (year >= 2000)
- Uses embeddings.build_item_text() + SHA-256 content-hash cache (.embedding_cache.json)
- Sends GEMINI_API_KEY strictly via `x-goog-api-key` header (never query param, never printed)
- Upserts L2-normalized halfvec(768) embeddings idempotently into public.catalog_embeddings
"""

from __future__ import annotations

import hashlib
import os
import pathlib
import sys
import time
from typing import Any

import numpy as np
import psycopg

ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from embeddings import (  # noqa: E402
    DEFAULT_DIMS,
    DEFAULT_PROVIDER,
    _embed_gemini_batch,
    _l2_normalize,
    _load_cache,
    _save_cache,
    build_item_text,
)


def _load_dotenv_vars() -> dict[str, str]:
    out: dict[str, str] = {}
    env_path = ROOT / ".env"
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            s = line.strip()
            if s and not s.startswith("#") and "=" in s:
                k, v = s.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def _vec_literal(vec: list[float] | np.ndarray) -> str:
    arr = _l2_normalize(np.asarray(vec, dtype=np.float32))
    return "[" + ",".join(f"{float(x):.6f}" for x in arr) + "]"


def _load_gemini_key_pool(dotenv: dict[str, str]) -> list[str]:
    """Load deduplicated build keys for bulk embeddings (never steals live K2 ranking quota first)."""
    candidates = [
        os.getenv("GEMINI_BUILD_API_KEY", ""),
        dotenv.get("GEMINI_BUILD_API_KEY", ""),
        os.getenv("GEMINI_API_KEY", ""),
        dotenv.get("GEMINI_API_KEY", ""),
        os.getenv("GEMINI_API_KEY_1", ""),
        dotenv.get("GEMINI_API_KEY_1", ""),
        os.getenv("GEMINI_API_KEY_2", ""),
        dotenv.get("GEMINI_API_KEY_2", ""),
    ]
    pool: list[str] = []
    for raw in candidates:
        key = raw.strip()
        if key and key not in pool:
            pool.append(key)
    return pool


def main() -> int:
    dotenv = _load_dotenv_vars()
    db_url = os.getenv("DATABASE_URL") or dotenv.get("DATABASE_URL", "")
    key_pool = _load_gemini_key_pool(dotenv)
    if not db_url:
        print("ERROR: DATABASE_URL not found.", file=sys.stderr)
        return 1
    if not key_pool:
        print("ERROR: No GEMINI_API_KEY(_1/_2) found.", file=sys.stderr)
        return 1
    active_key_idx = 0
    os.environ["GEMINI_API_KEY"] = key_pool[active_key_idx]
    print(f"GEMINI_KEY_POOL_SIZE={len(key_pool)} ACTIVE_SLOT={active_key_idx + 1}", flush=True)

    cache_path = ROOT / ".embedding_cache.json"
    cache = _load_cache(cache_path)
    started = time.time()

    with psycopg.connect(db_url, connect_timeout=15) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT tmdb_id, title, year, original_language, lang_code,
                       genres, moods, director, metadata
                FROM public.catalog_movies
                ORDER BY tmdb_id ASC
                """
            )
            rows = cur.fetchall()

            cur.execute(
                "SELECT tmdb_id, content_hash FROM public.catalog_embeddings WHERE provider = %s AND dims = %s",
                (DEFAULT_PROVIDER, DEFAULT_DIMS),
            )
            existing_hashes = {int(r[0]): str(r[1]) for r in cur.fetchall()}

        items: list[dict[str, Any]] = []
        texts_to_embed: list[str] = []
        hashes_to_embed: list[str] = []
        pending_ids: list[int] = []

        for tmdb_id, title, year, orig_lang, lang_code, genres, moods, director, metadata in rows:
            meta = metadata if isinstance(metadata, dict) else {}
            item = {
                "tmdb_id": int(tmdb_id),
                "title": title,
                "original_title": meta.get("original_title"),
                "release_date": meta.get("release_date") or (f"{year}-01-01" if year else ""),
                "original_language": orig_lang,
                "lang_code": lang_code,
                "genres": genres or [],
                "moods": moods or [],
                "director": director or meta.get("director") or "",
                "cast": meta.get("cast") or [],
                "keywords": meta.get("keywords") or [],
                "overview": meta.get("overview") or "",
            }
            desc = build_item_text(item)
            chash = hashlib.sha256(f"{DEFAULT_PROVIDER}|{DEFAULT_DIMS}|{desc}".encode("utf-8")).hexdigest()
            items.append({"tmdb_id": int(tmdb_id), "desc": desc, "hash": chash})
            if existing_hashes.get(int(tmdb_id)) == chash:
                continue
            if chash not in cache:
                texts_to_embed.append(desc)
                hashes_to_embed.append(chash)
            pending_ids.append(int(tmdb_id))

        print(f"CATALOG_ROWS={len(rows)} EXISTING_UP_TO_DATE={len(rows)-len(pending_ids)} TO_EMBED={len(texts_to_embed)}")

        if texts_to_embed:
            batch_size = 32
            for i in range(0, len(texts_to_embed), batch_size):
                chunk_texts = texts_to_embed[i : i + batch_size]
                chunk_hashes = hashes_to_embed[i : i + batch_size]
                vecs = None
                max_attempts = max(5, len(key_pool) * 3)
                for attempt in range(max_attempts):
                    try:
                        os.environ["GEMINI_API_KEY"] = key_pool[active_key_idx]
                        vecs = _embed_gemini_batch(chunk_texts, dims=DEFAULT_DIMS, model=DEFAULT_PROVIDER)
                        break
                    except Exception as exc:
                        if "429" in str(exc) and attempt < max_attempts - 1:
                            # Round-robin to next key immediately when multiple keys are configured
                            if len(key_pool) > 1:
                                prev_idx = active_key_idx
                                active_key_idx = (active_key_idx + 1) % len(key_pool)
                                print(f"RATE_LIMIT_429 rotate_slot={prev_idx + 1}->{active_key_idx + 1} sleep=5s", flush=True)
                                time.sleep(5)
                            else:
                                wait_s = 12 * (attempt + 1)
                                print(f"RATE_LIMIT_429 attempt={attempt+1} sleep={wait_s}s", flush=True)
                                time.sleep(wait_s)
                        else:
                            _save_cache(cache_path, cache)
                            raise
                assert vecs is not None
                for h, v in zip(chunk_hashes, vecs):
                    cache[h] = _l2_normalize(np.asarray(v, dtype=np.float32)).tolist()
                # Incremental cache save + DB upsert after each batch so progress is never lost
                _save_cache(cache_path, cache)
                with conn.cursor() as cur:
                    for it in items:
                        if it["hash"] not in chunk_hashes:
                            continue
                        vec = cache.get(it["hash"])
                        if not vec or len(vec) != DEFAULT_DIMS:
                            continue
                        cur.execute(
                            """
                            INSERT INTO public.catalog_embeddings (tmdb_id, provider, dims, content_hash, embedding, updated_at)
                            VALUES (%s, %s, %s, %s, %s::halfvec, now())
                            ON CONFLICT (tmdb_id) DO UPDATE
                            SET provider = EXCLUDED.provider,
                                dims = EXCLUDED.dims,
                                content_hash = EXCLUDED.content_hash,
                                embedding = EXCLUDED.embedding,
                                updated_at = now()
                            """,
                            (it["tmdb_id"], DEFAULT_PROVIDER, DEFAULT_DIMS, it["hash"], _vec_literal(vec)),
                        )
                conn.commit()
                print(f"EMBEDDED_AND_UPSERTED={min(i + batch_size, len(texts_to_embed))}/{len(texts_to_embed)}", flush=True)
                time.sleep(2.5)

        pending_set = set(pending_ids)
        upserts = 0
        with conn.cursor() as cur:
            for it in items:
                if it["tmdb_id"] not in pending_set:
                    continue
                vec = cache.get(it["hash"])
                if not vec or len(vec) != DEFAULT_DIMS:
                    continue
                cur.execute(
                    """
                    INSERT INTO public.catalog_embeddings (tmdb_id, provider, dims, content_hash, embedding, updated_at)
                    VALUES (%s, %s, %s, %s, %s::halfvec, now())
                    ON CONFLICT (tmdb_id) DO UPDATE
                    SET provider = EXCLUDED.provider,
                        dims = EXCLUDED.dims,
                        content_hash = EXCLUDED.content_hash,
                        embedding = EXCLUDED.embedding,
                        updated_at = now()
                    """,
                    (it["tmdb_id"], DEFAULT_PROVIDER, DEFAULT_DIMS, it["hash"], _vec_literal(vec)),
                )
                upserts += 1
        conn.commit()

        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM public.catalog_embeddings")
            total = cur.fetchone()[0]

    print(f"UPSERTED={upserts} TOTAL_EMBEDDINGS={total} ELAPSED_SEC={time.time()-started:.1f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
