"""Generate Netflix-style Telugu TV-first static index.html for Home Theatre AI (India OTTs)."""

from __future__ import annotations

import html
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus, urlparse

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from social_pulse import (
    CLASSIC_2000S_SEEDS,
    MONTH_NAMES,
    MOOD_SEEDS,
    SHORTCOMINGS_REPORT,
    classify_telugu_moods,
    compute_social_pulse,
    fetch_live_reddit_mentions,
    norm_title_key,
    scrape_monthly_telugu_releases,
)
from gemini_enrich import LANGUAGE_LABELS as GEMINI_LANGUAGE_LABELS, apply_gemini_enrichment

TMDB_BASE_URL = "https://api.themoviedb.org/3"
TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w500"
TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w1280"
JUSTWATCH_GRAPHQL_URL = "https://apis.justwatch.com/graphql"

OTT_PLATFORMS: dict[str, dict[str, Any]] = {
    "Netflix": {
        "provider_ids": (8,),
        "aliases": ("netflix",),
        "package": "com.netflix.ninja",
    },
    "Amazon Prime Video": {
        "provider_ids": (119, 9, 2100),
        "aliases": ("amazon prime", "prime video"),
        "package": "com.amazon.amazonvideo.livingroom",
    },
    "JioHotstar": {
        "provider_ids": (2336, 122, 220),
        "aliases": ("jiohotstar", "hotstar", "disney+ hotstar", "jiocinema"),
        "package": "in.startv.hotstar",
    },
    "aha": {
        "provider_ids": (532,),
        "aliases": ("aha",),
        "package": "ahaflix.tv",
    },
    "SonyLIV": {
        "provider_ids": (237,),
        "aliases": ("sonyliv", "sony liv"),
        "package": "com.sonyliv",
    },
    "ZEE5": {
        "provider_ids": (232,),
        "aliases": ("zee5", "zee 5"),
        "package": "com.graymatrix.did",
    },
    "Sun NXT": {
        "provider_ids": (309,),
        "aliases": ("sun nxt", "sunnxt"),
        "package": "com.suntv.sunnxt",
    },
    "ETV Win": {
        # Not a TMDB-listed India provider — matching relies on the JustWatch alias path only.
        "provider_ids": (),
        "aliases": ("etv win", "etvwin", "etv win original"),
        "package": "com.etvwin.mobile",
    },
}

_ID_TO_PLATFORM = {
    pid: name for name, meta in OTT_PLATFORMS.items() for pid in meta["provider_ids"]
}

GENRE_NAMES: dict[int, str] = {
    28: "Action",
    12: "Adventure",
    16: "Animation",
    35: "Comedy",
    80: "Crime",
    18: "Drama",
    10751: "Family",
    14: "Fantasy",
    36: "History",
    27: "Horror",
    10402: "Music",
    9648: "Mystery",
    10749: "Romance",
    878: "Sci-Fi",
    53: "Thriller",
}

LANGUAGE_LABELS: dict[str, str] = {
    "te": "Telugu",
    "hi": "Hindi",
    "ml": "Malayalam",
    "en": "English",
    "ta": "Tamil",
    "kn": "Kannada",
}

MOOD_CONFIG: dict[str, dict[str, Any]] = {
    "comedy": {
        "label": "Comedy",
        "rail_title": "Laugh-Out-Loud Telugu Comedies",
        "subtitle": "Buddy chaos, witty satire, and high-rewatch Instagram Reels favourites",
        "tmdb_genres": "35",
        "without_genres": "27",
    },
    "thriller": {
        "label": "Thriller",
        "rail_title": "Edge-of-Seat Telugu Thrillers",
        "subtitle": "Tightly wound crime investigations, spy missions, and mind-bending mysteries",
        "tmdb_genres": "53|80|9648",
        "without_genres": "",
    },
    "adventure": {
        "label": "Adventure & Action",
        "rail_title": "Epic Quests, Mytho & High-Octane Action",
        "subtitle": "Big-canvas Telugu adventures, sci-fi mythology, and theatrical mass spectacles",
        "tmdb_genres": "12|14|878|28",
        "without_genres": "",
    },
    "romance": {
        "label": "Feel-Good & Romance",
        "rail_title": "Poetic Love Stories & Comfort Watches",
        "subtitle": "Breezy rom-coms, timeless soundtracks, and warm evening cinema",
        "tmdb_genres": "10749",
        "without_genres": "27",
    },
    "family": {
        "label": "Family & Drama",
        "rail_title": "Heartfelt Telugu Family Entertainers",
        "subtitle": "Clean, rooted stories built for the whole living room together",
        "tmdb_genres": "10751|18",
        "without_genres": "27",
    },
    "horror": {
        "label": "Horror & Chills",
        "rail_title": "Telugu Folk Horror & Supernatural Chills",
        "subtitle": "Atmospheric village mysteries, occult thrillers, and horror-comedies",
        "tmdb_genres": "27",
        "without_genres": "",
    },
}

_JUSTWATCH_QUERY = """
query GetMovieOffers($search: String!, $country: Country!) {
  popularTitles(
    country: $country
    first: 5
    filter: { searchQuery: $search, objectTypes: [MOVIE] }
  ) {
    edges {
      node {
        content(country: $country, language: "en") {
          title
          originalReleaseYear
          externalIds { tmdbId }
        }
        offers(country: $country, platform: ANDROID_TV) {
          monetizationType
          standardWebURL
          deeplinkURL(platform: ANDROID_TV)
          package { clearName technicalName }
        }
      }
    }
  }
}
""".strip()


def load_tmdb_key() -> str:
    """Read TMDB_API_KEY from env, or fall back to sibling local .env if present."""
    key = os.getenv("TMDB_API_KEY", "").strip()
    if key and key != "your_tmdb_api_key_here":
        return key
    for candidate in (
        Path(__file__).resolve().parent / ".env",
        Path(__file__).resolve().parent.parent / "home_theatre_ai" / ".env",
    ):
        if candidate.exists():
            for line in candidate.read_text(encoding="utf-8").splitlines():
                if line.strip().startswith("TMDB_API_KEY="):
                    val = line.split("=", 1)[1].strip().strip('"').strip("'")
                    if val and val != "your_tmdb_api_key_here":
                        return val
    raise RuntimeError("TMDB_API_KEY environment variable is required.")


def _make_session(api_key: str) -> requests.Session:
    session = requests.Session()
    retry = Retry(
        total=3,
        backoff_factor=0.4,
        status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=frozenset({"GET", "POST"}),
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=16, pool_maxsize=16)
    session.mount("https://", adapter)
    session.headers.update({"Accept": "application/json", "User-Agent": "HomeTheatreAI/3.0"})
    if api_key.startswith("eyJ") and len(api_key) > 40:
        session.headers.update({"Authorization": f"Bearer {api_key}"})
    return session


def _tmdb_get(
    session: requests.Session,
    api_key: str,
    path: str,
    params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    query = dict(params or {})
    if not (api_key.startswith("eyJ") and len(api_key) > 40):
        query["api_key"] = api_key
    url = f"{TMDB_BASE_URL}{path}"
    for attempt in range(3):
        try:
            resp = session.get(url, params=query, timeout=12)
            resp.raise_for_status()
            return resp.json()
        except requests.RequestException:
            if attempt == 2:
                return {}
    return {}


def normalize_provider(provider_id: int | None, provider_name: str | None) -> str | None:
    if provider_id is not None and int(provider_id) in _ID_TO_PLATFORM:
        return _ID_TO_PLATFORM[int(provider_id)]
    if not provider_name:
        return None
    low = " ".join(provider_name.lower().split())
    for canonical, meta in OTT_PLATFORMS.items():
        for alias in meta["aliases"]:
            if alias == "aha":
                if low == "aha" or low.startswith("aha ") or " aha" in low:
                    return canonical
            elif alias in low:
                return canonical
    return None


def extract_india_providers(session: requests.Session, api_key: str, movie_id: int) -> list[str]:
    payload = _tmdb_get(session, api_key, f"/movie/{int(movie_id)}/watch/providers")
    region = (payload.get("results") or {}).get("IN") or {}
    found: list[str] = []
    for bucket in ("flatrate", "free", "ads"):
        for item in region.get(bucket) or []:
            canon = normalize_provider(item.get("provider_id"), item.get("provider_name"))
            if canon and canon not in found:
                found.append(canon)
    return found


def _choose_launch_url(platform: str, web_url: str, deeplink_url: str) -> str:
    web = (web_url or "").strip()
    raw = (deeplink_url or "").strip()
    if platform == "JioHotstar":
        if raw.startswith("intent://content/") and "scheme=hotstar" in raw:
            return "hotstar://" + raw[len("intent://") :].split("#Intent;", 1)[0]
        id_match = re.search(r"/(\d{6,})(?:[/?#]|$)", web)
        if id_match:
            return f"hotstar://content/{id_match.group(1)}"
    if web.startswith("https://") or web.startswith("http://"):
        return web
    if raw.startswith("intent://"):
        m = re.search(r"scheme=([a-zA-Z0-9+.-]+)", raw)
        if m:
            return f"{m.group(1)}://" + raw[len("intent://") :].split("#Intent;", 1)[0]
    return web or raw


def resolve_deeplinks(
    session: requests.Session,
    movie_id: int,
    title: str,
    release_year: int | None,
) -> dict[str, dict[str, str]]:
    try:
        resp = session.post(
            JUSTWATCH_GRAPHQL_URL,
            json={"query": _JUSTWATCH_QUERY, "variables": {"search": title, "country": "IN"}},
            timeout=8,
        )
        if resp.status_code != 200:
            return {}
        edges = resp.json().get("data", {}).get("popularTitles", {}).get("edges") or []
    except (requests.RequestException, ValueError):
        return {}

    target_id = str(movie_id)
    norm_target = norm_title_key(title)
    matched = None
    for edge in edges:
        node = edge.get("node") or {}
        content = node.get("content") or {}
        if str((content.get("externalIds") or {}).get("tmdbId") or "") == target_id:
            matched = node
            break
    if matched is None:
        for edge in edges:
            node = edge.get("node") or {}
            content = node.get("content") or {}
            nt = norm_title_key(str(content.get("title") or ""))
            ny = content.get("originalReleaseYear")
            if nt == norm_target and (
                release_year is None or ny is None or abs(int(ny) - int(release_year)) <= 1
            ):
                matched = node
                break
    if matched is None:
        return {}

    out: dict[str, dict[str, str]] = {}
    for offer in matched.get("offers") or []:
        if str(offer.get("monetizationType") or "").upper() not in ("FLATRATE", "FREE", "ADS"):
            continue
        pkg = offer.get("package") or {}
        canon = normalize_provider(None, f"{pkg.get('clearName', '')} {pkg.get('technicalName', '')}")
        if not canon or canon in out:
            continue
        web_url = str(offer.get("standardWebURL") or "").strip()
        launch_url = _choose_launch_url(canon, web_url, str(offer.get("deeplinkURL") or ""))
        if not launch_url:
            continue
        out[canon] = {
            "platform": canon,
            "package": OTT_PLATFORMS[canon]["package"],
            "launch_url": launch_url,
            "web_url": web_url if urlparse(web_url).scheme in ("http", "https") else launch_url,
        }
    return out


class CatalogEnricher:
    """Thread-pooled deduplicating enricher for TMDB providers, JustWatch deeplinks & Social Pulse."""

    def __init__(self, session: requests.Session, api_key: str, live_reddit_hits: dict[str, int]) -> None:
        self.session = session
        self.api_key = api_key
        self.live_reddit_hits = live_reddit_hits
        self.providers_cache: dict[int, list[str]] = {}
        self.deeplinks_cache: dict[int, dict[str, dict[str, str]]] = {}
        self.search_cache: dict[str, dict[str, Any] | None] = {}

    def search_telugu_title(self, title: str, year: int | None = None) -> dict[str, Any] | None:
        cache_key = f"{norm_title_key(title)}:{year or ''}"
        if cache_key in self.search_cache:
            return self.search_cache[cache_key]
        params: dict[str, Any] = {"query": title.strip(), "region": "IN", "include_adult": "false"}
        if year:
            params["primary_release_year"] = year
        results = _tmdb_get(self.session, self.api_key, "/search/movie", params).get("results") or []
        # TMDB mis-tags Telugu films as Tamil (and vice versa) — accept both, Gemini corrects labels later.
        te_matches = [m for m in results if m.get("original_language") in ("te", "ta") and m.get("id")]
        if not te_matches and year:
            # Retry without strict year in case theatrical/OTT year shifted by 1
            results2 = _tmdb_get(
                self.session,
                self.api_key,
                "/search/movie",
                {"query": title.strip(), "region": "IN", "include_adult": "false"},
            ).get("results") or []
            for m in results2:
                if m.get("original_language") in ("te", "ta") and m.get("id"):
                    ry = str(m.get("release_date") or "")[:4]
                    if not ry.isdigit() or abs(int(ry) - year) <= 1:
                        te_matches.append(m)
        chosen = dict(te_matches[0]) if te_matches else None
        self.search_cache[cache_key] = chosen
        return chosen

    def enrich_batch(
        self,
        candidates: list[dict[str, Any]],
        limit: int,
        require_ott: bool = True,
    ) -> list[dict[str, Any]]:
        pool: list[dict[str, Any]] = []
        seen_ids: set[int] = set()
        max_pool = max(limit * 3, 30) if require_ott else len(candidates)
        for m in candidates:
            mid = int(m.get("id") or 0)
            if mid and mid not in seen_ids:
                seen_ids.add(mid)
                pool.append(m)
                if len(pool) >= max_pool:
                    break

        missing_prov = [int(m["id"]) for m in pool if int(m["id"]) not in self.providers_cache]
        if missing_prov:
            with ThreadPoolExecutor(max_workers=8) as ex:
                futs = {
                    ex.submit(extract_india_providers, self.session, self.api_key, mid): mid
                    for mid in missing_prov
                }
                for fut in as_completed(futs):
                    self.providers_cache[futs[fut]] = fut.result()

        selected: list[dict[str, Any]] = []
        for m in pool:
            mid = int(m["id"])
            plats = self.providers_cache.get(mid) or []
            if require_ott and not plats:
                continue
            item = self._decorate_movie(m, plats)
            selected.append(item)
            if len(selected) >= limit:
                break

        need_dl = [
            item for item in selected if item["platforms"] and int(item["id"]) not in self.deeplinks_cache
        ]
        if need_dl:
            with ThreadPoolExecutor(max_workers=8) as ex:
                dl_futs = {}
                for item in need_dl:
                    mid = int(item["id"])
                    yr = str(item.get("release_date") or "")[:4]
                    dl_futs[
                        ex.submit(
                            resolve_deeplinks,
                            self.session,
                            mid,
                            str(item.get("title") or ""),
                            int(yr) if yr.isdigit() else None,
                        )
                    ] = mid
                for fut in as_completed(dl_futs):
                    self.deeplinks_cache[dl_futs[fut]] = fut.result()

        for item in selected:
            mid = int(item["id"])
            resolved = self.deeplinks_cache.get(mid) or {}
            # Also capture JustWatch-verified India OTTs if TMDB watch/providers lagged on a classic
            for p_name in resolved:
                if p_name not in item["platforms"]:
                    item["platforms"].append(p_name)
            item["deeplinks"] = {p: info for p, info in resolved.items() if p in item["platforms"]}

        return selected

    def _decorate_movie(self, m: dict[str, Any], platforms: list[str]) -> dict[str, Any]:
        item = dict(m)
        item["platforms"] = list(platforms)
        item["poster_url"] = (
            f"{TMDB_IMAGE_BASE}{item['poster_path']}"
            if item.get("poster_path")
            else str(item.get("poster_url") or "")
        )
        item["backdrop_url"] = (
            f"{TMDB_BACKDROP_BASE}{item['backdrop_path']}"
            if item.get("backdrop_path")
            else item["poster_url"]
        )
        item["deeplinks"] = dict(item.get("deeplinks") or {})
        item["moods"] = classify_telugu_moods(item)
        item["social"] = compute_social_pulse(item, self.live_reddit_hits)
        return item


def _rank_score(movie: dict[str, Any], seed_boost: float = 0.0) -> float:
    pulse = compute_social_pulse(movie)
    return round(
        (pulse["bayesian"] * 1.35)
        + (pulse["social_score"] * 0.085)
        + min(float(movie.get("popularity") or 0.0) * 0.025, 1.4)
        + seed_boost,
        3,
    )


def build_telugu_catalog(session: requests.Session, api_key: str) -> dict[str, Any]:
    """Build the complete Telugu-only Netflix-style OTT catalog, monthly releases & 2000s classics."""
    now_utc = datetime.now(timezone.utc)
    today = now_utc.date()
    current_year = today.year
    current_month = today.month

    live_reddit_hits = fetch_live_reddit_mentions()
    enricher = CatalogEnricher(session, api_key, live_reddit_hits)
    all_provider_ids = "|".join(
        str(pid) for meta in OTT_PLATFORMS.values() for pid in meta["provider_ids"]
    )

    # 1. Fresh Telugu OTT Drops (widening 30 -> 75 -> 150 days so rail is always vibrant)
    fresh_pool: dict[int, dict[str, Any]] = {}
    for days in (30, 75, 150):
        since = (today - timedelta(days=days)).isoformat()
        for page in (1, 2):
            payload = _tmdb_get(
                session,
                api_key,
                "/discover/movie",
                {
                    "watch_region": "IN",
                    "with_watch_monetization_types": "flatrate|free|ads",
                    "with_watch_providers": all_provider_ids,
                    "with_original_language": "te|ta",
                    "primary_release_date.gte": since,
                    "primary_release_date.lte": today.isoformat(),
                    "sort_by": "primary_release_date.desc",
                    "include_adult": "false",
                    "page": page,
                },
            )
            for m in payload.get("results") or []:
                if m.get("id") and m.get("original_language") in ("te", "ta"):
                    fresh_pool.setdefault(int(m["id"]), dict(m))
        if len(fresh_pool) >= 18:
            break

    fresh_sorted = sorted(
        fresh_pool.values(),
        key=lambda m: (str(m.get("release_date") or ""), _rank_score(m)),
        reverse=True,
    )
    fresh_ott = enricher.enrich_batch(fresh_sorted, limit=14, require_ott=True)

    # 2. 2000s Golden Telugu Classics (2000-2009)
    classic_pool: dict[int, dict[str, Any]] = {}
    classic_seed_ids: set[int] = set()
    with ThreadPoolExecutor(max_workers=8) as ex:
        seed_futs = {ex.submit(enricher.search_telugu_title, s): s for s in CLASSIC_2000S_SEEDS}
        for fut in as_completed(seed_futs):
            found = fut.result()
            if found and found.get("id"):
                ry = str(found.get("release_date") or "")[:4]
                if not ry.isdigit() or 1999 <= int(ry) <= 2010:
                    mid = int(found["id"])
                    classic_pool[mid] = found
                    classic_seed_ids.add(mid)

    for sort_by in ("popularity.desc", "vote_average.desc"):
        for page in (1, 2, 3):
            res = _tmdb_get(
                session,
                api_key,
                "/discover/movie",
                {
                    "watch_region": "IN",
                    "with_watch_monetization_types": "flatrate|free|ads",
                    "with_watch_providers": all_provider_ids,
                    "with_original_language": "te",
                    "primary_release_date.gte": "2000-01-01",
                    "primary_release_date.lte": "2009-12-31",
                    "vote_count.gte": 12 if sort_by == "vote_average.desc" else 3,
                    "sort_by": sort_by,
                    "include_adult": "false",
                    "page": page,
                },
            )
            for m in res.get("results") or []:
                if m.get("id") and m.get("original_language") == "te":
                    classic_pool.setdefault(int(m["id"]), dict(m))

    classic_ranked = sorted(
        classic_pool.values(),
        key=lambda m: _rank_score(m, seed_boost=2.4 if int(m["id"]) in classic_seed_ids else 0.0),
        reverse=True,
    )
    classics_2000s = enricher.enrich_batch(classic_ranked, limit=18, require_ott=True)

    # 3. Netflix-Style Telugu Mood Rails (Comedy, Thriller, Adventure, Romance, Family, Horror)
    mood_rails: dict[str, list[dict[str, Any]]] = {}
    for mood_key, cfg in MOOD_CONFIG.items():
        m_pool: dict[int, dict[str, Any]] = {}
        m_seed_ids: set[int] = set()

        with ThreadPoolExecutor(max_workers=8) as ex:
            s_futs = {ex.submit(enricher.search_telugu_title, s): s for s in MOOD_SEEDS.get(mood_key, ())}
            for fut in as_completed(s_futs):
                found = fut.result()
                if found and found.get("id"):
                    mid = int(found["id"])
                    m_pool[mid] = found
                    m_seed_ids.add(mid)

        for sort_by in ("popularity.desc", "vote_average.desc"):
            for page in (1, 2):
                q_params: dict[str, Any] = {
                    "watch_region": "IN",
                    "with_watch_monetization_types": "flatrate|free|ads",
                    "with_watch_providers": all_provider_ids,
                    "with_original_language": "te",
                    "with_genres": cfg["tmdb_genres"],
                    "vote_count.gte": 15 if sort_by == "vote_average.desc" else 4,
                    "sort_by": sort_by,
                    "include_adult": "false",
                    "page": page,
                }
                if cfg["without_genres"]:
                    q_params["without_genres"] = cfg["without_genres"]
                res = _tmdb_get(session, api_key, "/discover/movie", q_params)
                for m in res.get("results") or []:
                    if m.get("id") and m.get("original_language") == "te":
                        m_pool.setdefault(int(m["id"]), dict(m))

        m_ranked = sorted(
            m_pool.values(),
            key=lambda m: _rank_score(m, seed_boost=2.2 if int(m["id"]) in m_seed_ids else 0.0),
            reverse=True,
        )
        mood_rails[mood_key] = enricher.enrich_batch(m_ranked, limit=15, require_ott=True)

    # 4. Social Pulse Rail: Trending Across X, Instagram Reels & Reddit (r/tollywood)
    all_verified_by_id: dict[int, dict[str, Any]] = {}
    for bucket in [fresh_ott, classics_2000s, *mood_rails.values()]:
        for item in bucket:
            all_verified_by_id.setdefault(int(item["id"]), item)

    social_trending = sorted(
        all_verified_by_id.values(),
        key=lambda m: (
            float((m.get("social") or {}).get("social_score") or 0.0),
            float((m.get("social") or {}).get("bayesian") or 0.0),
        ),
        reverse=True,
    )[:15]

    # 5. Monthly Telugu Movies Calendar (Scrapling 12-month Wikipedia + TMDB Year Discover)
    scraped_months = scrape_monthly_telugu_releases(current_year)
    tmdb_year_pool: dict[int, dict[str, Any]] = {}
    for sort_by in ("popularity.desc", "primary_release_date.desc"):
        for page in range(1, 5):
            res = _tmdb_get(
                session,
                api_key,
                "/discover/movie",
                {
                    "with_original_language": "te|ta",
                    "primary_release_year": current_year,
                    "sort_by": sort_by,
                    "include_adult": "false",
                    "page": page,
                },
            )
            for m in res.get("results") or []:
                if m.get("id") and m.get("original_language") in ("te", "ta"):
                    tmdb_year_pool.setdefault(int(m["id"]), dict(m))

    # Targeted TMDB lookup for scraped titles in current month & adjacent months so posters/OTT resolve
    priority_months = sorted({max(1, current_month - 1), current_month, min(12, current_month + 1)})
    scraped_lookup_titles = [
        entry["title"]
        for m_num in priority_months
        for entry in scraped_months.get(m_num, [])
    ]
    with ThreadPoolExecutor(max_workers=8) as ex:
        m_futs = [ex.submit(enricher.search_telugu_title, t, current_year) for t in scraped_lookup_titles]
        for fut in as_completed(m_futs):
            found = fut.result()
            if found and found.get("id"):
                tmdb_year_pool.setdefault(int(found["id"]), found)

    enriched_year_movies = enricher.enrich_batch(
        list(tmdb_year_pool.values()),
        limit=len(tmdb_year_pool),
        require_ott=False,
    )
    tmdb_by_norm: dict[str, dict[str, Any]] = {}
    monthly_buckets: dict[int, list[dict[str, Any]]] = {m: [] for m in range(1, 13)}
    seen_month_keys: dict[int, set[str]] = {m: set() for m in range(1, 13)}

    for item in enriched_year_movies:
        tmdb_by_norm.setdefault(norm_title_key(str(item.get("title") or "")), item)

    # Merge Scrapling monthly entries with TMDB enriched metadata first (preserves exact Indian release dates, cast, director)
    synthetic_id = 9_000_001
    for m_num in range(1, 13):
        for w_entry in scraped_months.get(m_num, []):
            nkey = norm_title_key(w_entry["title"])
            if not nkey or nkey in seen_month_keys[m_num]:
                continue
            seen_month_keys[m_num].add(nkey)
            matched_tmdb = tmdb_by_norm.get(nkey)
            if matched_tmdb:
                merged = dict(matched_tmdb)
                merged["director"] = w_entry.get("director") or ""
                merged["cast"] = w_entry.get("cast") or ""
                merged["studio"] = w_entry.get("studio") or ""
                if not merged.get("release_date"):
                    merged["release_date"] = w_entry["release_date"]
                monthly_buckets[m_num].append(merged)
            else:
                cast_line = f"Starring {w_entry['cast']}." if w_entry.get("cast") else ""
                dir_line = f"Directed by {w_entry['director']}." if w_entry.get("director") else ""
                overview = " ".join(
                    p for p in (dir_line, cast_line, f"{MONTH_NAMES[m_num]} {current_year} Telugu release.") if p
                )
                synth_movie = {
                    "id": synthetic_id,
                    "title": w_entry["title"],
                    "original_language": "te",
                    "release_date": w_entry["release_date"],
                    "vote_average": 0.0,
                    "vote_count": 0,
                    "popularity": 5.0,
                    "genre_ids": [18],
                    "overview": overview,
                    "director": w_entry.get("director") or "",
                    "cast": w_entry.get("cast") or "",
                    "studio": w_entry.get("studio") or "",
                    "platforms": [],
                    "poster_url": "",
                    "backdrop_url": "",
                    "deeplinks": {},
                }
                synth_movie["moods"] = classify_telugu_moods(synth_movie)
                synth_movie["social"] = compute_social_pulse(synth_movie, live_reddit_hits)
                monthly_buckets[m_num].append(synth_movie)
                synthetic_id += 1

    # Also add any TMDB year movies whose release_date falls in month m_num and wasn't in Wikipedia table
    for item in enriched_year_movies:
        rdate = str(item.get("release_date") or "")
        if len(rdate) >= 7 and rdate[:4] == str(current_year) and rdate[5:7].isdigit():
            m_num = int(rdate[5:7])
            if 1 <= m_num <= 12:
                nkey = norm_title_key(str(item.get("title") or ""))
                if nkey and nkey not in seen_month_keys[m_num]:
                    seen_month_keys[m_num].add(nkey)
                    monthly_buckets[m_num].append(item)

    for m_num in range(1, 13):
        monthly_buckets[m_num].sort(
            key=lambda x: (
                1 if x.get("platforms") else 0,
                1 if x.get("poster_url") else 0,
                str(x.get("release_date") or ""),
                float(x.get("popularity") or 0.0),
            ),
            reverse=True,
        )

    hero_candidates = [m for m in fresh_ott if m.get("backdrop_url")] or social_trending or fresh_ott
    hero_movie = hero_candidates[0] if hero_candidates else None

    return {
        "year": current_year,
        "current_month": current_month,
        "hero": hero_movie,
        "fresh_ott": fresh_ott,
        "social_trending": social_trending,
        "classics_2000s": classics_2000s,
        "mood_rails": mood_rails,
        "monthly": {str(k): v for k, v in monthly_buckets.items()},
    }


def _normalize_legacy_feeds(feeds: dict[str, Any]) -> dict[str, Any]:
    """Ensure legacy unit-test feed dicts upgrade cleanly into the v3 Telugu TV catalog schema."""
    if "mood_rails" in feeds and "monthly" in feeds:
        return feeds

    fam = feeds.get("family_telugu") or {}
    my = feeds.get("my_taste") or {}
    combined_fresh: list[dict[str, Any]] = []
    combined_picks: list[dict[str, Any]] = []
    for src, target in (
        (fam.get("fresh") or [], combined_fresh),
        (my.get("fresh") or [], combined_fresh),
        (fam.get("picks") or [], combined_picks),
        (my.get("picks") or [], combined_picks),
    ):
        for raw in src:
            if raw.get("original_language", "te") != "te" and combined_fresh:
                continue
            item = dict(raw)
            item.setdefault("platforms", [])
            item.setdefault("poster_url", "")
            item.setdefault("backdrop_url", item["poster_url"])
            item.setdefault("deeplinks", {})
            item.setdefault("moods", classify_telugu_moods(item))
            item.setdefault("social", compute_social_pulse(item))
            target.append(item)

    all_items = combined_fresh + combined_picks
    now = datetime.now(timezone.utc)
    mood_rails: dict[str, list[dict[str, Any]]] = {k: [] for k in MOOD_CONFIG}
    for m in all_items:
        for mk in m.get("moods") or []:
            if mk in mood_rails:
                mood_rails[mk].append(m)

    monthly = {str(i): [] for i in range(1, 13)}
    monthly[str(now.month)] = list(combined_fresh)

    return {
        "year": now.year,
        "current_month": now.month,
        "hero": all_items[0] if all_items else None,
        "fresh_ott": combined_fresh,
        "social_trending": all_items[:12],
        "classics_2000s": [
            m for m in all_items if "classics_2000s" in (m.get("moods") or [])
        ],
        "mood_rails": mood_rails,
        "monthly": monthly,
    }


def _serialize_movie_for_modal(m: dict[str, Any]) -> dict[str, Any]:
    mid = int(m.get("id") or 0)
    vote = float(m.get("vote_average") or 0.0)
    genres = [GENRE_NAMES[g] for g in (m.get("genre_ids") or []) if g in GENRE_NAMES]
    social = m.get("social") or compute_social_pulse(m)
    platforms = list(m.get("platforms") or [])
    deeplinks = dict(m.get("deeplinks") or {})
    actions = []
    for p in platforms:
        info = deeplinks.get(p)
        if info and info.get("launch_url"):
            actions.append(
                {
                    "platform": p,
                    "package": info.get("package") or OTT_PLATFORMS.get(p, {}).get("package", ""),
                    "launch_url": info["launch_url"],
                    "web_url": info.get("web_url") or info["launch_url"],
                }
            )
    title = str(m.get("title") or "Untitled")
    year = str(m.get("release_date") or "")[:4] or "2026"
    yt_query = quote_plus(f"{title} {year} Telugu trailer")
    return {
        "id": mid,
        "title": title,
        "release_date": str(m.get("release_date") or "TBA"),
        "year": year,
        "score": f"{vote:.1f} / 10" if vote > 0 else "New Release",
        "genres": genres,
        "moods": list(m.get("moods") or []),
        "overview": str(m.get("overview") or "Telugu feature film."),
        "director": str(m.get("director") or ""),
        "cast": str(m.get("cast") or ""),
        "poster_url": str(m.get("poster_url") or ""),
        "backdrop_url": str(m.get("backdrop_url") or m.get("poster_url") or ""),
        "platforms": platforms,
        "actions": actions,
        "trailer_url": f"https://www.youtube.com/results?search_query={yt_query}",
        "social": social,
    }


def _render_card(m: dict[str, Any], section_key: str) -> str:
    mid = int(m.get("id") or 0)
    title = str(m.get("title") or "Untitled")
    rdate = str(m.get("release_date") or "")
    year = rdate[:4] or "2026"
    vote = float(m.get("vote_average") or 0.0)
    score_txt = f"★ {vote:.1f}" if vote > 0 else "NEW"
    genres = ", ".join(GENRE_NAMES[g] for g in (m.get("genre_ids") or []) if g in GENRE_NAMES)[:34]
    platforms = list(m.get("platforms") or [])
    deeplinks: dict[str, dict[str, str]] = dict(m.get("deeplinks") or {})
    poster_url = str(m.get("poster_url") or "")
    moods = list(m.get("moods") or [])
    social = m.get("social") or {}
    match_pct = int(social.get("match_pct") or 85)
    social_badge = str(social.get("badge") or "Telugu Pick")
    is_family_safe = "1" if 27 not in (m.get("genre_ids") or []) else "0"
    lang_code = str(m.get("original_language") or "te")
    lang_label = GEMINI_LANGUAGE_LABELS.get(lang_code, "Telugu")
    if m.get("is_dub"):
        lang_label = f"{lang_label} (Dub)"
    why_line = str(m.get("why") or "").strip()

    if poster_url:
        poster_html = (
            f'<div class="ht-poster-frame">'
            f'<img src="{html.escape(poster_url)}" alt="{html.escape(title)} poster" loading="lazy" decoding="async">'
            f'<span class="ht-match-pill">{match_pct}% Match</span>'
            f"</div>"
        )
    else:
        poster_html = (
            f'<div class="ht-poster-fallback">'
            f'<span class="ht-match-pill">{match_pct}% Match</span>'
            f'<div class="ht-poster-fallback-title">{html.escape(title)}</div>'
            f'<div class="ht-poster-fallback-meta">{html.escape(lang_label)} · {html.escape(rdate or year)}</div>'
            f"</div>"
        )

    if platforms:
        ott_chips = "".join(f'<span class="ht-ott-chip">{html.escape(p)}</span>' for p in platforms[:3])
    else:
        ott_chips = '<span class="ht-ott-chip ht-ott-chip--theatrical">Theatrical / OTT Soon</span>'

    primary_play_html = ""
    for p in platforms:
        info = deeplinks.get(p)
        if info and info.get("launch_url"):
            primary_play_html = (
                f'<a class="ht-quick-play" href="{html.escape(info["launch_url"])}" '
                f'data-pkg="{html.escape(info["package"])}" '
                f'data-web="{html.escape(info["web_url"])}" tabindex="-1">'
                f"Play on {html.escape(p)}</a>"
            )
            break

    plats_attr = ",".join(platforms) if platforms else "THEATRICAL"
    moods_attr = ",".join(moods)

    return (
        f'<article class="ht-card" tabindex="0" role="button" '
        f'aria-label="{html.escape(title)} ({html.escape(year)}), press OK for details and OTT options" '
        f'data-movie-id="{mid}" data-section="{html.escape(section_key)}" '
        f'data-platforms="{html.escape(plats_attr)}" data-moods="{html.escape(moods_attr)}" '
        f'data-family-safe="{is_family_safe}" data-title-search="{html.escape(title.lower())}">'
        f"{poster_html}"
        f'<div class="ht-card-body">'
        f'<h3 class="ht-movie-title">{html.escape(title)}</h3>'
        f'<div class="ht-meta-row">'
        f'<span class="ht-social-tag">{html.escape(social_badge)}</span>'
        f'<span class="ht-meta-score">{html.escape(score_txt)}</span>'
        f"<span>{html.escape(rdate if section_key.startswith('month_') and rdate else year)}</span>"
        f"<span>{html.escape(lang_label)}</span>"
        + (f"<span>{html.escape(genres)}</span>" if genres else "")
        + "</div>"
        + (f'<p class="ht-why-line">{html.escape(why_line)}</p>' if why_line else "")
        + f'<div class="ht-ott-row">{ott_chips}</div>'
        f"{primary_play_html}"
        f"</div>"
        f"</article>"
    )


def _render_rail_section(
    rail_id: str,
    title: str,
    subtitle: str,
    movies: list[dict[str, Any]],
    mood_tag: str = "ALL",
) -> str:
    if not movies:
        cards_html = '<div class="ht-empty">No verified Telugu OTT titles matched this rail yet.</div>'
    else:
        cards_html = "\n".join(_render_card(m, rail_id) for m in movies)

    return f"""
    <section class="ht-rail-section" id="section-{html.escape(rail_id)}" data-mood-section="{html.escape(mood_tag)}">
      <div class="ht-rail-header">
        <div>
          <h2>{html.escape(title)}</h2>
          <p class="ht-rail-sub">{html.escape(subtitle)}</p>
        </div>
        <div class="ht-rail-paddles" aria-hidden="true">
          <button type="button" class="ht-paddle" data-rail-scroll="-1" data-target-rail="rail-{html.escape(rail_id)}" tabindex="-1" title="Scroll left"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" class="ht-paddle" data-rail-scroll="1" data-target-rail="rail-{html.escape(rail_id)}" tabindex="-1" title="Scroll right"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
      <div class="ht-rail" id="rail-{html.escape(rail_id)}" data-tv-row="rail">
        {cards_html}
      </div>
    </section>"""


def render_html(feeds: dict[str, Any], updated_utc: str | None = None) -> str:
    catalog = _normalize_legacy_feeds(feeds)
    stamp_date = updated_utc or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    year = int(catalog.get("year") or datetime.now(timezone.utc).year)
    current_month = int(catalog.get("current_month") or datetime.now(timezone.utc).month)

    # Collect modal metadata dictionary across all movies
    modal_registry: dict[str, dict[str, Any]] = {}

    def _register_list(items: list[dict[str, Any]]) -> None:
        for item in items:
            mid = str(int(item.get("id") or 0))
            if mid and mid not in modal_registry:
                modal_registry[mid] = _serialize_movie_for_modal(item)

    if catalog.get("hero"):
        _register_list([catalog["hero"]])
    _register_list(catalog.get("fresh_ott") or [])
    _register_list(catalog.get("social_trending") or [])
    _register_list(catalog.get("classics_2000s") or [])
    for m_items in (catalog.get("mood_rails") or {}).values():
        _register_list(m_items)
    for m_items in (catalog.get("monthly") or {}).values():
        _register_list(m_items)

    # Hero Spotlight markup
    hero = catalog.get("hero")
    if hero:
        h_id = int(hero["id"])
        h_title = str(hero.get("title") or "Featured Telugu Premiere")
        h_year = str(hero.get("release_date") or "")[:4] or str(year)
        h_overview = str(hero.get("overview") or "Stream verified Telugu cinema directly on your TV.")
        h_bg = str(hero.get("backdrop_url") or hero.get("poster_url") or "")
        h_social = hero.get("social") or {}
        h_plats = list(hero.get("platforms") or [])
        h_dls = dict(hero.get("deeplinks") or {})
        hero_cta = ""
        for p in h_plats:
            info = h_dls.get(p)
            if info and info.get("launch_url"):
                hero_cta = (
                    f'<a class="ht-btn ht-btn--primary" href="{html.escape(info["launch_url"])}" '
                    f'data-pkg="{html.escape(info["package"])}" '
                    f'data-web="{html.escape(info["web_url"])}">▶ Play on {html.escape(p)}</a>'
                )
                break
        if not hero_cta:
            hero_cta = f'<button type="button" class="ht-btn ht-btn--primary" data-open-movie="{h_id}">▶ Explore Title</button>'

        hero_style = (
            f'style="--hero-bg: url(\'{html.escape(h_bg)}\');"' if h_bg else ""
        )
        hero_html = f"""
    <section class="ht-hero" id="ht-hero-banner" {hero_style}>
      <div class="ht-hero-content">
        <div class="ht-hero-eyebrow">
          <span class="ht-live-dot"></span>
          <span>Telugu cinema spotlight: {int(h_social.get("match_pct") or 92)}% AI match</span>
          <span class="ht-hero-badge">{html.escape(str(h_social.get("badge") or "Trending on OTT"))}</span>
        </div>
        <h2 class="ht-hero-title" id="ht-hero-title">{html.escape(h_title)}</h2>
        <div class="ht-hero-meta" id="ht-hero-meta">
          <span class="ht-meta-score">★ {float(hero.get("vote_average") or 7.4):.1f}</span>
          <span>{html.escape(h_year)}</span>
          <span>Telugu Original</span>
          <span>{html.escape(" · ".join(h_plats) if h_plats else "India OTT")}</span>
        </div>
        <p class="ht-hero-overview" id="ht-hero-overview">{html.escape(h_overview)}</p>
        <div class="ht-hero-actions" data-tv-row="controls">
          {hero_cta}
          <button type="button" class="ht-btn ht-btn--secondary" id="ht-hero-more-btn" data-open-movie="{h_id}">Details &amp; social pulse</button>
          <button type="button" class="ht-btn ht-btn--ghost" data-jump-section="ht-monthly-explorer">{html.escape(MONTH_NAMES[current_month])} {year} releases</button>
        </div>
      </div>
    </section>"""
    else:
        hero_html = ""

    # Mood filter buttons
    mood_buttons = [
        '<button type="button" class="ht-mood-pill is-active" data-mood-filter="ALL" role="tab" aria-selected="true">All Telugu</button>'
    ]
    for mk, cfg in MOOD_CONFIG.items():
        mood_buttons.append(
            f'<button type="button" class="ht-mood-pill" data-mood-filter="{html.escape(mk)}" role="tab" aria-selected="false">{html.escape(cfg["label"])}</button>'
        )
    mood_buttons.append(
        '<button type="button" class="ht-mood-pill" data-mood-filter="classics_2000s" role="tab" aria-selected="false">2000s Classics</button>'
    )
    mood_buttons.append(
        f'<button type="button" class="ht-mood-pill" data-mood-filter="monthly_only" role="tab" aria-selected="false">Monthly ({html.escape(MONTH_NAMES[current_month][:3])})</button>'
    )

    # Platform filter buttons + Family Safe profile toggle (keeps Family (Telugu Focus) & My Taste accessible!)
    plat_buttons = [
        '<button type="button" class="ht-chip is-active" data-filter-plat="ALL">All OTTs</button>'
    ]
    for plat in OTT_PLATFORMS:
        plat_buttons.append(
            f'<button type="button" class="ht-chip" data-filter-plat="{html.escape(plat)}">{html.escape(plat)}</button>'
        )

    # Rails HTML
    rails_parts: list[str] = [
        _render_rail_section(
            "fresh_ott",
            "New Telugu OTT Releases",
            "Freshly streaming across Netflix, Prime Video, JioHotstar, aha, SonyLIV, ZEE5, Sun NXT & ETV Win",
            catalog.get("fresh_ott") or [],
            mood_tag="ALL",
        ),
        _render_rail_section(
            "social_trending",
            "Trending on X, Instagram Reels & r/tollywood",
            "Ranked by Bayesian audience quality + sustained Telugu word-of-mouth (PR-spike dampened)",
            catalog.get("social_trending") or [],
            mood_tag="ALL",
        ),
    ]

    for mk, cfg in MOOD_CONFIG.items():
        rails_parts.append(
            _render_rail_section(
                f"mood_{mk}",
                cfg["rail_title"],
                cfg["subtitle"],
                (catalog.get("mood_rails") or {}).get(mk) or [],
                mood_tag=mk,
            )
        )

    rails_parts.append(
        _render_rail_section(
            "classics_2000s",
            "2000s Golden Telugu Classics (2000 to 2009)",
            "Iconic blockbusters, Trivikram/Rajamouli/Sukumar milestones, and evergreen rewatchable hits",
            catalog.get("classics_2000s") or [],
            mood_tag="classics_2000s",
        )
    )

    # Monthly Telugu Releases Explorer (Current month first/active by default, all 12 months selectable)
    month_order = [current_month] + [m for m in range(current_month - 1, 0, -1)] + [
        m for m in range(current_month + 1, 13)
    ]
    month_tabs_html: list[str] = []
    month_panels_html: list[str] = []
    monthly_data = catalog.get("monthly") or {}

    for m_num in month_order:
        m_items = monthly_data.get(str(m_num)) or []
        is_cur = m_num == current_month
        is_future = m_num > current_month
        badge_suffix = " (This Month)" if is_cur else (" (Upcoming)" if is_future else "")
        active_cls = " is-active" if is_cur else ""
        hidden_attr = "" if is_cur else " hidden"

        month_tabs_html.append(
            f'<button type="button" class="ht-month-tab{active_cls}" '
            f'data-month-tab="{m_num}" aria-selected="{"true" if is_cur else "false"}">'
            f'{html.escape(MONTH_NAMES[m_num][:3])} {year}{html.escape(badge_suffix)} '
            f'<span class="ht-month-count">{len(m_items)}</span></button>'
        )

        if m_items:
            m_cards = "\n".join(_render_card(item, f"month_{m_num}") for item in m_items)
        else:
            m_cards = f'<div class="ht-empty">No {html.escape(MONTH_NAMES[m_num])} {year} Telugu releases indexed yet.</div>'

        month_panels_html.append(
            f'<div class="ht-monthly-grid" data-month-panel="{m_num}" data-tv-row="grid"{hidden_attr}>{m_cards}</div>'
        )

    # Agent Reach + X / Instagram / Reddit Diagnostics cards
    insights_cards = []
    for row in SHORTCOMINGS_REPORT:
        insights_cards.append(
            f'<div class="ht-insight-card">'
            f'<div class="ht-insight-source">{html.escape(row["source"])}</div>'
            f'<div class="ht-insight-prob"><strong>Shortcoming:</strong> {html.escape(row["problem"])}</div>'
            f'<div class="ht-insight-fix"><strong>Engine Upgrade:</strong> {html.escape(row["fix"])}</div>'
            f"</div>"
        )

    # Escape `</` inside JSON so `<script type="application/json">` cannot be prematurely closed
    safe_json_blob = json.dumps(modal_registry, ensure_ascii=False).replace("</", "<\\/")

    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Home Theatre AI: Netflix-style Telugu OTT cinema hub with smooth TV D-pad navigation, moods, monthly releases, and 2000s classics.">
  <title>Home Theatre AI · Telugu Cinema TV</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@100,400;100,500;100,600;100,700;125,600&display=swap" rel="stylesheet">
  <style>
/* Hallmark · shape: app screen · genre: atmospheric · theme: Dark Cinema (by request, Telugu TV v3 r1)
 * axes: dark/grotesk-sans/cool · posture: committed · signature: hero billboard + D-pad OTT rails
 * sweep: sloplint post-migration · waived: 58 word count (movie catalog), F7 container repeats (rail system) */
:root {{
  color-scheme: dark;
  --bg-canvas: #07090e;
  --bg-elevated: #0e131d;
  --bg-card: #141b29;
  --bg-card-hover: #1b2538;
  --bg-glass: rgba(10, 14, 22, 0.86);
  --ink-primary: #f8fafc;
  --ink-secondary: #cbd5e1;
  --ink-muted: #94a3b8;
  --line-subtle: rgba(148, 163, 184, 0.16);
  --line-strong: rgba(248, 250, 252, 0.34);
  --accent-cinema: #e50914;
  --accent-cinema-hover: #ff1f2a;
  --accent-gold: #f5c518;
  --accent-match: #22c55e;
  --focus-ring: #ffffff;
  --paper-bright: #f2f6fb;
  --edge-fade: #000000;
  --bg-deep: #0b101b;
  --bg-deep-2: #090d16;
  --bg-nav: #0f172a;
  --bg-hero-fallback: #1e293b;
  --glow-cinema: rgba(229, 9, 20, 0.11);
  --glow-gold: rgba(245, 197, 24, 0.07);
  --focus-halo: rgba(229, 9, 20, 0.38);
  --focus-shadow: rgba(0, 0, 0, 0.85);
  --glass-header: rgba(10, 14, 22, 0.86);
  --glass-dock: rgba(14, 19, 29, 0.75);
  --scrim-modal: rgba(4, 6, 11, 0.86);
  --scrim-96: rgba(7, 9, 14, 0.96);
  --scrim-95: rgba(7, 9, 14, 0.95);
  --scrim-84: rgba(7, 9, 14, 0.84);
  --scrim-82: rgba(7, 9, 14, 0.82);
  --scrim-32: rgba(7, 9, 14, 0.32);
  --scrim-black-32: rgba(0, 0, 0, 0.32);
  --paper-a06: rgba(248, 250, 252, 0.06);
  --paper-a09: rgba(248, 250, 252, 0.09);
  --paper-a10: rgba(255, 255, 255, 0.1);
  --paper-a12: rgba(248, 250, 252, 0.12);
  --paper-a14: rgba(248, 250, 252, 0.14);
  --paper-a22: rgba(248, 250, 252, 0.22);
  --paper-a24: rgba(248, 250, 252, 0.24);
  --pulse-a45: rgba(229, 9, 20, 0.45);
  --pulse-a16: rgba(229, 9, 20, 0.16);
  --match-a45: rgba(34, 197, 94, 0.45);
  --gold-a12: rgba(245, 197, 24, 0.12);
  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-pill: 999px;
  --ease-glide: cubic-bezier(0.22, 1, 0.36, 1);
  --card-w: clamp(250px, 23vw, 340px);
  --gutter: clamp(18px, 3.6vw, 52px);
  --font-sans: "Mona Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;
}}
*, *::before, *::after {{ box-sizing: border-box; }}
html {{
  overflow-x: clip;
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font-family: var(--font-sans);
  font-size: clamp(17px, 1.45vw, 24px);
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
  scrollbar-color: #334155 var(--bg-canvas);
}}
@media (min-width: 1600px) {{
  :root {{ --card-w: 340px; }}
  html {{ font-size: 21px; }}
}}
body {{
  margin: 0;
  overflow-x: clip;
  background:
    radial-gradient(circle at 18% 0%, var(--glow-cinema), transparent 38%),
    radial-gradient(circle at 85% 8%, var(--glow-gold), transparent 34%),
    var(--bg-canvas);
  padding-bottom: 72px;
}}
[hidden] {{ display: none !important; }}

/* High-visibility 10-foot TV D-pad focus ring (zero layout shift, GPU composited) */
:focus {{ outline: none; }}
:focus-visible, .is-tv-focused {{
  outline: 3px solid var(--focus-ring) !important;
  outline-offset: 3px;
  box-shadow: 0 0 0 6px var(--focus-halo), 0 22px 44px -12px var(--focus-shadow) !important;
}}

/* Sticky Cinema Navigation Header */
.ht-header {{
  position: sticky;
  top: 0;
  z-index: 40;
  background: var(--bg-glass);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border-bottom: 1px solid var(--line-subtle);
  padding: 12px var(--gutter);
}}
.ht-topbar {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}}
.ht-brand {{
  display: flex;
  align-items: center;
  gap: 12px;
}}
.ht-logo-mark {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 4px 10px;
  background: var(--accent-cinema);
  color: var(--paper-bright);
  font-weight: 700;
  font-size: 0.82rem;
  letter-spacing: 0.08em;
  border-radius: var(--radius-sm);
}}
h1 {{
  margin: 0;
  text-wrap: balance;
  font-size: clamp(1.25rem, 2vw, 1.65rem);
  font-weight: 600;
  letter-spacing: -0.02em;
}}
.ht-header-meta {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 0.82rem;
  color: var(--ink-secondary);
}}
.ht-remote-hint {{
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--bg-elevated);
  border: 1px solid var(--line-subtle);
  color: var(--ink-secondary);
}}
.ht-updated {{
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--bg-elevated);
  border: 1px solid var(--line-subtle);
  font-variant-numeric: tabular-nums;
}}
/* 720p living-room TVs: drop header chrome, the rails are the product */
@media (max-width: 1350px) and (min-width: 761px) {{
  .ht-remote-hint {{ display: none; }}
  .ht-updated {{ border: none; background: transparent; padding-inline: 0; }}
}}

/* Horizontal Scrollable Mood, Dock & Filter Bars (TV & Touch friendly) */
.ht-dock, .ht-mood-bar, .ht-filter-bar {{
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 4px 2px;
  scroll-behavior: auto;
}}
.ht-dock::-webkit-scrollbar, .ht-mood-bar::-webkit-scrollbar, .ht-filter-bar::-webkit-scrollbar {{ display: none; }}
.ht-dock {{ margin-bottom: 4px; }}
.ht-filter-bar {{ margin-top: 6px; }}

.ht-dock-btn, .ht-mood-pill, .ht-chip, .ht-profile-btn {{
  flex: 0 0 auto;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font: inherit;
  font-size: 0.92rem;
  font-weight: 600;
  padding: 8px 18px;
  min-height: 42px;
  border-radius: var(--radius-pill);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  border: 1px solid var(--line-subtle);
  transition: transform 180ms var(--ease-glide), background-color 180ms var(--ease-glide), color 180ms var(--ease-glide), border-color 180ms var(--ease-glide);
}}
.ht-dock-btn {{
  background: var(--paper-a06);
  color: var(--ink-primary);
}}
.ht-dock-btn:hover, .ht-mood-pill:hover, .ht-chip:hover, .ht-profile-btn:hover {{
  background: var(--bg-card-hover);
  color: var(--ink-primary);
  border-color: var(--line-strong);
}}
.ht-mood-pill.is-active {{
  background: var(--accent-cinema);
  color: var(--paper-bright);
  border-color: var(--accent-cinema);
}}
.ht-chip.is-active, .ht-profile-btn.is-active {{
  background: var(--ink-primary);
  color: var(--bg-canvas);
  border-color: var(--ink-primary);
}}

/* Hero Spotlight Billboard */
.ht-hero {{
  position: relative;
  margin: 20px var(--gutter) 28px;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background:
    linear-gradient(90deg, var(--scrim-96) 0%, var(--scrim-82) 48%, var(--scrim-32) 100%),
    linear-gradient(0deg, var(--scrim-95) 0%, transparent 45%),
    var(--hero-bg, radial-gradient(circle at 70% 30%, var(--bg-hero-fallback), var(--bg-canvas)));
  background-size: cover;
  background-position: center 22%;
  border: 1px solid var(--line-subtle);
  min-height: 330px;
  display: flex;
  align-items: flex-end;
  padding: clamp(22px, 3.5vw, 42px);
  transition: background-image 320ms ease;
}}
.ht-hero-content {{ max-width: 680px; }}
.ht-hero-eyebrow {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 0.76rem;
  font-weight: 600;
  color: var(--accent-match);
  margin-bottom: 8px;
}}
.ht-live-dot {{
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent-cinema);
}}
.ht-hero-badge {{
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  background: var(--paper-a12);
  color: var(--ink-primary);
  letter-spacing: 0.02em;
}}
.ht-hero-title {{
  margin: 0 0 8px;
  font-size: clamp(1.75rem, 3.4vw, 2.75rem);
  font-weight: 700;
  line-height: 1.08;
  letter-spacing: -0.025em;
}}
.ht-hero-meta {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 0.92rem;
  color: var(--ink-secondary);
  margin-bottom: 12px;
}}
.ht-hero-overview {{
  margin: 0 0 18px;
  color: var(--ink-secondary);
  font-size: 0.96rem;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}}
.ht-hero-actions {{
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}}

/* Buttons */
.ht-btn {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-decoration: none;
  cursor: pointer;
  font: inherit;
  font-size: 0.92rem;
  font-weight: 600;
  min-height: 44px;
  padding: 10px 20px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line-subtle);
  transition: transform 180ms var(--ease-glide), background-color 180ms var(--ease-glide), border-color 180ms var(--ease-glide);
}}
.ht-btn--primary {{
  background: var(--accent-cinema);
  color: var(--paper-bright);
  border-color: var(--accent-cinema);
}}
.ht-btn--primary:hover {{
  background: var(--accent-cinema-hover);
  border-color: var(--accent-cinema-hover);
}}
.ht-btn--secondary {{
  background: var(--paper-a14);
  color: var(--ink-primary);
  border-color: var(--paper-a24);
}}
.ht-btn--secondary:hover {{ background: var(--paper-a22); }}
.ht-btn--ghost {{
  background: var(--glass-dock);
  color: var(--ink-secondary);
}}
.ht-btn--ghost:hover {{ color: var(--ink-primary); border-color: var(--line-strong); }}

/* Horizontal Netflix-Style Movie Rails */
.ht-rail-section {{
  margin-bottom: 30px;
  scroll-margin-top: 150px;
}}
.ht-rail-header {{
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  padding: 0 var(--gutter);
  margin-bottom: 12px;
}}
.ht-rail-header h2 {{
  text-wrap: balance;
  margin: 0;
  font-size: clamp(1.18rem, 1.7vw, 1.45rem);
  font-weight: 600;
  letter-spacing: -0.015em;
}}
.ht-rail-sub {{
  margin: 2px 0 0;
  font-size: 0.84rem;
  color: var(--ink-muted);
}}
.ht-rail-paddles {{
  display: flex;
  gap: 6px;
}}
.ht-paddle {{
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid var(--line-subtle);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  font-size: 1.25rem;
  line-height: 1;
  cursor: pointer;
  transition: background-color 160ms var(--ease-glide), transform 160ms var(--ease-glide);
}}
.ht-paddle:hover {{ background: var(--bg-card-hover); transform: scale(1.06); }}

.ht-rail {{
  display: flex;
  gap: 16px;
  overflow-x: auto;
  overflow-y: visible;
  padding: 14px var(--gutter) 22px;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  scroll-snap-type: x proximity;
  scroll-padding-inline: var(--gutter);
  scroll-behavior: smooth;
  -webkit-mask-image: linear-gradient(90deg, transparent 0, var(--edge-fade) var(--gutter), var(--edge-fade) calc(100% - 56px), transparent 100%);
  mask-image: linear-gradient(90deg, transparent 0, var(--edge-fade) var(--gutter), var(--edge-fade) calc(100% - 56px), transparent 100%);
}}
.ht-rail::-webkit-scrollbar {{ display: none; }}
.ht-card {{ scroll-snap-align: start; }}
/* Staggered rail reveal (GPU-only: opacity + transform, capped at the 6th card) */
.ht-rail .ht-card {{ animation: htScaleIn 460ms var(--ease-glide) both; }}
.ht-rail .ht-card:nth-child(2) {{ animation-delay: 60ms; }}
.ht-rail .ht-card:nth-child(3) {{ animation-delay: 120ms; }}
.ht-rail .ht-card:nth-child(4) {{ animation-delay: 180ms; }}
.ht-rail .ht-card:nth-child(5) {{ animation-delay: 240ms; }}
.ht-rail .ht-card:nth-child(n + 6) {{ animation-delay: 300ms; }}

/* GPU-Animated TV Movie Card */
.ht-card {{
  flex: 0 0 var(--card-w);
  width: var(--card-w);
  background: var(--bg-card);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  transform: translate3d(0, 0, 0) scale(1);
  will-change: transform;
  transition: transform 220ms var(--ease-glide), background-color 220ms var(--ease-glide), border-color 220ms var(--ease-glide);
}}
.ht-card:hover, .ht-card:focus-visible, .ht-card.is-tv-focused {{
  transform: translate3d(0, -8px, 0) scale(1.06);
  background: var(--bg-card-hover);
  border-color: var(--line-strong);
  z-index: 5;
}}
.ht-poster-frame, .ht-poster-fallback {{
  position: relative;
  width: 100%;
  aspect-ratio: 2 / 3;
  background: var(--bg-deep);
  overflow: hidden;
}}
.ht-poster-frame img {{
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
  transition: transform 320ms var(--ease-glide);
}}
.ht-card:hover .ht-poster-frame img, .ht-card:focus-visible .ht-poster-frame img {{
  transform: scale(1.04);
}}
.ht-poster-fallback {{
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  padding: 16px;
  background: linear-gradient(160deg, var(--bg-hero-fallback) 0%, var(--bg-nav) 60%, var(--bg-deep-2) 100%);
}}
.ht-poster-fallback-title {{ font-size: 1.05rem; font-weight: 700; line-height: 1.25; }}
.ht-poster-fallback-meta {{ font-size: 0.8rem; color: var(--ink-muted); margin-top: 4px; }}

.ht-match-pill {{
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  background: var(--scrim-84);
  border: 1px solid var(--match-a45);
  color: var(--accent-match);
  font-size: 0.72rem;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}}
.ht-card-body {{
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex-grow: 1;
}}
.ht-social-tag {{
  font-size: 0.7rem;
  font-weight: 600;
  color: var(--accent-gold);
  letter-spacing: 0.02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.ht-movie-title {{
  margin: 0;
  font-size: 0.98rem;
  font-weight: 600;
  line-height: 1.25;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}}
.ht-meta-row {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 0.78rem;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}}
.ht-meta-score {{ color: var(--accent-gold); font-weight: 700; }}
.ht-ott-row {{
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: auto;
  padding-top: 4px;
}}
.ht-ott-chip {{
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--paper-a09);
  color: var(--ink-secondary);
  font-size: 0.7rem;
  font-weight: 600;
}}
.ht-ott-chip--theatrical {{
  background: var(--gold-a12);
  color: var(--accent-gold);
}}
.ht-quick-play {{
  margin-top: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--pulse-a16);
  border: 1px solid var(--pulse-a45);
  color: var(--paper-bright);
  text-decoration: none;
  font-size: 0.76rem;
  font-weight: 600;
}}
.ht-quick-play:hover {{ background: var(--accent-cinema); }}

/* Monthly Telugu Releases Explorer */
.ht-monthly-section {{
  margin: 38px var(--gutter);
  padding: 24px;
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  border: 1px solid var(--line-subtle);
  scroll-margin-top: 150px;
}}
.ht-monthly-top {{
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}}
.ht-monthly-top h2 {{ margin: 0; font-size: clamp(1.25rem, 2vw, 1.6rem); }}
.ht-search-input {{
  font: inherit;
  font-size: 0.9rem;
  min-width: 260px;
  padding: 9px 14px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--line-subtle);
  background: var(--bg-canvas);
  color: var(--ink-primary);
}}
.ht-month-tabs {{
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding: 4px 2px 14px;
  scrollbar-width: none;
}}
.ht-month-tabs::-webkit-scrollbar {{ display: none; }}
.ht-month-tab {{
  flex: 0 0 auto;
  cursor: pointer;
  font: inherit;
  font-size: 0.85rem;
  font-weight: 600;
  padding: 8px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line-subtle);
  background: var(--bg-card);
  color: var(--ink-secondary);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}}
.ht-month-tab.is-active {{
  background: var(--accent-cinema);
  border-color: var(--accent-cinema);
  color: var(--paper-bright);
}}
.ht-month-count {{
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--scrim-black-32);
  font-size: 0.74rem;
}}
.ht-monthly-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(205px, 1fr));
  gap: 18px;
  padding-top: 8px;
}}
.ht-monthly-grid .ht-card {{
  width: 100%;
  flex: initial;
}}

/* Social & RecSys Engineering Insights Panel */
.ht-insights-section {{
  margin: 36px var(--gutter) 0;
  padding: 24px;
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  border: 1px solid var(--line-subtle);
}}
.ht-insights-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 14px;
  margin-top: 14px;
}}
.ht-insight-card {{
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--bg-card);
  border: 1px solid var(--line-subtle);
  font-size: 0.84rem;
  display: flex;
  flex-direction: column;
  gap: 6px;
}}
.ht-insight-source {{
  font-size: 0.74rem;
  font-weight: 700;
  color: var(--accent-gold);
}}
.ht-insight-prob {{ color: var(--ink-secondary); }}
.ht-insight-fix {{ color: var(--ink-primary); }}

/* Selectable Title Detail Modal (TV Remote Focus-Trapped) */
.ht-modal-backdrop {{
  position: fixed;
  inset: 0;
  z-index: 100;
  background: var(--scrim-modal);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: clamp(16px, 4vw, 48px);
  animation: htFadeIn 180ms var(--ease-glide);
}}
.ht-modal {{
  width: min(980px, 100%);
  max-height: 90vh;
  overflow-y: auto;
  background: var(--bg-elevated);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-lg);
  box-shadow: 0 32px 64px var(--focus-shadow);
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 28px;
  padding: 28px;
  animation: htScaleIn 220ms var(--ease-glide);
}}
.ht-modal-poster {{
  width: 100%;
  aspect-ratio: 2 / 3;
  border-radius: var(--radius-md);
  object-fit: cover;
  background: var(--bg-card);
}}
.ht-modal-title {{ margin: 0 0 6px; font-size: clamp(1.4rem, 2.5vw, 2rem); line-height: 1.15; }}
.ht-modal-sub {{ display: flex; flex-wrap: wrap; gap: 10px; color: var(--ink-secondary); font-size: 0.9rem; margin-bottom: 12px; }}
.ht-modal-overview {{ color: var(--ink-secondary); font-size: 0.96rem; line-height: 1.6; margin: 0 0 16px; }}
.ht-modal-credits {{ font-size: 0.85rem; color: var(--ink-muted); margin-bottom: 16px; }}
.ht-pulse-box {{
  padding: 14px;
  border-radius: var(--radius-md);
  background: var(--bg-card);
  border: 1px solid var(--line-subtle);
  margin-bottom: 18px;
}}
.ht-pulse-bars {{
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 12px;
  margin-bottom: 8px;
}}
.ht-pulse-metric span {{ display: block; font-size: 0.75rem; color: var(--ink-muted); margin-bottom: 4px; }}
.ht-bar-track {{ height: 6px; border-radius: 99px; background: var(--paper-a10); overflow: hidden; }}
.ht-bar-fill {{ height: 100%; border-radius: 99px; background: var(--accent-match); }}
.ht-modal-actions {{ display: flex; flex-wrap: wrap; gap: 10px; }}
.ht-empty {{ padding: 24px; color: var(--ink-muted); background: var(--bg-card); border-radius: var(--radius-md); }}
.ht-why-line {{ margin: 0 0 10px; color: var(--ink-secondary); font-size: 0.85rem; line-height: 1.4; }}
.ht-why-line::before {{ content: "\\201C"; color: var(--accent-gold); font-weight: 700; }}
.ht-why-line::after {{ content: "\\201D"; color: var(--accent-gold); font-weight: 700; }}

@keyframes htFadeIn {{ from {{ opacity: 0; }} to {{ opacity: 1; }} }}
@keyframes htScaleIn {{ from {{ opacity: 0; transform: scale(0.96) translateY(8px); }} to {{ opacity: 1; transform: scale(1) translateY(0); }} }}

@media (max-width: 760px) {{
  :root {{ --card-w: 176px; }}
  .ht-modal {{ grid-template-columns: minmax(0, 1fr); padding: 18px; }}
  .ht-modal-poster {{ max-width: 180px; }}
  .ht-pulse-bars {{ grid-template-columns: minmax(0, 1fr); }}
}}
@media (prefers-reduced-motion: reduce) {{
  *, *::before, *::after {{ animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }}
  .ht-rail {{ scroll-behavior: auto; }}
}}
  </style>
</head>
<body>
  <header class="ht-header">
    <div class="ht-topbar">
      <div class="ht-brand">
              <div>
          <h1>Home Theatre AI</h1>
        </div>
      </div>
      <div class="ht-header-meta">
        <span class="ht-remote-hint">TV remote: glide with the D-pad, press OK to open a title, Back to close</span>
        <span class="ht-updated">Updated {html.escape(stamp_date)}</span>
      </div>
    </div>

    <div class="ht-mood-bar" role="tablist" aria-label="Telugu mood categories" data-tv-row="controls">
      {"".join(mood_buttons)}
    </div>

    <div class="ht-filter-bar" aria-label="Viewer profile and OTT filter" data-tv-row="controls">
      <button type="button" class="ht-profile-btn is-active" data-profile-mode="all_telugu">My Taste (All Telugu)</button>
      <button type="button" class="ht-profile-btn" data-profile-mode="family_telugu">Family (Telugu Focus)</button>
      {"".join(plat_buttons)}
      <button type="button" class="ht-chip" id="restore-watched">Restore Watched</button>
    </div>
  </header>

  <main id="ht-main">
    {hero_html}

    <div id="ht-rails-container">
      {"".join(rails_parts)}
    </div>

    <section class="ht-monthly-section" id="ht-monthly-explorer">
      <div class="ht-monthly-top">
        <div>
          <h2>{year} Monthly Telugu Releases: Select Any Title</h2>
          <p class="ht-rail-sub">Complete monthly Telugu cinema tracker ({html.escape(MONTH_NAMES[current_month])} {year} highlighted): select any movie to inspect OTT availability, cast &amp; social buzz</p>
        </div>
        <input type="search" id="ht-title-search" class="ht-search-input" placeholder="Search Telugu title in month…" aria-label="Search Telugu movie title">
      </div>
      <div class="ht-month-tabs" role="tablist" aria-label="Release month selector" data-tv-row="controls">
        {"".join(month_tabs_html)}
      </div>
      {"".join(month_panels_html)}
    </section>

    <section class="ht-insights-section" id="ht-social-insights">
      <h2 style="margin:0;font-size:1.25rem;">AI Recommendation Upgrades · X, Instagram, Reddit &amp; Forum Diagnostics</h2>
      <p class="ht-rail-sub">Powered by Agent Reach &amp; Scrapling synthesis across r/tollywood, r/MoviesTelugu, X (#TeluguOTT), Instagram Reels &amp; RecSys developer forums</p>
      <div class="ht-insights-grid">
        {"".join(insights_cards)}
      </div>
    </section>
  </main>

  <div class="ht-modal-backdrop" id="ht-modal-backdrop" hidden>
    <div class="ht-modal" id="ht-modal" role="dialog" aria-modal="true" aria-labelledby="ht-modal-title">
      <div>
        <img class="ht-modal-poster" id="ht-modal-poster" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2' height='3'%3E%3Crect width='2' height='3' fill='%230b101b'/%3E%3C/svg%3E" alt="" data-slot="modal poster">
      </div>
      <div>
        <div class="ht-social-tag" id="ht-modal-badge"></div>
        <h2 class="ht-modal-title" id="ht-modal-title"></h2>
        <div class="ht-modal-sub" id="ht-modal-sub"></div>
        <p class="ht-modal-overview" id="ht-modal-overview"></p>
        <div class="ht-modal-credits" id="ht-modal-credits"></div>

        <div class="ht-pulse-box">
          <div class="ht-pulse-bars">
            <div class="ht-pulse-metric">
              <span id="ht-pulse-x-lbl">X (#TeluguOTT) Buzz</span>
              <div class="ht-bar-track"><div class="ht-bar-fill" id="ht-pulse-x-bar" style="width:85%"></div></div>
            </div>
            <div class="ht-pulse-metric">
              <span id="ht-pulse-ig-lbl">Instagram Reels Rewatch</span>
              <div class="ht-bar-track"><div class="ht-bar-fill" id="ht-pulse-ig-bar" style="width:90%"></div></div>
            </div>
            <div class="ht-pulse-metric">
              <span id="ht-pulse-rd-lbl">Reddit Word-of-Mouth</span>
              <div class="ht-bar-track"><div class="ht-bar-fill" id="ht-pulse-rd-bar" style="width:88%"></div></div>
            </div>
          </div>
          <div class="ht-rail-sub" id="ht-pulse-note"></div>
        </div>

        <div class="ht-modal-actions" id="ht-modal-actions"></div>
      </div>
    </div>
  </div>

  <script id="ht-catalog-data" type="application/json">{safe_json_blob}</script>
  <script>
    (function () {{
      const STORAGE_KEY = "ht_ai_watched_v1";
      const CATALOG = JSON.parse(document.getElementById("ht-catalog-data").textContent || "{{}}");

      let activeMood = "ALL";
      let activeProfile = "all_telugu";
      let activePlatform = "ALL";
      let activeMonth = "{current_month}";
      let searchQuery = "";
      let lastFocusedBeforeModal = null;

      /* ---------------------------------------------------------------
       * 1. Butter-Smooth 60fps Velocity-Preserving Glide Scroller
       *    Avoids CSS scroll-behavior stutter on rapid TV D-pad repeats
       * --------------------------------------------------------------- */
      const scrollAnimState = new WeakMap();

      function glideScroll(el, axis, targetRaw) {{
        const isWin = el === window;
        const maxScroll = isWin
          ? Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
          : (axis === "x" ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight);
        const target = Math.max(0, Math.min(targetRaw, Math.max(0, maxScroll)));
        const keyObj = isWin ? document.documentElement : el;

        let st = scrollAnimState.get(keyObj);
        if (!st) {{
          st = {{ x: null, y: null, rafX: 0, rafY: 0 }};
          scrollAnimState.set(keyObj, st);
        }}

        if (axis === "x") {{
          st.x = target;
          if (st.rafX) return;
          const stepX = () => {{
            const cur = el.scrollLeft;
            const diff = st.x - cur;
            if (Math.abs(diff) < 0.8) {{
              el.scrollLeft = st.x;
              st.rafX = 0;
              return;
            }}
            el.scrollLeft = cur + diff * 0.24;
            st.rafX = requestAnimationFrame(stepX);
          }};
          st.rafX = requestAnimationFrame(stepX);
        }} else {{
          st.y = target;
          if (st.rafY) return;
          const stepY = () => {{
            const cur = isWin ? window.scrollY : el.scrollTop;
            const diff = st.y - cur;
            if (Math.abs(diff) < 0.8) {{
              if (isWin) window.scrollTo(0, st.y);
              else el.scrollTop = st.y;
              st.rafY = 0;
              return;
            }}
            const next = cur + diff * 0.22;
            if (isWin) window.scrollTo(0, next);
            else el.scrollTop = next;
            st.rafY = requestAnimationFrame(stepY);
          }};
          st.rafY = requestAnimationFrame(stepY);
        }}
      }}

      function centerElementInRow(el) {{
        const row = el.closest(".ht-rail, .ht-dock, .ht-mood-bar, .ht-filter-bar, .ht-month-tabs");
        if (row) {{
          const targetLeft = el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2;
          glideScroll(row, "x", targetLeft);
        }}
      }}

      function frameElementVertically(el) {{
        if (el.closest(".ht-header") || el.closest("#ht-modal")) return;
        const rect = el.getBoundingClientRect();
        const headerH = 152;
        const comfortTop = headerH + 28;
        const comfortBottom = window.innerHeight - 64;
        if (rect.top < comfortTop || rect.bottom > comfortBottom) {{
          const section = el.closest(".ht-rail-section, .ht-monthly-section, .ht-hero") || el;
          const secRect = section.getBoundingClientRect();
          const desiredY = (el.closest(".ht-monthly-grid") ? rect.top : secRect.top) + window.scrollY - comfortTop;
          glideScroll(window, "y", desiredY);
        }}
      }}

      /* ---------------------------------------------------------------
       * 2. Watched State & Multi-Faceted Telugu Filtering
       * --------------------------------------------------------------- */
      function getHidden() {{
        try {{
          return new Set(JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]"));
        }} catch (_) {{
          return new Set();
        }}
      }}

      function saveHidden(set) {{
        try {{
          localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(set)));
        }} catch (_) {{}}
      }}

      function applyFilters() {{
        const hiddenIds = getHidden();
        const railsWrap = document.getElementById("ht-rails-container");
        if (railsWrap) {{
          railsWrap.hidden = activeMood === "monthly_only";
        }}

        document.querySelectorAll("[data-mood-section]").forEach((sec) => {{
          const secMood = sec.getAttribute("data-mood-section");
          sec.hidden = activeMood !== "ALL" && activeMood !== "monthly_only" && secMood !== activeMood;
        }});

        document.querySelectorAll("[data-month-panel]").forEach((panel) => {{
          panel.hidden = panel.getAttribute("data-month-panel") !== String(activeMonth);
        }});

        document.querySelectorAll(".ht-card").forEach((card) => {{
          const id = Number(card.getAttribute("data-movie-id"));
          const plats = (card.getAttribute("data-platforms") || "").split(",");
          const moods = (card.getAttribute("data-moods") || "").split(",");
          const famSafe = card.getAttribute("data-family-safe") !== "0";
          const titleStr = card.getAttribute("data-title-search") || "";
          const inMonthly = Boolean(card.closest("[data-month-panel]"));

          const platOk = activePlatform === "ALL" || plats.includes(activePlatform);
          const famOk = activeProfile !== "family_telugu" || famSafe;
          const searchOk = !inMonthly || !searchQuery || titleStr.includes(searchQuery);
          const moodOk = !inMonthly || activeMood === "ALL" || activeMood === "monthly_only" || moods.includes(activeMood);

          card.hidden = hiddenIds.has(id) || !platOk || !famOk || !searchOk || !moodOk;
        }});
      }}

      /* ---------------------------------------------------------------
       * 3. Selectable Movie Detail Modal + TV Back Button Integration
       * --------------------------------------------------------------- */
      const backdrop = document.getElementById("ht-modal-backdrop");
      const modalActions = document.getElementById("ht-modal-actions");

      function openMovieModal(movieId, pushHash = true) {{
        const data = CATALOG[String(movieId)];
        if (!data || !backdrop) return;

        lastFocusedBeforeModal = document.activeElement;
        const posterEl = document.getElementById("ht-modal-poster");
        posterEl.src = data.poster_url || data.backdrop_url || "";
        posterEl.alt = data.title + " poster";
        posterEl.hidden = !(data.poster_url || data.backdrop_url);

        document.getElementById("ht-modal-badge").textContent =
          (data.social.match_pct || 88) + "% AI Match · " + (data.social.badge || "Telugu Cinema");
        document.getElementById("ht-modal-title").textContent = data.title;
        document.getElementById("ht-modal-sub").textContent = [
          data.score,
          data.release_date,
          "Telugu",
          (data.genres || []).join(" / ")
        ].filter(Boolean).join("  ·  ");
        document.getElementById("ht-modal-overview").textContent = data.overview;

        const creditsParts = [];
        if (data.director) creditsParts.push("Director: " + data.director);
        if (data.cast) creditsParts.push("Cast: " + data.cast);
        document.getElementById("ht-modal-credits").textContent = creditsParts.join("  |  ");

        const xVal = data.social.x_buzz || 82;
        const igVal = data.social.ig_buzz || 86;
        const rdVal = data.social.reddit_wom || 85;
        document.getElementById("ht-pulse-x-lbl").textContent = "X (#TeluguOTT) Buzz · " + xVal + "%";
        document.getElementById("ht-pulse-ig-lbl").textContent = "Instagram Reels Rewatch · " + igVal + "%";
        document.getElementById("ht-pulse-rd-lbl").textContent = "Reddit Word-of-Mouth · " + rdVal + "%";
        document.getElementById("ht-pulse-x-bar").style.width = xVal + "%";
        document.getElementById("ht-pulse-ig-bar").style.width = igVal + "%";
        document.getElementById("ht-pulse-rd-bar").style.width = rdVal + "%";
        document.getElementById("ht-pulse-note").textContent = data.social.note || "";

        modalActions.innerHTML = "";
        (data.actions || []).forEach((act, idx) => {{
          const a = document.createElement("a");
          a.className = idx === 0 ? "ht-btn ht-btn--primary" : "ht-btn ht-btn--secondary";
          a.href = act.launch_url;
          a.setAttribute("data-pkg", act.package || "");
          a.setAttribute("data-web", act.web_url || act.launch_url);
          a.textContent = "▶ Play on " + act.platform;
          modalActions.appendChild(a);
        }});

        const trailerLink = document.createElement("a");
        trailerLink.className = (data.actions && data.actions.length) ? "ht-btn ht-btn--ghost" : "ht-btn ht-btn--primary";
        trailerLink.href = data.trailer_url;
        trailerLink.target = "_blank";
        trailerLink.rel = "noopener";
        trailerLink.textContent = (data.actions && data.actions.length) ? "🎬 Trailer" : "🔍 Watch Trailer / Check OTT";
        modalActions.appendChild(trailerLink);

        const hideBtn = document.createElement("button");
        hideBtn.type = "button";
        hideBtn.className = "ht-btn ht-btn--ghost";
        hideBtn.textContent = "✓ Mark Watched";
        hideBtn.addEventListener("click", () => {{
          const set = getHidden();
          set.add(Number(data.id));
          saveHidden(set);
          applyFilters();
          closeMovieModal();
        }});
        modalActions.appendChild(hideBtn);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "ht-btn ht-btn--ghost";
        closeBtn.textContent = "✕ Back";
        closeBtn.addEventListener("click", () => closeMovieModal());
        modalActions.appendChild(closeBtn);

        backdrop.hidden = false;
        if (pushHash) {{
          try {{ history.pushState({{ htModal: data.id }}, "", "#title-" + data.id); }} catch (_) {{}}
        }}
        const firstAction = modalActions.querySelector("a, button");
        if (firstAction) firstAction.focus({{ preventScroll: true }});
      }}

      function closeMovieModal(fromPopState = false) {{
        if (!backdrop || backdrop.hidden) return;
        backdrop.hidden = true;
        if (!fromPopState && location.hash.startsWith("#title-")) {{
          try {{ history.back(); }} catch (_) {{}}
        }}
        if (lastFocusedBeforeModal && typeof lastFocusedBeforeModal.focus === "function") {{
          lastFocusedBeforeModal.focus({{ preventScroll: true }});
        }}
      }}

      window.addEventListener("popstate", () => {{
        if (backdrop && !backdrop.hidden) closeMovieModal(true);
      }});

      backdrop.addEventListener("click", (e) => {{
        if (e.target === backdrop) closeMovieModal();
      }});

      /* ---------------------------------------------------------------
       * 4. Deterministic 2D TV Remote D-Pad Spatial Navigation Engine
       * --------------------------------------------------------------- */
      const rowMemory = new WeakMap();

      function isVisible(el) {{
        return Boolean(el && !el.hidden && el.offsetParent !== null);
      }}

      function getFocusableInRow(row) {{
        return Array.from(
          row.querySelectorAll(".ht-card, button:not([tabindex='-1']), a:not([tabindex='-1']), input")
        ).filter(isVisible);
      }}

      function getVisibleRows() {{
        return Array.from(document.querySelectorAll("[data-tv-row]")).filter((row) => {{
          if (!isVisible(row)) return false;
          return getFocusableInRow(row).length > 0;
        }});
      }}

      function focusTarget(el, row) {{
        if (!el) return;
        if (row) rowMemory.set(row, el);
        el.focus({{ preventScroll: true }});
        centerElementInRow(el);
        frameElementVertically(el);
      }}

      document.addEventListener("keydown", (e) => {{
        const key = e.key;

        // Modal trap
        if (backdrop && !backdrop.hidden) {{
          if (key === "Escape" || key === "Backspace" || key === "GoBack") {{
            e.preventDefault();
            closeMovieModal();
            return;
          }}
          if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(key)) {{
            const items = Array.from(modalActions.querySelectorAll("a, button")).filter(isVisible);
            if (!items.length) return;
            e.preventDefault();
            const idx = Math.max(0, items.indexOf(document.activeElement));
            const delta = (key === "ArrowRight" || key === "ArrowDown") ? 1 : -1;
            const next = items[(idx + delta + items.length) % items.length];
            next.focus({{ preventScroll: true }});
          }}
          return;
        }}

        // Activate focused card with Enter / OK
        if (key === "Enter" && document.activeElement && document.activeElement.classList.contains("ht-card")) {{
          e.preventDefault();
          openMovieModal(document.activeElement.getAttribute("data-movie-id"));
          return;
        }}

        if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(key)) return;
        if (document.activeElement && document.activeElement.tagName === "INPUT" && (key === "ArrowLeft" || key === "ArrowRight")) {{
          return;
        }}

        const rows = getVisibleRows();
        if (!rows.length) return;

        const currentRow = document.activeElement ? document.activeElement.closest("[data-tv-row]") : null;
        if (!currentRow || !rows.includes(currentRow)) {{
          e.preventDefault();
          const firstItems = getFocusableInRow(rows[0]);
          focusTarget(firstItems[0], rows[0]);
          return;
        }}

        const items = getFocusableInRow(currentRow);
        const curIdx = items.indexOf(document.activeElement);
        const rowType = currentRow.getAttribute("data-tv-row");

        if (key === "ArrowRight" || key === "ArrowLeft") {{
          e.preventDefault();
          const nextIdx = Math.max(0, Math.min(items.length - 1, curIdx + (key === "ArrowRight" ? 1 : -1)));
          focusTarget(items[nextIdx], currentRow);
          return;
        }}

        // Multi-row grid (Monthly releases) internal vertical navigation before leaving grid
        if (rowType === "grid" && curIdx !== -1 && items.length > 1) {{
          const firstTop = items[0].offsetTop;
          let cols = 1;
          while (cols < items.length && Math.abs(items[cols].offsetTop - firstTop) < 12) cols++;
          const targetGridIdx = curIdx + (key === "ArrowDown" ? cols : -cols);
          if (targetGridIdx >= 0 && targetGridIdx < items.length) {{
            e.preventDefault();
            focusTarget(items[targetGridIdx], currentRow);
            return;
          }}
        }}

        // Move cleanly between vertical TV rows
        e.preventDefault();
        const rowIdx = rows.indexOf(currentRow);
        const nextRowIdx = Math.max(0, Math.min(rows.length - 1, rowIdx + (key === "ArrowDown" ? 1 : -1)));
        if (nextRowIdx === rowIdx) return;

        const nextRow = rows[nextRowIdx];
        const nextItems = getFocusableInRow(nextRow);
        const remembered = rowMemory.get(nextRow);
        if (remembered && nextItems.includes(remembered)) {{
          focusTarget(remembered, nextRow);
        }} else {{
          focusTarget(nextItems[Math.min(Math.max(0, curIdx), nextItems.length - 1)], nextRow);
        }}
      }});

      /* ---------------------------------------------------------------
       * 5. Click, Paddle, Wheel & Filter Bindings
       * --------------------------------------------------------------- */
      document.addEventListener("click", (e) => {{
        const quickPlay = e.target.closest(".ht-quick-play");
        if (quickPlay) return;

        const openTrigger = e.target.closest("[data-open-movie]");
        if (openTrigger) {{
          openMovieModal(openTrigger.getAttribute("data-open-movie"));
          return;
        }}

        const jumpBtn = e.target.closest("[data-jump-section]");
        if (jumpBtn) {{
          const sec = document.getElementById(jumpBtn.getAttribute("data-jump-section"));
          if (sec) glideScroll(window, "y", sec.getBoundingClientRect().top + window.scrollY - 140);
          return;
        }}

        const paddle = e.target.closest("[data-rail-scroll]");
        if (paddle) {{
          const dir = Number(paddle.getAttribute("data-rail-scroll"));
          const rail = document.getElementById(paddle.getAttribute("data-target-rail"));
          if (rail) glideScroll(rail, "x", rail.scrollLeft + dir * Math.max(480, rail.clientWidth * 0.78));
          return;
        }}

        const card = e.target.closest(".ht-card");
        if (card) {{
          openMovieModal(card.getAttribute("data-movie-id"));
        }}
      }});

      // Sync Hero preview subtly when focusing a card with poster/backdrop
      let heroTimer = 0;
      document.addEventListener("focusin", (e) => {{
        const card = e.target.closest && e.target.closest(".ht-card");
        if (!card) return;
        centerElementInRow(card);
        clearTimeout(heroTimer);
        heroTimer = setTimeout(() => {{
          const data = CATALOG[card.getAttribute("data-movie-id")];
          const banner = document.getElementById("ht-hero-banner");
          if (!data || !banner || !data.backdrop_url) return;
          banner.style.setProperty("--hero-bg", "url('" + data.backdrop_url.replace(/'/g, "\\\\'") + "')");
          const tEl = document.getElementById("ht-hero-title");
          const oEl = document.getElementById("ht-hero-overview");
          const mBtn = document.getElementById("ht-hero-more-btn");
          if (tEl) tEl.textContent = data.title;
          if (oEl) oEl.textContent = data.overview;
          if (mBtn) mBtn.setAttribute("data-open-movie", String(data.id));
        }}, 180);
      }});

      document.querySelectorAll("[data-mood-filter]").forEach((btn) => {{
        btn.addEventListener("click", () => {{
          activeMood = btn.getAttribute("data-mood-filter");
          document.querySelectorAll("[data-mood-filter]").forEach((b) => {{
            const on = b === btn;
            b.classList.toggle("is-active", on);
            b.setAttribute("aria-selected", on ? "true" : "false");
          }});
          applyFilters();
          if (activeMood === "monthly_only") {{
            const sec = document.getElementById("ht-monthly-explorer");
            if (sec) glideScroll(window, "y", sec.getBoundingClientRect().top + window.scrollY - 140);
          }}
        }});
      }});

      document.querySelectorAll("[data-profile-mode]").forEach((btn) => {{
        btn.addEventListener("click", () => {{
          activeProfile = btn.getAttribute("data-profile-mode");
          document.querySelectorAll("[data-profile-mode]").forEach((b) => {{
            b.classList.toggle("is-active", b === btn);
          }});
          applyFilters();
        }});
      }});

      document.querySelectorAll("[data-filter-plat]").forEach((btn) => {{
        btn.addEventListener("click", () => {{
          activePlatform = btn.getAttribute("data-filter-plat");
          document.querySelectorAll("[data-filter-plat]").forEach((b) => {{
            b.classList.toggle("is-active", b === btn);
          }});
          applyFilters();
        }});
      }});

      document.querySelectorAll("[data-month-tab]").forEach((btn) => {{
        btn.addEventListener("click", () => {{
          activeMonth = btn.getAttribute("data-month-tab");
          document.querySelectorAll("[data-month-tab]").forEach((b) => {{
            const on = b === btn;
            b.classList.toggle("is-active", on);
            b.setAttribute("aria-selected", on ? "true" : "false");
          }});
          applyFilters();
        }});
      }});

      const searchInput = document.getElementById("ht-title-search");
      if (searchInput) {{
        searchInput.addEventListener("input", () => {{
          searchQuery = searchInput.value.trim().toLowerCase();
          applyFilters();
        }});
      }}

      const restoreBtn = document.getElementById("restore-watched");
      if (restoreBtn) {{
        restoreBtn.addEventListener("click", () => {{
          saveHidden(new Set());
          applyFilters();
        }});
      }}

      applyFilters();

      // 10-foot TV: land initial focus on the first card so the D-pad glow shows immediately
      if (/TV|SmartTV|Android;.*;.*(BRAVIA|AFT|SHIELD|Chromecast)/i.test(navigator.userAgent)) {{
        const firstCard = document.querySelector('.ht-card');
        if (firstCard) {{
          firstCard.focus({{ preventScroll: true }});
          firstCard.classList.add('is-tv-focused');
          firstCard.scrollIntoView({{ block: 'center', inline: 'start' }});
        }}
      }}
    }})();
  </script>
</body>
</html>
"""


def main() -> None:
    api_key = load_tmdb_key()
    session = _make_session(api_key)
    catalog = build_telugu_catalog(session, api_key)
    catalog, gemini_status = apply_gemini_enrichment(catalog)
    print(gemini_status)
    out_path = Path(__file__).resolve().parent / "index.html"
    out_path.write_text(render_html(catalog), encoding="utf-8")
    cur_m = catalog["current_month"]
    print(
        f"Generated {out_path} | fresh: {len(catalog['fresh_ott'])} | "
        f"2000s classics: {len(catalog['classics_2000s'])} | "
        f"mood rails: {sum(len(v) for v in catalog['mood_rails'].values())} | "
        f"month {cur_m} titles: {len(catalog['monthly'].get(str(cur_m), []))}"
    )


if __name__ == "__main__":
    main()


