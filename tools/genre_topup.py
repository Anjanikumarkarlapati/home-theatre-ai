"""Cache-mode genre top-up: expand .catalog_cache.json to >50 per genre.

The daily CI build expands genres inside ``generate_feed.build_telugu_catalog``.
This tool is the manual/local equivalent: it loads the cached catalog, tops up
shortfall genres with Agent Reach fan signals (when installed) + TMDB
top-rated discover, merges the new titles into the ``genre_expansion``
bucket, and writes the cache back. Rebuild the page afterwards with::

    HT_RENDER_ONLY=1 python generate_feed.py

Usage:
    python tools/genre_topup.py [--target 55] [--no-agent] [--dry-run]

Env: HT_GENRE_TARGET overrides --target; HT_GENRE_AGENT_TIMEOUT seconds per
Agent Reach call (default 30). Never pads scarce genres with dubs/filler:
remaining shortfalls are printed and stored in the report.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from genre_expansion import count_by_genre_language, expand_genres, fetch_agent_signals  # noqa: E402


def _collect(catalog: dict) -> list[dict]:
    seen: dict[int, dict] = {}

    def visit(bucket) -> None:
        for m in bucket or []:
            if isinstance(m, dict) and m.get("id"):
                seen.setdefault(int(m["id"]), m)

    visit(catalog.get("hero") and [catalog["hero"]])
    for key in ("fresh_ott", "social_trending", "classics_2000s", "nov_spotlight", "edge_of_seat", "new_arrivals", "genre_expansion"):
        visit(catalog.get(key))
    for rail in (catalog.get("mood_rails") or {}).values():
        visit(rail)
    for bucket in (catalog.get("monthly") or {}).values():
        visit(bucket)
    return list(seen.values())


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Top up cached catalog to >50 titles per genre")
    parser.add_argument("--target", type=int, default=None, help="titles per genre (default 55 or HT_GENRE_TARGET)")
    parser.add_argument("--no-agent", action="store_true", help="skip Agent Reach fan-signal calls")
    parser.add_argument("--dry-run", action="store_true", help="report shortfalls without fetching/writing")
    parser.add_argument("--cache", default=str(ROOT / ".catalog_cache.json"))
    args = parser.parse_args(argv)

    cache_path = Path(args.cache)
    if not cache_path.exists():
        print(f"cache not found: {cache_path} (run a full build first)", file=sys.stderr)
        return 2
    catalog = json.loads(cache_path.read_text(encoding="utf-8"))
    movies = _collect(catalog)
    counts = count_by_genre_language(movies)
    print(f"cache: {len(movies)} unique titles")
    for genre in sorted(counts, key=lambda g: counts[g]["total"]):
        c = counts[genre]
        print(f"  {genre:<10} total={c['total']:<4} te={c['te']:<4} hi={c['hi']:<4} en={c['en']}")
    if args.dry_run:
        return 0

    import generate_feed as gf

    api_key = gf.load_tmdb_key()
    session = gf._make_session(api_key)
    live_hits = gf.fetch_live_reddit_mentions()
    enricher = gf.CatalogEnricher(session, api_key, live_hits)
    all_provider_ids = "|".join(str(pid) for meta in gf.OTT_PLATFORMS.values() for pid in meta["provider_ids"])

    def discover(*, lang, genre_id, sort_by, vote_gte, ott_only, pages):
        rows = []
        for page in pages:
            params = {
                "with_genres": str(genre_id),
                "vote_count.gte": vote_gte,
                "sort_by": sort_by,
                "include_adult": "false",
                "page": page,
            }
            if lang:
                params["with_original_language"] = lang
            if ott_only:
                params["watch_region"] = "IN"
                params["with_watch_monetization_types"] = "flatrate|free|ads"
                params["with_watch_providers"] = all_provider_ids
            rows.extend(gf._tmdb_get(session, api_key, "/discover/movie", params).get("results") or [])
        return rows

    def search(title: str, lang):
        langs = (lang,) if lang else ("te", "hi", "en")
        return enricher.search_title(title, None, langs)

    def enrich(candidates, require_ott):
        return enricher.enrich_batch([dict(c) for c in candidates], limit=len(candidates), require_ott=require_ott)

    timeout = float(os.getenv("HT_GENRE_AGENT_TIMEOUT", "30") or 30)
    new_movies, report = expand_genres(
        existing_movies=movies,
        discover_fn=discover,
        search_fn=search,
        enrich_fn=enrich,
        agent_fetch_fn=(lambda g, l: fetch_agent_signals(g, l, timeout=timeout)) if not args.no_agent else None,
        target=args.target,
    )
    print(f"added={report['added']} agent_calls={report['agent_calls']} errors={len(report['agent_errors'])}")
    for err in report["agent_errors"][:15]:
        print(f"  ! {err}")
    if report["shortfalls_remaining"]:
        print("remaining shortfalls (supply ceiling, not padded):")
        for s in report["shortfalls_remaining"]:
            print(f"  {s['genre']}/{s['lang'] or 'ALL'}: have={s['have']} need={s['need']}")

    existing_bucket = catalog.get("genre_expansion") or []
    have_ids = {int(m["id"]) for m in existing_bucket if m.get("id")}
    merged = existing_bucket + [m for m in new_movies if int(m.get("id") or 0) not in have_ids]
    catalog["genre_expansion"] = merged
    catalog["genre_expansion_report"] = report
    import tempfile

    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=cache_path.parent,
            prefix=f".{cache_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            json.dump(catalog, tmp, ensure_ascii=False)
        os.replace(tmp_path, cache_path)
    finally:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass
    print(f"cache updated: genre_expansion={len(merged)} titles ({cache_path.stat().st_size // 1024} KB)")
    print("rebuild the page with: $env:HT_RENDER_ONLY=1; python generate_feed.py")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
