"""Hybrid RAG (pgvector halfvec(768) + Postgres GIN FTS RRF) & Agentic Self-Critic service."""

from __future__ import annotations

import logging
import re
from collections import Counter
from typing import Any, Mapping, Sequence

import psycopg

logger = logging.getLogger("home_theatre_api.hybrid_rag")

DEFAULT_RRF_K = 60
MIN_RELEASE_YEAR = 2000
_TS_TOKEN_RE = re.compile(r"[a-zA-Z0-9\u0900-\u0D7F]+")
_DIR_SPLIT_RE = re.compile(r"[,&/;|]+|\band\b", re.I)
_STOP_WORDS = frozenset({"a", "an", "the", "with", "and", "or", "for", "in", "on", "of", "to", "me", "like"})


def _split_directors(raw: Any) -> list[str]:
    if isinstance(raw, (list, tuple)):
        parts = [str(x).strip().lower() for x in raw if str(x).strip()]
    else:
        parts = [p.strip().lower() for p in _DIR_SPLIT_RE.split(str(raw or "")) if p.strip()]
    return [p for p in dict.fromkeys(parts) if p and p != "unknown"]


def build_or_tsquery(query_text: str) -> str:
    """Convert natural-language query into a safe OR-joined Postgres tsquery string."""
    tokens = [
        tok.lower()
        for tok in _TS_TOKEN_RE.findall(query_text or "")
        if len(tok) >= 2 and tok.lower() not in _STOP_WORDS
    ][:12]
    # Deduplicate preserving order
    seen: set[str] = set()
    uniq = [t for t in tokens if not (t in seen or seen.add(t))]
    return " | ".join(uniq)


def reciprocal_rank_fusion(
    dense_ids: Sequence[int],
    lexical_ids: Sequence[int],
    *,
    k: int = DEFAULT_RRF_K,
    dense_weight: float = 1.0,
    lexical_weight: float = 1.0,
) -> list[tuple[int, float]]:
    """Fuse dense vector and lexical FTS rankings using Reciprocal Rank Fusion (RRF).

    Score(d) = dense_weight / (k + rank_dense(d)) + lexical_weight / (k + rank_lexical(d))
    """
    if k <= 0:
        raise ValueError("RRF constant k must be positive.")
    scores: dict[int, float] = {}
    for rank, mid in enumerate(dense_ids, start=1):
        scores[int(mid)] = scores.get(int(mid), 0.0) + (dense_weight / (k + rank))
    for rank, mid in enumerate(lexical_ids, start=1):
        scores[int(mid)] = scores.get(int(mid), 0.0) + (lexical_weight / (k + rank))
    return sorted(scores.items(), key=lambda pair: (-pair[1], pair[0]))


def _to_halfvec_literal(vec: Sequence[float] | np.ndarray) -> str:
    import numpy as np

    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm > 1e-12:
        arr = arr / norm
    return "[" + ",".join(f"{float(x):.6f}" for x in arr) + "]"


def _row_val(row: Any, key: str, idx: int, default: Any = None) -> Any:
    """Safely read a column from either psycopg dict_row mappings or positional tuples."""
    if isinstance(row, Mapping):
        val = row.get(key, default)
        return default if val is None else val
    try:
        val = row[idx]
        return default if val is None else val
    except (IndexError, KeyError, TypeError):
        return default


def compute_user_taste_centroid(
    conn: psycopg.Connection[Any],
    profile_id: str,
    *,
    short_half_life_days: float = 5.0,
    long_half_life_days: float = 120.0,
) -> np.ndarray | None:
    """Compute a profile's L2-normalized positive Taste DNA centroid with dual-horizon recency decay.

    Negatives (dislikes / ratings <= 2 / ignored) are intentionally excluded from the retrieval
    centroid so one disliked film never pushes retrieval away from an entire valid genre.
    Dislikes are enforced strictly via excluded_ids hard-blocking and rerank veto scoring.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            WITH weighted AS (
              SELECT tmdb_id,
                     CASE WHEN stars >= 4 THEN (stars - 2.5)::float8
                          ELSE 0.0 END AS base_w,
                     GREATEST(0.0, EXTRACT(EPOCH FROM (now() - COALESCE(updated_at, rated_at, now()))) / 86400.0) AS age_days
              FROM public.profile_ratings
              WHERE profile_id = %s AND stars >= 4
              UNION ALL
              SELECT tmdb_id,
                     CASE list_type
                       WHEN 'like' THEN 1.2
                       WHEN 'watchlist' THEN 0.9
                       WHEN 'watched' THEN 0.5
                       ELSE 0.0
                     END AS base_w,
                     GREATEST(0.0, EXTRACT(EPOCH FROM (now() - COALESCE(created_at, now()))) / 86400.0) AS age_days
              FROM public.profile_movie_lists
              WHERE profile_id = %s AND list_type IN ('like', 'watchlist', 'watched')
            )
            SELECT e.embedding::float4[] AS embedding,
                   (w.base_w * (
                     0.45 * exp(-ln(2) * w.age_days / %s) +
                     0.55 * exp(-ln(2) * w.age_days / %s)
                   ))::float8 AS w
            FROM weighted w
            JOIN public.catalog_embeddings e ON e.tmdb_id = w.tmdb_id
            WHERE w.base_w > 0
            """,
            (profile_id, profile_id, float(short_half_life_days), float(long_half_life_days)),
        )
        rows = cur.fetchall()
    if not rows:
        return None
    import numpy as np

    acc: np.ndarray | None = None
    for row in rows:
        emb = _row_val(row, "embedding", 0)
        weight = float(_row_val(row, "w", 1, 0.0))
        if emb is None or weight <= 0:
            continue
        arr = np.asarray(emb, dtype=np.float32) * weight
        acc = arr if acc is None else acc + arr
    if acc is None:
        return None
    norm = float(np.linalg.norm(acc))
    if norm <= 1e-12:
        return None
    return acc / norm


def retrieve_hybrid_candidates(
    conn: psycopg.Connection[Any],
    *,
    query_text: str = "",
    query_embedding: Sequence[float] | np.ndarray | None = None,
    embedding_kind: str = "query",
    lang_scope: str = "all",
    excluded_ids: Sequence[int] = (),
    pool_size: int = 60,
    top_k: int = 24,
) -> list[dict[str, Any]]:
    """Run dual-branch Neon Hybrid RAG (halfvec cosine + GIN ts_rank_cd) fused via RRF.

    When ``embedding_kind == "taste_centroid"`` and ``query_text`` produces lexical hits,
    the dense branch acts strictly as a bounded personalization reranker so a user's
    historical taste centroid never hijacks an explicit genre/mood/title query.
    """
    excl = [int(x) for x in excluded_ids if int(x) > 0]
    scope = (lang_scope or "all").strip().lower()
    if scope not in ("all", "te", "hi", "en"):
        scope = "all"
    emb_kind = (embedding_kind or "query").strip().lower()
    use_savepoints = not bool(getattr(conn, "autocommit", False))

    # Strict Telugu-dubbed isolation: dubbed-into-Telugu titles appear only when scope == 'te'.
    lang_clause = ""
    lang_params: list[Any] = []
    if scope == "te":
        lang_clause = "AND (m.lang_code = 'te' OR (m.is_dubbed = true AND 'te' = ANY(m.audio_languages)))"
    elif scope in ("hi", "en"):
        lang_clause = "AND m.lang_code = %s AND COALESCE(m.is_dubbed, false) = false"
        lang_params.append(scope)
    else:
        lang_clause = "AND COALESCE(m.is_dubbed, false) = false"

    excl_clause = "AND NOT (m.tmdb_id = ANY(%s))" if excl else ""

    dense_ids: list[int] = []
    dense_scores: dict[int, float] = {}
    lexical_ids: list[int] = []
    lexical_scores: dict[int, float] = {}

    with conn.cursor() as cur:
        # 1. Dense pgvector halfvec(768) branch (SAVEPOINT-guarded when inside a transaction)
        if query_embedding is not None:
            vec_lit = _to_halfvec_literal(query_embedding)
            try:
                if use_savepoints:
                    cur.execute("SAVEPOINT sp_hybrid_dense")
                params: list[Any] = [vec_lit, MIN_RELEASE_YEAR, *lang_params]
                if excl:
                    params.append(excl)
                params.extend([vec_lit, int(pool_size)])
                cur.execute(
                    f"""
                    SELECT m.tmdb_id, (1.0 - (e.embedding <=> %s::halfvec))::float8 AS cos_sim
                    FROM public.catalog_embeddings e
                    JOIN public.catalog_movies m ON m.tmdb_id = e.tmdb_id
                    WHERE m.year >= %s
                      AND COALESCE(lower(m.metadata->>'is_released') NOT IN ('false', '0', 'no'), true)
                      {lang_clause}
                      {excl_clause}
                    ORDER BY e.embedding <=> %s::halfvec ASC
                    LIMIT %s
                    """,
                    tuple(params),
                )
                for row in cur.fetchall():
                    mid = int(_row_val(row, "tmdb_id", 0, 0))
                    if mid > 0:
                        dense_ids.append(mid)
                        dense_scores[mid] = float(_row_val(row, "cos_sim", 1, 0.0))
                if use_savepoints:
                    cur.execute("RELEASE SAVEPOINT sp_hybrid_dense")
            except psycopg.Error as exc:
                logger.warning("Dense vector branch fallback (%s)", type(exc).__name__)
                if use_savepoints:
                    cur.execute("ROLLBACK TO SAVEPOINT sp_hybrid_dense")
                    cur.execute("RELEASE SAVEPOINT sp_hybrid_dense")

        # 2. Lexical GIN tsvector branch (simple OR-tsquery + English stemmed fallback for morphological recall)
        or_tsq = build_or_tsquery(query_text)
        clean_q = (query_text or "").strip()[:200]
        if or_tsq:
            try:
                if use_savepoints:
                    cur.execute("SAVEPOINT sp_hybrid_lex")
                params = [or_tsq, clean_q, MIN_RELEASE_YEAR, *lang_params]
                if excl:
                    params.append(excl)
                params.extend([or_tsq, clean_q, int(pool_size)])
                cur.execute(
                    f"""
                    SELECT m.tmdb_id,
                           GREATEST(
                             ts_rank_cd(m.search_tsv, to_tsquery('simple', %s)),
                             0.85 * ts_rank_cd(
                               to_tsvector('english', COALESCE(m.title, '') || ' ' || COALESCE(m.metadata->>'overview', '')),
                               websearch_to_tsquery('english', %s)
                             )
                           )::float8 AS lex_score
                    FROM public.catalog_movies m
                    WHERE m.year >= %s
                      AND COALESCE(lower(m.metadata->>'is_released') NOT IN ('false', '0', 'no'), true)
                      {lang_clause}
                      {excl_clause}
                      AND (
                        m.search_tsv @@ to_tsquery('simple', %s)
                        OR to_tsvector('english', COALESCE(m.title, '') || ' ' || COALESCE(m.metadata->>'overview', ''))
                           @@ websearch_to_tsquery('english', %s)
                      )
                    ORDER BY lex_score DESC, m.vote_average DESC
                    LIMIT %s
                    """,
                    tuple(params),
                )
                for row in cur.fetchall():
                    mid = int(_row_val(row, "tmdb_id", 0, 0))
                    if mid > 0:
                        lexical_ids.append(mid)
                        lexical_scores[mid] = float(_row_val(row, "lex_score", 1, 0.0))
                if use_savepoints:
                    cur.execute("RELEASE SAVEPOINT sp_hybrid_lex")
            except psycopg.Error as exc:
                logger.warning("Lexical FTS branch fallback (%s)", type(exc).__name__)
                if use_savepoints:
                    cur.execute("ROLLBACK TO SAVEPOINT sp_hybrid_lex")
                    cur.execute("RELEASE SAVEPOINT sp_hybrid_lex")

        token_count = len([t for t in or_tsq.split("|") if t.strip()]) if or_tsq else 0
        effective_dense_ids = dense_ids
        if emb_kind == "taste_centroid" and lexical_ids:
            # Explicit text query + taste centroid: lexical match stays primary; centroid only
            # personalizes matching titles (or backfills tail if lexical hits < top_k).
            lex_set = set(lexical_ids)
            corroborated_dense = [mid for mid in dense_ids if mid in lex_set]
            effective_dense_ids = corroborated_dense if len(lexical_ids) >= min(6, int(top_k)) else dense_ids
            dense_w, lex_w = 0.35, 1.35
        elif token_count >= 5:
            dense_w, lex_w = 1.25, 0.75
        elif 1 <= token_count <= 3:
            dense_w, lex_w = 1.0, 1.05
        else:
            dense_w, lex_w = 1.15, 0.85

        fused = reciprocal_rank_fusion(
            effective_dense_ids,
            lexical_ids,
            dense_weight=dense_w,
            lexical_weight=lex_w,
        )[: max(1, int(top_k))]
        if not fused:
            return []

        fused_ids = [mid for mid, _ in fused]
        cur.execute(
            """
            SELECT tmdb_id, title, year, original_language, lang_code, genres, moods,
                   platforms, director, vote_average, vote_count, is_dubbed, audio_languages, metadata
            FROM public.catalog_movies
            WHERE tmdb_id = ANY(%s)
            """,
            (fused_ids,),
        )
        by_id: dict[int, dict[str, Any]] = {}
        for row in cur.fetchall():
            raw_meta = _row_val(row, "metadata", 13, {})
            meta = raw_meta if isinstance(raw_meta, dict) else {}
            mid = int(_row_val(row, "tmdb_id", 0, 0))
            if mid <= 0:
                continue
            by_id[mid] = {
                "tmdb_id": mid,
                "title": str(_row_val(row, "title", 1, "")),
                "year": int(_row_val(row, "year", 2, 0)),
                "original_language": str(_row_val(row, "original_language", 3, "")),
                "lang_code": str(_row_val(row, "lang_code", 4, "")),
                "genres": list(_row_val(row, "genres", 5, [])),
                "moods": list(_row_val(row, "moods", 6, [])),
                "platforms": list(_row_val(row, "platforms", 7, [])),
                "director": str(_row_val(row, "director", 8, "")),
                "vote_average": float(_row_val(row, "vote_average", 9, 0.0)),
                "vote_count": int(_row_val(row, "vote_count", 10, 0)),
                "is_dubbed": bool(_row_val(row, "is_dubbed", 11, False)),
                "audio_languages": list(_row_val(row, "audio_languages", 12, [])),
                "is_released": str(meta.get("is_released", True)).lower() not in ("false", "0", "no"),
            }

    out: list[dict[str, Any]] = []
    for mid, rrf_score in fused:
        item = by_id.get(mid)
        if not item:
            continue
        # Empirical-Bayes quality prior gently breaks near-ties in favor of vetted acclaimed films
        vc = max(0, int(item.get("vote_count") or 0))
        va = max(0.0, min(10.0, float(item.get("vote_average") or 0.0)))
        bayes = ((vc / (vc + 150.0)) * va + (150.0 / (vc + 150.0)) * 6.5) / 10.0
        cal_score = rrf_score + 0.0015 * bayes
        item["rrf_score"] = round(cal_score, 6)
        item["dense_sim"] = round(dense_scores.get(mid, 0.0), 4)
        item["lexical_score"] = round(lexical_scores.get(mid, 0.0), 4)
        out.append(item)
    out.sort(key=lambda x: (-float(x["rrf_score"]), int(x["tmdb_id"])))
    return out


class AgenticSelfCritic:
    """Deterministic verifier loop enforcing RecSys safety, quality, and diversity invariants."""

    @staticmethod
    def verify_and_filter(
        candidates: Sequence[Mapping[str, Any]],
        *,
        valid_catalog_ids: set[int],
        disliked_ids: set[int] = frozenset(),  # type: ignore[assignment]
        lang_scope: str = "all",
        max_per_director: int = 2,
        top_k: int = 20,
    ) -> list[dict[str, Any]]:
        accepted: list[dict[str, Any]] = []
        seen_ids: set[int] = set()
        director_counts: Counter[str] = Counter()
        scope = (lang_scope or "all").strip().lower()

        for cand in candidates:
            mid = int(cand.get("tmdb_id") or cand.get("id") or 0)
            if mid <= 0 or mid in seen_ids or mid not in valid_catalog_ids:
                continue
            if mid in disliked_ids:
                continue
            year = int(cand.get("year") or 0)
            if year < MIN_RELEASE_YEAR:
                continue
            if cand.get("is_released") is False:
                continue
            is_dub = bool(cand.get("is_dubbed") or cand.get("is_dub"))
            if scope in ("all", "hi", "en") and is_dub:
                continue
            directors = _split_directors(cand.get("director"))
            if directors and any(director_counts[d] >= max_per_director for d in directors):
                continue

            seen_ids.add(mid)
            for d in directors:
                director_counts[d] += 1
            accepted.append(dict(cand))
            if len(accepted) >= top_k:
                break

        return accepted
