#!/usr/bin/env python3
"""Offline classifier accuracy audit for the Home Theatre AI catalog.

No TV, no network, no paid APIs. This is the CI gate that answers one question:
*does the classifier still put the movies the menu already selected into the
right mood bucket?*

It re-runs the classifier fresh (rules tier, exactly what a cold CI runner
executes) over the full catalog and compares against the labels the last real
build wrote into `.catalog_cache.json`:

1. ``rail_coherence``  - after the production rail-mood stamping, every card in
   ``mood_rails[mood]`` advertises that mood. Hard gate (guards the stamping
   logic and the menu's self-consistency).
2. ``label_agreement`` - per-mood F1 of the fresh cold-rebuild labels vs the
   cached build labels (both stamped with rail moods). Catches silent drift
   between the build that curated the menu and what the next rebuild produces.
3. ``seed_anchors``    - curated anchor titles must land in their own bucket on
   the *raw* classifier (the truest accuracy probe). Hard gate.
4. ``advisory``        - raw rail keep-ratio before stamping, reported only:
   multi-label overlaps (a whodunit comedy classifying as thriller) are legal
   as long as the stamped menu stays coherent.
5. ``structural``      - rails non-empty, no duplicate ids, edge rail scores,
   final moods always non-empty and inside MOODS.

Exit code 0 = pass; 1 = any hard gate failed. Thresholds are CLI-tunable.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

os.environ.setdefault("HT_CLASSIFIER", "rules")  # cold-runner parity
os.environ.setdefault("HT_NLI_MAX", "0")

from telugu_classifier import (  # noqa: E402
    MOODS,
    SEED_TITLES,
    TeluguClassifier,
    _coherent_moods,
    movie_text,
    norm_key,
)

DEFAULT_LABEL_F1 = 0.60         # fresh rebuild vs cached build labels
DEFAULT_GOLD_F1 = 0.50          # community-sourced XY holdout floor (small fixture; tightened as it grows)
# Macro F1 across high/mid/low bands swings ~0.1 when a 18-19 title fixture
# loses one title. Below this sample the gold gate reports but cannot block.
GOLD_MIN_BLOCKING = 18
DEFAULT_SEED_KEEP = 0.75        # >= 75% of curated anchors land in their bucket
MIN_RAIL_SIZE = 5


def all_movies(catalog: dict) -> dict[int, dict]:
    seen: dict[int, dict] = {}

    def push(bucket) -> None:
        if isinstance(bucket, dict):
            bucket = [bucket]
        for m in bucket or []:
            if isinstance(m, dict) and m.get("id"):
                mid = int(m["id"])
                prev = seen.get(mid)
                if prev is None or len(movie_text(m)) > len(movie_text(prev)):
                    seen[mid] = m

    push(catalog.get("hero"))
    for key in ("fresh_ott", "social_trending", "classics_2000s", "nov_spotlight", "edge_of_seat"):
        push(catalog.get(key) or [])
    for rail in (catalog.get("mood_rails") or {}).values():
        push(rail)
    for month in (catalog.get("monthly") or {}).values():
        push(month)
    return seen


def rail_membership(catalog: dict) -> dict[str, list[dict]]:
    """Rail mood -> unique movie dicts (dedup by id, same rule as production)."""
    out: dict[str, list[dict]] = {}
    for mood, rail in (catalog.get("mood_rails") or {}).items():
        ids: set[int] = set()
        uniq: list[dict] = []
        for m in rail or []:
            if isinstance(m, dict) and m.get("id") and int(m["id"]) not in ids:
                ids.add(int(m["id"]))
                uniq.append(m)
        out[mood] = uniq
    return out


def fresh_pipeline(catalog: dict) -> tuple[TeluguClassifier, dict[int, dict], dict[int, list[str]], dict[int, list[str]]]:
    """Cold-runner production pipeline: fit -> classify -> stamp rail moods.

    Returns (classifier, probes_by_id, raw_labels_by_id, stamped_labels_by_id).
    Operates on copies so the cached catalog objects are never mutated.
    """
    probes: dict[int, dict] = {}
    for mid, m in all_movies(catalog).items():
        probe = dict(m)
        probe["moods"] = []
        probe["_zero_shot"] = None
        probes[mid] = probe

    clf = TeluguClassifier()
    clf.fit(list(probes.values()), with_holdout=False)

    raw: dict[int, list[str]] = {}
    for mid, probe in probes.items():
        s = clf.classify(probe)
        ranked = sorted(s.items(), key=lambda kv: -kv[1])
        selected = [k for k, v in ranked if v >= 0.42 and k != "edge_of_seat"]
        if not selected and ranked:
            selected = [ranked[0][0]]
        if clf.edge_score(probe, s) >= 82 and "edge_of_seat" not in selected:
            selected.insert(0, "edge_of_seat")
        raw[mid] = selected[:3]
        probe["moods"] = raw[mid]
        probe["mood_scores"] = s
        probe["edge_score"] = clf.edge_score(probe, s)

    stamped: dict[int, list[str]] = {mid: list(v) for mid, v in raw.items()}
    stamped_rails: dict[int, set[str]] = defaultdict(set)
    for mood, rail in rail_membership(catalog).items():
        for m in rail:
            mid = int(m["id"])
            stamped[mid] = _coherent_moods(
                stamped.get(mid, []),
                mood,
                probes[mid].get("mood_scores") or {},
                protected=stamped_rails[mid],
            )
            stamped_rails[mid].add(mood)
    return clf, probes, raw, stamped


def social_gold_holdout(catalog: dict, raw_labels: dict[int, list[str]]) -> dict | None:
    """XY holdout against community-sourced gold labels (Reddit/X/Instagram).

    X = the catalog's own movie features; Y = real community mood tags mined
    from recommendation threads (tests/data/social_mood_gold.json, grouped by
    mood and rating band). The classifier must recover the community's mood
    labels from features alone. Returns None when no fixture exists.
    """
    gold_path = ROOT / "tests" / "data" / "social_mood_gold.json"
    if not gold_path.exists():
        return None
    data = json.loads(gold_path.read_text(encoding="utf-8"))
    cached_all = all_movies(catalog)
    title_key = {}
    for mid, m in cached_all.items():
        title_key[norm_key(str(m.get("title") or ""))] = mid

    community: dict[int, set[str]] = defaultdict(set)
    ratings: dict[int, float] = {}
    for it in data.get("items") or []:
        mid = title_key.get(norm_key(str(it.get("title") or "")))
        if mid and it.get("mood") in MOODS:
            community[mid].add(it["mood"])
            ratings[mid] = float(it.get("rating") or 0.0)

    if not community:
        return None
    stats = {m: {"tp": 0, "fp": 0, "fn": 0} for m in MOODS}
    for mid, y in community.items():
        pred = set(raw_labels.get(mid, []))
        for mood in MOODS:
            if mood in pred and mood in y:
                stats[mood]["tp"] += 1
            elif mood in pred:
                stats[mood]["fp"] += 1
            elif mood in y:
                stats[mood]["fn"] += 1
    f1s: dict[str, float] = {}
    for mood, s in stats.items():
        p = s["tp"] / (s["tp"] + s["fp"]) if s["tp"] + s["fp"] else 0.0
        r = s["tp"] / (s["tp"] + s["fn"]) if s["tp"] + s["fn"] else 0.0
        f1s[mood] = round(2 * p * r / (p + r) if p + r else 0.0, 3)
    evaluated = {m: s for m, s in stats.items() if s["tp"] + s["fp"] + s["fn"]}
    macro_f1 = round(sum(f1s[m] for m in evaluated) / len(evaluated), 3) if evaluated else 0.0
    bands: Counter[str] = Counter(rating_band(ratings[mid]) for mid in community)
    return {
        "n_titles": len(community),
        "rating_bands": dict(sorted(bands.items())),
        "per_mood": {m: f1s[m] for m in sorted(evaluated)},
        "macro_f1": macro_f1,
        "misses": {
            str(cached_all[mid].get("title")): sorted(y - set(raw_labels.get(mid, [])))
            for mid, y in sorted(community.items())
            if y - set(raw_labels.get(mid, []))
        },
    }


def rating_band(vote: float) -> str:
    if vote >= 7.5:
        return "high"
    if vote >= 6.0:
        return "mid"
    return "low"


def audit(catalog: dict, label_f1: float, seed_keep: float, gold_f1: float) -> tuple[bool, dict]:
    clf, probes, raw_labels, stamped_labels = fresh_pipeline(catalog)
    rails = rail_membership(catalog)
    cached_all = all_movies(catalog)

    report: dict = {"engine": clf.tier, "movies": len(cached_all), "rails": {}}
    fails: list[str] = []

    # 1. rail coherence after production stamping (hard gate) -----------------
    incoherent: list[str] = []
    for mood, rail in rails.items():
        keep = sum(1 for m in rail if mood in stamped_labels.get(int(m["id"]), []))
        ratio = keep / len(rail) if rail else 0.0
        ok = bool(rail) and len(rail) >= MIN_RAIL_SIZE and ratio == 1.0
        report["rails"][mood] = {"size": len(rail), "stamped_kept": keep, "ratio": round(ratio, 3), "ok": ok}
        if not ok:
            if not rail or len(rail) < MIN_RAIL_SIZE:
                fails.append(f"rail '{mood}' too small ({len(rail)})")
            else:
                fails.append(f"rail '{mood}': {keep}/{len(rail)} titles advertise the '{mood}' mood after stamping")
                incoherent.append(mood)
    report["rail_coherence"] = {"incoherent": incoherent, "ok": not incoherent and all(rails.values())}

    # advisory: raw (pre-stamping) keep-ratio ---------------------------------
    for mood, rail in rails.items():
        keep = sum(1 for m in rail if mood in raw_labels.get(int(m["id"]), []))
        report["rails"][mood]["raw_kept"] = keep
        report["rails"][mood]["raw_ratio"] = round(keep / len(rail), 3) if rail else 0.0

    # 2. fresh-vs-cached label agreement (hard gate) --------------------------
    cached_labels: dict[int, list[str]] = {}
    cached_stamped: dict[int, list[str]] = {}
    for mid, m in cached_all.items():
        if not m.get("moods"):
            continue
        base = [x for x in (m.get("moods") or []) if x in MOODS]
        cached_labels[mid] = base
        stamped = list(base)
        seen_rails: set[str] = set()
        for mood in rails:
            if any(int(mm["id"]) == mid for mm in rails[mood]):
                stamped = _coherent_moods(stamped, mood, m.get("mood_scores") or {}, protected=seen_rails)
                seen_rails.add(mood)
        cached_stamped[mid] = stamped

    stats = {m: {"tp": 0, "fp": 0, "fn": 0} for m in MOODS}
    for mid in cached_labels:
        fresh = set(stamped_labels.get(mid, []))
        cached = set(cached_stamped[mid])
        for mood in MOODS:
            if mood in fresh and mood in cached:
                stats[mood]["tp"] += 1
            elif mood in fresh:
                stats[mood]["fp"] += 1
            elif mood in cached:
                stats[mood]["fn"] += 1
    f1s: dict[str, float] = {}
    for mood, s in stats.items():
        p = s["tp"] / (s["tp"] + s["fp"]) if s["tp"] + s["fp"] else 0.0
        r = s["tp"] / (s["tp"] + s["fn"]) if s["tp"] + s["fn"] else 0.0
        f1s[mood] = round(2 * p * r / (p + r) if p + r else 0.0, 3)
    weak = {m: f1 for m, f1 in f1s.items() if f1 < label_f1}
    macro_f1 = round(sum(f1s.values()) / len(f1s), 3)
    report["label_agreement"] = {"macro_f1": macro_f1, "per_mood": f1s, "weak": weak}
    if weak and cached_labels:
        fails.append(f"fresh-vs-cached F1 below {label_f1}: {weak}")

    # 3. seed anchors on the raw classifier (hard gate) ------------------------
    anchor_report: dict[str, dict] = {}
    anchor_fails = 0
    anchor_total = 0
    for mood, titles in SEED_TITLES.items():
        for t in titles:
            key = norm_key(t)
            hit = next((m for m in cached_all.values() if norm_key(str(m.get("title") or "")) == key), None)
            if not hit:
                anchor_report[t] = {"in_catalog": False}
                continue
            anchor_total += 1
            in_bucket = mood in raw_labels.get(int(hit["id"]), [])
            anchor_report[t] = {"in_catalog": True, "fresh_moods": raw_labels.get(int(hit["id"]), []), "ok": in_bucket}
            if not in_bucket:
                anchor_fails += 1
    ratio = (anchor_total - anchor_fails) / anchor_total if anchor_total else 1.0
    report["seed_anchors"] = {"checked": anchor_total, "in_bucket": anchor_total - anchor_fails, "ratio": round(ratio, 3), "detail": anchor_report}
    if anchor_total and ratio < seed_keep:
        fails.append(f"seed anchors: only {anchor_total - anchor_fails}/{anchor_total} landed in their own bucket (min {seed_keep:.0%})")

    # 4. OTT menu alignment (hard gate): the classifier's ott_pick must name a
    #    platform the title actually streams on, so tapping a mood card opens
    #    the right menu (Netflix, Amazon Prime, ...) and never a dead app.
    routing: list[str] = []
    for mid, m in cached_all.items():
        pick = m.get("ott_pick") or {}
        platform = str(pick.get("platform") or "")
        platforms = [str(p) for p in (m.get("platforms") or [])]
        if not platforms:
            if platform:
                routing.append(f"{m.get('title')}: ott_pick '{platform}' but no platforms listed")
            continue
        if not platform:
            routing.append(f"{m.get('title')}: {len(platforms)} platform(s) but empty ott_pick")
        elif platform not in platforms:
            routing.append(f"{m.get('title')}: ott_pick '{platform}' not in platforms {platforms}")
    report["platform_alignment"] = {"issues": routing, "ok": not routing}
    fails.extend(routing)

    # 5. structural (hard gate) ------------------------------------------------
    structural: list[str] = []
    for mood, rail in rails.items():
        if len(rail) < MIN_RAIL_SIZE:
            structural.append(f"rail '{mood}' too small ({len(rail)})")
        if mood == "edge_of_seat":
            low = [m.get("title") for m in rail if int(m.get("edge_score") or 0) < 82]
            if low:
                structural.append(f"edge_of_seat rail has low edge_score titles: {low[:5]}")
    for mid, m in cached_all.items():
        if not m.get("moods"):
            structural.append(f"{m.get('title')} has empty final moods")
    bad = {t for m in cached_all.values() for t in (m.get("moods") or []) if t not in MOODS}
    if bad:
        structural.append(f"invalid mood labels: {sorted(bad)}")
    report["structural"] = {"issues": structural, "ok": not structural}
    fails.extend(structural)

    # 6. social-gold XY holdout (community labels as the external Y) ----------
    gold = social_gold_holdout(catalog, raw_labels)
    if gold:
        report["social_gold"] = gold
        blocking = gold["n_titles"] >= GOLD_MIN_BLOCKING
        report["social_gold_blocking"] = blocking
        if gold["macro_f1"] < gold_f1:
            message = (
                f"social-gold holdout macro F1 {gold['macro_f1']} below {gold_f1} "
                f"({gold['n_titles']} community titles)"
            )
            if blocking:
                fails.append(message)
            else:
                report.setdefault("advisories", []).append(
                    message + f"; advisory only below {GOLD_MIN_BLOCKING} titles"
                )

    report["passed"] = not fails
    report["failures"] = fails
    return not fails, report


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--catalog", default=str(ROOT / ".catalog_cache.json"))
    ap.add_argument("--label-f1", type=float, default=DEFAULT_LABEL_F1)
    ap.add_argument("--gold-f1", type=float, default=DEFAULT_GOLD_F1)
    ap.add_argument("--seed-keep", type=float, default=DEFAULT_SEED_KEEP)
    ap.add_argument("--json", action="store_true", help="print the full JSON report")
    args = ap.parse_args()

    catalog = json.loads(Path(args.catalog).read_text(encoding="utf-8"))
    ok, report = audit(catalog, args.label_f1, args.seed_keep, args.gold_f1)

    print(f"Classifier audit | engine={report['engine']} | movies={report['movies']}")
    for mood, r in report["rails"].items():
        mark = "PASS" if r["ok"] else "FAIL"
        print(f"  rail {mood:12s} {mark}  stamped {r['stamped_kept']}/{r['size']} | raw {r['raw_kept']}/{r['size']} ({r['raw_ratio']:.0%})")
    la = report["label_agreement"]
    print(f"  fresh-vs-cached macro F1 {la['macro_f1']} | weak: {la['weak'] or '-'}")
    sa = report["seed_anchors"]
    print(f"  seed anchors {sa['in_bucket']}/{sa['checked']} in bucket ({sa['ratio']:.0%})")
    st = report["structural"]
    st_summary = "OK" if st["ok"] else f"{len(st['issues'])} issue(s)"
    print(f"  structural: {st_summary}")
    pa = report.get("platform_alignment") or {}
    pa_summary = "OK" if pa.get("ok", True) else f"{len(pa['issues'])} issue(s)"
    print(f"  OTT alignment: {pa_summary}")
    # social-gold holdout results, when the fixture exists
    sg = report.get("social_gold")
    if sg:
        print(f"  social gold ({sg['n_titles']} titles, bands {sg['rating_bands']}): macro F1 {sg['macro_f1']}")
        if not report.get("social_gold_blocking", True):
            print(f"      advisory: fewer than {GOLD_MIN_BLOCKING} community titles, gate not blocking")
        for title, miss in sg["misses"].items():
            print(f"      miss: {title} <- community {miss}")
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    print("RESULT: " + ("PASS" if ok else "FAIL"))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
