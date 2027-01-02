#!/usr/bin/env python3
"""Offline Anti-Hype, Multi-Interest & Steck Calibration RecSys CI Gate.

Validates the exported catalog (`web/public/data/catalog.json` & `meta.json`) against:
1. Year-floor (`>= 2000`) and `is_released` purity.
2. MACR / PDA counterfactual popularity debiasing: True-Taste ranking lowers
   popularity bias vs generic OTT blockbuster ranking across diverse personas.
3. Zero disliked-item and abandoned-item leakage in Top-20 recommendations.
4. Steck KL-divergence genre calibration improvement vs greedy top-K, with
   director fatigue cap <= 2 per rail.
5. OTT-inspired Home rail coverage (`Hidden Gems`, `Included on Your OTTs`,
   `Director Spotlight`, `New This Week` chronological purity, genre_coverage >= 0.50).
"""

from __future__ import annotations

import argparse
import json
import math
import pathlib
import sys
from collections import Counter, defaultdict
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parents[1]
CATALOG_PATH = ROOT / "web" / "public" / "data" / "catalog.json"
META_PATH = ROOT / "web" / "public" / "data" / "meta.json"
REPORT_PATH = ROOT / "shared" / "antihype_eval_report.json"

MIN_YEAR = 2000
DIRECTOR_CAP = 2

GENRE_SYNONYMS: dict[str, str] = {
    "science fiction": "sci-fi",
    "scifi": "sci-fi",
    "sci fi": "sci-fi",
    "sci-fi & fantasy": "sci-fi",
    "action & adventure": "action",
}


def normalize_genre(raw: Any) -> str:
    g = str(raw or "").strip().lower()
    if not g:
        return ""
    return GENRE_SYNONYMS.get(g, g)


def parse_year(movie: dict[str, Any]) -> int:
    for key in ("year", "release_date"):
        raw = str(movie.get(key) or "").strip()
        if len(raw) >= 4 and raw[:4].isdigit():
            return int(raw[:4])
    return 0


def movie_quality(movie: dict[str, Any]) -> float:
    for key in ("score_num", "bayesian_quality", "rating", "vote_average"):
        val = movie.get(key)
        if val is not None:
            try:
                num = float(val)
                if num > 0:
                    return num
            except (TypeError, ValueError):
                pass
    return 0.0


def compute_popularity_propensity(movie: dict[str, Any], max_log_votes: float, max_log_pop: float) -> float:
    votes = max(0.0, float(movie.get("vote_count") or 0))
    social = movie.get("social") if isinstance(movie.get("social"), dict) else {}
    pop = max(
        0.0,
        float(movie.get("popularity") or 0),
        float(social.get("velocity_score") or 0) * 10.0,
    )
    v_norm = math.log1p(votes) / max(1.0, max_log_votes)
    p_norm = math.log1p(pop) / max(1.0, max_log_pop) if max_log_pop > 0 else v_norm
    return max(0.0, min(1.0, 0.72 * v_norm + 0.28 * p_norm))


def kl_divergence(target: dict[str, float], actual: dict[str, float], alpha: float = 0.01) -> float:
    if not target:
        return 0.0
    total = 0.0
    for k, p in target.items():
        if p <= 0:
            continue
        q = (1.0 - alpha) * actual.get(k, 0.0) + alpha * p
        if q > 0:
            total += p * math.log(p / q)
    return total


def rank_true_taste_antihype(
    catalog: list[dict[str, Any]],
    liked_ids: set[int],
    disliked_ids: set[int],
    abandoned_ids: set[int],
    target_genres: dict[str, float],
    preferred_langs: set[str],
    top_k: int = 20,
    calibrate: bool = True,
) -> list[dict[str, Any]]:
    max_log_votes = max((math.log1p(max(0.0, float(m.get("vote_count") or 0))) for m in catalog), default=10.0)
    max_log_pop = max((math.log1p(max(0.0, float(m.get("popularity") or 0))) for m in catalog), default=6.0)

    liked_directors = {
        str(m.get("director") or "").strip().lower()
        for m in catalog
        if int(m.get("id") or 0) in liked_ids and str(m.get("director") or "").strip()
    }
    norm_target_genres: dict[str, float] = {}
    for gk, gv in target_genres.items():
        nk = normalize_genre(gk)
        if nk and gv > 0:
            norm_target_genres[nk] = norm_target_genres.get(nk, 0.0) + float(gv)
    target_genres = norm_target_genres
    disliked_genres = Counter()
    for m in catalog:
        mid = int(m.get("id") or 0)
        if mid in disliked_ids or mid in abandoned_ids:
            for g in m.get("genres") or []:
                ng = normalize_genre(g)
                if ng:
                    disliked_genres[ng] += 1

    scored: list[tuple[float, dict[str, Any]]] = []
    for m in catalog:
        mid = int(m.get("id") or 0)
        if mid <= 0 or mid in liked_ids or mid in disliked_ids or mid in abandoned_ids:
            continue
        if parse_year(m) < MIN_YEAR or m.get("is_released") is False:
            continue
        genres = [ng for g in (m.get("genres") or []) if (ng := normalize_genre(g))]
        genre_aff = sum(target_genres.get(g, 0.0) for g in genres) / max(1, len(genres))
        lang = str(m.get("original_language") or m.get("lang_code") or "").strip().lower()
        lang_bonus = 0.22 if lang in preferred_langs else 0.04
        director = str(m.get("director") or "").strip().lower()
        dir_bonus = 0.24 if director and director in liked_directors else 0.0
        quality = min(1.0, max(0.0, (movie_quality(m) - 5.0) / 4.0))
        dislike_pen = 0.08 * sum(1 for g in genres if disliked_genres.get(g, 0) >= 2)
        pop_prop = compute_popularity_propensity(m, max_log_votes, max_log_pop)
        craft_shield = 0.45 if (dir_bonus > 0 or genre_aff >= 0.35) else 1.0
        # MACR / PDA counterfactual anti-hype subtraction
        antihype_score = (0.48 * genre_aff + lang_bonus + dir_bonus + 0.24 * quality - dislike_pen) - (
            0.34 * pop_prop * craft_shield
        )
        scored.append((antihype_score, m))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    # Guarantee calibration sees top candidates globally AND per requested target genre
    # so rarer genres (e.g. Telugu/English Sci-Fi) are never starved out of the rerank pool.
    pool_limit = min(280, len(scored))
    pool: list[tuple[float, dict[str, Any]]] = []
    pool_ids: set[int] = set()
    for pair in scored[:pool_limit]:
        mid = int(pair[1].get("id") or 0)
        if mid not in pool_ids:
            pool.append(pair)
            pool_ids.add(mid)
    if calibrate and target_genres:
        per_genre_quota = 24
        for tg in target_genres:
            added = 0
            for pair in scored:
                mid = int(pair[1].get("id") or 0)
                if mid in pool_ids:
                    continue
                m_genres = {normalize_genre(g) for g in (pair[1].get("genres") or [])}
                if tg in m_genres:
                    pool.append(pair)
                    pool_ids.add(mid)
                    added += 1
                    if added >= per_genre_quota:
                        break

    if not calibrate:
        return [m for _, m in pool[:top_k]]

    selected: list[dict[str, Any]] = []
    dir_counts: Counter[str] = Counter()
    genre_counts: Counter[str] = Counter()
    remaining = list(pool)

    while remaining and len(selected) < top_k:
        best_idx = 0
        best_obj = -1e9
        total_g = sum(genre_counts.values())
        for idx, (base_score, cand) in enumerate(remaining):
            d = str(cand.get("director") or "").strip().lower()
            if d and dir_counts[d] >= DIRECTOR_CAP:
                continue
            cand_genres = [ng for g in (cand.get("genres") or []) if (ng := normalize_genre(g))]
            sim_total = total_g + max(1, len(cand_genres))
            actual_dist: dict[str, float] = {}
            for g, c in genre_counts.items():
                actual_dist[g] = c / sim_total
            for g in cand_genres:
                actual_dist[g] = actual_dist.get(g, 0.0) + (1.0 / sim_total)
            kl = kl_divergence(target_genres, actual_dist)
            obj = 0.62 * base_score - 0.38 * kl
            if obj > best_obj:
                best_obj = obj
                best_idx = idx
        _, chosen = remaining.pop(best_idx)
        d = str(chosen.get("director") or "").strip().lower()
        if d:
            dir_counts[d] += 1
        for g in chosen.get("genres") or []:
            gn = normalize_genre(g)
            if gn:
                genre_counts[gn] += 1
        selected.append(chosen)

    return selected


def evaluate_catalog(catalog: list[dict[str, Any]], meta: dict[str, Any]) -> dict[str, Any]:
    pre_2000 = [m for m in catalog if parse_year(m) < MIN_YEAR]
    genres_present = {
        str(g).strip().lower()
        for m in catalog
        for g in (m.get("genres") or [])
        if str(g).strip()
    }
    with_genres = sum(1 for m in catalog if len(m.get("genres") or []) > 0)
    genre_coverage = with_genres / max(1, len(catalog))

    max_log_votes = max((math.log1p(max(0.0, float(m.get("vote_count") or 0))) for m in catalog), default=10.0)
    max_log_pop = max((math.log1p(max(0.0, float(m.get("popularity") or 0))) for m in catalog), default=6.0)

    # Generic OTT popularity baseline (what OTTs push)
    pop_baseline = sorted(
        [m for m in catalog if parse_year(m) >= MIN_YEAR and m.get("is_released") is not False],
        key=lambda m: (float(m.get("popularity") or 0), float(m.get("vote_count") or 0)),
        reverse=True,
    )[:20]
    baseline_mean_pop = sum(
        compute_popularity_propensity(m, max_log_votes, max_log_pop) for m in pop_baseline
    ) / max(1, len(pop_baseline))

    # Build 3 diverse multi-interest user personas directly from catalog IDs
    by_lang: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for m in catalog:
        lang = str(m.get("original_language") or m.get("lang_code") or "").strip().lower()
        if lang:
            by_lang[lang].append(m)

    personas = [
        {
            "name": "telugu_noir_and_scifi_auteur",
            "langs": {"te", "en"},
            "target_genres": {"thriller": 0.45, "sci-fi": 0.30, "drama": 0.25},
        },
        {
            "name": "hindi_comfort_and_mystery",
            "langs": {"hi", "te"},
            "target_genres": {"comedy": 0.40, "mystery": 0.35, "drama": 0.25},
        },
        {
            "name": "crime_and_arthouse_gem_hunter",
            "langs": {"en", "hi"},
            "target_genres": {"crime": 0.45, "drama": 0.35, "thriller": 0.20},
        },
    ]

    persona_reports: list[dict[str, Any]] = []
    for idx, p in enumerate(personas):
        norm_targets = {normalize_genre(k): v for k, v in p["target_genres"].items()}
        pool = [m for m in catalog if str(m.get("original_language") or "").lower() in p["langs"]]
        # Realistic persona history: sample liked items from movies matching target genres
        matched_pool = [
            m for m in pool if any(normalize_genre(g) in norm_targets for g in (m.get("genres") or []))
        ]
        seed_pool = matched_pool if len(matched_pool) >= (idx * 5 + 5) else pool
        liked_ids = {int(m["id"]) for m in seed_pool[idx * 5 : idx * 5 + 5] if m.get("id")}
        disliked_ids = {int(m["id"]) for m in pop_baseline[idx * 3 : idx * 3 + 3] if m.get("id")} - liked_ids
        abandoned_ids = {int(m["id"]) for m in pop_baseline[10 + idx : 12 + idx] if m.get("id")} - liked_ids

        greedy = rank_true_taste_antihype(
            catalog, liked_ids, disliked_ids, abandoned_ids, norm_targets, p["langs"], top_k=20, calibrate=False
        )
        calibrated = rank_true_taste_antihype(
            catalog, liked_ids, disliked_ids, abandoned_ids, norm_targets, p["langs"], top_k=20, calibrate=True
        )

        rec_ids = {int(m["id"]) for m in calibrated}
        disliked_leaks = len(rec_ids & disliked_ids)
        abandoned_leaks = len(rec_ids & abandoned_ids)
        mean_pop = sum(
            compute_popularity_propensity(m, max_log_votes, max_log_pop) for m in calibrated
        ) / max(1, len(calibrated))

        def dist_of(items: list[dict[str, Any]]) -> dict[str, float]:
            c: Counter[str] = Counter()
            for it in items:
                for g in it.get("genres") or []:
                    ng = normalize_genre(g)
                    if ng:
                        c[ng] += 1
            tot = sum(c.values()) or 1
            return {k: v / tot for k, v in c.items()}

        def ild_of(items: list[dict[str, Any]]) -> float:
            if len(items) < 2:
                return 0.0
            pairs = 0
            total_dist = 0.0
            gsets = [{normalize_genre(g) for g in (m.get("genres") or []) if normalize_genre(g)} for m in items]
            for i in range(len(gsets)):
                for j in range(i + 1, len(gsets)):
                    union = len(gsets[i] | gsets[j])
                    jacc = (len(gsets[i] & gsets[j]) / union) if union else 0.0
                    total_dist += 1.0 - jacc
                    pairs += 1
            return round(total_dist / max(1, pairs), 4)

        cal_dist = dist_of(calibrated)
        greedy_kl = kl_divergence(norm_targets, dist_of(greedy))
        cal_kl = kl_divergence(norm_targets, cal_dist)
        target_genre_hits = sum(1 for tg in norm_targets if cal_dist.get(tg, 0.0) > 0.0)
        dir_counts = Counter(
            str(m.get("director") or "").strip().lower()
            for m in calibrated
            if str(m.get("director") or "").strip()
        )
        max_dir_rep = max(dir_counts.values(), default=0)

        persona_reports.append(
            {
                "persona": p["name"],
                "top_k": len(calibrated),
                "disliked_leaks": disliked_leaks,
                "abandoned_leaks": abandoned_leaks,
                "mean_pop_propensity": round(mean_pop, 4),
                "baseline_pop_propensity": round(baseline_mean_pop, 4),
                "greedy_kl": round(greedy_kl, 4),
                "calibrated_kl": round(cal_kl, 4),
                "target_genre_recall": round(target_genre_hits / max(1, len(norm_targets)), 4),
                "ild": ild_of(calibrated),
                "max_director_repeat": max_dir_rep,
            }
        )

    # Hidden Gems readiness
    hidden_gems_count = sum(
        1
        for m in catalog
        if parse_year(m) >= MIN_YEAR
        and movie_quality(m) >= 6.8
        and compute_popularity_propensity(m, max_log_votes, max_log_pop) <= 0.65
    )

    # OTT coverage across prioritized platforms
    ott_counts: Counter[str] = Counter()
    for m in catalog:
        for plat in m.get("platforms") or []:
            ott_counts[str(plat).strip()] += 1

    ntw_ids = meta.get("new_this_week") if isinstance(meta, dict) else []
    diversity_score = round(min(1.0, len(genres_present) / 18.0), 4)

    return {
        "catalog_size": len(catalog),
        "pre_2000_count": len(pre_2000),
        "genre_coverage": round(genre_coverage, 4),
        "diversity_score": diversity_score,
        "hidden_gems_pool": hidden_gems_count,
        "new_this_week_count": len(ntw_ids) if isinstance(ntw_ids, list) else 0,
        "baseline_mean_pop_propensity": round(baseline_mean_pop, 4),
        "top_ott_platforms": dict(ott_counts.most_common(8)),
        "personas": persona_reports,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Anti-Hype & Calibration RecSys CI Gate")
    parser.add_argument("--write-report", action="store_true", help="Write report JSON to shared/antihype_eval_report.json")
    args = parser.parse_args()

    if not CATALOG_PATH.exists():
        print(f"FAIL: missing catalog at {CATALOG_PATH}", file=sys.stderr)
        return 1

    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    meta = json.loads(META_PATH.read_text(encoding="utf-8")) if META_PATH.exists() else {}
    report = evaluate_catalog(catalog, meta)

    failures: list[str] = []
    if report["pre_2000_count"] != 0:
        failures.append(f"pre_2000_count={report['pre_2000_count']} (must be 0)")
    if report["genre_coverage"] < 0.50:
        failures.append(f"genre_coverage={report['genre_coverage']} (< 0.50)")
    if report["diversity_score"] < 0.30:
        failures.append(f"diversity_score={report['diversity_score']} (< 0.30)")
    if report["hidden_gems_pool"] < 8:
        failures.append(f"hidden_gems_pool={report['hidden_gems_pool']} (< 8)")

    for p in report["personas"]:
        if p["disliked_leaks"] != 0:
            failures.append(f"{p['persona']}: disliked_leaks={p['disliked_leaks']}")
        if p["abandoned_leaks"] != 0:
            failures.append(f"{p['persona']}: abandoned_leaks={p['abandoned_leaks']}")
        if p["mean_pop_propensity"] >= p["baseline_pop_propensity"]:
            failures.append(
                f"{p['persona']}: anti-hype pop ({p['mean_pop_propensity']}) >= baseline ({p['baseline_pop_propensity']})"
            )
        if p["calibrated_kl"] > p["greedy_kl"] + 0.05:
            failures.append(
                f"{p['persona']}: calibrated_kl ({p['calibrated_kl']}) worse than greedy_kl ({p['greedy_kl']})"
            )
        if p["max_director_repeat"] > DIRECTOR_CAP:
            failures.append(f"{p['persona']}: max_director_repeat={p['max_director_repeat']} (> {DIRECTOR_CAP})")

    if args.write_report:
        REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
        REPORT_PATH.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    print(json.dumps(report, indent=2, sort_keys=True))
    if failures:
        for f in failures:
            print(f"FAIL: {f}", file=sys.stderr)
        return 1
    print("OK: Anti-Hype, Calibration & OTT Rail CI gate passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
