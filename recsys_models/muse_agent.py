"""Muse Serendipity Personal Taste Agent.

Surfaces unexpected-delight discoveries beyond a user's echo chamber by combining:
  1. Bayesian quality prior (high-craft hidden gems)
  2. Bridge affinity (shared mood / director / keyword / genre DNA or cosine similarity to 4-5 star anchors)
  3. Serendipity / novelty bonus (rewards less-explored genres and languages relative to dominant history)
  4. Strict diversity selection across languages and genres

Hard invariants:
  - Zero leakage: excludes ALL rated, liked, watched, skipped, ignored, or disliked IDs.
  - Zero hallucination: returns only items present in ``catalog`` with ``tmdb_id > 0``.
  - Modern & released only: enforces ``year >= 2000`` and ``is_released``.
"""

from __future__ import annotations

import math
from collections import Counter
from datetime import date
from typing import Any, Mapping, Sequence

import numpy as np

from recommender import is_modern_release, is_released, movie_release_year

from ._features import (
    build_catalog_embeddings,
    build_user_state,
    extract_static_signals,
    item_directors,
    item_genres,
    item_id,
    item_lang,
    item_moods,
    normalize_event,
)

__all__ = ["compute_muse_discoveries"]

_LANG_LABELS = {"te": "Telugu", "hi": "Hindi", "en": "English", "ta": "Tamil", "ml": "Malayalam", "kn": "Kannada"}


def _item_keywords(movie: Mapping[str, Any]) -> set[str]:
    raw = movie.get("keywords")
    if isinstance(raw, (list, tuple, set)):
        return {str(k).strip().lower() for k in raw if str(k).strip()}
    if isinstance(raw, str) and raw.strip():
        return {k.strip().lower() for k in raw.split(",") if k.strip()}
    return set()


def _collect_all_excluded_ids(events: Sequence[Mapping[str, Any]], state: Mapping[str, Any]) -> set[int]:
    """Union every interacted ID so Muse never resurfaces rated, liked, watched, skipped, or disliked titles."""
    excluded: set[int] = set()
    for key in ("excluded_ids", "pos_ids", "neg_ids", "seen_ids"):
        raw = state.get(key)
        if isinstance(raw, (set, list, tuple)):
            for mid in raw:
                try:
                    val = int(mid)
                    if val > 0:
                        excluded.add(val)
                except (TypeError, ValueError):
                    pass
    for idx, ev in enumerate(events or ()):
        norm = normalize_event(ev, fallback_idx=idx)
        if norm is not None:
            excluded.add(int(norm["item_id"]))
    return excluded


def _extract_anchor_ids(events: Sequence[Mapping[str, Any]], state: Mapping[str, Any]) -> list[int]:
    """Identify positive 4-5 star ratings or explicit likes to serve as taste bridges."""
    strong: dict[int, float] = {}
    ordered = sorted(
        (n for idx, ev in enumerate(events or ()) if (n := normalize_event(ev, fallback_idx=idx)) is not None),
        key=lambda n: (float(n.get("ts") or 0.0), int(n.get("idx") or 0)),
    )
    for norm in ordered:
        mid = int(norm["item_id"])
        etype = str(norm["type"])
        val = norm.get("value")
        if etype == "rate" and val is not None:
            fval = float(val)
            if fval <= 0.0:
                strong.pop(mid, None)
            elif fval >= 4.0:
                strong[mid] = max(strong.get(mid, 0.0), fval)
            elif fval <= 2.5:
                strong.pop(mid, None)
        elif etype == "like":
            strong[mid] = max(strong.get(mid, 0.0), 4.0)
        elif etype in ("unlike", "dislike", "ignore", "dismiss"):
            strong.pop(mid, None)

    if strong:
        return [mid for mid, _ in sorted(strong.items(), key=lambda kv: (-kv[1], kv[0]))]

    fallback_pos = state.get("pos_ids") or ()
    return [int(mid) for mid in fallback_pos if int(mid) > 0]


def _bridge_details(
    cand: Mapping[str, Any],
    cand_idx: int,
    anchor_features: list[tuple[int, int | None, str | None, set[str], set[str], set[str], set[str]]],
    item_matrix: np.ndarray | None,
) -> tuple[float, int | None, str | None, list[str]]:
    """Compute best bridge affinity score, anchor id/title, and shared DNA tags."""
    if not anchor_features:
        return 0.0, None, None, []

    c_genres = set(item_genres(cand))
    c_moods = set(item_moods(cand))
    c_dirs = set(item_directors(cand))
    c_kw = _item_keywords(cand)

    best_score = -1.0
    best_anchor_id: int | None = None
    best_anchor_title: str | None = None
    best_tags: list[str] = []
    mat_rows = item_matrix.shape[0] if item_matrix is not None else 0
    cand_vec = item_matrix[cand_idx] if (item_matrix is not None and cand_idx < mat_rows) else None

    for a_idx, a_id, a_title, a_genres, a_moods, a_dirs, a_kw in anchor_features:
        shared_moods = c_moods & a_moods
        shared_dirs = c_dirs & a_dirs
        shared_kw = c_kw & a_kw
        shared_genres = c_genres & a_genres

        dna_score = (
            min(0.45, 0.25 * len(shared_moods))
            + min(0.40, 0.35 * len(shared_dirs))
            + min(0.30, 0.15 * len(shared_kw))
            + min(0.25, 0.12 * len(shared_genres))
        )
        cos_sim = 0.0
        if cand_vec is not None and a_idx < mat_rows:
            raw_cos = float(cand_vec @ item_matrix[a_idx])
            cos_sim = max(0.0, min(1.0, raw_cos)) if math.isfinite(raw_cos) else 0.0

        blended = 0.55 * cos_sim + 0.45 * min(1.0, dna_score)
        if blended > best_score:
            best_score = blended
            best_anchor_id = a_id
            best_anchor_title = a_title
            tags: list[str] = []
            if shared_dirs:
                tags.append("craft")
            if shared_moods:
                tags.append("mood")
            if shared_kw:
                tags.append("themes")
            elif shared_genres and not tags:
                tags.append("energy")
            best_tags = tags

    if best_score < 0.0:
        return 0.0, None, None, []

    return max(0.0, min(1.0, best_score)), best_anchor_id, best_anchor_title, best_tags


def _build_muse_reason(
    cand: Mapping[str, Any],
    *,
    is_new_lang: bool,
    new_genres: list[str],
    dominant_genre: str | None,
    anchor_title: str | None,
    bridge_tags: list[str],
) -> str:
    lang = item_lang(cand)
    lang_label = _LANG_LABELS.get(lang, lang.upper() if lang else "")
    dom_label = dominant_genre.title() if dominant_genre else "usual picks"
    cand_genre = new_genres[0].title() if new_genres else (item_genres(cand)[0].title() if item_genres(cand) else "Pick")

    if bridge_tags:
        dna_phrase = " & ".join(bridge_tags[:2])
    else:
        dna_phrase = "tone & craft"

    if is_new_lang and lang_label:
        prefix = f"Cross-language {lang_label} {cand_genre}"
    elif dominant_genre and new_genres:
        prefix = f"Beyond your usual {dom_label} ({cand_genre})"
    else:
        prefix = f"Unexpected {cand_genre} gem"

    if anchor_title:
        short_title = anchor_title if len(anchor_title) <= 32 else anchor_title[:29].rstrip() + "..."
        return f"{prefix} — shares {dna_phrase} with {short_title}"
    return f"{prefix} — high-craft discovery outside your main rotation"


def compute_muse_discoveries(
    catalog: Sequence[Mapping[str, Any]],
    events: Sequence[Mapping[str, Any]],
    ranked_items: Sequence[Mapping[str, Any]] | None = None,
    *,
    top_k: int = 6,
    user_state: Mapping[str, Any] | None = None,
    embeddings: dict[int, Any] | np.ndarray | None = None,
    item_matrix: np.ndarray | None = None,
    today: date | str | None = None,
) -> list[dict[str, Any]]:
    """Return up to ``top_k`` grounded serendipity picks beyond the user's echo chamber."""
    k = max(0, int(top_k))
    if k == 0 or not catalog:
        return []

    state = user_state if user_state is not None else build_user_state(list(events or ()))
    excluded_ids = _collect_all_excluded_ids(events, state)

    id_to_idx: dict[int, int] = {}
    for idx, mv in enumerate(catalog):
        mid = item_id(mv)
        if mid > 0 and mid not in id_to_idx:
            id_to_idx[mid] = idx

    anchor_ids = _extract_anchor_ids(events, state)
    anchor_indices = [id_to_idx[mid] for mid in anchor_ids if mid in id_to_idx]

    # Measure dominant languages and genres from positive history & precompute anchor feature sets once
    lang_counts: Counter[str] = Counter()
    genre_counts: Counter[str] = Counter()
    anchor_features: list[tuple[int, int | None, str | None, set[str], set[str], set[str], set[str]]] = []
    for a_idx in anchor_indices:
        mv = catalog[a_idx]
        lang = item_lang(mv)
        if lang:
            lang_counts[lang] += 1
        g_list = item_genres(mv)
        for g in g_list:
            genre_counts[g] += 1
        aid = item_id(mv)
        anchor_features.append(
            (
                a_idx,
                aid if aid > 0 else None,
                str(mv.get("title") or "").strip() or None,
                set(g_list),
                set(item_moods(mv)),
                set(item_directors(mv)),
                _item_keywords(mv),
            )
        )

    total_anchors = max(1, len(anchor_indices))
    dominant_genre = genre_counts.most_common(1)[0][0] if genre_counts else None
    dominant_langs = {lg for lg, cnt in lang_counts.items() if (cnt / total_anchors) >= 0.5}
    dominant_genres = {g for g, cnt in genre_counts.items() if (cnt / total_anchors) >= 0.4}

    static = extract_static_signals(list(catalog), today=today)
    quality_arr = static["bayesian_quality"]

    resolved_matrix: np.ndarray | None = None
    if item_matrix is not None and getattr(item_matrix, "shape", (0,))[0] == len(catalog):
        resolved_matrix = item_matrix
    elif embeddings is not None and anchor_indices:
        try:
            _, emb_map, mat = build_catalog_embeddings(list(catalog), embeddings, dim=64)
            if emb_map and mat.shape[0] == len(catalog):
                resolved_matrix = mat
        except Exception:
            resolved_matrix = None
    elif anchor_indices:
        try:
            _, emb_map, mat = build_catalog_embeddings(list(catalog), None, dim=64)
            if emb_map and mat.shape[0] == len(catalog):
                resolved_matrix = mat
        except Exception:
            resolved_matrix = None

    top_ranked_ids = {
        int(it.get("tmdb_id") or 0)
        for it in list(ranked_items or ())[: max(3, k)]
        if it.get("tmdb_id")
    }

    scored: list[dict[str, Any]] = []
    for idx, mv in enumerate(catalog):
        mid = item_id(mv)
        if mid <= 0 or mid in excluded_ids:
            continue
        if not is_modern_release(mv) or not is_released(mv.get("release_date"), today):
            continue

        lang = item_lang(mv)
        genres = item_genres(mv)
        quality = float(quality_arr[idx]) if idx < len(quality_arr) else 0.5

        bridge_score, anchor_id, anchor_title, bridge_tags = _bridge_details(
            mv, idx, anchor_features, resolved_matrix
        )

        # Novelty / anti-echo-chamber bonus
        if anchor_indices:
            lang_freq = lang_counts.get(lang, 0) / total_anchors
            lang_novelty = 1.0 - lang_freq
            if genres:
                genre_freqs = [genre_counts.get(g, 0) / total_anchors for g in genres]
                genre_novelty = 1.0 - (sum(genre_freqs) / len(genre_freqs))
            else:
                genre_novelty = 0.5
            novelty_score = 0.52 * genre_novelty + 0.48 * lang_novelty
            # Gentle bonus when item is not already sitting at the top of the standard feed
            explore_nudge = 0.08 if mid not in top_ranked_ids else -0.06
            is_new_lang = bool(lang and lang not in dominant_langs and lang_counts)
            new_genres = [g for g in genres if g not in dominant_genres]
        else:
            # Cold-start: surface diverse high-craft picks across languages & genres
            novelty_score = 0.65
            explore_nudge = 0.05 if mid not in top_ranked_ids else 0.0
            is_new_lang = False
            new_genres = genres

        total_score = float(
            max(
                0.0,
                min(
                    1.0,
                    0.34 * quality + 0.30 * bridge_score + 0.36 * novelty_score + explore_nudge,
                ),
            )
        )

        reason = _build_muse_reason(
            mv,
            is_new_lang=is_new_lang,
            new_genres=new_genres,
            dominant_genre=dominant_genre,
            anchor_title=anchor_title,
            bridge_tags=bridge_tags,
        )

        yr = movie_release_year(mv)
        scored.append(
            {
                "tmdb_id": mid,
                "title": str(mv.get("title") or ""),
                "lang_code": lang,
                "genres": [g.title() for g in genres],
                "year": yr if yr and yr > 0 else None,
                "score": round(total_score, 5),
                "novelty_score": round(float(novelty_score), 4),
                "bridge_score": round(float(bridge_score), 4),
                "anchor_tmdb_id": anchor_id,
                "anchor_title": anchor_title,
                "muse_reason": reason,
                "_primary_genre": genres[0] if genres else "",
            }
        )

    scored.sort(key=lambda x: (-x["score"], -x["novelty_score"], x["tmdb_id"]))

    # Greedy diversity selection across languages and genres when catalog permits
    selected: list[dict[str, Any]] = []
    remaining = list(scored)
    used_langs: Counter[str] = Counter()
    used_genres: Counter[str] = Counter()

    while remaining and len(selected) < k:
        best_pos = 0
        best_adj = -1.0
        for pos, cand in enumerate(remaining[: max(k * 6, 40)]):
            lg = cand["lang_code"]
            pg = cand["_primary_genre"]
            lang_penalty = 0.16 * used_langs[lg] if lg else 0.0
            genre_penalty = 0.14 * used_genres[pg] if pg else 0.0
            adj = cand["score"] - lang_penalty - genre_penalty
            if adj > best_adj:
                best_adj = adj
                best_pos = pos

        pick = remaining.pop(best_pos)
        if pick["lang_code"]:
            used_langs[pick["lang_code"]] += 1
        if pick["_primary_genre"]:
            used_genres[pick["_primary_genre"]] += 1
        pick.pop("_primary_genre", None)
        selected.append(pick)

    return selected
