#!/usr/bin/env python3
"""Mine a social-mood gold dataset from community threads (Reddit / X / Instagram).

Reads the raw agent-reach captures in ``tests/data/raw/`` (Reddit search results
per mood, plus X/Instagram thread captures), finds catalog-title mentions in
the thread texts, groups them by mood and TMDB rating band, and writes the
committed fixture ``tests/data/social_mood_gold.json``.

The fixture is the external Y for the classifier's XY holdout: features (X) are
the catalog's own movie metadata, labels (Y) come from *real* community
recommendation threads — not from the classifier's own heuristics. The audit
gate (``tools/audit_classifier.py``) evaluates the classifier against it.

Deterministic: the fixture is committed, so CI never needs network access.
Re-run with ``--refresh`` after capturing new raw threads.

Usage:
    python tools/social_mood_gold.py            # build from raw captures
    python tools/social_mood_gold.py --report   # also print per-mood stats
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from telugu_classifier import MOODS, norm_key  # noqa: E402

RAW_DIR = ROOT / "tests" / "data" / "raw"
OUT_PATH = ROOT / "tests" / "data" / "social_mood_gold.json"
CATALOG_PATH = ROOT / ".catalog_cache.json"

# Mood keyword map for mixed-source threads (X/Instagram captures) whose file
# is not mood-specific. For those, the mood must be assigned per-mention: the
# hint word has to appear just before the title ("RomCom : Ala Modalaindi",
# "Horror: Arundhati"), not anywhere in the thread ("great comedy track").
MOOD_TITLE_HINTS: dict[str, tuple[str, ...]] = {
    "comedy": ("comedy", "funniest", "funny", "laugh", "comedian"),
    "thriller": ("thriller", "suspense", "twist", "mystery", "investigation"),
    "edge_of_seat": ("edge of the seat", "edge-of-seat", "edge of seat", "gripping", "tension", "keeps you guessing"),
    "adventure": ("action", "epic", "spectacle", "fantasy", "war", "biggest"),
    "romance": ("love", "romance", "romantic", "love story"),
    "family": ("family", "feel good", "feel-good", "feelgood", "comfort"),
    "horror": ("horror", "scariest", "scary", "ghost"),
}
CONTEXT_WINDOW = 80

# Single-token titles that are common words in ordinary thread chatter; their
# mentions are overwhelmingly non-title usages ("bullet train", "jail scene",
# "shankar dada"). Corroboration cannot rescue them, so they are excluded.
GENERIC_TOKEN_STOPLIST: frozenset[str] = frozenset({
    "scene", "train", "dada", "gaali", "manam", "kick", "hit", "mad", "ready",
    "anand", "oye", "game", "risk", "okka", "detective",
})

PLATFORM_FROM_PATH = re.compile(r"reddit_(?P<mood>[a-z_]+)\.json")
MIN_TITLE_LEN = 3


def catalog_index(catalog: dict) -> dict[str, dict]:
    """norm_key(title) -> canonical movie dict (prefers the mood_rails copy)."""
    out: dict[str, dict] = {}
    order: list[dict] = []

    def push(bucket) -> None:
        if isinstance(bucket, dict):
            bucket = [bucket]
        for m in bucket or []:
            if isinstance(m, dict) and m.get("id"):
                order.append(m)

    push(catalog.get("hero"))
    for key in ("fresh_ott", "social_trending", "classics_2000s", "nov_spotlight", "edge_of_seat"):
        push(catalog.get(key) or [])
    for rail in (catalog.get("mood_rails") or {}).values():
        push(rail)
    for month in (catalog.get("monthly") or {}).values():
        push(month)

    for m in order:
        k = norm_key(str(m.get("title") or ""))
        if k and k not in out:
            out[k] = m
    return out


def rating_band(vote: float) -> str:
    if vote >= 7.5:
        return "high"
    if vote >= 6.0:
        return "mid"
    return "low"


def title_regex(title: str) -> re.Pattern | None:
    """Word-boundary regex for a catalog title, tolerant of ':' and apostrophes."""
    core = re.escape(title.strip())
    core = core.replace(r"\:", r"[ :]*").replace(r"'", r"['’]?")
    return re.compile(r"(?<![A-Za-z0-9])" + core + r"(?![A-Za-z0-9])", re.IGNORECASE)


def mood_for_source(path_name: str, text: str) -> str | None:
    m = PLATFORM_FROM_PATH.search(path_name)
    if m and m.group("mood") in MOODS:
        return m.group("mood")
    low = text.lower()
    for mood in ("edge_of_seat", "horror", "comedy", "romance", "family", "adventure", "thriller"):
        if any(h in low for h in MOOD_TITLE_HINTS.get(mood, ())):
            return mood
    return None


def build(refresh: bool = False, report: bool = False) -> dict:
    if not CATALOG_PATH.exists():
        sys.exit("catalog cache missing: run the feed build first")
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    index = catalog_index(catalog)
    # Pre-compile regexes and remember which titles are single generic tokens:
    # those need corroborating mentions in >= 2 distinct threads before they may
    # enter the gold set (bullet-train / death-scene / shankar-dada collisions).
    regexes: dict[str, re.Pattern] = {}
    needs_corroboration: set[str] = set()
    for tkey, movie in index.items():
        rx = title_regex(str(movie.get("title") or ""))
        if not rx or len(tkey) < MIN_TITLE_LEN:
            continue
        if tkey in GENERIC_TOKEN_STOPLIST:
            continue  # regex kept for embedding checks, but never mentioned
        regexes[tkey] = rx
        toks = [t for t in re.findall(r"[a-z0-9]+", tkey)]
        if len(toks) == 1 and len(tkey) < 7:
            needs_corroboration.add(tkey)

    mentions: dict[tuple[str, str], dict] = {}  # (tkey, mood) -> {url -> count}
    sources: Counter[str] = Counter()
    items: list[dict] = []

    def mood_specific_file(name: str) -> str | None:
        m = PLATFORM_FROM_PATH.search(name)
        return m.group("mood") if m and m.group("mood") in MOODS else None

    def contextual_mood(text: str, pos: int) -> str | None:
        """Mood hinted within the window immediately before a mention."""
        window = text[max(0, pos - CONTEXT_WINDOW):pos].lower()
        for mood in ("edge_of_seat", "horror", "thriller", "comedy", "romance", "family", "adventure"):
            if any(h in window for h in MOOD_TITLE_HINTS.get(mood, ())):
                return mood
        return None

    raw_files = sorted(RAW_DIR.glob("*.json")) if RAW_DIR.exists() else []
    for raw_path in raw_files:
        try:
            payload = json.loads(raw_path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            try:
                payload = json.loads(raw_path.read_text(encoding="utf-16"))
            except (OSError, ValueError):
                continue
        file_mood = mood_specific_file(raw_path.name)
        for it in payload.get("items") or []:
            text = f"{it.get('title') or ''}\n{it.get('text') or ''}"
            mood = file_mood or mood_for_source(raw_path.name, text)
            if not mood and not file_mood:
                continue  # mixed file without any mood signal at all
            url = str(it.get("url") or "")

            # Collect all match spans first so single-word titles embedded in a
            # longer catalog title ("Shankar Dada MBBS" containing "dada")
            # are rejected.
            spans: list[tuple[str, int, int]] = []
            for tkey, rx in regexes.items():
                if tkey in GENERIC_TOKEN_STOPLIST:
                    continue
                for m in rx.finditer(text):
                    spans.append((tkey, m.start(), m.end()))
            spans.sort(key=lambda s: (s[1], -(s[2] - s[1])))
            for tkey, s, e in spans:
                if any(o != tkey and o_s <= s and o_e >= e for o, o_s, o_e in spans):
                    continue  # strictly inside another title's span
                pair_mood = mood
                if not file_mood:
                    # Mixed source: the mood must be stated right before the
                    # mention, not just somewhere in the thread.
                    pair_mood = contextual_mood(text, s)
                if not pair_mood:
                    continue
                key = (tkey, pair_mood)
                slot = mentions.setdefault(key, {})
                slot[url] = slot.get(url, 0) + 1

    for (tkey, mood), urls in mentions.items():
        movie = index[tkey]
        supported = len(urls) >= 2 or tkey not in needs_corroboration
        if not supported:
            continue
        from urllib.parse import urlparse

        hosts = {(urlparse(u).hostname or "").lower() for u in urls}

        def _has_host(domains: tuple[str, ...]) -> bool:
            return any(h == d or h.endswith("." + d) for h in hosts for d in domains)

        if _has_host(("reddit.com",)):
            platform = "reddit"
        elif _has_host(("x.com", "twitter.com", "rattibha.com")):
            platform = "x"
        elif _has_host(("instagram.com",)):
            platform = "instagram"
        else:
            platform = "web"
        sources[platform] += 1
        vote = float(movie.get("vote_average") or 0.0)
        items.append(
            {
                "title": movie.get("title"),
                "mood": mood,
                "platform": platform,
                "url": next(iter(sorted(urls))),
                "threads": len(urls),
                "thread_title": "",  # filled below from the best capture
                "rating": round(vote, 1),
                "rating_band": rating_band(vote),
                "streaming": bool(movie.get("platforms")),
            }
        )

    per_mood: dict[str, dict] = defaultdict(dict)
    by_mood: dict[str, list[dict]] = defaultdict(list)
    for it in items:
        by_mood[it["mood"]].append(it)
    for mood, rows in by_mood.items():
        bands: Counter[str] = Counter(r["rating_band"] for r in rows)
        plats = sorted({r["platform"] for r in rows})
        per_mood[mood] = {
            "titles": len({r["title"] for r in rows}),
            "mentions": len(rows),
            "rating_bands": dict(sorted(bands.items())),
            "platforms": plats,
        }
    dataset = {
        "description": "Community-sourced mood gold labels mined from Reddit/X/Instagram threads via agent-reach; external XY holdout for the Telugu mood classifier.",
        "labels": list(MOODS),
        "sources": dict(sorted(sources.items())),
        "per_mood": dict(sorted(per_mood.items())),
        "items": sorted(items, key=lambda r: (r["mood"], r["title"] or "", r["platform"])),
    }
    OUT_PATH.write_text(json.dumps(dataset, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {OUT_PATH.relative_to(ROOT)}: {len(items)} mentions across {len(per_mood)} moods | sources: {dict(sorted(sources.items()))}")
    if report:
        for mood, s in sorted(per_mood.items()):
            print(f"  {mood:12s} titles={s['titles']:3d} mentions={s['mentions']:3d} bands={s['rating_bands']} platforms={s['platforms']}")
    return dataset


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--refresh", action="store_true", help="re-capture is manual; this only re-builds from raw/")
    ap.add_argument("--report", action="store_true")
    args = ap.parse_args()
    build(report=args.report)
