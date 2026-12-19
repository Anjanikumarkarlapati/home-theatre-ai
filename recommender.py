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

__all__ = [
    "MIN_RELEASE_YEAR",
    "MIN_ENGLISH_YEAR",
    "parse_date",
    "movie_release_year",
    "is_modern_release",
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
]

DEFAULT_HALF_LIFE_DAYS = 30.0
DEFAULT_NEW_WINDOW_DAYS = 21
MIN_RELEASE_YEAR = 2000
MIN_ENGLISH_YEAR = MIN_RELEASE_YEAR  # backward-compatible alias
DEFAULT_BAYES_PRIOR_M = 55.0
DEFAULT_BAYES_PRIOR_C = 6.6
DEFAULT_MMR_LAMBDA = 0.72
_YEAR_PREFIX_RE = re.compile(r"^(1[89]\d{2}|20\d{2}|2100)(?:\D|$)")


def movie_release_year(movie: Any) -> int | None:
    """Return 4-digit release year from ``release_date`` or ``year``, else None.

    Handles missing, empty, non-dict, numeric, date/datetime, and malformed values
    without raising.
    """
    if not isinstance(movie, Mapping):
        return None
    for field in ("release_date", "year"):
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
    try:
        return datetime.strptime(text[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def _today(today: date | str | None = None) -> date:
    parsed = parse_date(today) if today else None
    return parsed or datetime.now(timezone.utc).date()


def freshness_score(
    release_date: Any,
    today: date | str | None = None,
    half_life_days: float = DEFAULT_HALF_LIFE_DAYS,
) -> float:
    """Bounded 0..1 recency score.

    Same day = 1.0, one half-life old = 0.5, very old ≈ 0. Future dates count as
    brand new (a confirmed upcoming release is still a discovery signal).
    """
    released = parse_date(release_date)
    if released is None:
        return 0.0
    age = (_today(today) - released).days
    if age <= 0:
        return 1.0
    if half_life_days <= 0:
        return 0.0
    return round(0.5 ** (age / float(half_life_days)), 4)


def is_new(
    release_date: Any,
    today: date | str | None = None,
    window_days: int = DEFAULT_NEW_WINDOW_DAYS,
) -> bool:
    """True when a title is inside the 'Just Added' window (future titles included)."""
    released = parse_date(release_date)
    if released is None:
        return False
    age = (_today(today) - released).days
    return -1 <= age <= window_days or 0 < -age <= 90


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
    remaining = list(range(len(pool)))
    picked_idx: list[int] = []
    run_keys: list[str] = []
    seen_leads: dict[str, int] = {}

    while remaining and len(picked_idx) < target:
        best_pos = 0
        best_val = float("-inf")
        for pos, idx in enumerate(remaining):
            rel = norm_rel[idx]
            max_sim = max((pair_sim(idx, p) for p in picked_idx), default=0.0)
            value = lam * rel - (1.0 - lam) * max_sim
            mid = pool[idx].get("id")
            if soft_map and mid is not None:
                value -= soft_map.get(int(mid), 0.0)
            if dedupe_lead_words:
                lead = leads[idx]
                if lead and seen_leads.get(lead, 0) > 0:
                    value -= 0.45 * seen_leads[lead]
            key = _primary_key(pool[idx])
            if len(picked_idx) >= max_run and all(k == key for k in run_keys[-max_run:]):
                value -= 1e3
            if value > best_val:
                best_val = value
                best_pos = pos
        chosen = remaining.pop(best_pos)
        picked_idx.append(chosen)
        run_keys.append(_primary_key(pool[chosen]))
        if dedupe_lead_words and leads[chosen]:
            seen_leads[leads[chosen]] = seen_leads.get(leads[chosen], 0) + 1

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
        "passed": passed,
    }
