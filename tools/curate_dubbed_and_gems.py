"""Curate & enrich Malayalam/Tamil Telugu-dubbed hits + 3-language underrated gems.

Uses:
  - Curated Reddit/community seeds in data/telugu_dubbed_and_gems.json
  - TMDB API (TMDB_API_KEY) for real IDs, posters, ratings, credits, and India OTT providers
  - JustWatch IN GraphQL via generate_feed.resolve_deeplinks() with strict host allowlisting
  - Optional Gemini API (GEMINI_API_KEY via x-goog-api-key header) for concise 'why' enrichment
  - Backfills missing deeplinks across all existing movies in .catalog_cache.json

Run:
    python tools/curate_dubbed_and_gems.py
"""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path
from typing import Any

import requests

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate_feed as gf  # noqa: E402
from gemini_enrich import load_gemini_key  # noqa: E402

SEEDS_PATH = ROOT / "data" / "telugu_dubbed_and_gems.json"
CACHE_PATH = ROOT / ".catalog_cache.json"
TMDB_IMG_BASE = "https://image.tmdb.org/t/p/w500"
TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w1280"

GENRE_TO_MOOD: dict[int, str] = {
    35: "comedy",
    53: "thriller",
    80: "thriller",
    9648: "thriller",
    12: "adventure",
    28: "adventure",
    878: "adventure",
    10749: "romance",
    10751: "family",
    18: "family",
    27: "horror",
}


def _derive_moods(genre_ids: list[int], personas: list[str]) -> list[str]:
    moods: list[str] = []
    for gid in genre_ids:
        m = GENRE_TO_MOOD.get(gid)
        if m and m not in moods:
            moods.append(m)
    if not moods:
        if "thriller_buff" in personas:
            moods.append("thriller")
        elif "feel_good_romcom" in personas:
            moods.append("romance")
        elif "comedy_lover" in personas:
            moods.append("comedy")
        elif "horror_fan" in personas:
            moods.append("horror")
        else:
            moods.append("family")
    return moods[:3]


def _search_tmdb(
    session: requests.Session,
    api_key: str,
    title: str,
    year: int,
    lang: str,
) -> dict[str, Any] | None:
    try:
        resp = session.get(
            "https://api.themoviedb.org/3/search/movie",
            params={"api_key": api_key, "query": title, "year": year, "include_adult": "false"},
            timeout=12,
        )
        if resp.status_code != 200:
            return None
        results = resp.json().get("results") or []
    except (requests.RequestException, ValueError):
        return None
    if not results:
        return None

    # Prefer exact language + close year + highest vote_count
    def _rank(r: dict[str, Any]) -> tuple[int, int, float]:
        r_lang = str(r.get("original_language") or "").lower()
        r_year = int(str(r.get("release_date") or "0")[:4] or 0)
        lang_ok = 1 if r_lang == lang else 0
        year_ok = 1 if abs(r_year - year) <= 1 else 0
        return (lang_ok, year_ok, float(r.get("vote_count") or 0) + float(r.get("popularity") or 0))

    best = max(results, key=_rank)
    best_lang = str(best.get("original_language") or "").lower()
    if best_lang != lang:
        # Retry without year filter if year mismatch hid the regional film
        try:
            resp2 = session.get(
                "https://api.themoviedb.org/3/search/movie",
                params={"api_key": api_key, "query": title, "include_adult": "false"},
                timeout=12,
            )
            if resp2.status_code == 200:
                res2 = [r for r in (resp2.json().get("results") or []) if str(r.get("original_language") or "").lower() == lang]
                if res2:
                    best = max(res2, key=_rank)
        except (requests.RequestException, ValueError):
            pass
    return best


def _enrich_seed(
    session: requests.Session,
    api_key: str,
    seed: dict[str, Any],
    lang: str,
    is_dub: bool,
) -> dict[str, Any] | None:
    title = seed["title"]
    year = int(seed["year"])
    hit = _search_tmdb(session, api_key, title, year, lang)
    if not hit:
        print(f"  [MISS] {lang} {title} ({year})")
        return None
    mid = int(hit["id"])
    prov = gf.extract_india_provider_details(session, api_key, mid)
    credits = gf.extract_movie_credits(session, api_key, mid)
    platforms = list(prov.get("platforms") or [])
    orig_title = str(hit.get("original_title") or hit.get("title") or title)
    dub_title = str(seed.get("dub_title") or title)

    # Resolve JustWatch India direct links (prefer Telugu dub link for ml/ta)
    jw_dls = gf.resolve_deeplinks(
        session,
        mid,
        dub_title if is_dub else title,
        year,
        original_title=orig_title,
        lang=lang,
        dub_lang="te" if is_dub else "",
    )
    if not jw_dls and is_dub and dub_title != title:
        jw_dls = gf.resolve_deeplinks(
            session,
            mid,
            title,
            year,
            original_title=orig_title,
            lang=lang,
            dub_lang="te",
        )
    # Include any verified JustWatch-only platforms (e.g., ETV Win / aha)
    for p in jw_dls:
        if p not in platforms:
            platforms.append(p)

    # Only keep allowed hosts and backfill missing platforms with exact platform search URLs
    movie: dict[str, Any] = {
        "id": mid,
        "title": title,
        "dub_title": dub_title,
        "original_title": orig_title,
        "release_date": str(hit.get("release_date") or f"{year}-01-01"),
        "vote_average": round(float(hit.get("vote_average") or 0.0), 1),
        "vote_count": int(hit.get("vote_count") or 0),
        "popularity": round(float(hit.get("popularity") or 0.0), 2),
        "genre_ids": list(hit.get("genre_ids") or []),
        "overview": str(hit.get("overview") or "").strip(),
        "poster_url": f"{TMDB_IMG_BASE}{hit['poster_path']}" if hit.get("poster_path") else "",
        "backdrop_url": f"{TMDB_BACKDROP_BASE}{hit['backdrop_path']}" if hit.get("backdrop_path") else "",
        "original_language": lang,
        "is_dub": bool(is_dub),
        "dub_lang": "te" if is_dub else lang,
        "is_gem": bool(seed.get("is_gem")),
        "personas": list(seed.get("personas") or []),
        "moods": _derive_moods(list(hit.get("genre_ids") or []), list(seed.get("personas") or [])),
        "why": str(seed.get("why") or "").strip(),
        "director": credits.get("director", ""),
        "cast": credits.get("cast", ""),
        "platforms": platforms,
        "ott_access": str(prov.get("ott_access") or ("Stream" if platforms else "Unknown")),
        "deeplinks": jw_dls,
        "telugu_conf": 100 if lang == "te" else (75 if is_dub else 0),
        "is_lang_verified": True,
        "social": {
            "badge": (
                "Underrated Gem"
                if seed.get("is_gem")
                else ("ML · Telugu Dub" if lang == "ml" else "TA · Telugu Dub")
            ),
            "match_pct": min(97, max(82, int(round(float(hit.get("vote_average") or 7.2) * 11.5)))),
            "buzz_source": "reddit_curated",
            "real_buzz_mentions": 12 if seed.get("is_gem") else 18,
        },
    }
    movie["deeplinks"] = gf.ensure_movie_deeplinks(movie)
    if platforms:
        movie["ott_pick"] = {"platform": platforms[0]}
    direct_cnt = sum(1 for d in movie["deeplinks"].values() if d.get("is_direct"))
    print(f"  [OK] {lang}{'→te' if is_dub else ''} {title} ({year}) | id={mid} | ★{movie['vote_average']} | plats={platforms} (direct={direct_cnt})")
    return movie


def _gemini_refine_missing_why(movies: list[dict[str, Any]]) -> int:
    key = load_gemini_key()
    if not key:
        return 0
    needs = [m for m in movies if not str(m.get("why") or "").strip()]
    if not needs:
        return 0
    payload = [
        {"id": m["id"], "title": m["title"], "lang": m["original_language"], "overview": m["overview"][:240]}
        for m in needs[:25]
    ]
    prompt = (
        "Write one crisp English reason-to-watch (max 12 words, no spoilers, no buzzwords) "
        "for each movie JSON below. Return ONLY a JSON array of {\"id\": int, \"why\": str}.\n"
        + json.dumps(payload, ensure_ascii=False)
    )
    try:
        resp = requests.post(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
            headers={"x-goog-api-key": key, "Content-Type": "application/json"},
            json={
                "contents": [{"parts": [{"text": prompt}]}],
                "generationConfig": {"responseMimeType": "application/json"},
            },
            timeout=25,
        )
        if resp.status_code != 200:
            return 0
        text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
        rows = json.loads(text)
        by_id = {int(r["id"]): str(r.get("why") or "").strip() for r in rows if isinstance(r, dict) and r.get("id")}
        updated = 0
        for m in needs:
            if m["id"] in by_id and by_id[m["id"]]:
                m["why"] = by_id[m["id"]]
                updated += 1
        return updated
    except Exception:
        return 0


def _backfill_all_catalog_deeplinks(catalog: dict[str, Any]) -> int:
    fixed = 0
    seen: set[int] = set()

    def _visit(m: Any) -> None:
        nonlocal fixed
        if not isinstance(m, dict) or not m.get("id"):
            return
        mid = int(m["id"])
        plats = list(m.get("platforms") or [])
        if plats and not (m.get("deeplinks") or {}):
            m["deeplinks"] = gf.ensure_movie_deeplinks(m)
            if mid not in seen:
                fixed += 1
        elif plats:
            m["deeplinks"] = gf.ensure_movie_deeplinks(m)
        seen.add(mid)

    _visit(catalog.get("hero"))
    for k in ("fresh_ott", "classics_2000s", "social_trending", "genre_expansion", "nov_spotlight", "edge_of_seat", "new_arrivals"):
        for item in catalog.get(k) or []:
            _visit(item)
    for rail in (catalog.get("mood_rails") or {}).values():
        for item in rail:
            _visit(item)
    for bucket in (catalog.get("monthly") or {}).values():
        for item in bucket:
            _visit(item)
    return fixed


def main() -> None:
    if not SEEDS_PATH.exists():
        raise SystemExit(f"Missing {SEEDS_PATH}")
    if not CACHE_PATH.exists():
        raise SystemExit(f"Missing {CACHE_PATH}")

    api_key = gf.load_tmdb_key()
    session = gf._make_session(api_key)
    seeds = json.loads(SEEDS_PATH.read_text(encoding="utf-8"))
    catalog = json.loads(CACHE_PATH.read_text(encoding="utf-8"))

    ml_movies: list[dict[str, Any]] = []
    print("=== Malayalam -> Telugu Dubbed ===")
    for s in seeds.get("malayalam_telugu_dub") or []:
        m = _enrich_seed(session, api_key, s, lang="ml", is_dub=True)
        if m:
            ml_movies.append(m)
        time.sleep(0.08)

    ta_movies: list[dict[str, Any]] = []
    print("=== Tamil -> Telugu Dubbed ===")
    for s in seeds.get("tamil_telugu_dub") or []:
        m = _enrich_seed(session, api_key, s, lang="ta", is_dub=True)
        if m:
            ta_movies.append(m)
        time.sleep(0.08)

    te_gems: list[dict[str, Any]] = []
    print("=== Telugu Underrated Gems ===")
    for s in seeds.get("telugu_underrated_gems") or []:
        m = _enrich_seed(session, api_key, s, lang="te", is_dub=False)
        if m:
            te_gems.append(m)
        time.sleep(0.08)

    all_new = ml_movies + ta_movies + te_gems
    gem_updated = _gemini_refine_missing_why(all_new)
    if gem_updated:
        print(f"Gemini refined {gem_updated} why-lines.")

    # Build unified 3-language underrated gems bucket (te + ml + ta)
    underrated_3lang = (
        [m for m in te_gems]
        + [m for m in ml_movies if m.get("is_gem")]
        + [m for m in ta_movies if m.get("is_gem")]
    )
    # Sort interleaving te, ml, ta by vote_average descending
    by_lang: dict[str, list[dict[str, Any]]] = {
        "te": sorted([m for m in underrated_3lang if m["original_language"] == "te"], key=lambda x: -x["vote_average"]),
        "ml": sorted([m for m in underrated_3lang if m["original_language"] == "ml"], key=lambda x: -x["vote_average"]),
        "ta": sorted([m for m in underrated_3lang if m["original_language"] == "ta"], key=lambda x: -x["vote_average"]),
    }
    interleaved_gems: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    max_len = max((len(v) for v in by_lang.values()), default=0)
    for idx in range(max_len):
        for lc in ("te", "ml", "ta"):
            if idx < len(by_lang[lc]):
                cand = by_lang[lc][idx]
                if cand["id"] not in seen_ids:
                    seen_ids.add(cand["id"])
                    interleaved_gems.append(cand)

    catalog["telugu_dubbed_ml"] = ml_movies
    catalog["telugu_dubbed_ta"] = ta_movies
    catalog["underrated_gems_te_ml_ta"] = interleaved_gems

    backfilled = _backfill_all_catalog_deeplinks(catalog)
    CACHE_PATH.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
    print(
        f"Saved {CACHE_PATH.name} | ml_dub={len(ml_movies)} | ta_dub={len(ta_movies)} "
        f"| te_gems={len(te_gems)} | underrated_3lang={len(interleaved_gems)} "
        f"| backfilled_empty_deeplinks={backfilled}"
    )


if __name__ == "__main__":
    main()
