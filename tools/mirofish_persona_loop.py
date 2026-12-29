#!/usr/bin/env python3
"""
MiroFish-Inspired Multi-Agent Persona Simulation & Closed-Loop Verification Tool.

Implements the 5-stage pipeline from `666ghj/MiroFish` grounded in the real
Home Theatre AI catalog (`web/public/data/catalog.json` + `meta.json`):
  1. Seed Ingestion & Catalog Knowledge Graph Construction
  2. Heterogeneous Household Persona & Requirements Orchestration (6 personas)
  3. Multi-Round Simulation Loop (Home rails, Weeknight <=2h, New This Week, Surprise Me, Similar, Voice/Search)
  4. Temporal Persona Memory Evolution across rounds (ratings, likes, dislikes, watched, searches)
  5. ReportAgent Evaluation -> `/shared/mirofish_persona_report.json`

Hard invariants enforced:
  - year >= 2000
  - is_released == True
  - zero hallucinated movie IDs
  - zero disliked/ignored leakage
  - New This Week strictly chronological OTT-verified
  - Weeknight Under 2h strictly 0 < runtime <= 120
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
CATALOG_PATH = ROOT / "web" / "public" / "data" / "catalog.json"
META_PATH = ROOT / "web" / "public" / "data" / "meta.json"
REPORT_PATH = ROOT / "shared" / "mirofish_persona_report.json"

MIROFISH_PERSONAS: list[dict[str, Any]] = [
    {
        "id": "telugu_thriller_buff",
        "name": "Telugu Thriller & Mystery Buff",
        "archetype_badge": "Thriller Tactician",
        "preferred_lang": "te",
        "preferred_genres": ["thriller", "mystery", "crime", "action"],
        "preferred_moods": ["edge_of_seat", "dark", "intense", "thriller"],
        "disliked_genres": ["animation", "music"],
        "preferred_platforms": ["Netflix", "Prime Video", "Aha"],
        "max_preferred_runtime": None,
        "device_context": "laptop",
        "voice_lang_hint": "te",
        "sample_voice_queries": [
            "best Telugu crime thriller",
            "twist mystery movies on Netflix",
        ],
        "quick_single_button_action": "surprise",
        "requirements": [
            {
                "id": "REQ-TTB-1",
                "area": "rails",
                "requirement": "Personalized Home rails rank investigative thrillers above rom-coms after 5-star ratings",
                "target_metric": "taste_hit_rate_at_5 >= 0.60",
            },
            {
                "id": "REQ-TTB-2",
                "area": "similar",
                "requirement": "Similar page shows match breakdown and suppresses disliked titles",
                "target_metric": "similar_precision_at_5 >= 0.70 and zero_dislike_leakage == true",
            },
            {
                "id": "REQ-TTB-3",
                "area": "single_button",
                "requirement": "One-tap Surprise Me picks unseen high-affinity thrillers without repeats",
                "target_metric": "surprise_non_repeat_rate == 1.0",
            },
        ],
    },
    {
        "id": "family_weekend_host",
        "name": "Family Weekend Host",
        "archetype_badge": "Family Curator",
        "preferred_lang": "te",
        "preferred_genres": ["family", "comedy", "drama", "romance"],
        "preferred_moods": ["feel-good", "family", "light", "warm", "comedy"],
        "disliked_genres": ["horror"],
        "preferred_platforms": ["Prime Video", "JioHotstar", "Aha", "ETV Win"],
        "max_preferred_runtime": 155,
        "device_context": "tv",
        "voice_lang_hint": "te",
        "sample_voice_queries": [
            "clean Telugu family comedy",
            "feel good movies to watch with parents",
        ],
        "quick_single_button_action": "surprise",
        "requirements": [
            {
                "id": "REQ-FWH-1",
                "area": "rails",
                "requirement": "Zero horror/disliked leakage across every Home rail",
                "target_metric": "zero_dislike_leakage == true",
            },
            {
                "id": "REQ-FWH-2",
                "area": "tv_controls",
                "requirement": "10-foot Smart TV D-pad and Smart Back close all modals cleanly",
                "target_metric": "tv_controls_ready == true",
            },
            {
                "id": "REQ-FWH-3",
                "area": "rails",
                "requirement": "New This Week stays strictly chronological OTT-verified weekly drops",
                "target_metric": "new_this_week_chronological == true",
            },
        ],
    },
    {
        "id": "dub_global_explorer",
        "name": "Pan-Indian & Global Dub Explorer",
        "archetype_badge": "Global Cinephile",
        "preferred_lang": "all",
        "preferred_genres": ["drama", "thriller", "adventure", "sci-fi"],
        "preferred_moods": ["thoughtful", "mind-bending", "intense"],
        "disliked_genres": [],
        "preferred_platforms": ["Netflix", "SonyLIV", "Prime Video", "MUBI"],
        "max_preferred_runtime": None,
        "device_context": "laptop",
        "voice_lang_hint": "en",
        "sample_voice_queries": [
            "Malayalam thriller dubbed in Telugu",
            "mind bending sci-fi like Inception",
        ],
        "quick_single_button_action": "similar",
        "requirements": [
            {
                "id": "REQ-DGE-1",
                "area": "similar",
                "requirement": "Similar page includes global movies even when not streaming on Indian OTT",
                "target_metric": "supports_non_india_global == true",
            },
            {
                "id": "REQ-DGE-2",
                "area": "rails",
                "requirement": "South Dubs & Cross-Language Muse adapt to user ratings & favorite directors",
                "target_metric": "taste_hit_rate_at_5 >= 0.50",
            },
        ],
    },
    {
        "id": "late_night_quick_watcher",
        "name": "Weeknight Crisp-Watch Viewer",
        "archetype_badge": "Crisp-Watch Pro",
        "preferred_lang": "en",
        "preferred_genres": ["sci-fi", "thriller", "mystery", "comedy"],
        "preferred_moods": ["mind-bending", "edge_of_seat", "light"],
        "disliked_genres": ["war"],
        "preferred_platforms": ["Netflix", "Apple TV+", "Prime Video"],
        "max_preferred_runtime": 120,
        "device_context": "mobile",
        "voice_lang_hint": "en",
        "sample_voice_queries": [
            "short thriller under 2 hours",
            "fast paced sci-fi movie",
        ],
        "quick_single_button_action": "weeknight",
        "requirements": [
            {
                "id": "REQ-LNQ-1",
                "area": "rails",
                "requirement": "Weeknight Under 2h strictly enforces 0 < runtime <= 120m",
                "target_metric": "weeknight_runtime_strict == true",
            },
            {
                "id": "REQ-LNQ-2",
                "area": "surprise_me",
                "requirement": "Surprise Me favors crisp runtimes using device clock + search history",
                "target_metric": "surprise_non_repeat_rate == 1.0",
            },
        ],
    },
    {
        "id": "tv_living_room_elder",
        "name": "Living-Room TV Remote Viewer",
        "archetype_badge": "Living-Room TV",
        "preferred_lang": "hi",
        "preferred_genres": ["drama", "family", "romance", "comedy"],
        "preferred_moods": ["feel-good", "warm", "nostalgic", "family"],
        "disliked_genres": ["horror"],
        "preferred_platforms": ["JioHotstar", "Prime Video", "ZEE5"],
        "max_preferred_runtime": None,
        "device_context": "tv",
        "voice_lang_hint": "hi",
        "sample_voice_queries": [
            "classic Hindi drama",
            "inspirational comeback movie",
        ],
        "quick_single_button_action": "voice",
        "requirements": [
            {
                "id": "REQ-TLE-1",
                "area": "tv_controls",
                "requirement": "Number keys 1-9, DPAD_CENTER confirm, and Android/Tizen/webOS Back all work",
                "target_metric": "tv_controls_ready == true",
            },
            {
                "id": "REQ-TLE-2",
                "area": "voice_mic",
                "requirement": "Single-button Mic uses native Android TV voice or browser/Gemini fallback",
                "target_metric": "voice_mic_ready == true",
            },
        ],
    },
    {
        "id": "voice_social_discoverer",
        "name": "Voice & Social Reel Discoverer",
        "archetype_badge": "Trend Scout",
        "preferred_lang": "te",
        "preferred_genres": ["action", "comedy", "romance", "thriller"],
        "preferred_moods": ["intense", "comedy", "feel-good", "edge_of_seat"],
        "disliked_genres": [],
        "preferred_platforms": ["Netflix", "Aha", "Prime Video", "JioHotstar"],
        "max_preferred_runtime": None,
        "device_context": "mobile",
        "voice_lang_hint": "auto",
        "sample_voice_queries": [
            "trending Telugu action movies",
            "new OTT releases this week",
        ],
        "quick_single_button_action": "surprise",
        "requirements": [
            {
                "id": "REQ-VSD-1",
                "area": "voice_mic",
                "requirement": "Single-tap mic cleanly toggles recording and falls back smoothly if offline",
                "target_metric": "voice_mic_ready == true",
            },
            {
                "id": "REQ-VSD-2",
                "area": "rails",
                "requirement": "Trending Now adapts to user taste while New This Week stays chronological",
                "target_metric": "new_this_week_chronological == true",
            },
        ],
    },
]

_WORD_RE = re.compile(r"[a-z0-9]+")


def _parse_year(movie: dict[str, Any]) -> int:
    raw = str(movie.get("year") or movie.get("release_date") or "")
    m = re.search(r"(19|20)\d{2}", raw)
    return int(m.group(0)) if m else 0


def _lower_set(items: Any) -> set[str]:
    if isinstance(items, str):
        return {p.strip().lower() for p in items.split(",") if p.strip()}
    if not isinstance(items, list):
        return set()
    return {str(x).strip().lower() for x in items if str(x).strip()}


def _is_eligible_released(movie: dict[str, Any]) -> bool:
    return (movie.get("is_released") is True) and _parse_year(movie) >= 2000


def _matches_lang(movie: dict[str, Any], preferred_lang: str) -> bool:
    if preferred_lang == "all":
        return True
    lang_code = str(movie.get("lang_code") or movie.get("original_language") or "").lower()
    if preferred_lang == "te":
        dub_lang = str(movie.get("dub_lang") or "").strip().lower()
        cats = _lower_set(movie.get("categories"))
        audio = _lower_set(movie.get("audio_langs") or movie.get("audio_languages"))
        return lang_code == "te" or (
            dub_lang in ("", "te")
            and (dub_lang == "te" or "telugu_dubbed" in cats or "te" in audio)
        )
    return lang_code == preferred_lang


def build_knowledge_graph_summary(catalog: list[dict[str, Any]]) -> dict[str, int]:
    directors: set[str] = set()
    actors: set[str] = set()
    genres: set[str] = set()
    platforms: set[str] = set()
    keywords: set[str] = set()
    telugu_dubs = 0

    for mv in catalog:
        d = str(mv.get("director") or "").strip().lower()
        if d:
            directors.add(d)
        actors.update(_lower_set(mv.get("cast")))
        genres.update(_lower_set(mv.get("genres")))
        platforms.update(_lower_set(mv.get("platforms")))
        keywords.update(_lower_set(mv.get("keywords")))
        if mv.get("is_dub") or mv.get("is_dubbed"):
            telugu_dubs += 1

    return {
        "node_count": len(catalog) + len(directors) + len(actors) + len(genres) + len(platforms) + len(keywords),
        "movie_count": len(catalog),
        "director_nodes": len(directors),
        "actor_nodes": len(actors),
        "genre_nodes": len(genres),
        "platform_nodes": len(platforms),
        "keyword_nodes": len(keywords),
        "telugu_dub_count": telugu_dubs,
    }


def _movie_matches_persona(movie: dict[str, Any], persona: dict[str, Any]) -> bool:
    genres = _lower_set(movie.get("genres"))
    moods = _lower_set(movie.get("moods"))
    if any(dg in genres for dg in persona["disliked_genres"]):
        return False
    return (
        any(g in genres for g in persona["preferred_genres"])
        or any(m in moods for m in persona["preferred_moods"])
    )


def _compute_taste_weights(
    by_id: dict[int, dict[str, Any]],
    ratings: dict[int, int],
    likes: set[int],
    dislikes: set[int],
) -> dict[str, dict[str, float]]:
    genre_w: dict[str, float] = defaultdict(float)
    mood_w: dict[str, float] = defaultdict(float)
    dir_w: dict[str, float] = defaultdict(float)
    cast_w: dict[str, float] = defaultdict(float)
    kw_w: dict[str, float] = defaultdict(float)

    def apply(mid: int, weight: float) -> None:
        mv = by_id.get(mid)
        if not mv:
            return
        for g in _lower_set(mv.get("genres")):
            genre_w[g] += weight
        for m in _lower_set(mv.get("moods")):
            mood_w[m] += weight * 0.85
        d = str(mv.get("director") or "").strip().lower()
        if d:
            dir_w[d] += weight * 1.15
        for c in list(_lower_set(mv.get("cast")))[:4]:
            cast_w[c] += weight * 0.55
        for k in list(_lower_set(mv.get("keywords")))[:6]:
            kw_w[k] += weight * 0.45

    for mid, star in ratings.items():
        delta = (star - 3.0) * 0.8
        if delta != 0:
            apply(mid, delta)
    for mid in likes:
        if mid not in ratings:
            apply(mid, 1.2)
    for mid in dislikes:
        if mid not in ratings:
            apply(mid, -1.6)

    return {
        "genre": dict(genre_w),
        "mood": dict(mood_w),
        "director": dict(dir_w),
        "cast": dict(cast_w),
        "keyword": dict(kw_w),
    }


def _score_movie_for_persona(
    movie: dict[str, Any],
    weights: dict[str, dict[str, float]],
    persona: dict[str, Any],
    search_tokens: set[str],
) -> float:
    base_q = float(movie.get("score_num") or 6.5) / 10.0
    g_score = sum(weights["genre"].get(g, 0.0) for g in _lower_set(movie.get("genres")))
    m_score = sum(weights["mood"].get(m, 0.0) for m in _lower_set(movie.get("moods")))
    d_key = str(movie.get("director") or "").strip().lower()
    d_score = weights["director"].get(d_key, 0.0)
    c_score = sum(weights["cast"].get(c, 0.0) for c in _lower_set(movie.get("cast")))
    k_score = sum(weights["keyword"].get(k, 0.0) for k in _lower_set(movie.get("keywords")))

    # Platform affinity & query resonance
    plats = {p.lower() for p in (movie.get("platforms") or [])}
    plat_bonus = 0.25 if any(p.lower() in plats for p in persona["preferred_platforms"]) else 0.0
    text_blob = " ".join(
        [
            str(movie.get("title") or ""),
            " ".join(movie.get("genres") or []),
            " ".join(movie.get("keywords") or []),
        ]
    ).lower()
    query_bonus = 0.15 * sum(1 for tok in search_tokens if re.search(rf"(?<!\w){re.escape(tok)}(?!\w)", text_blob))

    max_rt = persona["max_preferred_runtime"]
    rt = int(movie.get("runtime") or 0)
    rt_bonus = 0.25 if (max_rt and 0 < rt <= max_rt) else 0.0

    return base_q + g_score * 0.42 + m_score * 0.26 + d_score * 0.35 + c_score * 0.18 + k_score * 0.14 + plat_bonus + min(0.6, query_bonus) + rt_bonus


def _rank_similar(
    anchor: dict[str, Any],
    catalog: list[dict[str, Any]],
    dislikes: set[int],
    limit: int = 5,
) -> list[dict[str, Any]]:
    a_genres = _lower_set(anchor.get("genres"))
    a_moods = _lower_set(anchor.get("moods"))
    a_kw = _lower_set(anchor.get("keywords"))
    a_cast = _lower_set(anchor.get("cast"))
    a_dir = str(anchor.get("director") or "").strip().lower()
    a_id = int(anchor["id"])

    scored: list[tuple[float, dict[str, Any]]] = []
    for cand in catalog:
        cid = int(cand["id"])
        if cid == a_id or cid in dislikes or not _is_eligible_released(cand):
            continue
        c_genres = _lower_set(cand.get("genres"))
        c_moods = _lower_set(cand.get("moods"))
        c_kw = _lower_set(cand.get("keywords"))
        c_cast = _lower_set(cand.get("cast"))
        c_dir = str(cand.get("director") or "").strip().lower()

        g_jaccard = len(a_genres & c_genres) / max(1, len(a_genres | c_genres))
        m_jaccard = len(a_moods & c_moods) / max(1, len(a_moods | c_moods))
        k_jaccard = len(a_kw & c_kw) / max(1, len(a_kw | c_kw))
        dir_match = 1.0 if (a_dir and a_dir == c_dir) else 0.0
        cast_match = min(1.0, len(a_cast & c_cast) / 2.0)
        quality = float(cand.get("score_num") or 6.5) / 10.0

        sim = (
            g_jaccard * 0.36
            + m_jaccard * 0.22
            + k_jaccard * 0.20
            + dir_match * 0.12
            + cast_match * 0.06
            + quality * 0.04
        )
        scored.append((sim, cand))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [c for _, c in scored[:limit]]


_SEARCH_SYNONYMS: dict[str, list[str]] = {
    "inspirational": ["comeback", "underdog", "motivation", "biopic", "sports", "drama", "feel-good", "triumph"],
    "comeback": ["underdog", "redemption", "sports", "drama", "rise", "inspirational"],
    "short": ["crisp", "fast", "thriller"],
    "trending": ["action", "blockbuster", "popular", "hit"],
}


def _search_catalog(catalog: list[dict[str, Any]], query: str) -> list[dict[str, Any]]:
    stop = {"best", "movies", "movie", "on", "to", "watch", "with", "under", "hours", "in", "like", "this", "week"}
    raw_tokens = [t for t in _WORD_RE.findall(query.lower()) if len(t) >= 2 and t not in stop]
    if not raw_tokens:
        return []
    expanded_tokens: list[str] = list(raw_tokens)
    for tok in raw_tokens:
        expanded_tokens.extend(_SEARCH_SYNONYMS.get(tok, []))
    tokens = list(dict.fromkeys(expanded_tokens))
    hits: list[tuple[int, dict[str, Any]]] = []
    for mv in catalog:
        if not _is_eligible_released(mv):
            continue
        haystack = " ".join(
            [
                str(mv.get("title") or ""),
                str(mv.get("director") or ""),
                str(mv.get("language") or ""),
                str(mv.get("overview") or ""),
                str(mv.get("why") or ""),
                " ".join(mv.get("genres") or []),
                " ".join(mv.get("moods") or []),
                " ".join(mv.get("keywords") or []),
                " ".join(mv.get("platforms") or []),
            ]
        ).lower()
        score = sum(1 for tok in tokens if re.search(rf"(?<!\w){re.escape(tok)}(?!\w)", haystack))
        if score > 0:
            hits.append((score, mv))
    hits.sort(key=lambda p: (p[0], float(p[1].get("score_num") or 0)), reverse=True)
    return [m for _, m in hits[:20]]


def _check_new_this_week_chronological(catalog: list[dict[str, Any]], meta_path: Path = META_PATH) -> bool:
    by_id = {int(m["id"]): m for m in catalog if m.get("id")}
    if meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        ntw_ids = [int(x) for x in (meta.get("new_this_week") or []) if int(x) in by_id]
        if ntw_ids:
            dates = [
                str(by_id[mid].get("ott_first_seen_at") or by_id[mid].get("release_date") or "")[:10]
                for mid in ntw_ids
            ]
            return all(by_id[mid].get("is_ott_available") for mid in ntw_ids) and dates == sorted(dates, reverse=True)
    return False


def run_mirofish_loop(
    catalog: list[dict[str, Any]],
    rounds: int = 3,
) -> dict[str, Any]:
    by_id = {int(m["id"]): m for m in catalog}
    valid_ids = set(by_id.keys())
    graph_summary = build_knowledge_graph_summary(catalog)
    ntw_chronological = _check_new_this_week_chronological(catalog)

    persona_results: list[dict[str, Any]] = []
    failed_checks: list[str] = []

    for persona in MIROFISH_PERSONAS:
        eligible_pool = [
            m for m in catalog if _is_eligible_released(m) and _matches_lang(m, persona["preferred_lang"])
        ]
        if len(eligible_pool) < 25:
            eligible_pool = [m for m in catalog if _is_eligible_released(m)]

        # Stage 2: Seed realistic persona interaction history from real catalog
        seed_pos = [m for m in eligible_pool if _movie_matches_persona(m, persona)]
        seed_pos.sort(key=lambda m: float(m.get("score_num") or 0), reverse=True)
        seed_neg = [
            m
            for m in eligible_pool
            if persona["disliked_genres"]
            and any(dg in _lower_set(m.get("genres")) for dg in persona["disliked_genres"])
        ]
        if not seed_neg:
            seed_neg = [m for m in eligible_pool if not _movie_matches_persona(m, persona)][:3]

        ratings: dict[int, int] = {}
        likes: set[int] = set()
        dislikes: set[int] = set()
        watched: set[int] = set()
        recent_surprise: list[int] = []
        search_tokens: set[str] = set()

        for mv in seed_pos[:4]:
            mid = int(mv["id"])
            ratings[mid] = 5
            likes.add(mid)
            watched.add(mid)
        for mv in seed_neg[:2]:
            mid = int(mv["id"])
            ratings[mid] = 1
            dislikes.add(mid)

        round_snapshots: list[dict[str, Any]] = []
        final_top_picks: list[dict[str, Any]] = []

        # Stage 3 & 4: Iterative multi-round simulation + temporal memory update
        for r in range(1, rounds + 1):
            q = persona["sample_voice_queries"][(r - 1) % len(persona["sample_voice_queries"])]
            search_tokens.update(_WORD_RE.findall(q.lower()))

            weights = _compute_taste_weights(by_id, ratings, likes, dislikes)
            candidates = [
                m
                for m in eligible_pool
                if int(m["id"]) not in dislikes and int(m["id"]) not in watched
            ]
            ranked = sorted(
                candidates,
                key=lambda m: _score_movie_for_persona(m, weights, persona, search_tokens),
                reverse=True,
            )
            top10 = ranked[:10]
            top5 = top10[:5]

            # Weeknight Under 2h surface
            weeknight = [
                m for m in ranked if 0 < int(m.get("runtime") or 0) <= 120
            ][:10]

            # Surprise Me anti-repeat selection
            surprise_pool = [m for m in ranked[:20] if int(m["id"]) not in recent_surprise]
            surprise_pick = surprise_pool[0] if surprise_pool else (ranked[0] if ranked else None)
            surprise_id = int(surprise_pick["id"]) if surprise_pick else None
            surprise_repeated = surprise_id in recent_surprise if surprise_id is not None else False
            if surprise_id is not None:
                recent_surprise.append(surprise_id)

            # Similar page check
            anchor = seed_pos[0] if seed_pos else top5[0]
            sim_top5 = _rank_similar(anchor, catalog, dislikes, limit=5)
            anchor_genres = _lower_set(anchor.get("genres"))
            sim_hits = sum(1 for m in sim_top5 if anchor_genres & _lower_set(m.get("genres")))
            similar_precision_at_5 = sim_hits / max(1, len(sim_top5))

            # Voice search check
            voice_hits = _search_catalog(catalog, q)

            # Invariant verification
            all_surfaced = top10 + weeknight + sim_top5 + ([surprise_pick] if surprise_pick else [])
            zero_hallucinated_ids = all(int(m["id"]) in valid_ids for m in all_surfaced)
            zero_dislike_leakage = all(int(m["id"]) not in dislikes for m in all_surfaced)
            year_2000_compliant = all(_parse_year(m) >= 2000 for m in all_surfaced)
            released_compliant = all(bool(m.get("is_released", True)) for m in all_surfaced)
            weeknight_strict_sub2h = all(0 < int(m.get("runtime") or 0) <= 120 for m in weeknight)

            taste_hit_rate_at_5 = sum(
                1 for m in top5 if _movie_matches_persona(m, persona)
            ) / max(1, len(top5))

            round_snapshots.append(
                {
                    "round": r,
                    "signal_count": len(ratings) + len(likes) + len(dislikes),
                    "taste_hit_rate_at_5": round(taste_hit_rate_at_5, 3),
                    "similar_precision_at_5": round(similar_precision_at_5, 3),
                    "zero_hallucinated_ids": zero_hallucinated_ids,
                    "zero_dislike_leakage": zero_dislike_leakage,
                    "year_2000_compliant": year_2000_compliant,
                    "released_compliant": released_compliant,
                    "weeknight_strict_sub2h": weeknight_strict_sub2h,
                    "new_this_week_chronological": ntw_chronological,
                    "surprise_pick_id": surprise_id,
                    "surprise_repeated": surprise_repeated,
                    "voice_query": q,
                    "voice_search_hit_count": len(voice_hits),
                }
            )
            final_top_picks = top5

            # Temporal memory update for next round
            if top5:
                picked = top5[0]
                pid = int(picked["id"])
                likes_it = _movie_matches_persona(picked, persona)
                ratings[pid] = 5 if likes_it else 2
                watched.add(pid)
                if likes_it:
                    likes.add(pid)
                else:
                    dislikes.add(pid)

        avg_hit = sum(s["taste_hit_rate_at_5"] for s in round_snapshots) / len(round_snapshots)
        avg_sim = sum(s["similar_precision_at_5"] for s in round_snapshots) / len(round_snapshots)
        non_repeat_rate = sum(1 for s in round_snapshots if not s["surprise_repeated"]) / len(round_snapshots)
        all_invariants_passed = all(
            s["zero_hallucinated_ids"]
            and s["zero_dislike_leakage"]
            and s["year_2000_compliant"]
            and s["released_compliant"]
            and s["weeknight_strict_sub2h"]
            and s["new_this_week_chronological"]
            and not s["surprise_repeated"]
            and s["voice_search_hit_count"] > 0
            for s in round_snapshots
        )

        if not all_invariants_passed:
            failed_checks.append(f"{persona['id']}: hard invariant or voice hit check failed")

        persona_results.append(
            {
                "persona_id": persona["id"],
                "persona_name": persona["name"],
                "archetype_badge": persona["archetype_badge"],
                "device_context": persona["device_context"],
                "voice_lang_hint": persona["voice_lang_hint"],
                "quick_single_button_action": persona["quick_single_button_action"],
                "requirements": persona["requirements"],
                "rounds": round_snapshots,
                "avg_taste_hit_rate_at_5": round(avg_hit, 3),
                "avg_similar_precision_at_5": round(avg_sim, 3),
                "surprise_non_repeat_rate": round(non_repeat_rate, 3),
                "all_invariants_passed": all_invariants_passed,
                "predicted_top_picks": [
                    {
                        "id": int(m["id"]),
                        "title": m.get("title", ""),
                        "year": str(m.get("year", "")),
                        "genres": m.get("genres", []),
                        "runtime": m.get("runtime"),
                    }
                    for m in final_top_picks
                ],
            }
        )

    overall_hit = sum(r["avg_taste_hit_rate_at_5"] for r in persona_results) / max(1, len(persona_results))
    overall_sim = sum(r["avg_similar_precision_at_5"] for r in persona_results) / max(1, len(persona_results))
    overall_non_rep = sum(r["surprise_non_repeat_rate"] for r in persona_results) / max(1, len(persona_results))
    overall_score = int(round((overall_hit * 0.40 + overall_sim * 0.35 + overall_non_rep * 0.25) * 100))

    return {
        "engine": "MiroFish-CineQ-Loop-v1",
        "source_architecture": "https://github.com/666ghj/MiroFish",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "rounds_per_persona": rounds,
        "graph_summary": graph_summary,
        "persona_count": len(persona_results),
        "overall_score": overall_score,
        "all_personas_converged": len(failed_checks) == 0 and all(r["all_invariants_passed"] for r in persona_results),
        "failed_checks": failed_checks,
        "persona_results": persona_results,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run MiroFish Persona Simulation & Convergence Loop")
    parser.add_argument("--rounds", type=int, default=3, help="Simulation rounds per persona")
    parser.add_argument("--out", type=Path, default=REPORT_PATH, help="Output JSON report path")
    args = parser.parse_args()

    if not CATALOG_PATH.exists():
        print(f"ERROR: Catalog not found at {CATALOG_PATH}", file=sys.stderr)
        return 1

    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    report = run_mirofish_loop(catalog, rounds=max(2, args.rounds))

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(
        f"MiroFish Loop Complete: {report['persona_count']} personas x {report['rounds_per_persona']} rounds | "
        f"graph={report['graph_summary']['node_count']} nodes ({report['graph_summary']['movie_count']} movies) | "
        f"score={report['overall_score']}/100 | converged={report['all_personas_converged']}"
    )
    if report["failed_checks"]:
        for err in report["failed_checks"]:
            print(f"  FAILED: {err}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
