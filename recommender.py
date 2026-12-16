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

from datetime import date, datetime, timezone
from typing import Any, Callable, Iterable, Sequence

__all__ = [
    "MIN_ENGLISH_YEAR",
    "parse_date",
    "movie_release_year",
    "is_valid_english_year",
    "detect_catalog_outliers",
    "freshness_score",
    "is_new",
    "is_hidden_gem",
    "interleave_rail_by_language",
    "similarity",
    "diverse_pick",
    "quality_score",
    "why_text",
    "rank_rail",
]

DEFAULT_HALF_LIFE_DAYS = 30.0
DEFAULT_NEW_WINDOW_DAYS = 21
MIN_ENGLISH_YEAR = 2000


def movie_release_year(movie: dict[str, Any]) -> int | None:
    """Return 4-digit release year from ``release_date`` or ``year``, else None."""
    raw = str(movie.get("release_date") or movie.get("year") or "").strip()[:4]
    return int(raw) if raw.isdigit() and len(raw) == 4 else None


def is_valid_english_year(movie: dict[str, Any], min_year: int = MIN_ENGLISH_YEAR) -> bool:
    """Return False when an English title is missing a year or released before ``min_year``."""
    lang = str(movie.get("lang_code") or movie.get("original_language") or "").lower()
    if lang != "en":
        return True
    yr = movie_release_year(movie)
    return yr is not None and yr >= min_year


def detect_catalog_outliers(
    movies: Iterable[dict[str, Any]],
    *,
    min_english_year: int = MIN_ENGLISH_YEAR,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Segregate clean catalog titles from outliers (pre-2000 English, bad ratings, dub leaks)."""
    clean: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for movie in movies:
        mid = movie.get("id")
        title = str(movie.get("title") or "").strip()
        if not mid or not title:
            rejected.append({"id": mid, "title": title, "reason": "missing_id_or_title"})
            continue
        lang = str(movie.get("lang_code") or movie.get("original_language") or "").lower()
        if lang == "en" and not is_valid_english_year(movie, min_year=min_english_year):
            rejected.append({"id": mid, "title": title, "reason": "english_pre_2000"})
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


def _tags(movie: dict[str, Any]) -> set[str]:
    tags: set[str] = set()
    for genre in movie.get("genre_ids") or []:
        tags.add(f"g{int(genre)}")
    for mood in movie.get("moods") or []:
        tags.add(f"m{mood}")
    return tags


def similarity(a: dict[str, Any], b: dict[str, Any]) -> float:
    """Jaccard overlap of genres + moods. 0 = unrelated, 1 = effectively identical."""
    left, right = _tags(a), _tags(b)
    if not left or not right:
        return 0.0
    return len(left & right) / len(left | right)


def _primary_key(movie: dict[str, Any]) -> str:
    moods = movie.get("moods") or []
    if moods:
        return f"m{moods[0]}"
    genres = movie.get("genre_ids") or []
    if genres:
        return f"g{genres[0]}"
    return "unknown"


def diverse_pick(
    items: Iterable[dict[str, Any]],
    limit: int | None = None,
    *,
    score_fn: Callable[[dict[str, Any]], float],
    similarity_fn: Callable[[dict[str, Any], dict[str, Any]], float] = similarity,
    penalty: float = 0.6,
    max_run: int = 2,
) -> list[dict[str, Any]]:
    """Greedy MMR-lite picker with a hard run cap.

    Each step takes the highest ``score - penalty * max_similarity_to_picked`` item,
    but never allows more than ``max_run`` consecutive picks that share a primary
    mood/genre while an alternative exists. Deterministic for equal inputs.
    """
    pool = list(items)
    target = len(pool) if limit is None else max(0, min(int(limit), len(pool)))
    picked: list[dict[str, Any]] = []
    run_keys: list[str] = []

    while pool and len(picked) < target:
        best_index = 0
        best_value = float("-inf")
        for index, cand in enumerate(pool):
            value = float(score_fn(cand))
            if picked:
                value -= penalty * max(similarity_fn(cand, prior) for prior in picked)
            key = _primary_key(cand)
            if len(picked) >= max_run and all(k == key for k in run_keys[-max_run:]):
                value -= 1e6
            if value > best_value:
                best_value = value
                best_index = index
        chosen = pool.pop(best_index)
        picked.append(chosen)
        run_keys.append(_primary_key(chosen))

    return picked


def quality_score(
    movie: dict[str, Any],
    today: date | str | None = None,
    *,
    seed_boost: float = 0.0,
) -> float:
    """Blend Bayesian quality, social word-of-mouth, popularity, and freshness.

    Deliberately mirrors the weights in ``generate_feed._rank_score`` plus a
    bounded freshness term, so build-time and client-time ranking agree.
    """
    social = movie.get("social") or {}
    bayesian = float(social.get("bayesian") or movie.get("vote_average") or 0.0)
    social_score = float(social.get("social_score") or 0.0)
    popularity = float(movie.get("popularity") or 0.0)
    fresh = freshness_score(movie.get("release_date"), today)
    return round(
        (bayesian * 1.35)
        + (social_score * 0.085)
        + min(popularity * 0.025, 1.4)
        + (fresh * 1.6)
        + seed_boost,
        3,
    )


def why_text(movie: dict[str, Any], today: date | str | None = None, max_len: int = 88) -> str:
    """Short, human-readable reason for recommending this title."""
    reasons: list[str] = []
    if is_new(movie.get("release_date"), today):
        reasons.append("New this week")
    fresh = freshness_score(movie.get("release_date"), today)
    if fresh >= 0.9 and not reasons:
        reasons.append("Just added")

    social = movie.get("social") or {}
    match = int(social.get("match_pct") or 0)
    if match >= 75:
        reasons.append(f"{match}% match")
    badge = str(social.get("badge") or "").strip()
    if badge and len(reasons) < 2:
        reasons.append(badge)

    edge = int(movie.get("edge_score") or 0)
    if edge >= 82 and len(reasons) < 3:
        reasons.append(f"{edge} edge")

    platform = str((movie.get("ott_pick") or {}).get("platform") or "")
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
) -> list[dict[str, Any]]:
    """Relevance + diversity ordering for one rail."""
    scorer = score_fn or (lambda movie: quality_score(movie, today))
    return diverse_pick(items, limit, score_fn=scorer, penalty=penalty)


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
        key: diverse_pick(values, per_bucket, score_fn=scorer, penalty=penalty)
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
