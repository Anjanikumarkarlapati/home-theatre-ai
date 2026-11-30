"""Generate static TV-remote-friendly index.html for Home Theatre AI (India OTTs)."""

from __future__ import annotations

import html
import os
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

TMDB_BASE_URL = "https://api.themoviedb.org/3"
TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w500"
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
    "SonyLIV": {
        "provider_ids": (237,),
        "aliases": ("sonyliv", "sony liv"),
        "package": "com.sonyliv",
    },
    "aha": {
        "provider_ids": (532,),
        "aliases": ("aha",),
        "package": "ahaflix.tv",
    },
}

QUICK_APPS: tuple[tuple[str, str], ...] = (
    ("Netflix", "com.netflix.ninja"),
    ("Prime Video", "com.amazon.amazonvideo.livingroom"),
    ("JioHotstar", "in.startv.hotstar"),
    ("SonyLIV", "com.sonyliv"),
    ("aha", "ahaflix.tv"),
    ("YouTube", "com.google.android.youtube.tv"),
    ("Live TV", "com.mediatek.wwtv.tvcenter"),
    ("Settings", "com.android.tv.settings"),
    ("All Apps", "com.tvlauncher"),
)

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

PROFILES: dict[str, dict[str, Any]] = {
    "family_telugu": {
        "label": "Family (Telugu Focus)",
        "tagline": "Telugu blockbusters, family dramas, thrillers, and crowd-pleasers",
        "languages": ["te"],
        "preferred_languages": {"te": 4.0},
        "genre_boosts": {10751: 2.2, 18: 1.8, 53: 1.5, 28: 1.5, 80: 1.2, 35: 0.9, 27: -1.5},
        "seeds": ["Rangasthalam", "Hi Nanna", "Lucky Baskhar", "Saripodhaa Sanivaaram"],
    },
    "my_taste": {
        "label": "My Taste",
        "tagline": "Witty comedies, spy and crime thrillers, warm nostalgic dramas, and clever sci-fi",
        "languages": ["te", "hi", "ml", "en"],
        "preferred_languages": {"te": 1.6, "ml": 1.6, "hi": 1.4, "en": 1.4},
        "genre_boosts": {35: 2.0, 80: 1.9, 53: 1.8, 9648: 1.8, 878: 2.2, 18: 1.2},
        "seeds": ["Agent Sai Srinivasa Athreya", "Goodachari", "Andhadhun", "About Time"],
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
    sibling_env = Path(__file__).resolve().parent.parent / "home_theatre_ai" / ".env"
    if sibling_env.exists():
        for line in sibling_env.read_text(encoding="utf-8").splitlines():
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
    adapter = HTTPAdapter(max_retries=retry, pool_connections=12, pool_maxsize=12)
    session.mount("https://", adapter)
    session.headers.update({"Accept": "application/json", "User-Agent": "HomeTheatreAI/2.0"})
    if api_key.startswith("eyJ") and len(api_key) > 40:
        session.headers.update({"Authorization": f"Bearer {api_key}"})
    return session


def _tmdb_get(session: requests.Session, api_key: str, path: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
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


def resolve_deeplinks(session: requests.Session, movie_id: int, title: str, release_year: int | None) -> dict[str, dict[str, str]]:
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
    norm_target = re.sub(r"[^a-z0-9]+", "", title.lower())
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
            nt = re.sub(r"[^a-z0-9]+", "", str(content.get("title") or "").lower())
            ny = content.get("originalReleaseYear")
            if nt == norm_target and (release_year is None or ny is None or abs(int(ny) - int(release_year)) <= 1):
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


def _score_movie(movie: dict[str, Any], profile_key: str, seed_hits: int) -> float:
    prof = PROFILES[profile_key]
    vote_avg = float(movie.get("vote_average") or 0.0)
    vote_count = int(movie.get("vote_count") or 0)
    popularity = float(movie.get("popularity") or 0.0)
    conf = min(vote_count / 40.0, 1.0)
    score = (vote_avg * 0.85 * (0.4 + 0.6 * conf)) + min(popularity * 0.03, 1.8)
    score += prof["preferred_languages"].get(str(movie.get("original_language") or ""), -1.5)
    for gid in movie.get("genre_ids") or []:
        score += prof["genre_boosts"].get(int(gid), 0.0)
    if seed_hits > 0:
        score += 3.2 + min(seed_hits - 1, 2) * 1.0
    return round(score, 3)


def _enrich_movies(session: requests.Session, api_key: str, candidates: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    pool = candidates[: max(limit * 3, 24)]
    providers_map: dict[int, list[str]] = {}
    with ThreadPoolExecutor(max_workers=6) as ex:
        futs = {ex.submit(extract_india_providers, session, api_key, int(m["id"])): int(m["id"]) for m in pool}
        for fut in as_completed(futs):
            mid = futs[fut]
            providers_map[mid] = fut.result()

    verified: list[dict[str, Any]] = []
    for m in pool:
        mid = int(m["id"])
        plats = providers_map.get(mid) or []
        if not plats:
            continue
        item = dict(m)
        item["platforms"] = plats
        item["poster_url"] = f"{TMDB_IMAGE_BASE}{item['poster_path']}" if item.get("poster_path") else ""
        item["deeplinks"] = {}
        verified.append(item)
        if len(verified) >= limit:
            break

    with ThreadPoolExecutor(max_workers=6) as ex:
        dl_futs = {}
        for item in verified:
            yr = str(item.get("release_date") or "")[:4]
            dl_futs[ex.submit(resolve_deeplinks, session, int(item["id"]), str(item.get("title") or ""), int(yr) if yr.isdigit() else None)] = item
        for fut in as_completed(dl_futs):
            target = dl_futs[fut]
            resolved = fut.result()
            target["deeplinks"] = {p: info for p, info in resolved.items() if p in target["platforms"]}

    return verified


def build_profile_feed(session: requests.Session, api_key: str, profile_key: str) -> dict[str, list[dict[str, Any]]]:
    prof = PROFILES[profile_key]
    all_provider_ids = "|".join(str(pid) for meta in OTT_PLATFORMS.values() for pid in meta["provider_ids"])
    langs = "|".join(prof["languages"])

    # 1. New OTT Drops (last 14 days, widening to 45 days if sparse)
    now = datetime.now(timezone.utc).date()
    fresh_pool: dict[int, dict[str, Any]] = {}
    for days in (14, 45):
        since = (now - timedelta(days=days)).isoformat()
        payload = _tmdb_get(
            session,
            api_key,
            "/discover/movie",
            {
                "watch_region": "IN",
                "with_watch_monetization_types": "flatrate|free|ads",
                "with_watch_providers": all_provider_ids,
                "with_original_language": langs,
                "primary_release_date.gte": since,
                "primary_release_date.lte": now.isoformat(),
                "sort_by": "popularity.desc",
                "include_adult": "false",
                "page": 1,
            },
        )
        for m in payload.get("results") or []:
            if m.get("id"):
                fresh_pool.setdefault(int(m["id"]), dict(m))
        if len(fresh_pool) >= 8:
            break

    fresh_ranked = sorted(
        fresh_pool.values(),
        key=lambda m: (str(m.get("release_date") or ""), float(m.get("popularity") or 0.0)),
        reverse=True,
    )
    fresh_drops = _enrich_movies(session, api_key, fresh_ranked, limit=6)
    fresh_ids = {int(m["id"]) for m in fresh_drops}

    # 2. Seed + Profile Top Picks
    top_pool: dict[int, dict[str, Any]] = {}
    seed_hits: dict[int, list[str]] = {}
    for seed_name in prof["seeds"]:
        matches = _tmdb_get(session, api_key, "/search/movie", {"query": seed_name, "region": "IN"}).get("results") or []
        if matches:
            sid = int(matches[0]["id"])
            recs = _tmdb_get(session, api_key, f"/movie/{sid}/recommendations", {"page": 1}).get("results") or []
            for m in recs:
                mid = m.get("id")
                if not mid:
                    continue
                mid = int(mid)
                if profile_key == "family_telugu" and m.get("original_language") != "te":
                    continue
                top_pool.setdefault(mid, dict(m))
                seed_hits.setdefault(mid, []).append(seed_name)

    for sort_by in ("popularity.desc", "vote_average.desc"):
        for page in (1, 2):
            res = _tmdb_get(
                session,
                api_key,
                "/discover/movie",
                {
                    "watch_region": "IN",
                    "with_watch_monetization_types": "flatrate|free|ads",
                    "with_watch_providers": all_provider_ids,
                    "with_original_language": langs,
                    "sort_by": sort_by,
                    "vote_count.gte": 20 if sort_by == "vote_average.desc" else 10,
                    "include_adult": "false",
                    "page": page,
                },
            )
            for m in res.get("results") or []:
                if m.get("id"):
                    top_pool.setdefault(int(m["id"]), dict(m))

    top_candidates = [m for mid, m in top_pool.items() if mid not in fresh_ids]
    for m in top_candidates:
        mid = int(m["id"])
        hits = seed_hits.get(mid, [])
        m["_score"] = _score_movie(m, profile_key, len(hits))
        m["seed_sources"] = hits
    top_candidates.sort(key=lambda m: (m["_score"], float(m.get("vote_average") or 0.0)), reverse=True)
    top_picks = _enrich_movies(session, api_key, top_candidates, limit=12)

    return {"fresh": fresh_drops, "picks": top_picks}


def _render_cards_html(movies: list[dict[str, Any]], profile_key: str) -> str:
    if not movies:
        return '<div class="ht-empty">No verified India OTT matches found for this section.</div>'
    cards: list[str] = []
    for m in movies:
        mid = int(m["id"])
        title = str(m.get("title") or "Untitled")
        year = str(m.get("release_date") or "")[:4] or "N/A"
        lang = LANGUAGE_LABELS.get(str(m.get("original_language") or ""), "Movie")
        score = f"{float(m.get('vote_average') or 0.0):.1f} / 10"
        genres = " / ".join(GENRE_NAMES[g] for g in (m.get("genre_ids") or []) if g in GENRE_NAMES)[:40]
        overview = str(m.get("overview") or "No synopsis available.")
        if len(overview) > 160:
            overview = overview[:157].rstrip() + "…"
        platforms = list(m.get("platforms") or [])
        deeplinks: dict[str, dict[str, str]] = dict(m.get("deeplinks") or {})
        poster_url = str(m.get("poster_url") or "")

        poster_html = (
            f'<div class="ht-poster-frame"><img src="{html.escape(poster_url)}" alt="{html.escape(title)} poster" loading="lazy"></div>'
            if poster_url
            else f'<div class="ht-poster-fallback"><div class="ht-poster-fallback-title">{html.escape(title)}</div><div class="ht-poster-fallback-meta">{html.escape(lang)} {html.escape(year)}</div></div>'
        )

        ott_chips = "".join(f'<span class="ht-ott-chip">{html.escape(p)}</span>' for p in platforms)

        launch_links: list[str] = []
        for idx, p in enumerate(platforms):
            info = deeplinks.get(p)
            if info and info.get("launch_url"):
                cls = "ht-btn ht-btn--primary" if idx == 0 else "ht-btn ht-btn--secondary"
                launch_links.append(
                    f'<a class="{cls}" href="{html.escape(info["launch_url"])}" '
                    f'data-pkg="{html.escape(info["package"])}" '
                    f'data-web="{html.escape(info["web_url"])}">Play on {html.escape(p)}</a>'
                )
        if not launch_links:
            launch_links.append('<span class="ht-muted-note">Open directly inside your OTT app</span>')

        plats_attr = ",".join(platforms)
        cards.append(
            f'<article class="ht-card" data-movie-id="{mid}" data-profile="{html.escape(profile_key)}" data-platforms="{html.escape(plats_attr)}">'
            f"{poster_html}"
            f'<h3 class="ht-movie-title">{html.escape(title)}</h3>'
            f'<div class="ht-meta-row">'
            f'<span class="ht-meta-score">{html.escape(score)}</span>'
            f"<span>{html.escape(year)}</span>"
            f"<span>{html.escape(lang)}</span>"
            + (f"<span>{html.escape(genres)}</span>" if genres else "")
            + "</div>"
            f'<div class="ht-ott-row">{ott_chips}</div>'
            f'<p class="ht-overview">{html.escape(overview)}</p>'
            f'<div class="ht-actions">{"".join(launch_links)}</div>'
            f'<button type="button" class="ht-btn ht-btn--ghost ht-watched-btn" data-hide-id="{mid}">Mark watched</button>'
            f"</article>"
        )
    return "\n".join(cards)


def render_html(feeds: dict[str, dict[str, list[dict[str, Any]]]], updated_utc: str | None = None) -> str:
    stamp_date = updated_utc or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    fam_fresh = _render_cards_html(feeds["family_telugu"]["fresh"], "family_telugu")
    fam_picks = _render_cards_html(feeds["family_telugu"]["picks"], "family_telugu")
    my_fresh = _render_cards_html(feeds["my_taste"]["fresh"], "my_taste")
    my_picks = _render_cards_html(feeds["my_taste"]["picks"], "my_taste")

    plat_buttons = ['<button type="button" class="ht-chip is-active" data-filter-plat="ALL">All services</button>']
    for plat in OTT_PLATFORMS:
        plat_buttons.append(
            f'<button type="button" class="ht-chip" data-filter-plat="{html.escape(plat)}">{html.escape(plat)}</button>'
        )

    dock_links = "".join(
        f'<a class="ht-dock-btn" href="tvapp://{html.escape(pkg)}">{html.escape(label)}</a>'
        for label, pkg in QUICK_APPS
    )

    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Home Theatre AI: ad-free weekly India OTT recommendations for TV and mobile.">
  <title>Home Theatre AI</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Mona+Sans:wdth,wght@100,400;100,500;125,300&display=swap" rel="stylesheet">
  <style>
/* Hallmark · shape: app screen · genre: atmospheric · theme: Midnight (deal 3/3, seed home-theatre-dark-mode-cinema-6fb6·nosalt·2026-11-30·r0)
 * nav: top bar with profile toggle · signature: TV remote D-pad OTT poster deck · states: empty, full
 * axes: dark/grotesk-sans/cool · posture: committed · contrast: pass · v2.0.0 */
/* Hallmark · pre-emit critique: P5 H5 E5 S5 R5 V5 · weakest: E, kept D-pad focus rings bold and predictable across TV and mobile */
:root {{
  color-scheme: dark;
  --space-3xs: 2px; --space-2xs: 4px; --space-xs: 8px; --space-sm: 12px; --space-md: 16px; --space-lg: 24px; --space-xl: 40px;
  --text-xs: 0.75rem; --text-sm: 0.875rem; --text-md: 1rem; --text-lg: 1.2rem; --text-display: 1.728rem; --text-section: 1.2rem;
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1); --dur-micro: 120ms;
  --container: 1440px; --gutter: 48px;
  --color-paper: oklch(14% 0.048 264); --color-paper-2: oklch(18.5% 0.052 264); --color-paper-3: oklch(23% 0.055 264);
  --color-ink: oklch(95% 0.016 250); --color-ink-2: oklch(88% 0.05 245); --color-muted: oklch(73% 0.04 256);
  --color-rule: oklch(29% 0.058 264); --color-rule-2: oklch(40% 0.06 262);
  --color-accent: oklch(80% 0.11 230); --color-accent-hover: oklch(86% 0.11 230); --color-accent-ink: oklch(16% 0.05 264); --color-focus: oklch(84% 0.12 228);
  --font-display: "Mona Sans", ui-sans-serif, system-ui, sans-serif; --font-body: var(--font-display);
  --radius-card: 0; --radius-pill: 0; --rule-hair: 1px;
  --shadow-card: 0 24px 48px -24px oklch(6% 0.04 264 / 0.7);
  --tracking-display: -0.015em; --display-weight: 300; --display-stretch: 125%;
}}
*, *::before, *::after {{ box-sizing: border-box; }}
html {{ scrollbar-color: var(--color-muted) var(--color-paper); }}
html, body {{ overflow-x: clip; margin: 0; background: var(--color-paper); color: var(--color-ink); font-family: var(--font-body); font-size: var(--text-md); line-height: 1.5; }}
::selection {{ background: color-mix(in oklab, var(--color-accent) 22%, transparent); color: var(--color-ink); }}
[hidden] {{ display: none !important; }}
:focus-visible {{ outline: 3px solid var(--color-focus); outline-offset: 2px; }}
.container {{ width: 100%; max-width: var(--container); margin-inline: auto; padding: var(--space-lg) var(--gutter) var(--space-xl); }}
.ht-topbar {{ display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-end; gap: var(--space-md); padding-bottom: var(--space-md); border-bottom: var(--rule-hair) solid var(--color-rule); margin-bottom: var(--space-md); }}
h1 {{ margin: 0; font-family: var(--font-display); font-weight: var(--display-weight); font-stretch: var(--display-stretch); font-size: var(--text-display); letter-spacing: var(--tracking-display); line-height: 1.04; overflow-wrap: break-word; min-width: 0; text-wrap: balance; color: var(--color-ink); }}
.ht-sub {{ color: var(--color-muted); font-size: var(--text-sm); margin-top: var(--space-2xs); }}
.ht-updated {{ color: var(--color-ink-2); font-size: var(--text-sm); font-variant-numeric: tabular-nums; padding: var(--space-xs) var(--space-sm); background: var(--color-paper-2); border: var(--rule-hair) solid var(--color-rule); }}
.ht-dock {{ display: flex; flex-wrap: wrap; gap: var(--space-xs); margin-bottom: var(--space-md); }}
.ht-dock-btn {{ display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; text-decoration: none; font: inherit; font-size: var(--text-sm); font-weight: 500; min-height: 40px; padding: var(--space-xs) var(--space-sm); background: var(--color-paper-2); color: var(--color-ink); border: var(--rule-hair) solid var(--color-rule-2); border-radius: var(--radius-pill); transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out); }}
.ht-dock-btn:hover {{ background: var(--color-paper-3); border-color: var(--color-accent); }}
.ht-dock-btn:active {{ transform: translateY(1px); }}
.ht-profile-bar {{ display: flex; flex-wrap: wrap; gap: var(--space-sm); margin-bottom: var(--space-md); }}
.ht-profile-btn {{ cursor: pointer; font: inherit; font-weight: 500; padding: var(--space-sm) var(--space-lg); min-height: 44px; background: var(--color-paper-2); color: var(--color-ink); border: var(--rule-hair) solid var(--color-rule-2); border-radius: var(--radius-pill); transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out); }}
.ht-profile-btn:hover {{ background: var(--color-paper-3); border-color: var(--color-ink-2); }}
.ht-profile-btn.is-active {{ background: var(--color-accent); color: var(--color-accent-ink); border-color: var(--color-accent); }}
.ht-profile-btn:active, .ht-chip:active, .ht-btn:active {{ transform: translateY(1px); }}
.ht-filter-bar {{ display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-xs); margin-bottom: var(--space-lg); }}
.ht-chip {{ cursor: pointer; font: inherit; font-size: var(--text-sm); font-weight: 500; padding: var(--space-xs) var(--space-sm); min-height: 38px; background: var(--color-paper-2); color: var(--color-ink-2); border: var(--rule-hair) solid var(--color-rule-2); border-radius: var(--radius-pill); transition: background-color var(--dur-micro) var(--ease-out); }}
.ht-chip:hover {{ background: var(--color-paper-3); }}
.ht-chip.is-active {{ background: var(--color-ink); color: var(--color-accent-ink); border-color: var(--color-ink); }}
.ht-chip:disabled, .ht-btn:disabled {{ opacity: 0.45; cursor: not-allowed; }}
h2 {{ margin: var(--space-lg) 0 var(--space-md); font-family: var(--font-display); font-weight: var(--display-weight); font-stretch: var(--display-stretch); font-size: var(--text-section); letter-spacing: var(--tracking-display); text-wrap: balance; color: var(--color-ink); }}
.ht-grid {{ display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-lg); }}
.ht-card {{ background: var(--color-paper-2); color: var(--color-ink); padding: var(--space-md); box-shadow: var(--shadow-card); display: flex; flex-direction: column; min-width: 0; }}
.ht-poster-frame {{ width: 100%; aspect-ratio: 2 / 3; background: var(--color-paper-3); overflow: hidden; margin-bottom: var(--space-sm); }}
.ht-poster-frame img {{ width: 100%; height: 100%; object-fit: cover; display: block; }}
.ht-poster-fallback {{ width: 100%; aspect-ratio: 2 / 3; background: var(--color-paper-3); display: flex; flex-direction: column; justify-content: flex-end; padding: var(--space-md); margin-bottom: var(--space-sm); color: var(--color-ink); }}
.ht-poster-fallback-title {{ font-size: var(--text-lg); font-weight: 500; }}
.ht-poster-fallback-meta {{ font-size: var(--text-sm); color: var(--color-muted); margin-top: var(--space-2xs); }}
.ht-movie-title {{ margin: 0 0 var(--space-2xs); font-size: var(--text-lg); font-weight: 500; line-height: 1.22; color: var(--color-ink); overflow-wrap: break-word; min-width: 0; }}
.ht-meta-row {{ display: flex; flex-wrap: wrap; gap: var(--space-sm); font-size: var(--text-sm); color: var(--color-muted); font-variant-numeric: tabular-nums; margin-bottom: var(--space-xs); }}
.ht-meta-score {{ color: var(--color-accent); font-weight: 500; }}
.ht-ott-row {{ display: flex; flex-wrap: wrap; gap: var(--space-xs); margin-bottom: var(--space-xs); }}
.ht-ott-chip {{ padding: var(--space-3xs) var(--space-xs); background: var(--color-paper-3); border: var(--rule-hair) solid var(--color-rule-2); color: var(--color-ink-2); font-size: var(--text-xs); font-weight: 500; }}
.ht-overview {{ margin: 0 0 var(--space-sm); color: var(--color-muted); font-size: var(--text-sm); line-height: 1.5; flex-grow: 1; }}
.ht-actions {{ display: flex; flex-direction: column; gap: var(--space-xs); margin-bottom: var(--space-xs); }}
.ht-btn {{ display: inline-flex; align-items: center; justify-content: center; white-space: nowrap; text-decoration: none; cursor: pointer; font: inherit; font-size: var(--text-sm); font-weight: 500; min-height: 42px; padding: var(--space-xs) var(--space-sm); border: var(--rule-hair) solid var(--color-rule-2); border-radius: var(--radius-pill); transition: background-color var(--dur-micro) var(--ease-out), border-color var(--dur-micro) var(--ease-out); }}
.ht-btn--primary {{ background: var(--color-accent); color: var(--color-accent-ink); border-color: var(--color-accent); }}
.ht-btn--primary:hover {{ background: var(--color-accent-hover); border-color: var(--color-accent-hover); }}
.ht-btn--secondary {{ background: var(--color-paper-3); color: var(--color-ink); }}
.ht-btn--secondary:hover {{ border-color: var(--color-ink-2); }}
.ht-btn--ghost {{ background: transparent; color: var(--color-muted); border-color: var(--color-rule); min-height: 36px; }}
.ht-btn--ghost:hover {{ color: var(--color-ink); border-color: var(--color-rule-2); }}
.ht-muted-note {{ color: var(--color-muted); font-size: var(--text-xs); }}
.ht-empty {{ background: var(--color-paper-2); color: var(--color-muted); padding: var(--space-lg); }}
@media (max-width: 60rem) {{ :root {{ --gutter: 24px; }} .ht-grid {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }} }}
@media (max-width: 40rem) {{ :root {{ --gutter: 16px; }} .ht-grid {{ grid-template-columns: minmax(0, 1fr); }} }}
@media (prefers-reduced-motion: reduce) {{ *, *::before, *::after {{ animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }} }}
  </style>
</head>
<body>
  <main class="container">
    <header class="ht-topbar">
      <div>
        <h1>Home Theatre AI</h1>
        <p class="ht-sub">Weekly India OTT cinema board across Netflix, Prime Video, JioHotstar, SonyLIV, and aha</p>
      </div>
      <div class="ht-updated">Updated {html.escape(stamp_date)}</div>
    </header>

    <nav class="ht-dock" aria-label="TV quick apps">
      {dock_links}
    </nav>

    <div class="ht-profile-bar" role="tablist" aria-label="Viewer profile">
      <button type="button" class="ht-profile-btn is-active" data-profile-tab="family_telugu" role="tab" aria-selected="true">Family (Telugu Focus)</button>
      <button type="button" class="ht-profile-btn" data-profile-tab="my_taste" role="tab" aria-selected="false">My Taste</button>
    </div>

    <div class="ht-filter-bar" aria-label="Streaming platform filter">
      {"".join(plat_buttons)}
      <button type="button" class="ht-chip" id="restore-watched">Restore hidden</button>
    </div>

    <section data-profile-panel="family_telugu">
      <p class="ht-sub">{html.escape(PROFILES["family_telugu"]["tagline"])}</p>
      <h2>New OTT drops (India)</h2>
      <div class="ht-grid">{fam_fresh}</div>
      <h2>Recommended for Family (Telugu Focus)</h2>
      <div class="ht-grid">{fam_picks}</div>
    </section>

    <section data-profile-panel="my_taste" hidden>
      <p class="ht-sub">{html.escape(PROFILES["my_taste"]["tagline"])}</p>
      <h2>New OTT drops (India)</h2>
      <div class="ht-grid">{my_fresh}</div>
      <h2>Recommended for My Taste</h2>
      <div class="ht-grid">{my_picks}</div>
    </section>
  </main>

  <script>
    (function () {{
      const STORAGE_KEY = "ht_ai_watched_v1";
      let activeProfile = "family_telugu";
      let activePlatform = "ALL";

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
        document.querySelectorAll("[data-profile-panel]").forEach((panel) => {{
          panel.hidden = panel.getAttribute("data-profile-panel") !== activeProfile;
        }});
        document.querySelectorAll(".ht-card").forEach((card) => {{
          const id = Number(card.getAttribute("data-movie-id"));
          const plats = (card.getAttribute("data-platforms") || "").split(",");
          const platOk = activePlatform === "ALL" || plats.includes(activePlatform);
          card.hidden = hiddenIds.has(id) || !platOk;
        }});
      }}

      document.querySelectorAll("[data-profile-tab]").forEach((btn) => {{
        btn.addEventListener("click", () => {{
          activeProfile = btn.getAttribute("data-profile-tab");
          document.querySelectorAll("[data-profile-tab]").forEach((b) => {{
            const on = b === btn;
            b.classList.toggle("is-active", on);
            b.setAttribute("aria-selected", on ? "true" : "false");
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

      document.addEventListener("click", (e) => {{
        const hideBtn = e.target.closest("[data-hide-id]");
        if (hideBtn) {{
          const set = getHidden();
          set.add(Number(hideBtn.getAttribute("data-hide-id")));
          saveHidden(set);
          applyFilters();
        }}
      }});

      const restoreBtn = document.getElementById("restore-watched");
      if (restoreBtn) {{
        restoreBtn.addEventListener("click", () => {{
          saveHidden(new Set());
          applyFilters();
        }});
      }}

      applyFilters();
    }})();
  </script>
</body>
</html>
"""


def main() -> None:
    api_key = load_tmdb_key()
    session = _make_session(api_key)
    feeds = {
        "family_telugu": build_profile_feed(session, api_key, "family_telugu"),
        "my_taste": build_profile_feed(session, api_key, "my_taste"),
    }
    out_path = Path(__file__).resolve().parent / "index.html"
    out_path.write_text(render_html(feeds), encoding="utf-8")
    print(
        f"Generated {out_path} | family: {len(feeds['family_telugu']['fresh'])} fresh, "
        f"{len(feeds['family_telugu']['picks'])} picks | my_taste: {len(feeds['my_taste']['fresh'])} fresh, "
        f"{len(feeds['my_taste']['picks'])} picks"
    )


if __name__ == "__main__":
    main()
