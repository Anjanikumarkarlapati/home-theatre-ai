"""Export Home Theatre AI catalog into split static JSON files for Next.js (`web/public/data/`).

Outputs:
  - meta.json         (build_day, counts, menu, new_arrivals, classics_2000s, monthly, classifier_model)
  - catalog.json      (all publishable movies across all languages)
  - catalog-te.json   (Telugu split for fast cold-start hydration)
  - catalog-hi.json   (Hindi split)
  - catalog-en.json   (English split)

Hard invariants:
  - year >= 2000 across all languages
  - is_released == True relative to build_day
  - zero duplicate TMDB IDs
  - deterministic JSON ordering
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ott_freshness import (
    OTT_SEEN_DATES_PATH,
    build_new_this_week_ott,
    has_verified_telugu_dub,
    ist_today,
    load_ott_seen_dates,
    save_ott_seen_dates,
    stamp_ott_first_seen,
)

try:
    from generate_feed import _is_publishable_movie, _normalize_legacy_feeds
except ModuleNotFoundError:
    def _is_publishable_movie(item: dict[str, Any], build_day: date | None = None) -> bool:
        if not isinstance(item, dict):
            return False
        if not item.get("id") or not str(item.get("title") or "").strip():
            return False
        if item.get("adult") is True:
            return False
        yr = movie_release_year(item)
        if yr is None or yr < MIN_RELEASE_YEAR:
            return False
        if build_day is not None and not is_released(item.get("release_date"), build_day):
            return False
        return True

    def _normalize_legacy_feeds(cache: dict[str, Any]) -> dict[str, Any]:
        return cache

from recommender import (
    MIN_RELEASE_YEAR,
    canonical_entity_id,
    dedupe_canonical_entities,
    is_released,
    movie_release_year,
)
from recsys_models._features import extract_static_signals, flatten_catalog_cache

try:
    from tools.daily_taste_picks import (
        DAILY_TASTE_PICKS_LIMIT,
        compute_active_ist_festival,
    )
except ImportError:
    DAILY_TASTE_PICKS_LIMIT = 20

    def compute_active_ist_festival(_today: date) -> dict[str, Any] | None:
        return None

DEFAULT_INDEX_HTML = ROOT / "index.html"
DEFAULT_CACHE_PATH = ROOT / ".catalog_cache.json"
DEFAULT_TMDB_ENRICH_CACHE = ROOT / "data" / "tmdb_metadata_cache.json"
DEFAULT_EMBEDDING_CACHE = ROOT / ".embedding_cache.json"
DEFAULT_OUT_DIR = ROOT / "web" / "public" / "data"


def _load_neon_catalog_embeddings() -> dict[int, list[float]]:
    """Read-only fetch of pgvector halfvec/vector rows from Neon `catalog_embeddings` when DATABASE_URL is available."""
    import os

    db_url = os.environ.get("DATABASE_URL", "").strip()
    if not db_url:
        env_path = ROOT / ".env"
        if env_path.exists():
            try:
                for line in env_path.read_text(encoding="utf-8").splitlines():
                    line = line.strip()
                    if line.startswith("DATABASE_URL="):
                        db_url = line.split("=", 1)[1].strip().strip('"').strip("'")
                        break
            except OSError:
                return {}
    if not db_url:
        return {}
    try:
        import psycopg

        out: dict[int, list[float]] = {}
        with psycopg.connect(db_url, connect_timeout=8) as conn:
            with conn.cursor() as cur:
                cur.execute("SELECT tmdb_id, embedding::text FROM public.catalog_embeddings")
                for tmdb_id, emb_txt in cur.fetchall():
                    if not emb_txt:
                        continue
                    s = str(emb_txt).strip()
                    if s.startswith("[") and s.endswith("]"):
                        vals = [float(x) for x in s[1:-1].split(",") if x]
                        if vals:
                            out[int(tmdb_id)] = vals
        return out
    except Exception:
        return {}


def export_quantized_embeddings(
    movies: list[dict[str, Any]],
    out_dir: Path,
    emb_cache_path: Path = DEFAULT_EMBEDDING_CACHE,
    raw_by_id: dict[int, dict[str, Any]] | None = None,
    *,
    use_neon: bool | None = None,
) -> dict[str, int]:
    """Export int8-quantized unit-L2 catalog embeddings (`embeddings.bin` + `embeddings-index.json`) if available."""
    if not movies:
        return {}
    raw_cache: dict[str, Any] = {}
    if emb_cache_path.exists():
        try:
            loaded = json.loads(emb_cache_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                raw_cache = loaded
        except (OSError, ValueError):
            raw_cache = {}
    should_query_neon = (emb_cache_path == DEFAULT_EMBEDDING_CACHE) if use_neon is None else use_neon
    neon_embeddings: dict[int, list[float]] = _load_neon_catalog_embeddings() if should_query_neon else {}
    if not raw_cache and not neon_embeddings:
        return {}
    try:
        import numpy as np
        from embeddings import DEFAULT_DIMS, DEFAULT_PROVIDER, _l2_normalize, _text_hash, build_item_text
    except Exception:
        return {}

    matched_ids: list[int] = []
    vectors: list[Any] = []
    for mv in movies:
        mid = int(mv.get("id") or 0)
        if mid <= 0:
            continue
        vec = neon_embeddings.get(mid) or raw_cache.get(str(mid))
        if not isinstance(vec, list):
            for candidate in (mv, (raw_by_id or {}).get(mid)):
                if not isinstance(candidate, dict):
                    continue
                text = build_item_text(candidate)
                if text:
                    h = _text_hash(DEFAULT_PROVIDER, DEFAULT_DIMS, text)
                    vec = raw_cache.get(h)
                    if isinstance(vec, list):
                        break
        if not isinstance(vec, list) or len(vec) != DEFAULT_DIMS:
            continue
        arr = np.asarray(vec, dtype=np.float32)
        if not np.all(np.isfinite(arr)):
            continue
        normed = _l2_normalize(arr)
        q = np.clip(np.round(normed * 127.0), -127, 127).astype(np.int8)
        matched_ids.append(mid)
        vectors.append(q)

    if not matched_ids:
        return {}
    out_dir.mkdir(parents=True, exist_ok=True)
    bin_path = out_dir / "embeddings.bin"
    raw_bytes = np.stack(vectors, axis=0).tobytes()
    bin_path.write_bytes(raw_bytes)
    idx_meta = {
        "dims": DEFAULT_DIMS,
        "count": len(matched_ids),
        "quantization": "int8",
        "scale": round(1.0 / 127.0, 8),
        "ids": matched_ids,
    }
    idx_size = _write_json(out_dir / "embeddings-index.json", idx_meta)
    return {
        "embeddings.bin": len(raw_bytes),
        "embeddings-index.json": idx_size,
    }


def _apply_tmdb_enrich_cache(movies: list[dict[str, Any]], enrich_cache_path: Path = DEFAULT_TMDB_ENRICH_CACHE) -> int:
    try:
        from tools.enrich_catalog_metadata import extract_fallback_keywords
    except Exception:
        extract_fallback_keywords = None

    cache: dict[str, Any] = {}
    if enrich_cache_path.exists():
        try:
            loaded = json.loads(enrich_cache_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cache = loaded
        except (ValueError, OSError):
            cache = {}

    updated = 0
    for mv in movies:
        meta = cache.get(str(int(mv.get("id") or 0)))
        changed = False
        if isinstance(meta, dict) and not meta.get("not_found"):
            if not mv.get("runtime") and meta.get("runtime"):
                mv["runtime"] = int(meta["runtime"])
                changed = True
            if not mv.get("keywords") and meta.get("keywords"):
                mv["keywords"] = list(meta["keywords"])
                changed = True
            if not mv.get("collection_id") and meta.get("collection_id") is not None:
                mv["collection_id"] = int(meta["collection_id"])
                if meta.get("collection_name"):
                    mv["collection_name"] = str(meta["collection_name"])[:120]
                changed = True
            elif "collection_id" not in mv and "collection_id" in meta:
                mv["collection_id"] = meta["collection_id"]
                mv["collection_name"] = meta.get("collection_name")
            if not mv.get("director") and meta.get("director"):
                mv["director"] = str(meta["director"])[:120]
                changed = True
            if not mv.get("cast") and meta.get("cast"):
                raw_cast = meta["cast"]
                mv["cast"] = ", ".join(str(x).strip() for x in raw_cast if str(x).strip())[:240] if isinstance(raw_cast, list) else str(raw_cast).strip()[:240]
                changed = True
            if not mv.get("poster_url") and meta.get("poster_url"):
                mv["poster_url"] = str(meta["poster_url"])
                changed = True
            if not mv.get("backdrop_url") and meta.get("backdrop_url"):
                mv["backdrop_url"] = str(meta["backdrop_url"])
                changed = True
        if not mv.get("keywords") and extract_fallback_keywords is not None:
            fb_kws = extract_fallback_keywords(mv)
            if fb_kws:
                mv["keywords"] = fb_kws
                changed = True
        if changed:
            updated += 1
    return updated


def classify_ott_arrivals_and_upcoming(
    movies: list[dict[str, Any]],
    build_day: date,
) -> tuple[list[int], list[int]]:
    """Split OTT-verified arrivals (`Just Added`) from theater/pre-OTT titles (`Upcoming on OTT`)."""
    from datetime import timedelta

    fresh_cutoff = (build_day - timedelta(days=30)).isoformat()
    ott_live = [
        x
        for x in movies
        if x.get("is_released")
        and len(x.get("platforms") or []) > 0
        and (
            x.get("is_new")
            or "fresh_ott" in (x.get("categories") or [])
            or (str(x.get("ott_first_seen_at") or "")[:10] >= fresh_cutoff)
        )
    ]
    if len(ott_live) < 12:
        seen_ids = {int(x["id"]) for x in ott_live}
        extras = sorted(
            [x for x in movies if int(x["id"]) not in seen_ids and len(x.get("platforms") or []) > 0 and x.get("is_released")],
            key=lambda x: (str(x.get("release_date") or ""), float(x.get("bayesian_quality") or 0.0)),
            reverse=True,
        )
        ott_live.extend(extras[: max(0, 24 - len(ott_live))])

    new_arrivals = [
        int(m["id"])
        for m in sorted(
            ott_live,
            key=lambda x: (
                str(x.get("ott_first_seen_at") or x.get("release_date") or ""),
                1 if (str(x.get("lang_code") or "").lower() == "te" or has_verified_telugu_dub(x)) else 0,
                float(x.get("bayesian_quality") or 0.0),
            ),
            reverse=True,
        )[:40]
    ]

    min_upcoming_year = build_day.year - 1
    upcoming_ott = [
        int(m["id"])
        for m in sorted(
            [
                x
                for x in movies
                if len(x.get("platforms") or []) == 0
                and int(str(x.get("year") or "0")[:4] or 0) >= min_upcoming_year
            ],
            key=lambda x: (str(x.get("release_date") or ""), float(x.get("bayesian_quality") or 0.0)),
            reverse=True,
        )[:30]
    ]
    return new_arrivals, upcoming_ott


def _parse_iso_date(raw: Any) -> date | None:
    text = str(raw or "").strip()[:10]
    if len(text) != 10:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def build_weekend_releases(
    movies: list[dict[str, Any]],
    build_day: date,
    limit: int = 20,
) -> dict[str, Any]:
    """Build language-partitioned 'Best Movies This Weekend' (Released This Week) ID lists.

    Prioritizes:
      1. Theatrical or Indian OTT titles released within the past 7 days
      2. Releases within the past 30 days / `is_new`
      3. High-quality recent-year backfill so every language always has 12-20 picks
    """
    from datetime import timedelta

    week_start = build_day - timedelta(days=6)
    if week_start.month == build_day.month:
        span = f"{week_start.strftime('%b')} {week_start.day}–{build_day.day}"
    else:
        span = f"{week_start.strftime('%b')} {week_start.day}–{build_day.strftime('%b')} {build_day.day}"
    week_label = f"Released this week · {span} · Updated daily"

    def _is_te_dub(mv: dict[str, Any]) -> bool:
        lc = str(mv.get("original_language") or mv.get("lang_code") or "").strip().lower()
        if lc == "te":
            return False
        audio = [str(a).strip().lower() for a in (mv.get("audio_languages") or mv.get("audio_langs") or [])]
        return (
            "te" in audio
            or str(mv.get("dub_lang") or "").strip().lower() == "te"
            or "telugu_dubbed" in (mv.get("categories") or [])
        )

    def _matches_lang(mv: dict[str, Any], scope: str) -> bool:
        lc = str(mv.get("original_language") or mv.get("lang_code") or "").strip().lower()
        if scope == "te":
            return lc == "te" or _is_te_dub(mv)
        if scope == "all":
            return True
        if scope in ("hi", "en") and lc == "ml" and _is_te_dub(mv):
            return False
        return lc == scope and not _is_te_dub(mv)

    def _rank_scope(scope: str) -> list[int]:
        scored: list[tuple[tuple[int, float, int], int]] = []
        for mv in movies:
            if not mv.get("is_released"):
                continue
            yr = int(str(mv.get("year") or "0")[:4] or 0)
            if yr < MIN_RELEASE_YEAR:
                continue
            if not _matches_lang(mv, scope):
                continue

            rd = _parse_iso_date(mv.get("release_date"))
            od = _parse_iso_date(mv.get("ott_first_seen_at"))
            latest = max([d for d in (rd, od) if d is not None], default=None)
            age_days = (build_day - latest).days if latest is not None else 9999
            if age_days < 0:
                continue

            if age_days <= 7:
                tier = 4
            elif age_days <= 14:
                tier = 3
            elif age_days <= 35 or mv.get("is_new"):
                tier = 2
            elif yr >= build_day.year - 1:
                tier = 1
            else:
                tier = 0

            quality = float(mv.get("bayesian_quality") or 0.0)
            ott_bonus = 0.12 if len(mv.get("platforms") or []) > 0 else 0.0
            recency_bonus = max(0.0, 0.35 - min(age_days, 365) / 1000.0)
            scored.append(((tier, round(quality + ott_bonus + recency_bonus, 6), -int(mv["id"])), int(mv["id"])))

        scored.sort(key=lambda pair: pair[0], reverse=True)
        return [mid for _, mid in scored[:limit]]

    return {
        "week_label": week_label,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "all": _rank_scope("all"),
        "te": _rank_scope("te"),
        "hi": _rank_scope("hi"),
        "en": _rank_scope("en"),
    }


def _extract_embedded_json(html: str, script_id: str) -> Any | None:
    pattern = rf'<script[^>]*id="{re.escape(script_id)}"[^>]*>(.*?)</script>'
    match = re.search(pattern, html, re.S)
    if not match:
        return None
    raw = (match.group(1) or "").strip()
    if not raw:
        return None
    return json.loads(raw)


def _extract_build_day(html: str) -> date:
    stamp = re.search(r"Refreshed (\d{4}-\d{2}-\d{2})", html)
    if stamp:
        try:
            return date.fromisoformat(stamp.group(1))
        except ValueError:
            pass
    return datetime.now(timezone.utc).date()


def _parse_score_num(raw_score: Any) -> float:
    if isinstance(raw_score, (int, float)):
        return float(raw_score)
    text = str(raw_score or "").strip()
    if not text:
        return 0.0
    m = re.match(r"(\d+(?:\.\d+)?)", text)
    return float(m.group(1)) if m else 0.0


try:
    from social_pulse import CURATED_SOCIAL_BUZZ, norm_title_key as _norm_title_key
except ImportError:
    CURATED_SOCIAL_BUZZ = {}

    def _norm_title_key(title: str) -> str:
        return re.sub(r"[^a-z0-9]+", "", (title or "").lower())


def _ensure_movie_fields(movie: dict[str, Any], bayesian_quality: float, build_day: date) -> dict[str, Any]:
    out = dict(movie)
    mid = int(out["id"])
    yr = movie_release_year(out) or int(str(out.get("year") or out.get("release_date") or "0")[:4])
    out["id"] = mid
    out["year"] = str(yr)
    out["is_released"] = bool(is_released(out.get("release_date"), build_day))
    out["bayesian_quality"] = round(float(bayesian_quality), 5)
    out["score_num"] = round(_parse_score_num(out.get("score")), 2)
    orig_lang = str(out.get("original_language") or out.get("lang_code") or "te").strip().lower()
    out["lang_code"] = orig_lang
    out["original_language"] = orig_lang
    out["moods"] = list(out.get("moods") or [])
    out["genres"] = list(out.get("genres") or [])
    out["platforms"] = list(out.get("platforms") or [])
    out["categories"] = list(out.get("categories") or [])
    out["actions"] = list(out.get("actions") or [])
    out["is_ott_available"] = len(out["platforms"]) > 0
    if out.get("ott_first_seen_at"):
        out["ott_first_seen_at"] = str(out["ott_first_seen_at"])[:10]
    if out.get("ott_verified_at"):
        out["ott_verified_at"] = str(out["ott_verified_at"])[:10]
    if out.get("ott_platform_added_at"):
        out["ott_platform_added_at"] = str(out["ott_platform_added_at"])[:10]
    if out.get("release_freshness_date"):
        out["release_freshness_date"] = str(out["release_freshness_date"])[:10]
    for flag in ("is_released_today", "ott_added_today", "is_released_this_week", "ott_added_this_week"):
        if flag in out:
            out[flag] = bool(out.get(flag))
    if isinstance(out.get("collection_id"), int) and out["collection_id"] > 0:
        out["collection_id"] = int(out["collection_id"])
    elif isinstance(out.get("belongs_to_collection"), dict) and out["belongs_to_collection"].get("id"):
        out["collection_id"] = int(out["belongs_to_collection"]["id"])
        out["collection_name"] = str(out["belongs_to_collection"].get("name") or "")[:120]
    if out.get("collection_name"):
        out["collection_name"] = str(out["collection_name"])[:120]
    social = dict(out.get("social")) if isinstance(out.get("social"), dict) else {}
    raw_buzz_source = str(social.get("buzz_source") or out.get("buzz_source") or "").strip().lower()
    real_mentions = max(0, int(social.get("real_buzz_mentions") or out.get("real_buzz_mentions") or 0))
    title_key = _norm_title_key(str(out.get("title") or ""))
    curated_entry = CURATED_SOCIAL_BUZZ.get(title_key) if title_key else None
    if raw_buzz_source in ("", "none", "unavailable") and real_mentions == 0:
        if curated_entry:
            x_b = int(curated_entry["x"])
            ig_b = int(curated_entry["ig"])
            r_b = int(curated_entry["reddit"])
            social["buzz_source"] = "curated"
            social["x_buzz"] = x_b
            social["ig_buzz"] = ig_b
            social["reddit_wom"] = r_b
            social["social_score"] = round((0.32 * x_b) + (0.34 * ig_b) + (0.34 * r_b), 1)
            social["badge"] = str(curated_entry["badge"]).strip()
            social["note"] = str(curated_entry["note"]).strip()
            social["real_buzz_mentions"] = 0
            out["buzz_source"] = "curated"
            out["real_buzz_mentions"] = 0
        else:
            social["buzz_source"] = "unavailable"
            social["x_buzz"] = None
            social["ig_buzz"] = None
            social["reddit_wom"] = None
            social["social_score"] = None
            social["real_buzz_mentions"] = 0
            bayes_val = float(social.get("bayesian") if social.get("bayesian") is not None else bayesian_quality)
            social["match_pct"] = int(min(96, max(60, round(bayes_val * 10.5))))
            note_val = str(social.get("note") or "")
            if "chatter across" in note_val.lower() or "active india ott chatter" in note_val.lower():
                social["note"] = "Ranked by Bayesian audience rating; live social buzz unavailable."
            out["buzz_source"] = "unavailable"
            out["real_buzz_mentions"] = 0
    else:
        social["buzz_source"] = raw_buzz_source or "unavailable"
        social["real_buzz_mentions"] = real_mentions
        out["buzz_source"] = social["buzz_source"]
        out["real_buzz_mentions"] = real_mentions
    if "velocity_score" in social and social["velocity_score"] is not None:
        social["velocity_score"] = round(float(social["velocity_score"]), 4)
    if "rank_delta" in social and social["rank_delta"] is not None:
        social["rank_delta"] = int(social["rank_delta"])
    if "trend_badge" in social and social["trend_badge"] is not None:
        social["trend_badge"] = str(social["trend_badge"])
    out["social"] = social
    out["classifier"] = out.get("classifier") if isinstance(out.get("classifier"), dict) else {}
    out["entity_id"] = canonical_entity_id(out)
    is_telugu_dub = "telugu_dubbed" in out["categories"] or str(out.get("dub_lang") or "").strip().lower() == "te"
    if is_telugu_dub:
        out["is_dub"] = True
        out["dub_lang"] = "te"
    elif out.get("dub_lang"):
        out["dub_lang"] = str(out.get("dub_lang")).strip().lower()
    audio_langs = {orig_lang}
    if out.get("dub_lang"):
        audio_langs.add(str(out["dub_lang"]).strip().lower())
    for lang in list(out.get("audio_langs") or []) + list(out.get("audio_languages") or []):
        if lang:
            audio_langs.add(str(lang).strip().lower())
    sorted_audio = sorted(audio_langs)
    out["audio_langs"] = sorted_audio
    out["audio_languages"] = sorted_audio
    out["is_dubbed"] = any(lang != orig_lang for lang in sorted_audio) or bool(out.get("is_dub"))
    return out


def _load_source_catalog(
    index_html_path: Path,
    cache_path: Path,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any], date]:
    menu: list[dict[str, Any]] = []
    classifier_model: dict[str, Any] = {}
    build_day = datetime.now(timezone.utc).date()
    raw_items: list[dict[str, Any]] = []

    if index_html_path.exists():
        html = index_html_path.read_text(encoding="utf-8")
        build_day = _extract_build_day(html)
        embedded_catalog = _extract_embedded_json(html, "ht-catalog-data")
        embedded_menu = _extract_embedded_json(html, "ht-menu-data")
        embedded_model = _extract_embedded_json(html, "ht-classifier-model")
        if isinstance(embedded_catalog, dict):
            raw_items = list(embedded_catalog.values())
        elif isinstance(embedded_catalog, list):
            raw_items = list(embedded_catalog)
        if isinstance(embedded_menu, list):
            menu = embedded_menu
        if isinstance(embedded_model, dict):
            classifier_model = embedded_model

    if not raw_items and cache_path.exists():
        cache = json.loads(cache_path.read_text(encoding="utf-8"))
        if isinstance(cache, dict) and ("family_telugu" in cache or "my_taste" in cache) and "mood_rails" not in cache:
            normalized = _normalize_legacy_feeds(cache)
            raw_items = list(normalized.get("fresh_ott") or []) + list(normalized.get("social_trending") or [])
        else:
            raw_items = flatten_catalog_cache(cache)

    return raw_items, menu, classifier_model, build_day


def _dedupe_and_filter(raw_items: list[dict[str, Any]], build_day: date) -> list[dict[str, Any]]:
    seen: set[int] = set()
    kept: list[dict[str, Any]] = []
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        if not _is_publishable_movie(item, build_day):
            continue
        try:
            mid = int(item.get("id") or 0)
        except (TypeError, ValueError):
            continue
        if mid <= 0 or mid in seen:
            continue
        yr = movie_release_year(item)
        if yr is None or yr < MIN_RELEASE_YEAR:
            continue
        if not is_released(item.get("release_date"), build_day):
            continue
        seen.add(mid)
        kept.append(item)
    return kept


def _write_json(path: Path, data: Any) -> int:
    import os
    import tempfile

    text = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            tmp.write(text)
        os.replace(tmp_path, path)
    finally:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
    return len(text.encode("utf-8"))


def export_web_catalog(
    *,
    index_html_path: Path = DEFAULT_INDEX_HTML,
    cache_path: Path = DEFAULT_CACHE_PATH,
    out_dir: Path = DEFAULT_OUT_DIR,
    use_ist_today: bool = False,
    build_day_override: date | None = None,
) -> dict[str, Any]:
    raw_items, menu, classifier_model, html_build_day = _load_source_catalog(index_html_path, cache_path)
    if build_day_override is not None:
        build_day = build_day_override
    elif use_ist_today:
        build_day = max(html_build_day, ist_today())
    else:
        build_day = html_build_day
    filtered = _dedupe_and_filter(raw_items, build_day)

    if not filtered:
        raise RuntimeError("No publishable movies found to export.")

    static = extract_static_signals(filtered, today=build_day)
    qualities = static.get("bayesian_quality")
    enriched = [
        _ensure_movie_fields(mv, float(qualities[idx]) if qualities is not None and idx < len(qualities) else 0.5, build_day)
        for idx, mv in enumerate(filtered)
    ]
    _apply_tmdb_enrich_cache(enriched)
    enriched = dedupe_canonical_entities(enriched, preferred_lang="te")

    # Deterministic sort: newest release date first, then Bayesian quality, then ID
    enriched.sort(
        key=lambda m: (
            -(int(m.get("year") or 0)),
            -float(m.get("bayesian_quality") or 0.0),
            int(m["id"]),
        )
    )

    by_lang: dict[str, list[dict[str, Any]]] = {"te": [], "hi": [], "en": []}
    dubbed_and_south: list[dict[str, Any]] = []
    counts_by_lang: Counter[str] = Counter()
    for mv in enriched:
        lc = mv["lang_code"]
        audio_langs = mv.get("audio_languages") or mv.get("audio_langs") or []
        is_te_dub = lc != "te" and (
            "te" in audio_langs
            or mv.get("dub_lang") == "te"
            or "telugu_dubbed" in mv["categories"]
        )
        counts_by_lang[lc] += 1
        if lc == "te" or is_te_dub:
            by_lang["te"].append(mv)
        elif lc in ("hi", "en"):
            by_lang[lc].append(mv)
        if (
            mv.get("is_dub")
            or mv.get("is_dubbed")
            or "telugu_dubbed" in mv["categories"]
            or "underrated_gems" in mv["categories"]
            or lc in ("ml", "ta")
        ):
            dubbed_and_south.append(mv)

    # Stamp ott_first_seen_at / ott_verified_at and build strictly OTT-verified New This Week shelf
    seen_state = load_ott_seen_dates(OTT_SEEN_DATES_PATH)
    was_initialized = bool(str(seen_state.get("initialized_on") or "").strip())
    stamp_ott_first_seen(enriched, seen_state, build_day, allow_new_today=was_initialized)
    if out_dir.resolve() == DEFAULT_OUT_DIR.resolve():
        save_ott_seen_dates(OTT_SEEN_DATES_PATH, seen_state)

    ntw_items, released_today, ntw_fallback, ntw_window = build_new_this_week_ott(
        enriched,
        build_day,
        window_days=7,
        fallback_days=30,
        limit=30,
    )
    new_this_week = [int(m["id"]) for m in ntw_items]

    # Curated ID lists for fast initial rails without duplicating movie payloads
    new_arrivals, upcoming_ott = classify_ott_arrivals_and_upcoming(enriched, build_day)
    classics_2000s = [
        int(m["id"])
        for m in sorted(
            [x for x in enriched if "classics_2000s" in x["moods"] or (2000 <= int(x["year"]) <= 2012)],
            key=lambda x: float(x.get("bayesian_quality") or 0.0),
            reverse=True,
        )[:40]
    ]
    telugu_dubbed_ml = [
        int(m["id"])
        for m in sorted(
            [
                x
                for x in enriched
                if x["lang_code"] == "ml"
                and (x.get("is_dub") or "telugu_dubbed" in x["categories"] or "te" in (x.get("audio_langs") or []))
            ],
            key=lambda x: (float(x.get("bayesian_quality") or 0.0), int(x.get("year") or 0)),
            reverse=True,
        )
    ]
    telugu_dubbed_ta = [
        int(m["id"])
        for m in sorted(
            [
                x
                for x in enriched
                if x["lang_code"] == "ta"
                and (x.get("is_dub") or "telugu_dubbed" in x["categories"] or "te" in (x.get("audio_langs") or []))
            ],
            key=lambda x: (float(x.get("bayesian_quality") or 0.0), int(x.get("year") or 0)),
            reverse=True,
        )
    ]
    telugu_dubbed_all = [
        int(m["id"])
        for m in sorted(
            [
                x
                for x in enriched
                if has_verified_telugu_dub(x)
                and (len(x.get("platforms") or []) > 0 or x["lang_code"] in ("ml", "ta", "kn"))
            ],
            key=lambda x: (float(x.get("bayesian_quality") or 0.0), int(x.get("year") or 0)),
            reverse=True,
        )
    ]
    underrated_gems = [
        int(m["id"])
        for m in sorted(
            [
                x
                for x in enriched
                if "underrated_gems" in x["categories"]
                and len(x.get("platforms") or []) > 0
                and bool(x.get("is_ott_available", True))
            ],
            key=lambda x: (float(x.get("bayesian_quality") or 0.0), int(x.get("year") or 0)),
            reverse=True,
        )
    ]
    monthly: dict[str, list[int]] = {str(m): [] for m in range(1, 13)}
    for mv in enriched:
        rd = str(mv.get("release_date") or "")
        if len(rd) >= 7 and rd[5:7].isdigit() and int(mv["year"]) == build_day.year:
            month_num = int(rd[5:7])
            if 1 <= month_num <= 12:
                monthly[str(month_num)].append(int(mv["id"]))

    if not menu:
        menu = [
            {"key": "ALL", "label": "All Telugu", "color": "#9aa4ff"},
            {"key": "comedy", "label": "Comedy", "color": "#f6ad55"},
            {"key": "thriller", "label": "Thriller", "color": "#e66c49"},
            {"key": "family", "label": "Family", "color": "#63b58b"},
            {"key": "romance", "label": "Romance", "color": "#ec4899"},
            {"key": "drama", "label": "Drama", "color": "#c9a461"},
            {"key": "action", "label": "Action", "color": "#ef4444"},
        ]

    weekend_releases = build_weekend_releases(enriched, build_day, limit=20)
    slim_classifier_stub: dict[str, Any] = {
        "external_file": "classifier-model.json",
        "version": str(classifier_model.get("version") or "v1") if isinstance(classifier_model, dict) else "v1",
    }

    now_utc = datetime.now(timezone.utc)
    from datetime import timedelta as _td

    now_ist = now_utc + _td(hours=5, minutes=30)
    meta: dict[str, Any] = {
        "build_day": build_day.isoformat(),
        "daily_refresh_at": now_utc.isoformat(),
        "daily_refresh_ist": now_ist.replace(tzinfo=timezone(_td(hours=5, minutes=30))).isoformat(),
        "total_movies": len(enriched),
        "counts_by_lang": dict(sorted(counts_by_lang.items())),
        "daily_picks_count": DAILY_TASTE_PICKS_LIMIT,
        "daily_picks_seed": build_day.isoformat(),
        "active_ist_festival": compute_active_ist_festival(build_day),
        "menu": menu,
        "new_this_week": new_this_week,
        "released_today": released_today,
        "new_this_week_fallback": ntw_fallback,
        "new_this_week_window": ntw_window,
        "new_arrivals": new_arrivals,
        "weekend_releases": weekend_releases,
        "upcoming_ott": upcoming_ott,
        "classics_2000s": classics_2000s,
        "telugu_dubbed_ml": telugu_dubbed_ml,
        "telugu_dubbed_ta": telugu_dubbed_ta,
        "telugu_dubbed_all": telugu_dubbed_all,
        "underrated_gems": underrated_gems,
        "monthly": monthly,
        "classifier_model": slim_classifier_stub,
    }

    out_dir.mkdir(parents=True, exist_ok=True)
    sizes = {
        "meta.json": _write_json(out_dir / "meta.json", meta),
        "classifier-model.json": _write_json(out_dir / "classifier-model.json", classifier_model),
        "catalog.json": _write_json(out_dir / "catalog.json", enriched),
        "catalog-te.json": _write_json(out_dir / "catalog-te.json", by_lang["te"]),
        "catalog-hi.json": _write_json(out_dir / "catalog-hi.json", by_lang["hi"]),
        "catalog-en.json": _write_json(out_dir / "catalog-en.json", by_lang["en"]),
        "catalog-dubs.json": _write_json(out_dir / "catalog-dubs.json", dubbed_and_south),
    }
    raw_emb_lookup: dict[int, dict[str, Any]] = {}
    if cache_path and cache_path.exists():
        try:
            from backend.seed_catalog import collect_movies as _collect_raw_movies

            raw_emb_lookup = _collect_raw_movies(
                json.loads(cache_path.read_text(encoding="utf-8")),
                min_year=MIN_RELEASE_YEAR,
            )
        except Exception:
            raw_emb_lookup = {}
    sizes.update(export_quantized_embeddings(enriched, out_dir, raw_by_id=raw_emb_lookup))
    return {
        "build_day": build_day.isoformat(),
        "total_movies": len(enriched),
        "counts_by_lang": dict(counts_by_lang),
        "new_this_week": len(new_this_week),
        "released_today": len(released_today),
        "new_this_week_fallback": ntw_fallback,
        "telugu_dubbed_ml": len(telugu_dubbed_ml),
        "telugu_dubbed_ta": len(telugu_dubbed_ta),
        "underrated_gems": len(underrated_gems),
        "sizes": sizes,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Export split static JSON catalog for Next.js.")
    parser.add_argument("--index-html", type=Path, default=DEFAULT_INDEX_HTML)
    parser.add_argument("--cache", type=Path, default=DEFAULT_CACHE_PATH)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument(
        "--use-ist-today",
        action="store_true",
        help="Advance build_day to current IST calendar date (00:00 IST daily refresh).",
    )
    parser.add_argument(
        "--build-day",
        type=str,
        default="",
        help="Optional explicit YYYY-MM-DD build day override.",
    )
    args = parser.parse_args(argv)
    override_day = _parse_iso_date(args.build_day) if args.build_day else None
    summary = export_web_catalog(
        index_html_path=args.index_html,
        cache_path=args.cache,
        out_dir=args.out_dir,
        use_ist_today=bool(args.use_ist_today),
        build_day_override=override_day,
    )
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
