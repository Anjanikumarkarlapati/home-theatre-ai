#!/usr/bin/env python3
"""
Incremental offline seeder for `public.catalog_visual_embeddings` (Neon pgvector halfvec(768)).

Fetches TMDB poster/backdrop/still thumbnails for catalog titles (year >= 2000),
embeds each image with Gemini `gemini-embedding-2` (768-d, API key passed strictly via
`x-goog-api-key` HTTP header), and inserts into Neon with `ON CONFLICT (asset_hash) DO NOTHING`.

Usage:
    python tools/seed_visual_embeddings.py --limit 100 --dry-run
    python tools/seed_visual_embeddings.py --limit 500
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import math
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
CATALOG_JSON = ROOT / "web" / "public" / "data" / "catalog.json"
EMBED_MODEL = "gemini-embedding-2"
EMBED_DIM = 768
MIN_RELEASE_YEAR = 2000
TMDB_IMG_BASE = "https://image.tmdb.org/t/p/w500"
GEMINI_EMBED_URL = f"https://generativelanguage.googleapis.com/v1beta/models/{EMBED_MODEL}:embedContent"


def _sha256_hex(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _normalize_vec(values: list[float]) -> list[float] | None:
    if len(values) != EMBED_DIM:
        return None
    norm_sq = sum(float(v) * float(v) for v in values)
    if norm_sq <= 1e-12:
        return None
    norm = math.sqrt(norm_sq)
    return [round(float(v) / norm, 6) for v in values]


def _format_halfvec(values: list[float]) -> str:
    return "[" + ",".join(f"{v:.6f}" for v in values) + "]"


def _resolve_tmdb_image_url(raw_path: str) -> str | None:
    s = (raw_path or "").strip()
    if not s:
        return None
    if s.startswith("https://image.tmdb.org/"):
        return s
    if s.startswith("/"):
        return f"{TMDB_IMG_BASE}{s}"
    return None


def fetch_image_bytes(url: str, timeout: float = 8.0) -> tuple[bytes, str] | None:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "HomeTheatreAI-VisualSeeder/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status != 200:
                return None
            ctype = (resp.headers.get("Content-Type") or "image/jpeg").split(";")[0].strip().lower()
            data = resp.read(4 * 1024 * 1024 + 1)
            if len(data) < 256 or len(data) > 4 * 1024 * 1024:
                return None
            return data, ctype
    except (urllib.error.URLError, TimeoutError, OSError):
        return None


def fetch_tmdb_still_urls(tmdb_id: int, tmdb_api_key: str, max_stills: int = 3) -> list[str]:
    if not tmdb_api_key:
        return []
    key = tmdb_api_key.strip()
    is_v4 = len(key) > 50 and "." in key
    headers = {"Accept": "application/json"}
    if is_v4:
        url = f"https://api.themoviedb.org/3/movie/{int(tmdb_id)}/images?include_image_language=null,en,te,hi"
        headers["Authorization"] = f"Bearer {key}"
    else:
        url = (
            f"https://api.themoviedb.org/3/movie/{int(tmdb_id)}/images"
            f"?api_key={urllib.parse.quote(key, safe='')}&include_image_language=null,en,te,hi"
        )
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            if resp.status != 200:
                return []
            payload = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
        return []

    backdrops = payload.get("backdrops") or []
    backdrops.sort(key=lambda b: float(b.get("vote_average") or 0.0), reverse=True)
    out: list[str] = []
    for item in backdrops[:max_stills]:
        fp = str(item.get("file_path") or "").strip()
        if fp.startswith("/"):
            out.append(f"{TMDB_IMG_BASE}{fp}")
    return out


def embed_image_gemini(image_bytes: bytes, mime_type: str, gemini_api_key: str) -> list[float] | None:
    """Embeds a single image using Gemini `gemini-embedding-2` (API key strictly in header)."""
    body = json.dumps(
        {
            "model": f"models/{EMBED_MODEL}",
            "content": {
                "parts": [
                    {
                        "inlineData": {
                            "mimeType": mime_type,
                            "data": base64.b64encode(image_bytes).decode("ascii"),
                        }
                    }
                ]
            },
            "outputDimensionality": EMBED_DIM,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        GEMINI_EMBED_URL,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": gemini_api_key,
            "User-Agent": "aistudio-build",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15.0) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError):
        return None
    values = (payload.get("embedding") or {}).get("values")
    if not isinstance(values, list):
        return None
    return _normalize_vec([float(v) for v in values])


def collect_movie_assets(
    movies: list[dict[str, Any]],
    tmdb_api_key: str,
    max_stills: int,
    limit: int,
) -> list[tuple[int, str, str]]:
    assets: list[tuple[int, str, str]] = []
    processed = 0
    for mv in movies:
        if processed >= limit:
            break
        tmdb_id = int(mv.get("id") or 0)
        year = int(mv.get("year") or 0)
        if tmdb_id <= 0 or year < MIN_RELEASE_YEAR:
            continue
        processed += 1

        backdrop_url = _resolve_tmdb_image_url(str(mv.get("backdrop_url") or mv.get("backdrop") or ""))
        poster_url = _resolve_tmdb_image_url(str(mv.get("poster_url") or mv.get("poster") or ""))
        if backdrop_url:
            assets.append((tmdb_id, "backdrop", backdrop_url))
        if poster_url:
            assets.append((tmdb_id, "poster", poster_url))
        if tmdb_api_key and max_stills > 0:
            for still_url in fetch_tmdb_still_urls(tmdb_id, tmdb_api_key, max_stills=max_stills):
                if still_url != backdrop_url:
                    assets.append((tmdb_id, "still", still_url))
    return assets


def main() -> int:
    parser = argparse.ArgumentParser(description="Seed Neon catalog_visual_embeddings via gemini-embedding-2.")
    parser.add_argument("--catalog", type=Path, default=CATALOG_JSON)
    parser.add_argument("--limit", type=int, default=150, help="Max movies to process in one incremental run.")
    parser.add_argument("--max-stills", type=int, default=2, help="Extra TMDB backdrops/stills per movie.")
    parser.add_argument("--sleep-ms", type=int, default=150, help="Delay between embedding API calls.")
    parser.add_argument("--dry-run", action="store_true", help="Plan assets without writing to Neon.")
    args = parser.parse_args()

    if not args.catalog.exists():
        print(f"Catalog file not found: {args.catalog}", file=sys.stderr)
        return 1

    movies = json.loads(args.catalog.read_text(encoding="utf-8"))
    if not isinstance(movies, list):
        print("Catalog JSON must be an array of movie objects.", file=sys.stderr)
        return 1

    tmdb_api_key = (os.environ.get("TMDB_API_KEY") or "").strip()
    gemini_api_key = (
        os.environ.get("GEMINI_API_KEY_2")
        or os.environ.get("GEMINI_API_KEY")
        or os.environ.get("GEMINI_API_KEY_1")
        or ""
    ).strip()
    db_url = (os.environ.get("DATABASE_URL") or "").strip()

    assets = collect_movie_assets(movies, tmdb_api_key, max_stills=args.max_stills, limit=args.limit)
    print(f"Prepared {len(assets)} visual assets across up to {args.limit} movies (year >= {MIN_RELEASE_YEAR}).")

    if args.dry_run:
        return 0

    if not gemini_api_key or not db_url:
        print("Skipping visual embedding seed: GEMINI_API_KEY or DATABASE_URL is not configured.")
        return 0

    try:
        import psycopg  # type: ignore
    except ImportError:
        print("psycopg is required to write to Neon; skipping seed.", file=sys.stderr)
        return 1

    inserted = 0
    skipped = 0
    with psycopg.connect(db_url) as conn:
        with conn.cursor() as cur:
            for tmdb_id, asset_kind, img_url in assets:
                asset_hash = _sha256_hex(f"{tmdb_id}:{asset_kind}:{img_url}:{EMBED_MODEL}".encode("utf-8"))
                cur.execute(
                    "SELECT 1 FROM public.catalog_visual_embeddings WHERE asset_hash = %s",
                    (asset_hash,),
                )
                if cur.fetchone():
                    skipped += 1
                    continue

                fetched = fetch_image_bytes(img_url)
                if not fetched:
                    continue
                img_bytes, mime_type = fetched
                vec = embed_image_gemini(img_bytes, mime_type, gemini_api_key)
                if not vec:
                    continue

                cur.execute(
                    """
                    INSERT INTO public.catalog_visual_embeddings
                      (tmdb_id, asset_kind, asset_hash, image_url, embedding, model_version)
                    VALUES (%s, %s, %s, %s, %s::halfvec, %s)
                    ON CONFLICT (asset_hash) DO NOTHING
                    """,
                    (tmdb_id, asset_kind, asset_hash, img_url, _format_halfvec(vec), EMBED_MODEL),
                )
                inserted += 1
                if inserted % 10 == 0:
                    conn.commit()
                if args.sleep_ms > 0:
                    time.sleep(args.sleep_ms / 1000.0)
        conn.commit()

    print(f"Visual embedding seed complete: inserted={inserted}, skipped_existing={skipped}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
