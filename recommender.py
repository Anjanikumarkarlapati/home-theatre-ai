"""Recommendation helpers: recency, diversity, and plain-language explanations.

The build (``generate_feed.py``) and the hub's client script both need the same three
ideas. Keeping them here as pure functions means they can be unit-tested without a
network, a model download, or a browser:

* **Freshness** — new releases matter, but the boost must decay so last month's
  premiere does not outrank a genuine classic forever.
* **Diversity** — Netflix's own ranker is only half the job; rows are optimised for
  relevance *and* diversity, or the rail becomes three near-identical thrillers.
* **Explanation** — a recommendation people can read ("New this week · 94% match")
  builds trust and gives the classifier feedback.

Everything takes an injectable ``today`` so tests are deterministic.
"""

from __future__ import annotations

import math
import re
from collections import Counter
from datetime import date, datetime, timezone
from typing import Any, Callable, Iterable, Mapping, Sequence

from recsys_contract import CONTRACT

__all__ = [
    "MIN_RELEASE_YEAR",
    "MIN_ENGLISH_YEAR",
    "parse_date",
    "movie_release_year",
    "is_modern_release",
    "is_released",
    "is_recommendable",
    "filter_modern_releases",
    "is_valid_english_year",
    "detect_catalog_outliers",
    "bayesian_quality",
    "build_tfidf_idf",
    "tfidf_cosine_similarity",
    "freshness_score",
    "is_new",
    "is_hidden_gem",
    "interleave_rail_by_language",
    "similarity",
    "diverse_pick",
    "mmr_rerank",
    "quality_score",
    "why_text",
    "rank_rail",
    "evaluate_catalog_model",
    "normalize_canonical_title",
    "canonical_entity_id",
    "dedupe_canonical_entities",
    "rank_surface",
]

DEFAULT_HALF_LIFE_DAYS = 30.0
DEFAULT_NEW_WINDOW_DAYS = 21
MIN_RELEASE_YEAR = int(CONTRACT.get("min_release_year", 2000))
MIN_ENGLISH_YEAR = MIN_RELEASE_YEAR  # backward-compatible alias
DEFAULT_DIRECTOR_CAP = int(CONTRACT.get("director_fatigue_cap_per_rail", 2))
_SURFACE_CONFIGS: Mapping[str, Any] = CONTRACT.get("surface_configs") or {}
DEFAULT_BAYES_PRIOR_M = 55.0
DEFAULT_BAYES_PRIOR_C = 6.6
DEFAULT_MMR_LAMBDA = 0.72


def _surface_cfg(surface: str) -> tuple[dict[str, float], int, int | None]:
    raw = _SURFACE_CONFIGS.get(surface)
    cfg = raw if isinstance(raw, Mapping) else {}
    raw_weights = cfg.get("weights") if isinstance(cfg.get("weights"), Mapping) else {}
    weights = {str(k): float(v) for k, v in raw_weights.items()}
    max_dir = int(cfg.get("max_per_director") or DEFAULT_DIRECTOR_CAP)
    raw_rt = cfg.get("strict_max_runtime")
    strict_rt = int(raw_rt) if isinstance(raw_rt, (int, float)) and int(raw_rt) > 0 else None
    return weights, max(1, max_dir), strict_rt
_YEAR_PREFIX_RE = re.compile(r"^(1[89]\d{2}|20\d{2}|2100)(?:\D|$)")


def movie_release_year(movie: Any) -> int | None:
    """Return 4-digit release year from ``release_date`` or ``year``, else None.

    Handles missing, empty, non-dict, numeric, date/datetime, and malformed values
    without raising.
    """
    if not isinstance(movie, Mapping):
        return None
    for field in ("primary_release_date", "release_date", "year"):
        val = movie.get(field)
        if val is None or val is False or val is True:
            continue
        if isinstance(val, datetime):
            yr = val.year
            return yr if 1888 <= yr <= 2100 else None
        if isinstance(val, date):
            yr = val.year
            return yr if 1888 <= yr <= 2100 else None
        if isinstance(val, (int, float)):
            if isinstance(val, float) and (math.isnan(val) or math.isinf(val)):
                continue
            yr = int(val)
            if 1888 <= yr <= 2100:
                return yr
            continue
        text = str(val).strip()
        if not text:
            continue
        match = _YEAR_PREFIX_RE.match(text)
        if match:
            yr = int(match.group(1))
            if 1888 <= yr <= 2100:
                return yr
    return None


def is_modern_release(movie: Any, min_year: int = MIN_RELEASE_YEAR) -> bool:
    """Return True iff ``movie`` has a valid release year >= ``min_year`` (all languages)."""
    yr = movie_release_year(movie)
    return yr is not None and yr >= int(min_year)


def filter_modern_releases(
    movies: Iterable[dict[str, Any]],
    min_year: int = MIN_RELEASE_YEAR,
) -> list[dict[str, Any]]:
    """Return only movies with a valid release year >= ``min_year`` across all languages."""
    return [m for m in (movies or ()) if isinstance(m, dict) and is_modern_release(m, min_year=min_year)]


def is_valid_english_year(movie: dict[str, Any], min_year: int = MIN_RELEASE_YEAR) -> bool:
    """Global ``year >= min_year`` guard across all languages (te, hi, en).

    Retains the historical name for backward compatibility with callers while
    enforcing the modern-release floor for every language.
    """
    return is_modern_release(movie, min_year=min_year)


def detect_catalog_outliers(
    movies: Iterable[dict[str, Any]],
    *,
    min_english_year: int = MIN_RELEASE_YEAR,
    min_year: int | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Segregate clean catalog titles from outliers (pre-2000 any language, bad ratings, dub leaks)."""
    floor = int(min_year if min_year is not None else min_english_year)
    clean: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for movie in movies:
        if not isinstance(movie, dict):
            rejected.append({"id": None, "title": "", "reason": "missing_id_or_title"})
            continue
        mid = movie.get("id")
        title = str(movie.get("title") or "").strip()
        if not mid or not title:
            rejected.append({"id": mid, "title": title, "reason": "missing_id_or_title"})
            continue
        lang = str(movie.get("lang_code") or movie.get("original_language") or "").lower()
        if not is_modern_release(movie, min_year=floor):
            rejected.append({"id": mid, "title": title, "reason": "pre_2000_release"})
            continue
        va = movie.get("vote_average")
        vc = movie.get("vote_count")
        if va is not None:
            try:
                va_f = float(va)
                vc_i = int(vc or 0)
            except (TypeError, ValueError):
                va_f, vc_i = -1.0, 0
            if va_f < 0.0 or va_f > 10.0 or (0 < vc_i < 3 and va_f >= 9.5):
                rejected.append({"id": mid, "title": title, "reason": "invalid_rating_outlier"})
                continue
        if lang == "te" and movie.get("is_dub"):
            rejected.append({"id": mid, "title": title, "reason": "language_dub_leak"})
            continue
        clean.append(movie)
    return clean, rejected


def bayesian_quality(
    vote_average: Any,
    vote_count: Any,
    *,
    prior_mean: float = DEFAULT_BAYES_PRIOR_C,
    min_votes: float = DEFAULT_BAYES_PRIOR_M,
) -> float:
    """Calibrated Bayesian rating: ``(v/(v+m))*R + (m/(v+m))*C``."""
    try:
        v = max(0.0, float(vote_count or 0.0))
    except (TypeError, ValueError):
        v = 0.0
    try:
        r = float(vote_average) if vote_average is not None else float(prior_mean)
    except (TypeError, ValueError):
        r = float(prior_mean)
    if math.isnan(r) or math.isinf(r):
        r = float(prior_mean)
    r = max(0.0, min(10.0, r))
    c = float(prior_mean)
    m = max(1.0, float(min_votes))
    if v <= 0.0:
        return round(c, 4)
    return round((v / (v + m)) * r + (m / (v + m)) * c, 4)


def parse_date(value: Any) -> date | None:
    """Parse ``YYYY-MM-DD`` (or a datetime) without raising."""
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, datetime):
        return value.date()
    text = str(value or "").strip()
    if len(text) < 10:
        return None
    head = text[:10]
    if head[4] != "-" or head[7] != "-":
        return None
    try:
        return date.fromisoformat(head)
    except ValueError:
        return None


def _today(today: date | str | None = None) -> date:
    parsed = parse_date(today) if today else None
    return parsed or datetime.now(timezone.utc).date()


def is_released(release_date: Any, today: date | str | None = None) -> bool:
    """Return True iff ``release_date`` parses to a real calendar date <= ``today``."""
    released = parse_date(release_date)
    if released is None:
        return False
    return released <= _today(today)


def is_recommendable(
    movie: dict[str, Any],
    today: date | str | None = None,
    *,
    min_year: int = MIN_RELEASE_YEAR,
) -> bool:
    """Return True iff ``movie`` is year >= ``min_year`` and already released (<= ``today``)."""
    if not isinstance(movie, Mapping):
        return False
    return is_modern_release(movie, min_year=min_year) and is_released(movie.get("release_date"), today)


def freshness_score(
    release_date: Any,
    today: date | str | None = None,
    half_life_days: float = DEFAULT_HALF_LIFE_DAYS,
) -> float:
    """Bounded 0..1 recency score for already-released titles.

    Same day = 1.0, one half-life old = 0.5, very old ≈ 0. Unreleased / future
    or invalid dates return 0.0 so upcoming titles never outrank released picks.
    """
    released = parse_date(release_date)
    if released is None:
        return 0.0
    age = (_today(today) - released).days
    if age < 0:
        return 0.0
    if age == 0:
        return 1.0
    if half_life_days <= 0:
        return 0.0
    return round(0.5 ** (age / float(half_life_days)), 4)


def is_new(
    release_date: Any,
    today: date | str | None = None,
    window_days: int = DEFAULT_NEW_WINDOW_DAYS,
) -> bool:
    """True when an already-released title is inside the 'Just Added' window."""
    released = parse_date(release_date)
    if released is None:
        return False
    age = (_today(today) - released).days
    return 0 <= age <= window_days


def is_hidden_gem(
    movie: dict[str, Any],
    popularity_cap: float,
    today: date | str | None = None,
    *,
    min_bayesian: float = 7.0,
) -> bool:
    """High quality, low noise: strong Bayesian score, modest popularity, past
    the new-release window. The cap comes from the caller (a pool percentile) so
    this gate stays a pure, offline-testable function."""
    if not is_released(movie.get("release_date"), today):
        return False
    social = movie.get("social") or {}
    bayesian = float(social.get("bayesian") or movie.get("vote_average") or 0.0)
    if bayesian < min_bayesian:
        return False
    if float(movie.get("popularity") or 0.0) > max(0.0, float(popularity_cap)):
        return False
    return not is_new(movie.get("release_date"), today)


_LEAD_ARTICLES = frozenset({"the", "a", "an"})


def lead_word(title_or_movie: str | dict[str, Any]) -> str:
    """Normalized leading content word of a title for sequel/franchise dedupe."""
    raw = str(title_or_movie.get("title") or "" if isinstance(title_or_movie, dict) else title_or_movie or "").strip().lower()
    if not raw:
        return ""
    tokens = [re.sub(r"[^a-z0-9]+", "", tok) for tok in re.split(r"[\s:\-–—]+", raw)]
    tokens = [t for t in tokens if t]
    if not tokens:
        return ""
    if tokens[0] in _LEAD_ARTICLES and len(tokens) > 1:
        return tokens[1]
    return tokens[0]


def _lead_word(movie: dict[str, Any]) -> str:
    """Back-compat wrapper around :func:`lead_word`."""
    return lead_word(movie)


def _split_people(value: Any, limit: int) -> list[str]:
    if not value:
        return []
    if isinstance(value, (list, tuple, set)):
        raw_items = [str(v) for v in value]
    else:
        raw_items = str(value).split(",")
    out: list[str] = []
    for item in raw_items:
        clean = item.strip().lower()
        if clean and clean not in out:
            out.append(clean)
            if len(out) >= limit:
                break
    return out


def _feature_weights(movie: Mapping[str, Any]) -> dict[str, float]:
    """Weighted bag-of-features: genres, moods, director, cast, and keywords."""
    feats: dict[str, float] = {}
    has_gids = False
    for genre in movie.get("genre_ids") or []:
        try:
            feats[f"g{int(genre)}"] = 1.2
            has_gids = True
        except (TypeError, ValueError):
            continue
    if not has_gids:
        for genre_name in movie.get("genres") or []:
            gn = str(genre_name or "").strip().lower()
            if gn:
                feats[f"gn:{gn}"] = 1.2
    for mood in movie.get("moods") or []:
        m = str(mood or "").strip().lower()
        if m:
            feats[f"m{m}"] = 1.3
    for dname in _split_people(movie.get("director"), 3):
        feats[f"d:{dname}"] = 1.5
    for cname in _split_people(movie.get("cast"), 5):
        feats[f"c:{cname}"] = 1.0
    for kw in _split_people(movie.get("keywords"), 10):
        feats[f"k:{kw}"] = 0.9
    return feats


def _tags(movie: dict[str, Any]) -> set[str]:
    return set(_feature_weights(movie).keys())


def build_tfidf_idf(movies: Iterable[Mapping[str, Any]]) -> dict[str, float]:
    """Compute smoothed IDF weights across a movie corpus for TF-IDF cosine similarity."""
    df: Counter[str] = Counter()
    n_docs = 0
    for movie in movies or ():
        if not isinstance(movie, Mapping):
            continue
        n_docs += 1
        df.update(_feature_weights(movie).keys())
    if n_docs == 0:
        return {}
    return {tok: math.log((n_docs + 1.0) / (count + 1.0)) + 1.0 for tok, count in df.items()}


def _tfidf_vector(movie: Mapping[str, Any], idf: Mapping[str, float] | None = None) -> dict[str, float]:
    raw = _feature_weights(movie)
    if not idf:
        return raw
    return {tok: weight * float(idf.get(tok, 1.0)) for tok, weight in raw.items()}


def _cosine_from_vectors(left: Mapping[str, float], right: Mapping[str, float]) -> float:
    if not left or not right:
        return 0.0
    if len(left) > len(right):
        left, right = right, left
    dot = sum(val * right[k] for k, val in left.items() if k in right)
    if dot <= 0.0:
        return 0.0
    norm_l = math.sqrt(sum(v * v for v in left.values()))
    norm_r = math.sqrt(sum(v * v for v in right.values()))
    if norm_l <= 0.0 or norm_r <= 0.0:
        return 0.0
    return round(min(1.0, max(0.0, dot / (norm_l * norm_r))), 6)


def tfidf_cosine_similarity(
    a: Mapping[str, Any],
    b: Mapping[str, Any],
    idf: Mapping[str, float] | None = None,
    *,
    include_lead: bool = False,
) -> float:
    """TF-IDF-style weighted cosine similarity over genres, moods, director, cast, keywords."""
    base = _cosine_from_vectors(_tfidf_vector(a, idf), _tfidf_vector(b, idf))
    if include_lead:
        la, lb = _lead_word(dict(a)), _lead_word(dict(b))
        if la and la == lb:
            return max(base, 0.85)
    return base


def similarity(
    a: dict[str, Any],
    b: dict[str, Any],
    *,
    include_lead: bool = False,
    idf: Mapping[str, float] | None = None,
) -> float:
    """Similarity over genres, moods, director, cast, and keywords (0 = unrelated, 1 = identical)."""
    if idf is not None:
        return tfidf_cosine_similarity(a, b, idf=idf, include_lead=include_lead)
    left, right = _tags(a), _tags(b)
    base = (len(left & right) / len(left | right)) if (left and right) else 0.0
    if include_lead:
        la, lb = _lead_word(a), _lead_word(b)
        if la and la == lb:
            return max(base, 0.85)
    return base


def _primary_key(movie: dict[str, Any]) -> str:
    moods = movie.get("moods") or []
    if moods:
        return f"m{moods[0]}"
    genres = movie.get("genre_ids") or []
    if genres:
        return f"g{genres[0]}"
    return "unknown"


def _coerce_soft_penalties(
    soft_penalize_ids: Iterable[int] | Mapping[int, float] | None,
    default_penalty: float,
) -> dict[int, float]:
    if not soft_penalize_ids:
        return {}
    if isinstance(soft_penalize_ids, Mapping):
        return {int(k): float(v) for k, v in soft_penalize_ids.items() if k is not None}
    return {int(mid): float(default_penalty) for mid in soft_penalize_ids if mid is not None}


def diverse_pick(
    items: Iterable[dict[str, Any]],
    limit: int | None = None,
    *,
    score_fn: Callable[[dict[str, Any]], float],
    similarity_fn: Callable[[dict[str, Any], dict[str, Any]], float] = similarity,
    penalty: float = 0.6,
    max_run: int = 2,
    exclude_ids: Iterable[int] | None = None,
    soft_penalize_ids: Iterable[int] | Mapping[int, float] | None = None,
    soft_penalty: float = 2.5,
    dedupe_lead_words: bool = False,
    lead_word_penalty: float = 1000.0,
) -> list[dict[str, Any]]:
    """Greedy MMR-lite picker with a hard run cap and optional ID/franchise dedupe.

    Each step takes the highest ``score - penalty * max_similarity_to_picked`` item,
    never allowing more than ``max_run`` consecutive picks that share a primary
    mood/genre while an alternative exists. Optionally excludes ``exclude_ids``,
    soft-penalizes ``soft_penalize_ids``, and defers repeated lead title words
    (sequel/franchise clusters) when ``dedupe_lead_words=True``.
    """
    exclude_set = {int(x) for x in exclude_ids if x is not None} if exclude_ids else set()
    soft_map = _coerce_soft_penalties(soft_penalize_ids, soft_penalty)
    pool = [
        m for m in items
        if not (exclude_set and m.get("id") is not None and int(m["id"]) in exclude_set)
    ]
    target = len(pool) if limit is None else max(0, min(int(limit), len(pool)))
    picked: list[dict[str, Any]] = []
    run_keys: list[str] = []
    seen_leads: dict[str, int] = {}

    while pool and len(picked) < target:
        best_index = 0
        best_value = float("-inf")
        for index, cand in enumerate(pool):
            value = float(score_fn(cand))
            if picked:
                value -= penalty * max(similarity_fn(cand, prior) for prior in picked)
            mid = cand.get("id")
            if soft_map and mid is not None:
                value -= soft_map.get(int(mid), 0.0)
            if dedupe_lead_words:
                lead = _lead_word(cand)
                if lead and seen_leads.get(lead, 0) > 0:
                    value -= lead_word_penalty * seen_leads[lead]
            key = _primary_key(cand)
            if len(picked) >= max_run and all(k == key for k in run_keys[-max_run:]):
                value -= 1e6
            if value > best_value:
                best_value = value
                best_index = index
        chosen = pool.pop(best_index)
        picked.append(chosen)
        run_keys.append(_primary_key(chosen))
        if dedupe_lead_words:
            chosen_lead = _lead_word(chosen)
            if chosen_lead:
                seen_leads[chosen_lead] = seen_leads.get(chosen_lead, 0) + 1

    return picked


def mmr_rerank(
    candidates: Iterable[dict[str, Any]],
    lambda_param: float = DEFAULT_MMR_LAMBDA,
    limit: int | None = None,
    *,
    score_fn: Callable[[dict[str, Any]], float] | None = None,
    similarity_fn: Callable[[dict[str, Any], dict[str, Any]], float] | None = None,
    today: date | str | None = None,
    exclude_ids: Iterable[int] | None = None,
    soft_penalize_ids: Iterable[int] | Mapping[int, float] | None = None,
    soft_penalty: float = 0.25,
    dedupe_lead_words: bool = True,
    max_run: int = 2,
) -> list[dict[str, Any]]:
    """Maximal Marginal Relevance (MMR) diversity reranker.

    Maximizes ``lambda * norm_rel(d) - (1 - lambda) * max_{s in S} sim(d, s)``
    with scale-invariant normalized relevance scores, corpus TF-IDF cosine
    similarity by default, franchise lead-word clustering suppression, and a
    primary mood/genre run cap.
    """
    exclude_set = {int(x) for x in exclude_ids if x is not None} if exclude_ids else set()
    soft_map = _coerce_soft_penalties(soft_penalize_ids, soft_penalty)
    pool = [
        m for m in (candidates or ())
        if isinstance(m, dict)
        and not (exclude_set and m.get("id") is not None and int(m["id"]) in exclude_set)
    ]
    if not pool:
        return []
    target = len(pool) if limit is None else max(0, min(int(limit), len(pool)))
    if target == 0:
        return []

    lam = min(1.0, max(0.0, float(lambda_param)))
    scorer = score_fn or (lambda movie: quality_score(movie, today))
    raw_scores = [float(scorer(m)) for m in pool]
    lo, hi = min(raw_scores), max(raw_scores)
    span = hi - lo

    if similarity_fn is None:
        idf = build_tfidf_idf(pool)
        vectors = [_tfidf_vector(m, idf) for m in pool]
        leads = [_lead_word(m) for m in pool]

        def pair_sim(i: int, j: int) -> float:
            base = _cosine_from_vectors(vectors[i], vectors[j])
            if dedupe_lead_words and leads[i] and leads[i] == leads[j]:
                return max(base, 0.85)
            return base
    else:
        leads = [_lead_word(m) for m in pool]

        def pair_sim(i: int, j: int) -> float:
            return float(similarity_fn(pool[i], pool[j]))

    norm_rel = [((s - lo) / span) if span > 1e-9 else 1.0 for s in raw_scores]
    primary_keys = [_primary_key(m) for m in pool]
    soft_penalties = [
        soft_map.get(int(m["id"]), 0.0) if (soft_map and m.get("id") is not None) else 0.0
        for m in pool
    ]
    max_sim_to_picked = [0.0] * len(pool)
    remaining = list(range(len(pool)))
    picked_idx: list[int] = []
    run_keys: list[str] = []
    seen_leads: dict[str, int] = {}

    while remaining and len(picked_idx) < target:
        best_pos = 0
        best_val = float("-inf")
        check_run = len(picked_idx) >= max_run
        blocked_key = run_keys[-1] if (check_run and all(k == run_keys[-1] for k in run_keys[-max_run:])) else None
        for pos, idx in enumerate(remaining):
            value = lam * norm_rel[idx] - (1.0 - lam) * max_sim_to_picked[idx] - soft_penalties[idx]
            if dedupe_lead_words:
                lead = leads[idx]
                if lead:
                    cnt = seen_leads.get(lead, 0)
                    if cnt > 0:
                        value -= 0.45 * cnt
            if blocked_key is not None and primary_keys[idx] == blocked_key:
                value -= 1e3
            if value > best_val:
                best_val = value
                best_pos = pos
        chosen = remaining.pop(best_pos)
        picked_idx.append(chosen)
        run_keys.append(primary_keys[chosen])
        if dedupe_lead_words and leads[chosen]:
            seen_leads[leads[chosen]] = seen_leads.get(leads[chosen], 0) + 1
        # Incrementally update max similarity against the newly chosen item (O(N) per pick instead of O(K*N))
        if remaining and len(picked_idx) < target:
            for idx in remaining:
                sim_val = pair_sim(idx, chosen)
                if sim_val > max_sim_to_picked[idx]:
                    max_sim_to_picked[idx] = sim_val

    return [pool[i] for i in picked_idx]


def quality_score(
    movie: dict[str, Any],
    today: date | str | None = None,
    *,
    seed_boost: float = 0.0,
    prior_mean: float = DEFAULT_BAYES_PRIOR_C,
    min_votes: float = DEFAULT_BAYES_PRIOR_M,
) -> float:
    """Blend calibrated Bayesian quality, social word-of-mouth, popularity, and freshness.

    Deliberately mirrors the weights in ``generate_feed._rank_score`` plus a
    bounded freshness term, so build-time and client-time ranking agree.
    """
    social = movie.get("social") or {}
    if social.get("bayesian") is not None:
        bayesian = float(social["bayesian"])
    elif movie.get("vote_count") is not None:
        bayesian = bayesian_quality(
            movie.get("vote_average"),
            movie.get("vote_count"),
            prior_mean=prior_mean,
            min_votes=min_votes,
        )
    else:
        bayesian = float(movie.get("vote_average") or 0.0)
    popularity = float(movie.get("popularity") or 0.0)
    fresh = freshness_score(movie.get("release_date"), today)
    buzz_source = str(social.get("buzz_source") or "none").lower()
    real_mentions = max(0, int(social.get("real_buzz_mentions") or 0))
    # Only reward verified/curated buzz; never double-count synthetic formula social_score.
    real_buzz_boost = (
        min(real_mentions * 0.12, 0.9) + (0.25 if buzz_source in ("curated", "reddit") else 0.0)
    )
    return round(
        (bayesian * 1.35)
        + real_buzz_boost
        + min(popularity * 0.025, 1.4)
        + (fresh * 1.6)
        + seed_boost,
        3,
    )


def why_text(movie: dict[str, Any], today: date | str | None = None, max_len: int = 88) -> str:
    """Short, human-readable reason for recommending this title without duplicating match %."""
    reasons: list[str] = []
    if is_new(movie.get("release_date"), today):
        reasons.append("New this week")
    elif freshness_score(movie.get("release_date"), today) >= 0.9:
        reasons.append("Just added")

    social = movie.get("social") or {}
    badge = str(social.get("badge") or "").strip()
    if badge and len(reasons) < 2:
        reasons.append(badge)

    edge = int(movie.get("edge_score") or 0)
    if edge >= 82 and len(reasons) < 3:
        reasons.append(f"{edge} edge")

    platform = str((movie.get("ott_pick") or {}).get("platform") or "").strip()
    slot_cap = 2 if platform else 3

    genres = movie.get("genres") or []
    primary_genre = str(genres[0]).strip() if genres else ""
    if primary_genre and len(reasons) < slot_cap and primary_genre.lower() not in (badge.lower() if badge else ""):
        reasons.append(primary_genre)

    director = str(movie.get("director") or "").split(",")[0].strip()
    if director and len(director) <= 24 and len(reasons) < slot_cap:
        reasons.append(f"dir. {director}")

    if not reasons:
        moods = movie.get("moods") or []
        if moods:
            reasons.append(str(moods[0]).replace("_", " ").title())

    if platform and len(reasons) < 3:
        reasons.append(f"on {platform}")

    text = ", ".join(reasons)
    if not text:
        text = "Verified pick for this mood"
    return text[:max_len]


def rank_rail(
    items: Sequence[dict[str, Any]],
    limit: int | None = None,
    *,
    today: date | str | None = None,
    score_fn: Callable[[dict[str, Any]], float] | None = None,
    penalty: float = 0.6,
    exclude_ids: Iterable[int] | None = None,
    soft_penalize_ids: Iterable[int] | Mapping[int, float] | None = None,
    soft_penalty: float = 2.5,
    dedupe_lead_words: bool = False,
) -> list[dict[str, Any]]:
    """Relevance + diversity ordering for one rail."""
    scorer = score_fn or (lambda movie: quality_score(movie, today))
    return diverse_pick(
        items,
        limit,
        score_fn=scorer,
        penalty=penalty,
        exclude_ids=exclude_ids,
        soft_penalize_ids=soft_penalize_ids,
        soft_penalty=soft_penalty,
        dedupe_lead_words=dedupe_lead_words,
    )


def interleave_rail_by_language(
    items: Sequence[dict[str, Any]],
    limit: int | None = None,
    *,
    bucket_fn: Callable[[dict[str, Any]], str],
    score_fn: Callable[[dict[str, Any]], float] | None = None,
    today: date | str | None = None,
    per_bucket: int = 12,
    order: Sequence[str] = ("te", "hi", "en"),
    penalty: float = 0.5,
    exclude_ids: Iterable[int] | None = None,
    soft_penalize_ids: Iterable[int] | Mapping[int, float] | None = None,
    soft_penalty: float = 2.5,
    dedupe_lead_words: bool = False,
) -> list[dict[str, Any]]:
    """Rank each language bucket, then round-robin them (Telugu first).

    A single-language rail keeps its ranking; a mixed rail never lets one
    language crowd out the others, so it stays populated under any language
    filter. Items whose ``bucket_fn`` returns something outside ``order``
    (dubs, unknown languages) are dropped.
    """
    scorer = score_fn or (lambda movie: quality_score(movie, today))
    buckets: dict[str, list[dict[str, Any]]] = {key: [] for key in order}
    for m in items:
        key = bucket_fn(m)
        if key in buckets:
            buckets[key].append(m)
    ranked = {
        key: diverse_pick(
            values,
            per_bucket,
            score_fn=scorer,
            penalty=penalty,
            exclude_ids=exclude_ids,
            soft_penalize_ids=soft_penalize_ids,
            soft_penalty=soft_penalty,
            dedupe_lead_words=dedupe_lead_words,
        )
        for key, values in buckets.items()
    }
    target = len(list(items)) if limit is None else max(0, int(limit))
    out: list[dict[str, Any]] = []
    depth = max((len(values) for values in ranked.values()), default=0)
    for index in range(depth):
        for key in order:
            values = ranked[key]
            if index < len(values):
                out.append(values[index])
                if len(out) >= target:
                    return out
    return out


def _movie_lang_code(movie: Mapping[str, Any]) -> str:
    return str(movie.get("lang_code") or movie.get("original_language") or "unknown").strip().lower() or "unknown"


def _movie_genre_keys(movie: Mapping[str, Any]) -> set[str]:
    keys: set[str] = set()
    for gid in movie.get("genre_ids") or []:
        try:
            keys.add(f"g{int(gid)}")
        except (TypeError, ValueError):
            continue
    if not keys:
        for name in movie.get("genres") or []:
            clean = str(name or "").strip().lower()
            if clean:
                keys.add(f"gn:{clean}")
    return keys


def _dcg(relevances: Sequence[float], k: int) -> float:
    total = 0.0
    for rank_idx, rel in enumerate(relevances[:k]):
        if rel > 0.0:
            total += (2.0**rel - 1.0) / math.log2(rank_idx + 2.0)
    return total


def _list_diversity(items: Sequence[Mapping[str, Any]], idf: Mapping[str, float]) -> float:
    if len(items) < 2:
        return 0.0
    vecs = [_tfidf_vector(m, idf) for m in items]
    total = 0.0
    pairs = 0
    for i in range(len(vecs)):
        for j in range(i + 1, len(vecs)):
            total += 1.0 - _cosine_from_vectors(vecs[i], vecs[j])
            pairs += 1
    return round(total / pairs, 4) if pairs else 0.0


def evaluate_catalog_model(
    movies: Iterable[dict[str, Any]],
    *,
    today: date | str | None = None,
    k: int = 10,
    lambda_param: float = DEFAULT_MMR_LAMBDA,
    min_year: int = MIN_RELEASE_YEAR,
    max_eval_anchors: int = 60,
) -> dict[str, Any]:
    """Offline evaluation harness for catalog quality, fairness, and recommendation ranking.

    Computes:
    * ``ndcg_at_10``: leave-one-out proxy-relevance NDCG@10 using calibrated Bayesian
      quality, freshness decay, and TF-IDF cosine similarity.
    * ``genre_coverage``: fraction of catalog genres covered by the recommended MMR slate.
    * ``language_balance``: share per language code (plus entropy & counts).
    * ``diversity_score``: Intra-List Diversity (1 - avg pairwise TF-IDF cosine) of top-k MMR.
    * ``pre_2000_count``: count of titles with release year < ``min_year`` across ALL languages.
    * ``outlier_count``: rejected titles from ``detect_catalog_outliers``.
    """
    dedup: dict[str, dict[str, Any]] = {}
    anon: list[dict[str, Any]] = []
    for m in movies or ():
        if not isinstance(m, dict):
            continue
        mid = m.get("id")
        if mid is not None and mid != 0:
            key = str(mid)
            prev = dedup.get(key)
            if prev is None or len(_feature_weights(m)) > len(_feature_weights(prev)):
                dedup[key] = m
        else:
            anon.append(m)
    unique = [*dedup.values(), *anon]
    total = len(unique)
    if total == 0:
        return {
            "total_movies": 0,
            "ndcg_at_10": 0.0,
            "mmr_ndcg_at_10": 0.0,
            "genre_coverage": 0.0,
            "genre_coverage_count": 0,
            "total_genres": 0,
            "language_balance": {},
            "language_counts": {},
            "language_entropy": 0.0,
            "diversity_score": 0.0,
            "raw_diversity_score": 0.0,
            "mmr_diversity_lift": 0.0,
            "pre_2000_count": 0,
            "missing_year_count": 0,
            "outlier_count": 0,
            "catalog_mean_rating": DEFAULT_BAYES_PRIOR_C,
            "modern_ratio": 0.0,
            "passed": False,
        }

    pre_2000_count = 0
    missing_year_count = 0
    lang_counts: Counter[str] = Counter()
    all_genres: set[str] = set()
    valid_votes: list[float] = []

    for m in unique:
        yr = movie_release_year(m)
        if yr is None:
            missing_year_count += 1
        elif yr < int(min_year):
            pre_2000_count += 1
        lang_counts[_movie_lang_code(m)] += 1
        all_genres.update(_movie_genre_keys(m))
        va = m.get("vote_average")
        vc = m.get("vote_count")
        try:
            va_f = float(va) if va is not None else 0.0
            vc_i = int(vc or 0)
            if 0.0 < va_f <= 10.0 and vc_i >= 5:
                valid_votes.append(va_f)
        except (TypeError, ValueError):
            continue

    catalog_mean = round(sum(valid_votes) / len(valid_votes), 3) if valid_votes else DEFAULT_BAYES_PRIOR_C
    clean, rejected = detect_catalog_outliers(unique, min_year=min_year)
    outlier_count = len(rejected)

    pool = clean if clean else filter_modern_releases(unique, min_year=min_year)
    idf = build_tfidf_idf(pool)
    scorer = lambda m: quality_score(m, today=today, prior_mean=catalog_mean)

    # Top-k relevance vs top-k MMR diversity
    k_eff = max(1, min(int(k), len(pool))) if pool else 0
    raw_ranked = sorted(pool, key=scorer, reverse=True)
    raw_top = raw_ranked[:k_eff]
    mmr_top = mmr_rerank(pool, lambda_param=lambda_param, limit=k_eff, score_fn=scorer, today=today)
    slate_limit = min(len(pool), max(k_eff * 3, 30))
    mmr_slate = mmr_rerank(pool, lambda_param=lambda_param, limit=slate_limit, score_fn=scorer, today=today)

    raw_div = _list_diversity(raw_top, idf)
    mmr_div = _list_diversity(mmr_top, idf)

    covered_genres: set[str] = set()
    for m in mmr_slate:
        covered_genres.update(_movie_genre_keys(m))
    genre_coverage = round(len(covered_genres) / len(all_genres), 4) if all_genres else 0.0

    language_balance = {lang: round(count / total, 4) for lang, count in sorted(lang_counts.items())}
    if len(lang_counts) > 1:
        entropy = -sum((c / total) * math.log2(c / total) for c in lang_counts.values() if c > 0)
        lang_entropy = round(entropy / math.log2(len(lang_counts)), 4)
    else:
        lang_entropy = 0.0

    # Deterministic leave-one-out proxy-relevance NDCG@10 across stratified anchors
    ndcg_scores: list[float] = []
    mmr_ndcg_scores: list[float] = []
    if len(pool) >= 2:
        vectors = [_tfidf_vector(m, idf) for m in pool]
        q_scores = [scorer(m) for m in pool]
        q_lo, q_hi = min(q_scores), max(q_scores)
        q_span = q_hi - q_lo
        norm_q = [((s - q_lo) / q_span) if q_span > 1e-9 else 0.5 for s in q_scores]
        langs = [_movie_lang_code(m) for m in pool]
        genres = [_movie_genre_keys(m) for m in pool]
        moods = [set(str(x).lower() for x in (m.get("moods") or [])) for m in pool]

        step = max(1, len(pool) // max(1, max_eval_anchors))
        anchor_indices = list(range(0, len(pool), step))[:max_eval_anchors]
        # Cap candidate scoring pool deterministically on very large catalogs for speed
        cand_pool_indices = list(range(len(pool)))
        if len(cand_pool_indices) > 250:
            ranked_idx = sorted(cand_pool_indices, key=lambda idx: q_scores[idx], reverse=True)
            cand_pool_indices = ranked_idx[:250]

        for a_idx in anchor_indices:
            cands = [i for i in cand_pool_indices if i != a_idx]
            if not cands:
                continue
            rels: dict[int, float] = {}
            preds: dict[int, float] = {}
            a_vec = vectors[a_idx]
            a_lang = langs[a_idx]
            a_genres = genres[a_idx]
            a_moods = moods[a_idx]

            for c_idx in cands:
                cos_sim = _cosine_from_vectors(a_vec, vectors[c_idx])
                preds[c_idx] = 0.65 * cos_sim + 0.35 * norm_q[c_idx]
                g_ov = (len(a_genres & genres[c_idx]) / len(a_genres | genres[c_idx])) if (a_genres and genres[c_idx]) else 0.0
                m_ov = (len(a_moods & moods[c_idx]) / len(a_moods | moods[c_idx])) if (a_moods and moods[c_idx]) else 0.0
                same_lang = 0.25 if (a_lang == langs[c_idx] and a_lang != "unknown") else 0.0
                rels[c_idx] = min(3.0, 1.5 * g_ov + 1.0 * m_ov + same_lang + 0.25 * norm_q[c_idx])

            top_pred = sorted(cands, key=lambda idx: preds[idx], reverse=True)[:k_eff]
            ideal = sorted((rels[idx] for idx in cands), reverse=True)[:k_eff]
            idcg = _dcg(ideal, k_eff)
            if idcg <= 0.0:
                continue
            ndcg_scores.append(_dcg([rels[idx] for idx in top_pred], k_eff) / idcg)

            # Evaluate MMR rerank over the top 25 predicted candidates for this anchor
            short_list = sorted(cands, key=lambda idx: preds[idx], reverse=True)[: max(k_eff * 2, 20)]
            mmr_pick_objs = mmr_rerank(
                [pool[idx] for idx in short_list],
                lambda_param=lambda_param,
                limit=k_eff,
                score_fn=lambda obj, _map={id(pool[idx]): preds[idx] for idx in short_list}: _map[id(obj)],
                today=today,
            )
            obj_to_idx = {id(pool[idx]): idx for idx in short_list}
            mmr_rels = [rels[obj_to_idx[id(obj)]] for obj in mmr_pick_objs]
            mmr_ndcg_scores.append(_dcg(mmr_rels, k_eff) / idcg)

    ndcg_at_10 = round(sum(ndcg_scores) / len(ndcg_scores), 4) if ndcg_scores else 0.0
    mmr_ndcg_at_10 = round(sum(mmr_ndcg_scores) / len(mmr_ndcg_scores), 4) if mmr_ndcg_scores else 0.0
    modern_count = total - pre_2000_count - missing_year_count
    modern_ratio = round(modern_count / total, 4) if total else 0.0
    passed = (
        pre_2000_count == 0
        and missing_year_count == 0
        and outlier_count == 0
        and (mmr_div >= 0.35 or len(pool) < 2)
        and (genre_coverage >= 0.5 or len(all_genres) <= 1)
    )

    return {
        "total_movies": total,
        "ndcg_at_10": ndcg_at_10,
        "mmr_ndcg_at_10": mmr_ndcg_at_10,
        "genre_coverage": genre_coverage,
        "genre_coverage_count": len(covered_genres),
        "total_genres": len(all_genres),
        "language_balance": language_balance,
        "language_counts": dict(sorted(lang_counts.items())),
        "language_entropy": lang_entropy,
        "diversity_score": mmr_div,
        "raw_diversity_score": raw_div,
        "mmr_diversity_lift": round(mmr_div - raw_div, 4),
        "pre_2000_count": pre_2000_count,
        "missing_year_count": missing_year_count,
        "outlier_count": outlier_count,
        "catalog_mean_rating": catalog_mean,
        "modern_ratio": modern_ratio,
        "mode": "fixture_only",
        "passed": passed,
    }


# ---------------------------------------------------------------------------
# Stage 0 Few-Shot Hybrid Engine (RRF + Max-Sim + Cholesky-LinUCB + Cal. MMR)
# ---------------------------------------------------------------------------

FEATURE_DIM = 36
_GENRE_SLOTS: tuple[frozenset[str], ...] = (
    frozenset({"action", "adventure"}),
    frozenset({"thriller", "crime", "mystery"}),
    frozenset({"comedy", "family", "romance"}),
    frozenset({"sci-fi", "fantasy"}),
    frozenset({"horror"}),
)
_MOOD_SLOTS: tuple[str, ...] = ("thriller", "comedy", "family", "romance", "horror")


def compute_decay_weight(age_days: float, kind: str = "explicit") -> float:
    """Dual-timescale exponential recency decay (180d explicit / 21d implicit)."""
    age = max(0.0, float(age_days or 0.0))
    if kind == "implicit":
        return float(max(0.35, 0.5 ** (age / 21.0)))
    return float(max(0.55, 0.5 ** (age / 180.0)))


def rrf_fuse(rankings: list[list[int]], k: int = 60, top_n: int = 120) -> list[int]:
    """Reciprocal Rank Fusion across heterogeneous retrieval arms."""
    scores: dict[int, float] = {}
    for arm in rankings:
        seen_in_arm: set[int] = set()
        for rank, mid in enumerate(arm, start=1):
            m = int(mid)
            if not m or m in seen_in_arm:
                continue
            seen_in_arm.add(m)
            scores[m] = scores.get(m, 0.0) + 1.0 / (k + rank)
    ordered = sorted(scores.items(), key=lambda kv: (-kv[1], kv[0]))
    return [mid for mid, _ in ordered[:top_n]]


def _item_genre_set(item: dict[str, Any]) -> set[str]:
    return {str(g).strip().lower() for g in (item.get("genres") or []) if str(g).strip()}


def _item_mood_set(item: dict[str, Any]) -> set[str]:
    return {str(m).strip().lower() for m in (item.get("moods") or []) if str(m).strip()}


def _item_year(item: dict[str, Any]) -> int:
    yr = str(item.get("year") or item.get("release_date") or "")[:4]
    return int(yr) if yr.isdigit() else 0


def _metadata_similarity(a: dict[str, Any], b: dict[str, Any], emb_map: dict[int, Any] | None = None) -> float:
    """Bounded 0..1 similarity fusing frozen embeddings (when available) with structured metadata."""
    g_a, g_b = _item_genre_set(a), _item_genre_set(b)
    g_jacc = len(g_a & g_b) / len(g_a | g_b) if (g_a and g_b) else 0.0
    m_a, m_b = _item_mood_set(a), _item_mood_set(b)
    m_jacc = len(m_a & m_b) / len(m_a | m_b) if (m_a and m_b) else 0.0
    d_a = set(_split_people(a.get("director"), 2))
    d_b = set(_split_people(b.get("director"), 2))
    d_hit = 1.0 if (d_a and d_b and (d_a & d_b)) else 0.0
    c_a = set(_split_people(a.get("cast"), 4))
    c_b = set(_split_people(b.get("cast"), 4))
    c_hit = min(1.0, len(c_a & c_b) / 2.0) if (c_a and c_b) else 0.0
    lang_hit = 1.0 if str(a.get("lang_code") or a.get("original_language") or "").lower() == str(b.get("lang_code") or b.get("original_language") or "").lower() else 0.0
    meta_sim = 0.36 * g_jacc + 0.30 * m_jacc + 0.14 * d_hit + 0.10 * c_hit + 0.10 * lang_hit
    if emb_map:
        va = emb_map.get(int(a.get("id") or 0))
        vb = emb_map.get(int(b.get("id") or 0))
        if va is not None and vb is not None:
            import numpy as np

            cos = float(np.dot(va, vb))
            return float(max(0.0, min(1.0, 0.55 * ((cos + 1.0) * 0.5) + 0.45 * meta_sim)))
    return float(max(0.0, min(1.0, meta_sim)))


def build_profile_context(
    *,
    ratings: dict[int, tuple[int, float]],
    likes: set[int],
    watched: set[int],
    ignored: set[int],
    item_by_id: dict[int, dict[str, Any]],
    launches: dict[str, int] | None = None,
    emb_map: dict[int, Any] | None = None,
    today: date | str | None = None,
    min_year: int = MIN_RELEASE_YEAR,
) -> dict[str, Any]:
    """Build multi-modal single-profile taste context preserving eclectic positive & hard negative anchors."""
    ref_day = _today(today)
    pos_anchors: list[tuple[dict[str, Any], float]] = []
    neg_anchors: list[tuple[dict[str, Any], float]] = []
    genre_w: dict[str, float] = {}
    mood_w: dict[str, float] = {}
    lang_w: dict[str, float] = {}
    dir_w: dict[str, float] = {}
    cast_w: dict[str, float] = {}
    kw_w: dict[str, float] = {}
    dec_w: dict[int, float] = {}
    rt_samples: list[float] = []

    def _accum(item: dict[str, Any], signed_w: float) -> None:
        for g in _item_genre_set(item):
            genre_w[g] = genre_w.get(g, 0.0) + signed_w
        for m in _item_mood_set(item):
            mood_w[m] = mood_w.get(m, 0.0) + signed_w
        lc = str(item.get("lang_code") or item.get("original_language") or "").lower()
        if lc:
            lang_w[lc] = lang_w.get(lc, 0.0) + signed_w
        for d in _split_people(item.get("director"), 2):
            dir_w[d] = dir_w.get(d, 0.0) + signed_w
        for c in _split_people(item.get("cast"), 4):
            cast_w[c] = cast_w.get(c, 0.0) + signed_w
        for kw in (item.get("keywords") or []):
            k = str(kw).strip().lower()
            if k:
                kw_w[k] = kw_w.get(k, 0.0) + signed_w
        yr = _item_year(item)
        if yr >= 2000:
            dec = (yr // 10) * 10
            dec_w[dec] = dec_w.get(dec, 0.0) + signed_w
        if signed_w > 0 and isinstance(item.get("runtime"), (int, float)) and item["runtime"] > 0:
            rt_samples.append(float(item["runtime"]))

    rated_ids = set(ratings.keys())
    for mid, (stars, age_days) in ratings.items():
        item = item_by_id.get(int(mid))
        if not item or not is_released(item.get("release_date"), ref_day):
            continue
        dw = compute_decay_weight(age_days, "explicit")
        if stars >= 4:
            sw = (1.5 if stars == 5 else 1.1) * dw
            pos_anchors.append((item, sw))
            _accum(item, sw)
        elif stars == 3:
            _accum(item, 0.25 * dw)
        elif stars <= 2:
            sw = (-1.4 if stars == 1 else -1.0) * dw
            neg_anchors.append((item, abs(sw)))
            _accum(item, sw)

    for mid in likes:
        if mid in rated_ids and ratings[mid][0] <= 2:
            continue
        item = item_by_id.get(int(mid))
        if not item or not is_released(item.get("release_date"), ref_day):
            continue
        sw = 1.2 * compute_decay_weight(0.0, "implicit")
        pos_anchors.append((item, sw))
        _accum(item, sw)

    for mid in watched:
        if mid in rated_ids and ratings[mid][0] <= 2:
            continue
        if mid in likes:
            continue
        item = item_by_id.get(int(mid))
        if not item or not is_released(item.get("release_date"), ref_day):
            continue
        sw = 0.75 * compute_decay_weight(0.0, "implicit")
        pos_anchors.append((item, sw))
        _accum(item, sw)

    for mid in ignored:
        if mid in rated_ids and ratings[mid][0] >= 3:
            continue
        item = item_by_id.get(int(mid))
        if not item or not is_released(item.get("release_date"), ref_day):
            continue
        neg_anchors.append((item, 0.85))
        _accum(item, -0.85)

    top_plat = ""
    if launches:
        top_plat = max(launches.items(), key=lambda kv: kv[1])[0]

    return {
        "pos_anchors": pos_anchors,
        "neg_anchors": neg_anchors,
        "has_personal_anchors": bool(pos_anchors),
        "genre_w": genre_w,
        "mood_w": mood_w,
        "lang_w": lang_w,
        "dir_w": dir_w,
        "cast_w": cast_w,
        "kw_w": kw_w,
        "dec_w": dec_w,
        "runtime_pref": (sum(rt_samples) / len(rt_samples)) if rt_samples else 0.0,
        "top_platform": top_plat,
        "emb_map": emb_map,
        "today": ref_day,
        "min_year": int(min_year),
    }


def build_feature_vector(
    item: dict[str, Any],
    profile_ctx: dict[str, Any],
    emb_map: dict[int, Any] | None = None,
    idf_stats: dict[str, float] | None = None,
):
    """Build compact finite d=36 feature vector shared across Stage 0 scorer and LinUCB."""
    import numpy as np

    _ = idf_stats
    em = emb_map if emb_map is not None else profile_ctx.get("emb_map")
    pos_sims = sorted(
        [_metadata_similarity(item, anc, em) * min(1.2, w) for anc, w in profile_ctx.get("pos_anchors", [])],
        reverse=True,
    )
    neg_sims = [
        _metadata_similarity(item, anc, em) * min(1.2, w) for anc, w in profile_ctx.get("neg_anchors", [])
    ]
    sim_pos_max = pos_sims[0] if pos_sims else 0.0
    sim_pos_top3 = (sum(pos_sims[:3]) / len(pos_sims[:3])) if pos_sims else 0.0
    sim_neg_max = max(neg_sims) if neg_sims else 0.0

    fv = np.zeros(FEATURE_DIM, dtype=np.float32)
    fv[0] = min(1.2, sim_pos_max)
    fv[1] = min(1.2, sim_pos_top3)
    fv[2] = min(1.2, sim_neg_max)

    g_set = _item_genre_set(item)
    g_w = profile_ctx.get("genre_w") or {}
    for idx, slot in enumerate(_GENRE_SLOTS):
        if g_set & slot:
            val = sum(g_w.get(g, 0.0) for g in (g_set & slot))
            fv[3 + idx] = max(-1.5, min(1.5, val / 2.5))

    m_set = _item_mood_set(item)
    m_w = profile_ctx.get("mood_w") or {}
    for idx, mk in enumerate(_MOOD_SLOTS):
        if mk in m_set:
            fv[8 + idx] = max(-1.5, min(1.5, m_w.get(mk, 0.0) / 2.5))

    lc = str(item.get("lang_code") or item.get("original_language") or "").lower()
    fv[13] = max(-1.0, min(1.0, (profile_ctx.get("lang_w") or {}).get(lc, 0.0) / 3.0))

    d_sum = sum((profile_ctx.get("dir_w") or {}).get(d, 0.0) for d in _split_people(item.get("director"), 2))
    fv[14] = max(-1.0, min(1.0, d_sum / 2.0))
    c_sum = sum((profile_ctx.get("cast_w") or {}).get(c, 0.0) for c in _split_people(item.get("cast"), 4))
    fv[15] = max(-1.0, min(1.0, c_sum / 2.5))
    kw_sum = sum((profile_ctx.get("kw_w") or {}).get(str(k).strip().lower(), 0.0) for k in (item.get("keywords") or []))
    fv[16] = max(-1.0, min(1.0, kw_sum / 2.0))

    yr = _item_year(item)
    if yr >= 2000:
        fv[17] = max(-1.0, min(1.0, (profile_ctx.get("dec_w") or {}).get((yr // 10) * 10, 0.0) / 3.0))
    rt_pref = float(profile_ctx.get("runtime_pref") or 0.0)
    rt = item.get("runtime")
    if rt_pref > 0 and isinstance(rt, (int, float)) and rt > 0:
        fv[18] = max(0.0, 1.0 - abs(float(rt) - rt_pref) / 90.0)

    social = item.get("social") or {}
    bayes = float(social.get("bayesian") or bayesian_quality(item.get("vote_average"), item.get("vote_count")))
    fv[19] = max(0.0, min(1.0, (bayes - 5.0) / 4.0))
    fc_score = float((item.get("fan_consensus") or {}).get("score") or 0.0)
    fv[20] = max(0.0, min(1.0, fc_score / 100.0))
    pop = max(0.0, float(item.get("popularity") or 0.0))
    fv[21] = min(1.0, math.log1p(pop) / 6.0)
    raw_fresh = max(0.0, min(1.0, float(item.get("freshness") or 0.0)))
    if item.get("release_date") is not None and not is_released(item.get("release_date"), profile_ctx.get("today")):
        fv[22] = 0.0
    else:
        fv[22] = raw_fresh
    top_p = str(profile_ctx.get("top_platform") or "")
    plats = list(item.get("platforms") or [])
    fv[23] = 1.0 if (top_p and top_p in plats) else 0.0
    vc = int(item.get("vote_count") or 0)
    fv[24] = 1.0 if (lc in ("te", "hi", "ta", "ml") and vc < 10) else 0.0

    fv[25] = 1.0 if lc == "te" else 0.0
    fv[26] = 1.0 if lc == "hi" else 0.0
    fv[27] = 1.0 if lc == "en" else 0.0
    for idx, mk in enumerate(("comedy", "thriller", "adventure", "romance", "family", "horror", "edge_of_seat")):
        fv[28 + idx] = 1.0 if mk in m_set else 0.0
    fv[35] = 1.0 if plats else 0.0
    return np.nan_to_num(fv, nan=0.0, posinf=1.0, neginf=-1.0)


class FewShotLinearBandit:
    """Cholesky-LinUCB contextual bandit over compact d<=36 feature space with cached Cholesky factor."""

    def __init__(self, d: int = FEATURE_DIM, lam: float = 10.0, alpha: float = 0.35) -> None:
        import numpy as np

        self.d = int(d)
        self.lam = float(lam)
        self.alpha = float(alpha)
        self.A = np.eye(self.d, dtype=np.float64) * self.lam
        self.b = np.zeros(self.d, dtype=np.float64)
        self.n_updates = 0
        self._cached_L: Any = None
        self._cached_theta: Any = None

    def _invalidate_cache(self) -> None:
        self._cached_L = None
        self._cached_theta = None

    def _ensure_cholesky(self) -> tuple[Any, Any]:
        import numpy as np

        if self._cached_L is None or self._cached_theta is None:
            L = np.linalg.cholesky(self.A)
            y = np.linalg.solve(L, self.b)
            theta = np.linalg.solve(L.T, y)
            self._cached_L = L
            self._cached_theta = theta
        return self._cached_L, self._cached_theta

    def update(self, x: Any, reward: float) -> None:
        import numpy as np

        xv = np.asarray(x, dtype=np.float64).reshape(self.d)
        self.A += np.outer(xv, xv)
        self.b += float(reward) * xv
        self.n_updates += 1
        self._invalidate_cache()

    def predict(self, x: Any) -> tuple[float, float]:
        import numpy as np

        xv = np.asarray(x, dtype=np.float64).reshape(self.d)
        L, theta = self._ensure_cholesky()
        mean = float(np.dot(theta, xv))
        v = np.linalg.solve(L, xv)
        var = float(max(0.0, np.dot(v, v)))
        ucb = mean + self.alpha * math.sqrt(var)
        return mean, ucb

    def predict_batch(self, X: Any) -> tuple[Any, Any]:
        """Vectorized batch LinUCB scoring over an (N, d) matrix using the cached Cholesky factor."""
        import numpy as np

        xm = np.asarray(X, dtype=np.float64)
        if xm.ndim == 1:
            xm = xm.reshape(1, self.d)
        L, theta = self._ensure_cholesky()
        means = xm @ theta
        V = np.linalg.solve(L, xm.T)
        vars_ = np.maximum(0.0, np.sum(V * V, axis=0))
        ucbs = means + self.alpha * np.sqrt(vars_)
        return means, ucbs

    def to_json(self) -> dict[str, Any]:
        return {
            "d": self.d,
            "lam": self.lam,
            "alpha": self.alpha,
            "n_updates": self.n_updates,
            "A": self.A.tolist(),
            "b": self.b.tolist(),
        }

    @classmethod
    def from_json(cls, payload: dict[str, Any]) -> "FewShotLinearBandit":
        import numpy as np

        obj = cls(d=int(payload["d"]), lam=float(payload["lam"]), alpha=float(payload["alpha"]))
        obj.A = np.asarray(payload["A"], dtype=np.float64)
        obj.b = np.asarray(payload["b"], dtype=np.float64)
        obj.n_updates = int(payload.get("n_updates") or 0)
        obj._invalidate_cache()
        return obj


_STAGE0_PRIOR_W = (
    3.40, 2.00, -3.20,                   # sim_pos_max, sim_pos_top3, sim_neg_max
    0.70, 0.70, 0.70, 0.75, 0.70,        # genres
    0.80, 0.80, 0.75, 0.65, 0.90,        # moods
    0.50, 1.15, 0.75, 0.55, 0.30, 0.25,  # lang, dir, cast, kw, dec, runtime
    0.40, 0.14, -0.22, 0.10, 0.14, 0.10, # bayes, fan_consensus, pop_pen, fresh, ott, cold
)
_STAGE0_GENERIC_POS_IDX = frozenset({19, 20, 22, 23})


def score_stage0_features(
    fv: Any,
    bandit: FewShotLinearBandit | None = None,
    *,
    has_pos_anchors: bool | None = None,
) -> float:
    """Combine interpretable few-shot anchor prior with learned LinUCB delta once updated.

    Personal anchor similarity and director/cast/genre/mood weights dominate generic
    Bayesian/freshness/popularity priors. Passing ``has_pos_anchors=True`` sharpens
    that custom-tailoring tilt consistently across all candidates in a user session.
    """
    if has_pos_anchors:
        base = sum(
            float(fv[i]) * (w * 0.5 if i in _STAGE0_GENERIC_POS_IDX else (w * 1.15 if i <= 18 else w))
            for i, w in enumerate(_STAGE0_PRIOR_W)
        )
    else:
        base = sum(float(fv[i]) * _STAGE0_PRIOR_W[i] for i in range(len(_STAGE0_PRIOR_W)))
    if bandit is not None and bandit.n_updates > 0:
        mean, ucb = bandit.predict(fv)
        base += 0.5 * mean + 0.2 * (ucb - mean)
    return float(base)


def calibrated_mmr_select(
    candidates: list[dict[str, Any]],
    scores: dict[int, float],
    target_mix: dict[str, float] | None = None,
    *,
    k: int = 13,
    lambda_rel: float = 0.68,
    cal_weight: float = 0.18,
    pop_penalty: float = 0.06,
    explore_slots: int = 2,
    today: date | str | None = None,
    min_year: int = MIN_RELEASE_YEAR,
) -> list[int]:
    """Select diverse, genre-calibrated, anti-popularity top-k IDs with reserved exploration slots.

    Drops any candidate that fails ``is_recommendable`` (year < ``min_year`` or unreleased/TBA).
    """
    if not candidates or k <= 0:
        return []
    remaining = [
        m for m in candidates
        if isinstance(m, dict) and is_recommendable(m, today=today, min_year=min_year)
    ]
    if not remaining:
        return []
    exploit_k = max(1, k - max(0, explore_slots))
    picked: list[int] = []
    picked_items: list[dict[str, Any]] = []
    genre_counts: dict[str, int] = {}
    lead_counts: dict[str, int] = {}
    dir_counts: dict[str, int] = {}

    vals = [float(scores.get(int(m["id"]), 0.0)) for m in remaining]
    lo, hi = min(vals), max(vals)
    span = max(1e-6, hi - lo)

    # Precompute static per-candidate metadata & maintain incremental max_sim in O(K*N) instead of O(K^2*N)
    target_lower_map = {tk.lower(): tk for tk in target_mix} if target_mix else {}
    rem_meta = [
        {
            "movie": m,
            "id": int(m["id"]),
            "rel": (float(scores.get(int(m["id"]), 0.0)) - lo) / span,
            "lw": lead_word(m),
            "dirs": _split_people(m.get("director"), 2),
            "target_genres": [target_lower_map[g] for g in _item_genre_set(m) if g in target_lower_map] if target_lower_map else [],
            "pop_pen": pop_penalty * min(1.0, math.log1p(max(0.0, float(m.get("popularity") or 0.0))) / 6.0),
            "max_sim": 0.0,
        }
        for m in remaining
    ]

    while rem_meta and len(picked) < exploit_k:
        best_idx = 0
        best_obj = -1e9
        total_p = max(1, len(picked_items))
        for i, entry in enumerate(rem_meta):
            lw = entry["lw"]
            lead_pen = 0.45 if (lw and lead_counts.get(lw, 0) >= 1) else 0.0
            dir_pen = 0.22 if any(dir_counts.get(d, 0) >= DEFAULT_DIRECTOR_CAP for d in entry["dirs"]) else 0.0
            cal_bonus = 0.0
            if target_mix and entry["target_genres"]:
                for g_key in entry["target_genres"]:
                    deficit = target_mix[g_key] - (genre_counts.get(g_key, 0) / total_p)
                    cal_bonus += max(-0.3, min(0.6, deficit))
            obj = (
                lambda_rel * entry["rel"]
                - (1.0 - lambda_rel) * entry["max_sim"]
                + cal_weight * cal_bonus
                - entry["pop_pen"]
                - lead_pen
                - dir_pen
            )
            if obj > best_obj:
                best_obj = obj
                best_idx = i
        chosen_entry = rem_meta.pop(best_idx)
        chosen = chosen_entry["movie"]
        picked.append(chosen_entry["id"])
        picked_items.append(chosen)
        lw = chosen_entry["lw"]
        if lw:
            lead_counts[lw] = lead_counts.get(lw, 0) + 1
        for d in chosen_entry["dirs"]:
            dir_counts[d] = dir_counts.get(d, 0) + 1
        if target_mix and chosen_entry["target_genres"]:
            for g_key in chosen_entry["target_genres"]:
                genre_counts[g_key] = genre_counts.get(g_key, 0) + 1
        # Incrementally update max_sim against ONLY the newly picked movie
        if len(picked) < exploit_k:
            for entry in rem_meta:
                sim = _metadata_similarity(entry["movie"], chosen)
                if sim > entry["max_sim"]:
                    entry["max_sim"] = sim

    # Reserve exploration slots for lower-popularity / cold regional / underrepresented items
    if rem_meta and len(picked) < k:
        rem_meta.sort(
            key=lambda e: (
                -math.log1p(max(0.0, float(e["movie"].get("popularity") or 0.0))),
                float(scores.get(e["id"], 0.0)),
            ),
            reverse=True,
        )
        for entry in rem_meta:
            if len(picked) >= k:
                break
            picked.append(entry["id"])
    return picked


_DUB_QUALIFIER_RE = re.compile(
    r"\s*[\(\[]\s*(?:hindi|telugu|tamil|malayalam|kannada|english|dubbed|dub|"
    r"hindi\s+dub(?:bed)?|telugu\s+dub(?:bed)?|tamil\s+dub(?:bed)?|"
    r"malayalam\s+dub(?:bed)?|kannada\s+dub(?:bed)?|english\s+dub(?:bed)?)\s*[\)\]]",
    re.IGNORECASE,
)
_TRAILING_DUB_RE = re.compile(
    r"\s*[-–:]\s*(?:hindi|telugu|tamil|malayalam|kannada|english)\s*(?:dub(?:bed)?|version)\s*$",
    re.IGNORECASE,
)


def normalize_canonical_title(title: str) -> str:
    """Normalize a movie title by stripping dub/language qualifiers and punctuation."""
    cleaned = _DUB_QUALIFIER_RE.sub(" ", str(title or ""))
    cleaned = _TRAILING_DUB_RE.sub(" ", cleaned)
    cleaned = re.sub(r"[^a-z0-9]+", " ", cleaned.lower()).strip()
    return cleaned


def canonical_entity_id(movie: Mapping[str, Any]) -> str:
    """Compute a remake-safe canonical entity ID (`normalized_title::year`)."""
    existing = movie.get("entity_id")
    if isinstance(existing, str) and existing.strip():
        return existing.strip().lower()
    base_title = normalize_canonical_title(str(movie.get("title") or movie.get("original_title") or ""))
    yr = movie_release_year(movie)
    year_part = str(yr) if yr is not None and yr >= 1900 else "0000"
    return f"{base_title}::{year_part}"


def dedupe_canonical_entities(
    movies: Sequence[dict[str, Any]],
    preferred_lang: str | None = None,
) -> list[dict[str, Any]]:
    """Deduplicate dubbed vs. original releases while preserving distinct remakes by year."""
    pref = str(preferred_lang or "").strip().lower()
    groups: dict[str, list[dict[str, Any]]] = {}
    order: list[str] = []
    for mv in movies:
        if not isinstance(mv, Mapping):
            continue
        eid = canonical_entity_id(mv)
        if eid not in groups:
            groups[eid] = []
            order.append(eid)
        groups[eid].append(dict(mv))

    out: list[dict[str, Any]] = []
    for eid in order:
        bucket = groups[eid]
        langs: set[str] = set()
        for item in bucket:
            lc = str(item.get("lang_code") or item.get("original_language") or "").strip().lower()
            if lc:
                langs.add(lc)
            for al in (item.get("audio_langs") or []):
                if al:
                    langs.add(str(al).strip().lower())

        def _winner_key(item: dict[str, Any]) -> tuple[int, int, float, int]:
            is_dub = 1 if item.get("is_dub") else 0
            lc = str(item.get("lang_code") or item.get("original_language") or "").strip().lower()
            pref_rank = 0 if (pref and lc == pref) else 1
            bq = float(item.get("bayesian_quality") or 0.0)
            mid = int(item.get("id") or item.get("tmdb_id") or 0)
            return (is_dub, pref_rank, -bq, mid)

        winner = min(bucket, key=_winner_key)
        winner["entity_id"] = eid
        winner["audio_langs"] = sorted(langs)
        out.append(winner)
    return out


def _cap_per_director(
    movies: Sequence[dict[str, Any]],
    max_per_director: int = DEFAULT_DIRECTOR_CAP,
    limit: int = 16,
) -> list[dict[str, Any]]:
    """Enforce a hard per-director fatigue cap while preserving rank order."""
    counts: dict[str, int] = {}
    picked: list[dict[str, Any]] = []
    for mv in movies:
        dirs = _split_people(mv.get("director"), 2)
        if dirs and any(counts.get(d, 0) >= max_per_director for d in dirs):
            continue
        picked.append(mv)
        for d in dirs:
            counts[d] = counts.get(d, 0) + 1
        if len(picked) >= limit:
            break
    return picked


def _extract_excluded_ids(context: Mapping[str, Any] | None) -> set[int]:
    if not context:
        return set()
    excluded: set[int] = set()
    for key in ("excluded_ids", "disliked_ids", "ignored_ids", "dismissed_ids", "watched_ids"):
        for raw in (context.get(key) or ()):
            try:
                excluded.add(int(raw))
            except (TypeError, ValueError):
                pass
    return excluded


def _extract_runtime_minutes(movie: Mapping[str, Any]) -> int | None:
    raw = movie.get("runtime")
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        val = int(raw)
        return val if val > 0 else None
    if isinstance(raw, str) and raw.strip():
        m = re.search(r"(\d+)\s*h(?:\s*(\d+)\s*m)?", raw.lower())
        if m:
            hrs = int(m.group(1))
            mins = int(m.group(2) or 0)
            return hrs * 60 + mins
        m2 = re.search(r"(\d+)", raw)
        if m2:
            val = int(m2.group(1))
            return val if val > 0 else None
    return None


def _norm_bayesian_quality(movie: Mapping[str, Any]) -> float:
    """Normalize bayesian_quality into [0, 1] whether caller supplies [0, 1] or [0, 10] ratings."""
    raw = movie.get("bayesian_quality")
    if raw is not None:
        try:
            val = float(raw)
            if math.isfinite(val) and val > 0.0:
                return min(1.0, max(0.0, val / 10.0 if val > 1.0 else val))
        except (TypeError, ValueError):
            pass
    soc = movie.get("social") if isinstance(movie.get("social"), Mapping) else {}
    sb = soc.get("bayesian")
    if sb is not None:
        try:
            val = float(sb)
            if math.isfinite(val) and val > 0.0:
                return min(1.0, max(0.0, val / 10.0 if val > 1.0 else val))
        except (TypeError, ValueError):
            pass
    bq = bayesian_quality(movie.get("vote_average"), movie.get("vote_count"))
    return min(1.0, max(0.0, bq / 10.0))


def rank_surface(
    surface: str,
    catalog: Sequence[dict[str, Any]],
    context: Mapping[str, Any] | None = None,
    *,
    limit: int = 16,
    today: date | str | None = None,
    preferred_lang: str | None = None,
    in_progress_ids: Sequence[int] | None = None,
) -> list[dict[str, Any]]:
    """Rank one of the 6 canonical Home Theatre surfaces with strict safety & dedup invariants.

    Supported surfaces (aligned with ``shared/recsys_contract.json``):
    - ``home``
    - ``muse``
    - ``continue_watching``
    - ``weeknight_sub2h``
    - ``trending_velocity``
    - ``because_you_watched``
    """
    if not catalog or limit <= 0:
        return []
    surf = str(surface or "home").strip().lower()
    ctx = context or {}
    excluded_all = _extract_excluded_ids(ctx)
    disliked_only: set[int] = set()
    for key in ("disliked_ids", "ignored_ids", "dismissed_ids"):
        for raw in (ctx.get(key) or ()):
            try:
                disliked_only.add(int(raw))
            except (TypeError, ValueError):
                pass

    safe_pool = [
        dict(m)
        for m in catalog
        if isinstance(m, Mapping)
        and int(m.get("id") or m.get("tmdb_id") or 0) > 0
        and is_recommendable(m, today=today, min_year=MIN_RELEASE_YEAR)
    ]
    deduped = dedupe_canonical_entities(safe_pool, preferred_lang=preferred_lang)
    by_id = {int(m.get("id") or m.get("tmdb_id") or 0): m for m in deduped}

    if surf == "continue_watching":
        ids_seq = list(in_progress_ids if in_progress_ids is not None else (ctx.get("in_progress_ids") or ()))
        watched_ids = {int(x) for x in (ctx.get("watched_ids") or ()) if str(x).isdigit()}
        out: list[dict[str, Any]] = []
        seen: set[int] = set()
        for raw_id in ids_seq:
            try:
                mid = int(raw_id)
            except (TypeError, ValueError):
                continue
            if mid in seen or mid in disliked_only or mid in watched_ids:
                continue
            mv = by_id.get(mid)
            if mv is not None:
                seen.add(mid)
                out.append(mv)
            if len(out) >= limit:
                break
        return out

    eligible = [m for m in deduped if int(m.get("id") or m.get("tmdb_id") or 0) not in excluded_all]

    if surf == "weeknight_sub2h":
        weights, max_dir, strict_rt = _surface_cfg("weeknight_sub2h")
        max_rt = strict_rt if strict_rt is not None else 120
        affinity_map = ctx.get("affinity_by_id") if isinstance(ctx.get("affinity_by_id"), Mapping) else {}
        w_q = weights.get("quality", 0.40)
        w_a = weights.get("affinity", 0.48)
        w_f = weights.get("freshness", 0.12)
        sub2h = [
            m
            for m in eligible
            if (rt := _extract_runtime_minutes(m)) is not None and 0 < rt <= max_rt
        ]
        sub2h.sort(
            key=lambda m: (
                w_q * _norm_bayesian_quality(m)
                + w_a * float(affinity_map.get(int(m.get("id") or m.get("tmdb_id") or 0), 0.5))
                + w_f * freshness_score(m.get("release_date"), today),
                -int(_extract_runtime_minutes(m) or max_rt),
            ),
            reverse=True,
        )
        return _cap_per_director(sub2h, max_per_director=max_dir, limit=limit)

    if surf == "trending_velocity":
        weights, max_dir, _ = _surface_cfg("trending_velocity")
        w_v = weights.get("velocity", 0.58)
        w_q = weights.get("quality", 0.24)
        w_f = weights.get("freshness", 0.18)
        max_vel = max(
            (
                float((m.get("social") if isinstance(m.get("social"), Mapping) else {}).get("velocity_score") or 0.0)
                for m in eligible
            ),
            default=1.0,
        )
        vel_denom = max(1.0, max_vel)

        def _vel_key(m: dict[str, Any]) -> tuple[float, int, float]:
            soc = m.get("social") if isinstance(m.get("social"), Mapping) else {}
            vel = max(0.0, float(soc.get("velocity_score") or 0.0))
            delta = int(soc.get("rank_delta") or 0)
            bq = _norm_bayesian_quality(m)
            fresh = freshness_score(m.get("release_date"), today)
            blended = w_v * (vel / vel_denom) + w_q * bq + w_f * fresh
            return (blended, delta, bq)

        ranked = sorted(eligible, key=_vel_key, reverse=True)
        return _cap_per_director(ranked, max_per_director=max_dir, limit=limit)

    if surf == "because_you_watched":
        weights, max_dir, _ = _surface_cfg("because_you_watched")
        affinity_map = ctx.get("affinity_by_id") if isinstance(ctx.get("affinity_by_id"), Mapping) else {}
        w_sim = weights.get("anchor_similarity", 0.62)
        w_q = weights.get("quality", 0.28)
        w_a = weights.get("affinity", 0.10)
        anchor_movie = ctx.get("anchor_movie")
        if anchor_movie is None and ctx.get("anchor_id") is not None:
            try:
                anchor_movie = by_id.get(int(ctx["anchor_id"]))
            except (TypeError, ValueError):
                anchor_movie = None
        if not isinstance(anchor_movie, Mapping):
            return []
        anchor_id = int(anchor_movie.get("id") or anchor_movie.get("tmdb_id") or 0)
        candidates = [
            m for m in eligible if int(m.get("id") or m.get("tmdb_id") or 0) != anchor_id
        ]
        candidates.sort(
            key=lambda m: (
                w_sim * _metadata_similarity(m, anchor_movie)
                + w_q * _norm_bayesian_quality(m)
                + w_a * float(affinity_map.get(int(m.get("id") or m.get("tmdb_id") or 0), 0.5))
            ),
            reverse=True,
        )
        return _cap_per_director(candidates, max_per_director=max_dir, limit=limit)

    if surf == "muse":
        weights, max_dir, _ = _surface_cfg("muse")
        w_q = weights.get("quality", 0.34)
        w_b = weights.get("bridge", 0.30)
        w_n = weights.get("novelty", 0.36)
        pref = str(preferred_lang or ctx.get("preferred_lang") or "te").strip().lower()
        anchor_movie = ctx.get("anchor_movie") if isinstance(ctx.get("anchor_movie"), Mapping) else None
        cross_lang = [
            m
            for m in eligible
            if str(m.get("lang_code") or m.get("original_language") or "").strip().lower() != pref
        ]
        pool = cross_lang if cross_lang else eligible
        pool.sort(
            key=lambda m: (
                w_q * _norm_bayesian_quality(m)
                + w_b * (_metadata_similarity(m, anchor_movie) if anchor_movie is not None else 0.5)
                + w_n * (1.0 - min(1.0, math.log1p(max(0.0, float(m.get("popularity") or 0.0))) / 6.0)),
                freshness_score(m.get("release_date"), today),
            ),
            reverse=True,
        )
        return _cap_per_director(pool, max_per_director=max_dir, limit=limit)

    # Default: "home"
    weights, max_dir, _ = _surface_cfg("home")
    w_q = weights.get("quality", 0.34)
    w_a = weights.get("affinity", 0.52)
    w_f = weights.get("freshness", 0.08)
    w_v = weights.get("velocity", 0.06)
    scores_map = ctx.get("scores") if isinstance(ctx.get("scores"), Mapping) else {}
    affinity_map = ctx.get("affinity_by_id") if isinstance(ctx.get("affinity_by_id"), Mapping) else {}
    score_lookup = {
        int(m.get("id") or m.get("tmdb_id") or 0): float(
            scores_map.get(
                int(m.get("id") or m.get("tmdb_id") or 0),
                w_q * _norm_bayesian_quality(m)
                + w_a * float(affinity_map.get(int(m.get("id") or m.get("tmdb_id") or 0), 0.5))
                + w_f * freshness_score(m.get("release_date"), today)
                + w_v * min(1.0, max(0.0, float((m.get("social") or {}).get("velocity_score") or 0.0))),
            )
        )
        for m in eligible
    }
    picked_ids = calibrated_mmr_select(
        eligible,
        score_lookup,
        k=limit,
        explore_slots=max(1, limit // 5),
        today=today,
        min_year=MIN_RELEASE_YEAR,
    )
    picked_movies = [by_id[mid] for mid in picked_ids if mid in by_id]
    return _cap_per_director(picked_movies, max_per_director=max_dir, limit=limit)

