"""Shared normalization, deterministic feature extraction, and embedding cache helpers.

Read-only reuse of ``recommender.py`` invariants (``year >= 2000``, ``is_released``,
``bayesian_quality``, ``freshness_score``). Never touches network or mutates catalog dicts.
"""

from __future__ import annotations

import hashlib
import math
import random
import re
import threading
from collections import Counter, OrderedDict
from datetime import date, datetime, timezone
from typing import Any, Iterable, Mapping

try:
    import numpy as np
except ImportError:  # pragma: no cover - minimal non-ML export environment
    np = None  # type: ignore[assignment]

import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from recommender import (
    MIN_RELEASE_YEAR,
    bayesian_quality,
    freshness_score,
    is_modern_release,
    is_recommendable,
    is_released,
    movie_release_year,
)

__all__ = [
    "MIN_RELEASE_YEAR",
    "SHORT_TERM_HALF_LIFE_DAYS",
    "LONG_TERM_HALF_LIFE_DAYS",
    "dual_horizon_decay",
    "item_id",
    "item_lang",
    "item_platforms",
    "item_runtime",
    "item_social_buzz",
    "item_directors",
    "item_cast",
    "item_genres",
    "item_moods",
    "item_text",
    "parse_ts",
    "normalize_event",
    "build_user_state",
    "seed_everything",
    "l2_normalize_rows",
    "l2_normalize_vec",
    "build_catalog_embeddings",
    "build_profile_vector",
    "extract_static_signals",
    "extract_director_cast_affinity",
    "extract_ott_match",
    "extract_runtime_fit",
    "filter_recommendable_catalog",
    "flatten_catalog_cache",
]

_EMB_CACHE: OrderedDict[tuple[Any, ...], tuple[list[int], dict[int, int], np.ndarray]] = OrderedDict()
_EMB_CACHE_LOCK = threading.RLock()
_EMB_CACHE_MAX = 8
_TOKEN_RE = re.compile(r"[a-z0-9]+")


def seed_everything(seed: int = 42) -> None:
    """Seed Python, NumPy, and PyTorch CPU RNGs deterministically."""
    s = int(seed) % (2**31 - 1)
    random.seed(s)
    if np is not None:
        np.random.seed(s)
    try:
        import torch
    except ImportError:  # pragma: no cover - optional non-ML env
        return
    torch.manual_seed(s)


def item_id(movie: Mapping[str, Any]) -> int:
    raw = movie.get("id")
    if raw is None:
        raw = movie.get("tmdb_id")
    if raw is None:
        raw = movie.get("tmdbId")
    try:
        val = int(raw or 0)
        return val if val > 0 else 0
    except (TypeError, ValueError):
        return 0


def item_lang(movie: Mapping[str, Any]) -> str:
    return str(movie.get("lang_code") or movie.get("original_language") or movie.get("language") or "").strip().lower()


def item_platforms(movie: Mapping[str, Any]) -> list[str]:
    out: list[str] = []
    raw = movie.get("platforms")
    if isinstance(raw, (list, tuple, set)):
        for p in raw:
            if isinstance(p, Mapping):
                name = str(p.get("platform") or p.get("name") or "").strip()
            else:
                name = str(p or "").strip()
            if name and name.lower() not in {x.lower() for x in out}:
                out.append(name)
    elif isinstance(raw, str) and raw.strip():
        for part in raw.split(","):
            name = part.strip()
            if name and name.lower() not in {x.lower() for x in out}:
                out.append(name)
    ott_pick = movie.get("ott_pick")
    if isinstance(ott_pick, Mapping):
        pname = str(ott_pick.get("platform") or "").strip()
        if pname and pname.lower() not in {x.lower() for x in out}:
            out.append(pname)
    return out


def item_runtime(movie: Mapping[str, Any]) -> float:
    raw = movie.get("runtime")
    try:
        val = float(raw) if raw is not None else 0.0
        return val if (math.isfinite(val) and val > 0) else 0.0
    except (TypeError, ValueError):
        return 0.0


def item_social_buzz(movie: Mapping[str, Any]) -> float:
    social = movie.get("social") if isinstance(movie.get("social"), Mapping) else {}
    mentions = 0
    try:
        mentions = max(0, int(social.get("real_buzz_mentions") or 0))
    except (TypeError, ValueError):
        mentions = 0
    source = str(social.get("buzz_source") or "none").lower()
    src_boost = 0.25 if source in ("curated", "reddit") else 0.0
    pop = 0.0
    try:
        pop = max(0.0, float(movie.get("popularity") or 0.0))
    except (TypeError, ValueError):
        pop = 0.0
    raw = min(mentions * 0.12, 0.75) + src_boost + min(pop * 0.008, 0.45)
    return float(max(0.0, min(1.0, raw)))


def _split_list(value: Any, limit: int = 8) -> list[str]:
    if not value:
        return []
    if isinstance(value, (list, tuple, set)):
        items = [str(v).strip() for v in value if v is not None and str(v).strip()]
    else:
        items = [part.strip() for part in str(value).split(",") if part.strip()]
    out: list[str] = []
    seen: set[str] = set()
    for it in items:
        key = it.lower()
        if key not in seen:
            seen.add(key)
            out.append(it)
            if len(out) >= limit:
                break
    return out


def item_directors(movie: Mapping[str, Any]) -> list[str]:
    return [d.lower() for d in _split_list(movie.get("director"), limit=3)]


def item_cast(movie: Mapping[str, Any]) -> list[str]:
    return [c.lower() for c in _split_list(movie.get("cast"), limit=6)]


def item_genres(movie: Mapping[str, Any]) -> list[str]:
    genres = [g.lower() for g in _split_list(movie.get("genres"), limit=6)]
    if genres:
        return genres
    return [f"g{g}" for g in _split_list(movie.get("genre_ids"), limit=6)]


def item_moods(movie: Mapping[str, Any]) -> list[str]:
    return [m.lower() for m in _split_list(movie.get("moods"), limit=6)]


def item_text(movie: Mapping[str, Any]) -> str:
    parts = [
        str(movie.get("title") or ""),
        str(movie.get("original_title") or ""),
        item_lang(movie),
        " ".join(item_genres(movie)),
        " ".join(item_moods(movie)),
        " ".join(item_directors(movie)),
        " ".join(item_cast(movie)),
        " ".join(_split_list(movie.get("keywords"), limit=12)),
        str(movie.get("overview") or "")[:400],
    ]
    return " ".join(p for p in parts if p).strip()


def parse_ts(raw: Any) -> float:
    if raw is None:
        return 0.0
    if isinstance(raw, (int, float)):
        val = float(raw)
        if not math.isfinite(val):
            return 0.0
        return val / 1000.0 if abs(val) > 1e11 else val
    if isinstance(raw, datetime):
        dt = raw if raw.tzinfo is not None else raw.replace(tzinfo=timezone.utc)
        return float(dt.timestamp())
    if isinstance(raw, date):
        return float(datetime(raw.year, raw.month, raw.day, tzinfo=timezone.utc).timestamp())
    text = str(raw).strip()
    if not text:
        return 0.0
    try:
        val = float(text)
        if not math.isfinite(val):
            return 0.0
        return val / 1000.0 if abs(val) > 1e11 else val
    except ValueError:
        pass
    try:
        iso = text.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return float(dt.timestamp())
    except ValueError:
        return 0.0


def normalize_event(event: Mapping[str, Any], fallback_idx: int = 0) -> dict[str, Any] | None:
    """Normalize both ``recsys_eval`` and Neon ``user_events`` event schemas."""
    if not isinstance(event, Mapping):
        return None
    raw_id = event.get("itemId")
    if raw_id is None:
        raw_id = event.get("tmdb_id")
    if raw_id is None:
        raw_id = event.get("tmdbId")
    try:
        mid = int(raw_id or 0)
    except (TypeError, ValueError):
        mid = 0
    if mid <= 0:
        return None

    etype = str(event.get("type") or event.get("event_type") or event.get("eventType") or "").strip().lower()
    if not etype:
        return None

    val_raw = event.get("value")
    if val_raw is None:
        val_raw = event.get("stars")
    value: float | None = None
    if val_raw is not None:
        try:
            vf = float(val_raw)
            if math.isfinite(vf):
                value = vf
        except (TypeError, ValueError):
            value = None

    ts_raw = event.get("ts")
    if ts_raw is None:
        ts_raw = event.get("created_at")
    if ts_raw is None:
        ts_raw = event.get("createdAt")
    ts = parse_ts(ts_raw) if ts_raw is not None else float(fallback_idx)

    return {
        "item_id": mid,
        "type": etype,
        "value": value,
        "ts": ts,
        "idx": fallback_idx,
        "meta": event.get("meta") if isinstance(event.get("meta"), Mapping) else {},
    }


def build_user_state(events: Iterable[Mapping[str, Any]] | None) -> dict[str, Any]:
    """Chronologically replay user events, handling undo/toggle events cleanly."""
    normalized: list[dict[str, Any]] = []
    for idx, ev in enumerate(events or ()):
        norm = normalize_event(ev, fallback_idx=idx)
        if norm is not None:
            normalized.append(norm)
    normalized.sort(key=lambda e: (e["ts"], e["idx"]))

    liked: set[int] = set()
    disliked: set[int] = set()
    seen: set[int] = set()
    ignored: set[int] = set()
    watchlist: set[int] = set()
    ratings: dict[int, float] = {}
    launched: set[int] = set()

    # Track latest semantic label per item for training pairs while keeping chronological seq
    item_labels: dict[int, tuple[float, float, float, str]] = {}  # mid -> (label, weight, ts, type)
    pos_sequence: list[dict[str, Any]] = []

    for e in normalized:
        mid = e["item_id"]
        t = e["type"]
        val = e["value"]
        ts = e["ts"]

        if t == "like":
            liked.add(mid)
            disliked.discard(mid)
            ignored.discard(mid)
            item_labels[mid] = (1.0, 1.0, ts, t)
            pos_sequence.append({"item_id": mid, "ts": ts, "weight": 1.0, "type": t})
        elif t == "unlike":
            liked.discard(mid)
            if mid in item_labels and item_labels[mid][3] == "like":
                item_labels.pop(mid, None)
        elif t == "dislike":
            disliked.add(mid)
            liked.discard(mid)
            watchlist.discard(mid)
            item_labels[mid] = (0.0, 1.0, ts, t)
        elif t == "undislike":
            disliked.discard(mid)
            if mid in item_labels and item_labels[mid][3] == "dislike":
                item_labels.pop(mid, None)
        elif t == "watch":
            seen.add(mid)
            ignored.discard(mid)
            item_labels[mid] = (1.0, 1.0, ts, t)
            pos_sequence.append({"item_id": mid, "ts": ts, "weight": 1.0, "type": t})
        elif t == "unwatch":
            seen.discard(mid)
            if mid in item_labels and item_labels[mid][3] == "watch":
                item_labels.pop(mid, None)
        elif t in ("ignore", "dismiss"):
            ignored.add(mid)
            watchlist.discard(mid)
            item_labels[mid] = (0.0, 0.85, ts, "ignore")
        elif t == "unignore":
            ignored.discard(mid)
            if mid in item_labels and item_labels[mid][3] == "ignore":
                item_labels.pop(mid, None)
        elif t == "skip":
            item_labels[mid] = (0.0, 0.6, ts, t)
        elif t == "watchlist_add":
            watchlist.add(mid)
            ignored.discard(mid)
            if mid not in item_labels or item_labels[mid][0] < 0.75:
                item_labels[mid] = (0.8, 0.75, ts, t)
            pos_sequence.append({"item_id": mid, "ts": ts, "weight": 0.75, "type": t})
        elif t == "watchlist_remove":
            watchlist.discard(mid)
            if mid in item_labels and item_labels[mid][3] == "watchlist_add":
                item_labels.pop(mid, None)
        elif t == "ott_launch":
            launched.add(mid)
            if mid not in item_labels:
                item_labels[mid] = (0.7, 0.65, ts, t)
            pos_sequence.append({"item_id": mid, "ts": ts, "weight": 0.65, "type": t})
        elif t == "rate" and val is not None:
            if val <= 0.0:
                ratings.pop(mid, None)
                liked.discard(mid)
                disliked.discard(mid)
                if mid in item_labels and item_labels[mid][3] == "rate":
                    item_labels.pop(mid, None)
                continue
            stars = max(1.0, min(5.0, val))
            ratings[mid] = stars
            label = (stars - 1.0) / 4.0
            if stars >= 4.0:
                liked.add(mid)
                disliked.discard(mid)
                item_labels[mid] = (label, 1.0, ts, t)
                pos_sequence.append({"item_id": mid, "ts": ts, "weight": 0.6 + 0.1 * stars, "type": t})
            elif stars <= 2.0:
                disliked.add(mid)
                liked.discard(mid)
                watchlist.discard(mid)
                item_labels[mid] = (label, 1.0, ts, t)
            else:
                liked.discard(mid)
                disliked.discard(mid)
                item_labels[mid] = (label, 0.7, ts, t)

    # Filter undone items from pos_sequence so disliked/unliked items never drive sequence taste
    active_pos_seq = [
        p for p in pos_sequence if p["item_id"] not in disliked and p["item_id"] not in ignored
    ]

    labeled_events = [
        {"item_id": mid, "label": lbl, "weight": w, "ts": ts, "type": tp}
        for mid, (lbl, w, ts, tp) in sorted(item_labels.items(), key=lambda kv: kv[1][2])
    ]
    pos_ids = {row["item_id"] for row in labeled_events if row["label"] >= 0.6}
    neg_ids = {row["item_id"] for row in labeled_events if row["label"] <= 0.35}

    return {
        "events": normalized,
        "liked_ids": liked,
        "disliked_ids": disliked,
        "seen_ids": seen,
        "ignored_ids": ignored,
        "watchlist_ids": watchlist,
        "launched_ids": launched,
        "ratings": ratings,
        "excluded_ids": seen | liked | disliked | ignored | watchlist | set(ratings.keys()),
        "labeled_events": labeled_events,
        "pos_sequence": active_pos_seq,
        "pos_ids": pos_ids,
        "neg_ids": neg_ids,
        "labeled_count": len(labeled_events),
    }


def l2_normalize_vec(vec: np.ndarray) -> np.ndarray:
    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm <= 1e-12 or not math.isfinite(norm):
        return np.zeros_like(arr, dtype=np.float32)
    return arr / norm


def l2_normalize_rows(mat: np.ndarray) -> np.ndarray:
    arr = np.asarray(mat, dtype=np.float32)
    if arr.ndim == 1:
        return l2_normalize_vec(arr)[None, :]
    arr = np.where(np.isfinite(arr), arr, 0.0)
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    norms = np.where((norms <= 1e-12) | (~np.isfinite(norms)), 1.0, norms)
    return arr / norms


def _deterministic_text_embeddings(texts: list[str], dim: int) -> np.ndarray:
    """Offline TF-IDF + sparse random projection -> L2-normalized dense float32 matrix."""
    from sklearn.feature_extraction.text import TfidfVectorizer

    if not texts:
        return np.zeros((0, dim), dtype=np.float32)
    safe_texts = [t if t else "unknown" for t in texts]
    vec = TfidfVectorizer(
        max_features=4096,
        ngram_range=(1, 2),
        sublinear_tf=True,
        min_df=1,
        token_pattern=r"(?u)\b\w+\b",
    )
    sparse_mat = vec.fit_transform(safe_texts)
    n_features = sparse_mat.shape[1]
    if n_features <= dim:
        dense = sparse_mat.toarray().astype(np.float32)
        if n_features < dim:
            pad = np.zeros((len(texts), dim - n_features), dtype=np.float32)
            dense = np.concatenate([dense, pad], axis=1)
    else:
        rng = np.random.default_rng(42 + n_features * 17 + dim)
        proj = rng.standard_normal((n_features, dim)).astype(np.float32) / math.sqrt(float(dim))
        dense = np.asarray(sparse_mat @ proj, dtype=np.float32)
    return l2_normalize_rows(dense)


def _deterministic_project(mat: np.ndarray, target_dim: int) -> np.ndarray:
    """Fixed seeded Gaussian orthogonal-ish projection when external embeddings are wider than target_dim."""
    src_dim = mat.shape[1]
    if src_dim == target_dim:
        return l2_normalize_rows(mat)
    if src_dim < target_dim:
        pad = np.zeros((mat.shape[0], target_dim - src_dim), dtype=np.float32)
        return l2_normalize_rows(np.concatenate([mat, pad], axis=1))
    rng = np.random.default_rng(42 + src_dim * 31 + target_dim)
    proj = rng.standard_normal((src_dim, target_dim)).astype(np.float32) / math.sqrt(float(target_dim))
    return l2_normalize_rows(mat @ proj)


def _debias_cold_start_embeddings(mat: np.ndarray) -> np.ndarray:
    """Clip outlier embedding norms before L2 normalization so sparse cold-start items don't distort cosine."""
    arr = np.asarray(mat, dtype=np.float32)
    if arr.ndim != 2 or arr.shape[0] == 0:
        return arr
    # Center weak mean-shift bias across catalog vectors when enough items exist, then L2 normalize
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    pos_norms = norms[norms > 1e-6]
    if pos_norms.size >= 8:
        rms = float(np.sqrt(np.mean(pos_norms * pos_norms)))
        cap = max(rms * 2.5, 1e-4)
        scale = np.where(norms > cap, cap / np.maximum(norms, 1e-8), 1.0).astype(np.float32)
        arr = arr * scale
    return l2_normalize_rows(arr)


def build_catalog_embeddings(
    catalog: list[dict[str, Any]],
    embeddings: dict[int, Any] | np.ndarray | None = None,
    *,
    dim: int = 64,
) -> tuple[list[int], dict[int, int], np.ndarray]:
    """Return ``(ids, id_to_idx, mat[N, dim])`` with deterministic offline fallback & tiny LRU cache."""
    ids = [item_id(m) for m in catalog]
    id_to_idx = {mid: i for i, mid in enumerate(ids) if mid > 0}
    n = len(catalog)
    if n == 0:
        return [], {}, np.zeros((0, dim), dtype=np.float32)

    emb_tag = "none"
    if embeddings is not None:
        if isinstance(embeddings, np.ndarray):
            emb_tag = f"arr:{embeddings.shape}:{hashlib.blake2b(embeddings[:2].tobytes(), digest_size=6).hexdigest() if embeddings.size else '0'}"
        elif isinstance(embeddings, Mapping):
            emb_tag = f"map:{len(embeddings)}"

    sig_src = "|".join(f"{mid}:{m.get('title','')[:16]}" for mid, m in zip(ids, catalog))
    cache_key = (
        n,
        dim,
        emb_tag,
        hashlib.blake2b(sig_src.encode("utf-8"), digest_size=12).hexdigest(),
    )
    if embeddings is None:
        with _EMB_CACHE_LOCK:
            if cache_key in _EMB_CACHE:
                _EMB_CACHE.move_to_end(cache_key)
                return _EMB_CACHE[cache_key]

    if isinstance(embeddings, np.ndarray) and embeddings.shape[0] == n:
        mat = _deterministic_project(np.asarray(embeddings, dtype=np.float32), dim)
        return ids, id_to_idx, _debias_cold_start_embeddings(mat)

    if isinstance(embeddings, Mapping) and embeddings:
        sample_vec = next(iter(embeddings.values()))
        src_dim = len(sample_vec)
        ext_rows: list[np.ndarray] = []
        ext_indices: list[int] = []
        for idx, mid in enumerate(ids):
            vec = embeddings.get(mid)
            if vec is None:
                vec = embeddings.get(str(mid))
            if vec is not None:
                arr = np.asarray(vec, dtype=np.float32)
                if arr.shape == (src_dim,) and np.all(np.isfinite(arr)):
                    ext_rows.append(arr)
                    ext_indices.append(idx)
        if ext_rows:
            proj = _deterministic_project(np.stack(ext_rows, axis=0), dim)
            if len(ext_indices) == n:
                # 100% external embedding coverage: skip expensive TF-IDF fallback completely
                mat = np.zeros((n, dim), dtype=np.float32)
                for idx, pv in zip(ext_indices, proj):
                    mat[idx] = pv
                return ids, id_to_idx, _debias_cold_start_embeddings(mat)
            texts = [item_text(m) for m in catalog]
            mat = _deterministic_text_embeddings(texts, dim).copy()
            for idx, pv in zip(ext_indices, proj):
                mat[idx] = pv
            return ids, id_to_idx, _debias_cold_start_embeddings(mat)

    texts = [item_text(m) for m in catalog]
    fallback_mat = _debias_cold_start_embeddings(_deterministic_text_embeddings(texts, dim))
    result = (ids, id_to_idx, fallback_mat)
    if embeddings is None:
        with _EMB_CACHE_LOCK:
            _EMB_CACHE[cache_key] = result
            _EMB_CACHE.move_to_end(cache_key)
            while len(_EMB_CACHE) > _EMB_CACHE_MAX:
                _EMB_CACHE.popitem(last=False)
    return result


SHORT_TERM_HALF_LIFE_DAYS = 5.0
LONG_TERM_HALF_LIFE_DAYS = 120.0
_SHORT_TERM_WEIGHT = 0.45
_LONG_TERM_WEIGHT = 0.55


def dual_horizon_decay(
    age_days: float,
    *,
    short_half_life_days: float = SHORT_TERM_HALF_LIFE_DAYS,
    long_half_life_days: float = LONG_TERM_HALF_LIFE_DAYS,
    short_weight: float = _SHORT_TERM_WEIGHT,
    long_weight: float = _LONG_TERM_WEIGHT,
) -> float:
    """Dual-horizon exponential recency decay blending short (5d) and long (120d) half-lives."""
    age = max(0.0, float(age_days))
    short_hl = max(1e-6, float(short_half_life_days))
    long_hl = max(1e-6, float(long_half_life_days))
    ln2 = math.log(2.0)
    short_term = math.exp(-ln2 * age / short_hl)
    long_term = math.exp(-ln2 * age / long_hl)
    return float(short_weight * short_term + long_weight * long_term)


def build_profile_vector(
    state: Mapping[str, Any],
    id_to_idx: Mapping[int, int],
    mat: np.ndarray,
    *,
    short_half_life_days: float = SHORT_TERM_HALF_LIFE_DAYS,
    long_half_life_days: float = LONG_TERM_HALF_LIFE_DAYS,
) -> np.ndarray:
    """Compute dual-horizon (5d short / 120d long half-life) weighted positive centroid minus mild negative push."""
    dim = mat.shape[1] if mat.ndim == 2 and mat.shape[0] > 0 else 64
    if mat.shape[0] == 0:
        return np.zeros(dim, dtype=np.float32)

    pos_rows: list[tuple[int, float]] = []
    neg_rows: list[tuple[int, float]] = []
    labeled = state.get("labeled_events") or []
    max_ts = max((e["ts"] for e in labeled), default=0.0)
    is_unix_seconds = max_ts > 1e8
    for e in labeled:
        idx = id_to_idx.get(e["item_id"])
        if idx is None:
            continue
        age_units = max(0.0, max_ts - e["ts"])
        # Convert unix seconds to days; ordinal test steps already act as day-like offsets
        age_days = (age_units / 86400.0) if is_unix_seconds else age_units
        decay = dual_horizon_decay(
            age_days,
            short_half_life_days=short_half_life_days,
            long_half_life_days=long_half_life_days,
        )
        w = float(e["weight"]) * max(0.05, decay)
        if e["label"] >= 0.6:
            pos_rows.append((idx, w * float(e["label"])))
        elif e["label"] <= 0.35:
            neg_rows.append((idx, w * (1.0 - float(e["label"]))))

    vec = np.zeros(dim, dtype=np.float32)
    if pos_rows:
        wsum = sum(w for _, w in pos_rows)
        for idx, w in pos_rows:
            vec += (w / max(wsum, 1e-6)) * mat[idx]
    if neg_rows:
        wsum = sum(w for _, w in neg_rows)
        neg_vec = np.zeros(dim, dtype=np.float32)
        for idx, w in neg_rows:
            neg_vec += (w / max(wsum, 1e-6)) * mat[idx]
        vec -= 0.25 * neg_vec
    return l2_normalize_vec(vec)


def extract_static_signals(
    catalog: list[dict[str, Any]],
    today: date | str | None = None,
) -> dict[str, Any]:
    """Vectorized bounded [0, 1] quality, freshness, and social buzz features."""
    n = len(catalog)
    bayes_vals = [0.0] * n
    fresh_vals = [0.0] * n
    buzz_vals = [0.0] * n
    rt_vals = [0.0] * n
    for i, m in enumerate(catalog):
        social = m.get("social") if isinstance(m.get("social"), Mapping) else {}
        if social.get("bayesian") is not None:
            try:
                b = float(social["bayesian"])
                if not math.isfinite(b):
                    b = bayesian_quality(m.get("vote_average"), m.get("vote_count"))
            except (TypeError, ValueError):
                b = bayesian_quality(m.get("vote_average"), m.get("vote_count"))
        else:
            b = bayesian_quality(m.get("vote_average"), m.get("vote_count"))
        bayes_vals[i] = max(0.0, min(1.0, b / 10.0))
        fresh_vals[i] = max(0.0, min(1.0, float(freshness_score(m.get("release_date"), today))))
        buzz_vals[i] = item_social_buzz(m)
        rt_vals[i] = item_runtime(m)
    if np is not None:
        return {
            "bayesian_quality": np.asarray(bayes_vals, dtype=np.float32),
            "freshness": np.asarray(fresh_vals, dtype=np.float32),
            "social_buzz": np.asarray(buzz_vals, dtype=np.float32),
            "runtime": np.asarray(rt_vals, dtype=np.float32),
        }
    return {
        "bayesian_quality": bayes_vals,
        "freshness": fresh_vals,
        "social_buzz": buzz_vals,
        "runtime": rt_vals,
    }


def extract_director_cast_affinity(
    state: Mapping[str, Any],
    catalog: list[dict[str, Any]],
    id_to_idx: Mapping[int, int],
) -> np.ndarray:
    """Affinity in [0, 1] based on directors and cast from liked/watched items."""
    n = len(catalog)
    out = np.zeros(n, dtype=np.float32)
    dir_scores: Counter[str] = Counter()
    cast_scores: Counter[str] = Counter()
    for e in state.get("labeled_events") or ():
        idx = id_to_idx.get(e["item_id"])
        if idx is None:
            continue
        delta = 1.0 if e["label"] >= 0.6 else (-0.6 if e["label"] <= 0.35 else 0.0)
        if delta == 0.0:
            continue
        m = catalog[idx]
        for d in item_directors(m):
            dir_scores[d] += delta * float(e["weight"])
        for c in item_cast(m):
            cast_scores[c] += delta * float(e["weight"])
    if not dir_scores and not cast_scores:
        return out
    for i, m in enumerate(catalog):
        score = 0.0
        for d in item_directors(m):
            score += 0.6 * dir_scores.get(d, 0.0)
        for c in item_cast(m):
            score += 0.35 * cast_scores.get(c, 0.0)
        # Squash smoothly into [0, 1]
        out[i] = float(1.0 / (1.0 + math.exp(-0.9 * max(-6.0, min(6.0, score)))))
    return out


def extract_ott_match(
    state: Mapping[str, Any],
    catalog: list[dict[str, Any]],
    id_to_idx: Mapping[int, int],
    filters: Mapping[str, Any] | None = None,
) -> np.ndarray:
    """Platform affinity in [0, 1] matching filter platform or user's historical platforms."""
    n = len(catalog)
    out = np.full(n, 0.5, dtype=np.float32)
    target_plat = str((filters or {}).get("platform") or "").strip().lower()
    if target_plat:
        plat_re = re.compile(rf"(?<!\w){re.escape(target_plat)}(?!\w)")
        for i, m in enumerate(catalog):
            plats = {p.lower() for p in item_platforms(m)}
            out[i] = 1.0 if any(plat_re.search(p) for p in plats) else 0.0
        return out

    plat_weights: Counter[str] = Counter()
    for e in state.get("labeled_events") or ():
        if e["label"] < 0.6:
            continue
        idx = id_to_idx.get(e["item_id"])
        if idx is None:
            continue
        for p in item_platforms(catalog[idx]):
            plat_weights[p.lower()] += float(e["weight"])
    if not plat_weights:
        return out
    top_w = max(plat_weights.values())
    for i, m in enumerate(catalog):
        plats = [p.lower() for p in item_platforms(m)]
        if plats:
            best = max(plat_weights.get(p, 0.0) for p in plats)
            out[i] = float(min(1.0, 0.35 + 0.65 * (best / max(top_w, 1e-6))))
    return out


def extract_runtime_fit(
    state: Mapping[str, Any],
    catalog: list[dict[str, Any]],
    id_to_idx: Mapping[int, int],
    filters: Mapping[str, Any] | None = None,
) -> np.ndarray:
    """Gaussian runtime preference fit in [0, 1] (0.5 when runtime metadata is missing)."""
    n = len(catalog)
    out = np.full(n, 0.5, dtype=np.float32)
    max_rt_raw = (filters or {}).get("max_runtime")
    max_rt = float(max_rt_raw) if max_rt_raw else 0.0

    pos_rts = [
        item_runtime(catalog[id_to_idx[e["item_id"]]])
        for e in (state.get("labeled_events") or ())
        if e["label"] >= 0.6 and e["item_id"] in id_to_idx
    ]
    pos_rts = [r for r in pos_rts if r > 0]
    preferred = float(np.median(pos_rts)) if pos_rts else 130.0

    for i, m in enumerate(catalog):
        rt = item_runtime(m)
        if rt <= 0:
            continue
        if max_rt > 0 and rt > max_rt:
            out[i] = 0.0
        else:
            diff = (rt - preferred) / 55.0
            out[i] = float(math.exp(-0.5 * diff * diff))
    return out


def filter_recommendable_catalog(
    catalog: list[dict[str, Any]],
    today: date | str | None = None,
    *,
    min_year: int = MIN_RELEASE_YEAR,
) -> list[dict[str, Any]]:
    """Enforce global ``year >= 2000`` and ``is_released`` floor using ``recommender.py``."""
    out: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for m in catalog:
        if not isinstance(m, Mapping):
            continue
        mid = item_id(m)
        if mid <= 0 or mid in seen_ids:
            continue
        if not is_modern_release(m, min_year=min_year):
            continue
        if not is_released(m.get("release_date"), today):
            continue
        seen_ids.add(mid)
        out.append(dict(m))
    return out


def flatten_catalog_cache(raw: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Deduplicate all movie dicts stored inside ``.catalog_cache.json``."""
    found: dict[int, dict[str, Any]] = {}

    def _visit(node: Any) -> None:
        if isinstance(node, list):
            for el in node:
                if isinstance(el, Mapping) and item_id(el) > 0 and el.get("title"):
                    mid = item_id(el)
                    if mid not in found:
                        found[mid] = dict(el)
        elif isinstance(node, Mapping):
            if item_id(node) > 0 and node.get("title") and "release_date" in node:
                mid = item_id(node)
                if mid not in found:
                    found[mid] = dict(node)
                return
            for val in node.values():
                if isinstance(val, (list, dict)):
                    _visit(val)

    _visit(raw)
    return list(found.values())
