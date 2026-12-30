"""Concurrent, cached TMDB metadata enricher for CineQ (`web/public/data/`).

Populates missing ``runtime``, ``keywords``, ``collection_id``, ``collection_name``,
``director``, ``cast``, ``poster_url``, and ``backdrop_url`` across all catalog splits
(`catalog.json`, `catalog-te.json`, `catalog-hi.json`, `catalog-en.json`, `catalog-dubs.json`)
and persists extracted non-secret metadata in `data/tmdb_metadata_cache.json` so future
`tools/export_web_catalog.py` runs preserve full enrichment without re-fetching.

Reads `TMDB_API_KEY` exclusively from environment (never logs keys or query strings).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

import requests

_KW_TOKEN_RE = re.compile(r"[a-z][a-z'-]{3,28}")
_KW_STOPWORDS = frozenset({
    "about", "after", "again", "against", "along", "also", "another", "around", "back",
    "because", "becomes", "before", "begins", "being", "between", "both", "comes", "could",
    "daughter", "days", "discovers", "down", "during", "each", "even", "ever", "every",
    "film", "finds", "first", "from", "gets", "goes", "good", "have", "having", "herself",
    "himself", "home", "into", "just", "know", "later", "life", "like", "little", "lives",
    "long", "love", "made", "make", "makes", "many", "more", "most", "mother", "movie",
    "much", "must", "name", "named", "never", "next", "only", "other", "over", "own",
    "people", "place", "sets", "should", "since", "some", "soon", "story", "such", "take",
    "takes", "than", "that", "their", "them", "then", "there", "these", "they", "thing",
    "things", "this", "those", "three", "through", "time", "together", "told", "turns",
    "under", "until", "upon", "very", "want", "wants", "well", "were", "what", "when",
    "where", "which", "while", "whole", "whose", "will", "with", "within", "without",
    "woman", "world", "would", "year", "years", "young", "father", "brother", "sister",
})
_THEMATIC_PHRASE_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:serial killer|murder|homicide|killer)\b", re.I), "murder mystery"),
    (re.compile(r"\b(?:detective|investigat\w*|whodunit|forensic|clues?)\b", re.I), "investigation"),
    (re.compile(r"\b(?:heist|robbery|bank vault|con artist|scam)\b", re.I), "heist"),
    (re.compile(r"\b(?:revenge|vengeance|aveng\w*)\b", re.I), "revenge"),
    (re.compile(r"\b(?:time travel|time loop|multiverse|parallel universe)\b", re.I), "time travel"),
    (re.compile(r"\b(?:courtroom|lawyer|attorney|verdict|trial)\b", re.I), "courtroom drama"),
    (re.compile(r"\b(?:gangster|mafia|underworld|cartel|syndicate)\b", re.I), "underworld"),
    (re.compile(r"\b(?:undercover|espionage|spy|secret agent|mission)\b", re.I), "espionage"),
    (re.compile(r"\b(?:ghost|haunted|supernatural|exorcis\w*|curse|demon|occult)\b", re.I), "supernatural"),
    (re.compile(r"\b(?:mytholog\w*|kingdom|empire|warrior|ancient|dynasty)\b", re.I), "historical epic"),
    (re.compile(r"\b(?:village|rural|small town|countryside)\b", re.I), "rural drama"),
    (re.compile(r"\b(?:college|campus|students?|university)\b", re.I), "campus life"),
    (re.compile(r"\b(?:wedding|marriage|arranged marriage|bride|groom)\b", re.I), "wedding"),
    (re.compile(r"\b(?:friendship|best friends?|childhood friends?|buddies)\b", re.I), "friendship"),
    (re.compile(r"\b(?:survival|stranded|wilderness|outbreak|apocalyp\w*)\b", re.I), "survival"),
    (re.compile(r"\b(?:sports?|cricket|boxing|football|wrestl\w*|coach|tournament)\b", re.I), "sports drama"),
    (re.compile(r"\b(?:corrupt\w*|politician|political|election|conspiracy)\b", re.I), "political thriller"),
    (re.compile(r"\b(?:kidnap\w*|abduct\w*|missing|hostage|ransom)\b", re.I), "kidnapping"),
)


def extract_fallback_keywords(movie: dict[str, Any], *, max_keywords: int = 8) -> list[str]:
    """Deterministically extract clean thematic keywords from overview/tagline when TMDB keywords are empty."""
    blob = " ".join(
        str(movie.get(k) or "") for k in ("tagline", "overview", "why")
    ).strip()
    if not blob:
        return []
    found: list[str] = []
    seen: set[str] = set()
    for pat, label in _THEMATIC_PHRASE_PATTERNS:
        if pat.search(blob) and label not in seen:
            seen.add(label)
            found.append(label)
            if len(found) >= max_keywords:
                return found
    for tok in _KW_TOKEN_RE.findall(blob.lower()):
        clean = tok.strip("'-")
        if len(clean) < 4 or clean in _KW_STOPWORDS or clean in seen:
            continue
        seen.add(clean)
        found.append(clean)
        if len(found) >= max_keywords:
            break
    return found

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DATA_DIR = ROOT / "web" / "public" / "data"
DEFAULT_CACHE_PATH = ROOT / "data" / "tmdb_metadata_cache.json"
TMDB_API_BASE = "https://api.themoviedb.org/3"
TMDB_IMG_W500 = "https://image.tmdb.org/t/p/w500"
TMDB_IMG_W1280 = "https://image.tmdb.org/t/p/w1280"

_thread_local = threading.local()


def _get_session() -> requests.Session:
    sess = getattr(_thread_local, "session", None)
    if sess is None:
        sess = requests.Session()
        _thread_local.session = sess
    return sess


def _load_tmdb_key() -> str:
    key = (os.environ.get("TMDB_API_KEY") or "").strip()
    if key:
        return key
    env_path = ROOT / ".env"
    if env_path.exists():
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if line.startswith("TMDB_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


def _needs_enrichment(movie: dict[str, Any]) -> bool:
    if not movie.get("runtime"):
        return True
    if not movie.get("keywords"):
        return True
    if not movie.get("director"):
        return True
    if not movie.get("cast"):
        return True
    if not movie.get("poster_url"):
        return True
    if "collection_id" not in movie:
        return True
    return False


def _extract_metadata(payload: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    rt = payload.get("runtime")
    if isinstance(rt, (int, float)) and int(rt) > 0:
        out["runtime"] = int(rt)

    btc = payload.get("belongs_to_collection")
    if isinstance(btc, dict) and btc.get("id"):
        out["collection_id"] = int(btc["id"])
        name = str(btc.get("name") or "").strip()[:120]
        if name:
            out["collection_name"] = name
    else:
        out["collection_id"] = None
        out["collection_name"] = None

    kw_block = payload.get("keywords")
    if isinstance(kw_block, dict):
        raw_kws = kw_block.get("keywords") or kw_block.get("results") or []
        names: list[str] = []
        seen: set[str] = set()
        for entry in raw_kws:
            if not isinstance(entry, dict):
                continue
            kw_name = str(entry.get("name") or "").strip().lower()[:40]
            if kw_name and kw_name not in seen:
                seen.add(kw_name)
                names.append(kw_name)
            if len(names) >= 12:
                break
        if names:
            out["keywords"] = names

    credits = payload.get("credits")
    if isinstance(credits, dict):
        crew = credits.get("crew") or []
        directors = [
            str(c.get("name") or "").strip()
            for c in crew
            if isinstance(c, dict) and c.get("job") == "Director" and str(c.get("name") or "").strip()
        ]
        if directors:
            out["director"] = ", ".join(directors[:2])[:120]
        cast_raw = credits.get("cast") or []
        cast_names = [
            str(c.get("name") or "").strip()
            for c in cast_raw[:6]
            if isinstance(c, dict) and str(c.get("name") or "").strip()
        ]
        if cast_names:
            out["cast"] = ", ".join(cast_names)[:240]

    poster_path = str(payload.get("poster_path") or "").strip()
    if poster_path.startswith("/"):
        out["poster_url"] = f"{TMDB_IMG_W500}{poster_path}"
    backdrop_path = str(payload.get("backdrop_path") or "").strip()
    if backdrop_path.startswith("/"):
        out["backdrop_url"] = f"{TMDB_IMG_W1280}{backdrop_path}"
    return out


def fetch_tmdb_metadata(tmdb_id: int, api_key: str, *, max_retries: int = 3) -> tuple[int, dict[str, Any] | None]:
    is_v4 = len(api_key) > 50 and "." in api_key
    headers = {"Accept": "application/json"}
    params: dict[str, str] = {"append_to_response": "credits,keywords"}
    if is_v4:
        headers["Authorization"] = f"Bearer {api_key}"
    else:
        params["api_key"] = api_key

    url = f"{TMDB_API_BASE}/movie/{int(tmdb_id)}"
    sess = _get_session()
    for attempt in range(max_retries):
        try:
            resp = sess.get(url, params=headers_safe_params(params), headers=headers, timeout=10)
            if resp.status_code == 200:
                return tmdb_id, _extract_metadata(resp.json())
            if resp.status_code == 404:
                return tmdb_id, {"not_found": True}
            if resp.status_code == 429 or resp.status_code >= 500:
                retry_after = min(3.0, float(resp.headers.get("Retry-After") or (0.4 * (2 ** attempt))))
                time.sleep(retry_after)
                continue
            return tmdb_id, None
        except requests.RequestException:
            if attempt + 1 < max_retries:
                time.sleep(0.35 * (2 ** attempt))
                continue
            return tmdb_id, None
    return tmdb_id, None


def headers_safe_params(params: dict[str, str]) -> dict[str, str]:
    return dict(params)


def apply_enrichment(movie: dict[str, Any], meta: dict[str, Any]) -> bool:
    if not meta or meta.get("not_found"):
        return False
    changed = False
    if not movie.get("runtime") and meta.get("runtime"):
        movie["runtime"] = int(meta["runtime"])
        changed = True
    if not movie.get("keywords") and meta.get("keywords"):
        movie["keywords"] = list(meta["keywords"])
        changed = True
    elif not movie.get("keywords"):
        fallback_kws = extract_fallback_keywords(movie)
        if fallback_kws:
            movie["keywords"] = fallback_kws
            changed = True
    if "collection_id" in meta and (not movie.get("collection_id") and meta.get("collection_id") is not None):
        movie["collection_id"] = meta["collection_id"]
        movie["collection_name"] = meta.get("collection_name")
        changed = True
    elif "collection_id" not in movie and "collection_id" in meta:
        movie["collection_id"] = meta["collection_id"]
        movie["collection_name"] = meta.get("collection_name")
    if not movie.get("director") and meta.get("director"):
        movie["director"] = meta["director"]
        changed = True
    if not movie.get("cast") and meta.get("cast"):
        raw_cast = meta["cast"]
        movie["cast"] = ", ".join(str(x).strip() for x in raw_cast if str(x).strip())[:240] if isinstance(raw_cast, list) else str(raw_cast).strip()[:240]
        changed = True
    elif isinstance(movie.get("cast"), list):
        movie["cast"] = ", ".join(str(x).strip() for x in movie["cast"] if str(x).strip())[:240]
        changed = True
    if not movie.get("poster_url") and meta.get("poster_url"):
        movie["poster_url"] = meta["poster_url"]
        changed = True
    if not movie.get("backdrop_url") and meta.get("backdrop_url"):
        movie["backdrop_url"] = meta["backdrop_url"]
        changed = True
    return changed


def _atomic_write_json(path: Path, payload: Any) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    tmp.write_text(raw, encoding="utf-8")
    tmp.replace(path)
    return len(raw.encode("utf-8"))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Enrich CineQ catalog JSON with TMDB metadata.")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE_PATH)
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--limit", type=int, default=0, help="0 = enrich all missing")
    parser.add_argument("--cache-only", action="store_true", help="Apply cached enrichment without calling TMDB")
    args = parser.parse_args(argv)

    catalog_path = args.data_dir / "catalog.json"
    catalog: list[dict[str, Any]] = json.loads(catalog_path.read_text(encoding="utf-8"))
    cache: dict[str, dict[str, Any]] = {}
    if args.cache.exists():
        try:
            loaded = json.loads(args.cache.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cache = loaded
        except (ValueError, OSError):
            cache = {}

    to_fetch: list[int] = []
    for mv in catalog:
        mid = int(mv.get("id") or 0)
        if mid <= 0:
            continue
        if _needs_enrichment(mv) and str(mid) not in cache:
            to_fetch.append(mid)
    if args.limit > 0:
        to_fetch = to_fetch[: args.limit]

    fetched_ok = 0
    fetched_fail = 0
    if to_fetch and not args.cache_only:
        api_key = _load_tmdb_key()
        if not api_key:
            print("ERROR: TMDB_API_KEY not found in env or .env", flush=True)
            return 1
        t0 = time.perf_counter()
        with ThreadPoolExecutor(max_workers=max(1, min(16, args.workers))) as pool:
            futures = {pool.submit(fetch_tmdb_metadata, mid, api_key): mid for mid in to_fetch}
            done = 0
            for fut in as_completed(futures):
                mid, meta = fut.result()
                done += 1
                if meta is not None:
                    cache[str(mid)] = meta
                    fetched_ok += 1
                else:
                    fetched_fail += 1
                if done % 200 == 0 or done == len(to_fetch):
                    print(f"progress: {done}/{len(to_fetch)} ok={fetched_ok} fail={fetched_fail}", flush=True)
        elapsed = time.perf_counter() - t0
        _atomic_write_json(args.cache, cache)
        print(f"fetched {fetched_ok} ok / {fetched_fail} fail in {elapsed:.1f}s", flush=True)

    # Apply to catalog.json and every split slice
    by_id: dict[int, dict[str, Any]] = {}
    updated_movies = 0
    for mv in catalog:
        mid = int(mv.get("id") or 0)
        meta = cache.get(str(mid))
        if meta and apply_enrichment(mv, meta):
            updated_movies += 1
        by_id[mid] = mv

    _atomic_write_json(catalog_path, catalog)
    for split_name in ("catalog-te.json", "catalog-hi.json", "catalog-en.json", "catalog-dubs.json"):
        sp = args.data_dir / split_name
        if not sp.exists():
            continue
        split_items = json.loads(sp.read_text(encoding="utf-8"))
        for mv in split_items:
            mid = int(mv.get("id") or 0)
            meta = cache.get(str(mid))
            if meta:
                apply_enrichment(mv, meta)
        _atomic_write_json(sp, split_items)

    stats = {
        "total": len(catalog),
        "updated": updated_movies,
        "missing_runtime": sum(1 for x in catalog if not x.get("runtime")),
        "missing_keywords": sum(1 for x in catalog if not x.get("keywords")),
        "with_collection": sum(1 for x in catalog if x.get("collection_id")),
        "missing_director": sum(1 for x in catalog if not x.get("director")),
        "missing_cast": sum(1 for x in catalog if not x.get("cast")),
        "missing_poster": sum(1 for x in catalog if not x.get("poster_url")),
    }
    print(json.dumps(stats, indent=2), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
