"""Generate Netflix-style Telugu TV-first static index.html for Home Theatre AI (India OTTs)."""

from __future__ import annotations

import calendar
import html
import json
import os
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus, urlparse

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from social_pulse import (
    CLASSIC_2000S_SEEDS,
    EXTRA_LANG_CLASSIC_2000S_SEEDS,
    EXTRA_LANG_MOOD_SEEDS,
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
from genre_expansion import (
    count_by_genre_language,
    expand_genres,
    fan_consensus_score,
    fetch_agent_signals,
)
from recommender import (
    MIN_RELEASE_YEAR,
    detect_catalog_outliers,
    diverse_pick,
    filter_modern_releases,
    freshness_score,
    interleave_rail_by_language,
    is_hidden_gem,
    is_modern_release,
    is_new,
    is_recommendable,
    is_released,
    is_valid_english_year,
    parse_date,
    quality_score,
    rank_rail,
    why_text,
)

# Verified pre-2000 films that leaked into .catalog_cache.json via post-2000 TMDB
# region="IN" re-release dates (The Shining 1980, Casablanca 1942, Notting Hill 1999).
VERIFIED_PRE2000_RERELEASE_IDS: frozenset[int] = frozenset({289, 509, 694})


def _is_publishable_movie(movie: Any, build_day: date) -> bool:
    if not isinstance(movie, dict):
        return False
    try:
        mid = int(movie.get("id") or 0)
    except (TypeError, ValueError):
        return False
    if mid in VERIFIED_PRE2000_RERELEASE_IDS:
        return False
    if movie.get("adult") is True:
        return False
    return is_recommendable(movie, build_day, min_year=MIN_RELEASE_YEAR)
from telugu_classifier import (
    MOODS as CLASSIFIER_MOODS,
    OTTRouter,
    TeluguClassifier,
    classify_catalog,
    classify_movie,
    stamp_rail_moods,
    zero_shot_scores,
)

TMDB_BASE_URL = "https://api.themoviedb.org/3"
TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p/w342"
TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w780"
JUSTWATCH_GRAPHQL_URL = "https://apis.justwatch.com/graphql"


def _fold_search_text(text: str) -> str:
    """Diacritic- and transliteration-tolerant key for the in-page search.

    TMDB spells titles "Bāhubali", "Śiva", "Rākshasudu"; a TV keyboard types
    "bahubali"/"baahubali". Strip combining marks and collapse doubled vowels so
    both spellings meet in the middle. Mirrors foldText() in the page script.
    """
    folded = unicodedata.normalize("NFD", str(text or ""))
    folded = "".join(ch for ch in folded if unicodedata.category(ch) != "Mn").lower()
    return re.sub(r"([aeiou])\1+", r"\1", folded)

OTT_PLATFORMS: dict[str, dict[str, Any]] = {
    "Netflix": {
        "provider_ids": (8,),
        "aliases": ("netflix",),
        "package": "com.netflix.ninja",
        "search_url": "https://www.netflix.com/search?q={q}",
    },
    "Amazon Prime Video": {
        "provider_ids": (119, 9, 10, 2100),
        "aliases": ("amazon prime", "prime video", "amazon video"),
        "package": "com.amazon.amazonvideo.livingroom",
        "search_url": "https://www.primevideo.com/search/ref=atv_nb_sr?phrase={q}",
        "tv_search_url": "https://app.primevideo.com/search?phrase={q}",
    },
    "JioHotstar": {
        "provider_ids": (2336, 122, 220),
        "aliases": ("jiohotstar", "hotstar", "disney+ hotstar", "jiocinema"),
        "package": "in.startv.hotstar",
        "search_url": "https://www.hotstar.com/in/explore?search_query={q}",
    },
    "aha": {
        "provider_ids": (532,),
        "aliases": ("aha",),
        "package": "ahaflix.tv",
        "search_url": "https://www.aha.video/search?q={q}",
    },
    "SonyLIV": {
        "provider_ids": (237,),
        "aliases": ("sonyliv", "sony liv"),
        "package": "com.sonyliv",
        "search_url": "https://www.sonyliv.com/search?q={q}",
    },
    "ZEE5": {
        "provider_ids": (232,),
        "aliases": ("zee5", "zee 5"),
        "package": "com.graymatrix.did",
        "search_url": "https://www.zee5.com/search?q={q}",
    },
    "Sun NXT": {
        "provider_ids": (309,),
        "aliases": ("sun nxt", "sunnxt"),
        "package": "com.suntv.sunnxt",
        "search_url": "https://www.sunnxt.com/search?q={q}",
    },
    "ETV Win": {
        # Not a TMDB-listed India provider — matching relies on the JustWatch alias path only.
        "provider_ids": (),
        "aliases": ("etv win", "etvwin", "etv win original"),
        "package": "com.etvwin.mobile",
        "search_url": "https://www.etvwin.com/search?q={q}",
    },
    "Apple TV": {
        "provider_ids": (350, 2),
        "aliases": ("apple tv", "apple tv+", "apple tv plus", "apple tv store", "itunes"),
        "package": "com.apple.atve.androidtv.appletv",
        "search_url": "https://tv.apple.com/in/search?term={q}",
    },
    "Lionsgate Play": {
        "provider_ids": (561,),
        "aliases": ("lionsgate play", "lionsgate"),
        "package": "com.lionsgateplay.tv",
        "search_url": "https://www.lionsgateplay.com/search?q={q}",
    },
    "MUBI": {
        "provider_ids": (11,),
        "aliases": ("mubi",),
        "package": "com.mubi",
        "search_url": "https://mubi.com/en/in/search/films?query={q}",
    },
    "Vi Movies & TV": {
        "provider_ids": (200, 121),
        "aliases": ("vi movies and tv", "vi movies & tv", "vodafone play"),
        "package": "com.vodafone.vodafoneplay",
        "search_url": "https://moviesandtv.myvi.in/search?q={q}",
    },
    "YouTube": {
        "provider_ids": (192, 3),
        "aliases": ("youtube", "youtube movies", "google play movies", "google play"),
        "package": "com.google.android.youtube.tv",
        "search_url": "https://www.youtube.com/results?search_query={q}+movie",
    },
}

_ID_TO_PLATFORM = {
    pid: name for name, meta in OTT_PLATFORMS.items() for pid in meta["provider_ids"]
}

PLATFORM_ALLOWED_HOSTS: dict[str, frozenset[str]] = {
    "Netflix": frozenset({"www.netflix.com", "netflix.com"}),
    "Amazon Prime Video": frozenset({"app.primevideo.com", "www.primevideo.com", "primevideo.com", "watch.amazon.com"}),
    "JioHotstar": frozenset({"www.hotstar.com", "hotstar.com", "www.jiohotstar.com", "jiohotstar.com"}),
    "aha": frozenset({"www.aha.video", "aha.video"}),
    "SonyLIV": frozenset({"www.sonyliv.com", "sonyliv.com"}),
    "ZEE5": frozenset({"www.zee5.com", "zee5.com"}),
    "Sun NXT": frozenset({"www.sunnxt.com", "sunnxt.com"}),
    "ETV Win": frozenset({"www.etvwin.com", "etvwin.com"}),
    "Apple TV": frozenset({"tv.apple.com", "itunes.apple.com"}),
    "Lionsgate Play": frozenset({"www.lionsgateplay.com", "lionsgateplay.com"}),
    "MUBI": frozenset({"mubi.com", "www.mubi.com"}),
    "Vi Movies & TV": frozenset({"moviesandtv.myvi.in", "www.myvi.in"}),
    "YouTube": frozenset({"www.youtube.com", "youtube.com", "play.google.com"}),
}

_CHANNEL_BLOCK_TOKENS = ("channel", "minitv", "mx player", "mxplayer", "imdbtv", "free with ads", "ultraplay")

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
    10752: "War",
    99: "Documentary",
}

LANGUAGE_LABELS: dict[str, str] = {
    "te": "Telugu",
    "hi": "Hindi",
    "ml": "Malayalam",
    "en": "English",
    "ta": "Tamil",
    "kn": "Kannada",
}

# Accent per mood bucket — shared by the animated menu, aurora, classifier chips
# and poster fallbacks so every surface agrees on the colour language.
MOOD_ACCENTS: dict[str, str] = {
    "ALL": "#9aa4ff",
    "comedy": "#ffc44d",
    "thriller": "#ff6b57",
    "edge_of_seat": "#ff2d6f",
    "adventure": "#ff8a3d",
    "romance": "#ff7ab8",
    "family": "#4dd6a1",
    "horror": "#9d6bff",
    "classics_2000s": "#e0b25c",
    "monthly_only": "#43c6ff",
    "library": "#a3e635",
}

MOOD_CONFIG: dict[str, dict[str, Any]] = {
    "comedy": {
        "label": "Comedy",
        "rail_title": "Laugh-Out-Loud Telugu Comedies",
        "subtitle": "Laugh-out-loud comedies, old and new",
        "tmdb_genres": "35",
        "without_genres": "27",
    },
    "thriller": {
        "label": "Thriller",
        "rail_title": "Taut Telugu Crime Thrillers & Mysteries",
        "subtitle": "Crime, spy and mystery stories that grip",
        "tmdb_genres": "53|80|9648",
        "without_genres": "",
    },
    "edge_of_seat": {
        "label": "Edge of Seat",
        "rail_title": "Edge-of-Seat: Telugu Films That Won't Let You Breathe",
        "subtitle": "High-tension picks, led by Kshanam, Evaru and HIT",
        "tmdb_genres": "53|80|9648|27",
        "without_genres": "",
    },
    "adventure": {
        "label": "Adventure & Action",
        "rail_title": "Epic Quests, Mytho & High-Octane Action",
        "subtitle": "Big-screen action, fantasy and spectacle",
        "tmdb_genres": "12|14|878|28",
        "without_genres": "",
    },
    "romance": {
        "label": "Feel-Good & Romance",
        "rail_title": "Poetic Love Stories & Comfort Watches",
        "subtitle": "Rom-coms, love stories and timeless songs",
        "tmdb_genres": "10749",
        "without_genres": "27",
    },
    "family": {
        "label": "Family & Drama",
        "rail_title": "Heartfelt Telugu Family Entertainers",
        "subtitle": "Warm stories for the whole living room",
        "tmdb_genres": "10751|18",
        "without_genres": "27",
    },
    "horror": {
        "label": "Horror & Chills",
        "rail_title": "Telugu Folk Horror & Supernatural Chills",
        "subtitle": "Village mysteries, occult tales and horror-comedy",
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
        total=2,
        backoff_factor=0.3,
        status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=frozenset({"GET", "POST"}),
        respect_retry_after_header=False,
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=16, pool_maxsize=16)
    session.mount("https://", adapter)
    session.headers.update({"Accept": "application/json", "User-Agent": "HomeTheatreAI/3.1"})
    return session


def _tmdb_get(
    session: requests.Session,
    api_key: str,
    path: str,
    params: dict[str, Any] | None = None,
) -> dict[str, Any]:
    query = dict(params or {})
    headers: dict[str, str] = {}
    if api_key.startswith("eyJ") and len(api_key) > 40:
        headers["Authorization"] = f"Bearer {api_key}"
    else:
        query["api_key"] = api_key
    url = f"{TMDB_BASE_URL}{path}"
    for attempt in range(3):
        try:
            resp = session.get(url, params=query, headers=headers, timeout=12)
            resp.raise_for_status()
            return resp.json()
        except requests.RequestException:
            if attempt == 2:
                # Some networks reset Python's TLS handshake to TMDB while curl
                # succeeds. Fall back to curl instead of silently returning {}
                # (which would empty the catalog on those machines).
                curled = _tmdb_get_via_curl(url, query, headers)
                return curled if curled is not None else {}
    return {}


def _tmdb_get_via_curl(url: str, query: dict[str, Any], headers: dict[str, str]) -> dict[str, Any] | None:
    """TMDB GET via the system curl binary; None when curl is unavailable/fails."""
    import shutil
    import subprocess

    exe = shutil.which("curl") or shutil.which("curl.exe")
    if not exe:
        return None
    full_url = url + ("&" if "?" in url else "?") + "&".join(
        f"{quote_plus(str(k))}={quote_plus(str(v))}" for k, v in query.items()
    )
    argv = [exe, "-s", "--max-time", "20"]
    for key, value in (headers or {}).items():
        argv += ["-H", f"{key}: {value}"]
    argv.append(full_url)
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=25, check=False)
        if proc.returncode != 0 or not (proc.stdout or "").strip():
            return None
        parsed = json.loads(proc.stdout)
        return parsed if isinstance(parsed, dict) else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def normalize_provider(provider_id: int | None, provider_name: str | None) -> str | None:
    low = " ".join((provider_name or "").lower().split())
    if low and any(tok in low for tok in _CHANNEL_BLOCK_TOKENS):
        return None
    if provider_id is not None and int(provider_id) in _ID_TO_PLATFORM:
        return _ID_TO_PLATFORM[int(provider_id)]
    if not low:
        return None
    for canonical, meta in OTT_PLATFORMS.items():
        for alias in meta["aliases"]:
            if alias == "aha":
                if re.search(r"(?<!\w)aha(?!\w)", low):
                    return canonical
            elif alias in low:
                return canonical
    return None


def _is_host_allowed_for_platform(platform: str, url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    if not host:
        return False
    allowed = PLATFORM_ALLOWED_HOSTS.get(platform)
    return bool(allowed and host in allowed)


def extract_india_provider_details(
    session: requests.Session, api_key: str, movie_id: int
) -> dict[str, Any]:
    """Return India OTT platforms and access mode (Stream / Free / Rent / Buy) from TMDB."""
    payload = _tmdb_get(session, api_key, f"/movie/{int(movie_id)}/watch/providers")
    region = (payload.get("results") or {}).get("IN") or {}
    found: list[str] = []
    modes: list[str] = []
    for bucket, label in (
        ("flatrate", "Stream"),
        ("free", "Free"),
        ("ads", "Free"),
        ("rent", "Rent"),
        ("buy", "Buy"),
    ):
        for item in region.get(bucket) or []:
            canon = normalize_provider(item.get("provider_id"), item.get("provider_name"))
            if canon and canon not in found:
                found.append(canon)
            if canon and label not in modes:
                modes.append(label)
    return {
        "platforms": found,
        "ott_access": " / ".join(modes) if modes else "",
    }


def extract_india_providers(session: requests.Session, api_key: str, movie_id: int) -> list[str]:
    return extract_india_provider_details(session, api_key, movie_id)["platforms"]


def extract_movie_credits(session: requests.Session, api_key: str, movie_id: int) -> dict[str, str]:
    """Return director and top-4 cast names from TMDB credits."""
    payload = _tmdb_get(session, api_key, f"/movie/{int(movie_id)}/credits")
    crew = payload.get("crew") or []
    cast = payload.get("cast") or []
    directors = [str(c.get("name") or "").strip() for c in crew if c.get("job") == "Director" and c.get("name")]
    cast_names = [str(c.get("name") or "").strip() for c in cast[:4] if c.get("name")]
    return {
        "director": ", ".join(directors[:2]),
        "cast": ", ".join(cast_names),
    }


_NON_TELUGU_DUB_TAGS = frozenset(
    {"tamil", "malayalam", "kannada", "hindi", "bengali", "marathi", "bhojpuri", "punjabi"}
)
_SLUG_PLATFORM_DOMAINS = ("zee5.com", "sunnxt.com", "sonyliv.com", "aha.video", "hotstar.com", "etvwin.com")
_SLUG_STOP_WORDS = frozenset(
    {
        "https", "http", "www", "com", "in", "video", "movies", "movie",
        "detail", "details", "title", "content", "watch", "telugu",
    }
)


def _slugify_title(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return slug or "movie"


def _title_tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", (text or "").lower()) if len(t) > 1}


def _upgrade_https(url: str) -> str:
    cleaned = (url or "").strip()
    if cleaned.startswith("http://"):
        return "https://" + cleaned[len("http://") :]
    return cleaned


def _choose_launch_url(platform: str, web_url: str, deeplink_url: str) -> str:
    web = (web_url or "").strip()
    raw = (deeplink_url or "").strip()
    if platform == "JioHotstar":
        if raw.startswith("intent://content/") and "scheme=hotstar" in raw:
            return "hotstar://" + raw[len("intent://") :].split("#Intent;", 1)[0]
        if raw.startswith("hotstar://content/"):
            return raw
        id_match = re.search(r"/(\d{6,})(?:[/?#]|$)", web)
        if id_match:
            return f"hotstar://content/{id_match.group(1)}"
    if platform == "Sun NXT":
        # Sun NXT Android TV registers sunnxt://deeplink/<id> and sunnxt://playback/<id> (NOT https://)
        if raw.startswith("intent://") and "scheme=sunnxt" in raw:
            return "sunnxt://" + raw[len("intent://") :].split("#Intent;", 1)[0]
        if raw.startswith("sunnxt://"):
            return raw
        id_match = re.search(r"/detail/(\d+)(?:[/?#]|$)", web)
        if id_match:
            return f"sunnxt://deeplink/{id_match.group(1)}"
    if web.startswith("https://") or web.startswith("http://"):
        return _upgrade_https(web)
    if raw.startswith("intent://"):
        m = re.search(r"scheme=([a-zA-Z0-9+.-]+)", raw)
        if m:
            scheme = m.group(1).lower()
            if scheme in _SAFE_LAUNCH_SCHEMES:
                return f"{scheme}://" + raw[len("intent://") :].split("#Intent;", 1)[0]
    candidate = web or raw
    if candidate and urlparse(candidate).scheme.lower() in _SAFE_LAUNCH_SCHEMES:
        return candidate
    return ""


_SAFE_LAUNCH_SCHEMES: frozenset[str] = frozenset(
    {"https", "http", "hotstar", "sunnxt", "netflix", "primevideo", "aha", "zee5", "sonyliv", "jiocinema", "etvwin", "vnd.youtube", "youtube"}
)


def _build_urls_for_offer(
    platform: str,
    title: str,
    web_url: str,
    deeplink_url: str,
) -> tuple[str, str]:
    """Return (tv_url, safe_https_web_url) for an OTT offer."""
    tv_url = _choose_launch_url(platform, web_url, deeplink_url)
    cleaned_web = _upgrade_https(web_url)
    if urlparse(cleaned_web).scheme == "https":
        safe_web_url = cleaned_web
    elif platform == "JioHotstar":
        m = re.search(r"hotstar://content/(\d+)", tv_url)
        if m:
            safe_web_url = f"https://www.hotstar.com/in/movies/{_slugify_title(title)}/{m.group(1)}"
        else:
            safe_web_url = build_platform_fallback_deeplink(platform, title)["web_url"]
    elif urlparse(tv_url).scheme == "https":
        safe_web_url = tv_url
    else:
        safe_web_url = build_platform_fallback_deeplink(platform, title)["web_url"]
    return tv_url or safe_web_url, safe_web_url


def _score_justwatch_offer(
    title: str,
    original_title: str,
    platform: str,
    web_url: str,
    deeplink_url: str,
    lang: str = "te",
    dub_lang: str = "",
) -> int:
    """Rank offers per platform so originals (and explicit Telugu dubs) beat wrong-language dubs."""
    combined_url = f"{web_url} {deeplink_url}".lower()
    raw_tokens = set(re.findall(r"[a-z0-9]+", combined_url))
    url_tokens = raw_tokens - _SLUG_STOP_WORDS
    lang_code = (lang or "te").strip().lower()
    target_dub = (dub_lang or "").strip().lower()
    if target_dub == "te" and lang_code in ("ml", "ta"):
        target_tag = "telugu"
        dub_tags = _NON_TELUGU_DUB_TAGS - {"malayalam", "tamil"}
    elif lang_code == "hi":
        target_tag = "hindi"
        dub_tags = (_NON_TELUGU_DUB_TAGS - {"hindi"}) | {"telugu"}
    elif lang_code == "en":
        target_tag = "english"
        dub_tags = _NON_TELUGU_DUB_TAGS | {"telugu"}
    else:
        target_tag = "telugu"
        dub_tags = _NON_TELUGU_DUB_TAGS

    score = 0
    if target_tag in raw_tokens:
        score += 50

    expected_tokens = _title_tokens(title) | _title_tokens(original_title)
    if any(dom in combined_url for dom in _SLUG_PLATFORM_DOMAINS):
        overlap = expected_tokens & url_tokens
        if overlap:
            score += 30
        elif expected_tokens:
            # Dubs are often retitled (e.g. Manam->Dayaalu, Race Gurram->Main Hoon Lucky The Racer)
            score -= 45

    if raw_tokens & dub_tags:
        score -= 80
    return score


def build_platform_fallback_deeplink(platform: str, title: str) -> dict[str, Any]:
    """Guarantee a valid per-platform search launch link when direct ID is unavailable."""
    meta = OTT_PLATFORMS.get(platform) or {}
    q = quote_plus((title or "").strip() or "Telugu movie")
    web_tpl = str(meta.get("search_url") or "https://www.google.com/search?q={q}")
    web_url = web_tpl.format(q=q)
    tv_tpl = str(meta.get("tv_search_url") or web_tpl)
    tv_url = tv_tpl.format(q=q)
    return {
        "platform": platform,
        "package": str(meta.get("package") or ""),
        "launch_url": web_url,
        "tv_url": tv_url,
        "web_url": web_url,
        "is_direct": False,
    }


_BLOCKED_AGGREGATOR_HOSTS = (
    "justdial.",
    "justwatch.",
    "imdb.",
    "bookmyshow.",
    "wikipedia.",
)


def ensure_movie_deeplinks(movie: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Ensure every listed platform on a movie has valid, host-allowlisted web + TV OTT launch URLs."""
    title = str(movie.get("dub_title") or movie.get("title") or "Telugu movie")
    platforms = list(movie.get("platforms") or [])
    existing = dict(movie.get("deeplinks") or {})
    completed: dict[str, dict[str, Any]] = {}
    for p in platforms:
        info = existing.get(p)
        if info and (info.get("web_url") or info.get("launch_url")):
            raw_launch = str(info.get("launch_url") or "")
            raw_tv = str(info.get("tv_url") or raw_launch)
            raw_web = str(info.get("web_url") or "")
            tv_url, safe_web = _build_urls_for_offer(p, title, raw_web, raw_tv)
            host_low = (urlparse(safe_web).hostname or "").lower()
            is_blocked = any(tok in host_low for tok in _BLOCKED_AGGREGATOR_HOSTS)
            if is_blocked or (p in PLATFORM_ALLOWED_HOSTS and not _is_host_allowed_for_platform(p, safe_web)):
                completed[p] = build_platform_fallback_deeplink(p, title)
                continue
            completed[p] = {
                "platform": p,
                "package": str(info.get("package") or OTT_PLATFORMS.get(p, {}).get("package", "")),
                "launch_url": raw_launch if (raw_launch.startswith("https://") and _is_host_allowed_for_platform(p, raw_launch)) else safe_web,
                "tv_url": tv_url,
                "web_url": safe_web,
                "is_direct": bool(info.get("is_direct", True)),
            }
        else:
            completed[p] = build_platform_fallback_deeplink(p, title)
    return completed


def resolve_deeplinks(
    session: requests.Session,
    movie_id: int,
    title: str,
    release_year: int | None,
    original_title: str = "",
    lang: str = "te",
    dub_lang: str = "",
) -> dict[str, dict[str, Any]]:
    jw_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "application/json",
        "Origin": "https://www.justwatch.com",
        "Referer": "https://www.justwatch.com/",
    }
    try:
        resp = session.post(
            JUSTWATCH_GRAPHQL_URL,
            json={"query": _JUSTWATCH_QUERY, "variables": {"search": title, "country": "IN"}},
            headers=jw_headers,
            timeout=8,
        )
        if resp.status_code != 200:
            return {}
        edges = resp.json().get("data", {}).get("popularTitles", {}).get("edges") or []
    except (requests.RequestException, ValueError):
        return {}
    if not edges:
        return {}

    target_id = str(movie_id)
    norm_target = norm_title_key(title)
    norm_orig = norm_title_key(original_title)
    matched = None
    for edge in edges:
        node = edge.get("node") or {}
        content = node.get("content") or {}
        if str((content.get("externalIds") or {}).get("tmdbId") or "") == target_id:
            ny = content.get("originalReleaseYear")
            nt = norm_title_key(str(content.get("title") or ""))
            year_ok = release_year is None or ny is None or abs(int(ny) - int(release_year)) <= 2
            if year_ok or (nt and nt in (norm_target, norm_orig)):
                matched = node
                break
    if matched is None:
        for edge in edges:
            node = edge.get("node") or {}
            content = node.get("content") or {}
            nt = norm_title_key(str(content.get("title") or ""))
            ny = content.get("originalReleaseYear")
            if nt and nt in (norm_target, norm_orig) and (
                release_year is None or ny is None or abs(int(ny) - int(release_year)) <= 1
            ):
                matched = node
                break
    if matched is None:
        return {}

    candidates_by_platform: dict[str, list[tuple[int, dict[str, Any]]]] = {}
    for offer in matched.get("offers") or []:
        if str(offer.get("monetizationType") or "").upper() not in ("FLATRATE", "FREE", "ADS"):
            continue
        pkg = offer.get("package") or {}
        canon = normalize_provider(None, f"{pkg.get('clearName', '')} {pkg.get('technicalName', '')}")
        if not canon:
            continue
        web_url = str(offer.get("standardWebURL") or "").strip()
        if web_url and urlparse(web_url).scheme in ("http", "https") and not _is_host_allowed_for_platform(canon, web_url):
            continue
        raw_dl = str(offer.get("deeplinkURL") or "").strip()
        tv_url, safe_web = _build_urls_for_offer(canon, title, web_url, raw_dl)
        if not safe_web or not _is_host_allowed_for_platform(canon, safe_web):
            continue
        score = _score_justwatch_offer(title, original_title, canon, web_url, raw_dl, lang=lang, dub_lang=dub_lang)
        candidates_by_platform.setdefault(canon, []).append(
            (
                score,
                {
                    "platform": canon,
                    "package": OTT_PLATFORMS[canon]["package"],
                    "launch_url": safe_web,
                    "tv_url": tv_url,
                    "web_url": safe_web,
                    "is_direct": True,
                    "_score": score,
                },
            )
        )

    out: dict[str, dict[str, Any]] = {}
    for canon, scored_offers in candidates_by_platform.items():
        scored_offers.sort(key=lambda pair: pair[0], reverse=True)
        best_score, best_info = scored_offers[0]
        if best_score < 0:
            # Skip non-Telugu dub-only JustWatch offers; TMDB-verified platforms fall back cleanly.
            best_info["_dub_only"] = True
        out[canon] = best_info
    return out


_BOT_WALL_TITLES = (
    "amazon.com",
    "robot check",
    "sorry",
    "access denied",
    "sign in",
    "just a moment",
    "captcha",
    "something went wrong",
)


def _prime_title_matches(movie_title: str, original_title: str, page_title: str) -> bool:
    """Return True if a live Prime Video page <title> matches the movie (tolerating minor spelling diffs)."""
    raw_low = (page_title or "").strip().lower()
    if any(tok in raw_low for tok in _BOT_WALL_TITLES):
        return True  # generic/bot-wall title: do not falsely prune
    cleaned = re.sub(r"^(?:prime\s*video\s*:\s*|watch\s+)", "", (page_title or "").strip(), flags=re.I)
    cleaned = re.sub(r"\s*\|\s*prime\s*video.*$", "", cleaned, flags=re.I).strip()
    if not cleaned or ("amazon" in cleaned.lower() and "prime" in cleaned.lower()):
        return True  # generic/bot-wall title: do not falsely prune
    norm_p = norm_title_key(cleaned)
    if not norm_p:
        return True
    p_tokens = _title_tokens(cleaned)
    for cand in (movie_title, original_title):
        norm_c = norm_title_key(cand)
        if not norm_c:
            continue
        if _title_tokens(cand) & p_tokens:
            return True
        if len(norm_c) >= 4 and len(norm_p) >= 4 and (norm_c in norm_p or norm_p in norm_c):
            return True
        if SequenceMatcher(None, norm_c, norm_p).ratio() >= 0.70:
            return True
    return False


def _probe_live_ott_url(
    session: requests.Session,
    platform: str,
    movie_title: str,
    original_title: str,
    web_url: str,
) -> str | None:
    """Return None if live OTT URL is valid, else a short reason string."""
    try:
        resp = session.get(
            web_url,
            timeout=8,
            allow_redirects=True,
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-IN,en;q=0.9",
            },
        )
    except requests.RequestException:
        return None
    if resp.status_code in (404, 410):
        return f"http_{resp.status_code}"
    if resp.status_code >= 400:
        return None  # treat WAF/rate-limit (403/429/503) from cloud runners as inconclusive
    body = resp.text[:35000]
    tm = re.search(r"<title[^>]*>(.*?)</title>", body, re.I | re.S)
    page_title = html.unescape(re.sub(r"\s+", " ", (tm.group(1) if tm else "")).strip())
    if platform == "aha":
        if "watch movies, web series, tv shows, live tv channels" in page_title.lower():
            return "aha_soft_404"
    elif platform == "Amazon Prime Video":
        if page_title and not _prime_title_matches(movie_title, original_title, page_title):
            return f"prime_mismatch:{page_title}"
    return None


def verify_and_prune_live_links(
    catalog: dict[str, Any],
    session: requests.Session,
) -> tuple[int, list[str]]:
    """Verify live Prime Video & aha direct links so dubs/soft-404s never ship."""
    movies_by_id: dict[int, list[dict[str, Any]]] = {}

    def _visit(m: Any) -> None:
        if isinstance(m, dict) and m.get("id"):
            movies_by_id.setdefault(int(m["id"]), []).append(m)

    _visit(catalog.get("hero"))
    for k in ("fresh_ott", "social_trending", "classics_2000s", "nov_spotlight", "edge_of_seat", "genre_expansion"):
        for item in catalog.get(k) or []:
            _visit(item)
    for rail in (catalog.get("mood_rails") or {}).values():
        for item in rail:
            _visit(item)
    for bucket in (catalog.get("monthly") or {}).values():
        for item in bucket:
            _visit(item)

    probe_jobs: dict[tuple[str, str], tuple[str, str, str]] = {}
    for mid, mlist in movies_by_id.items():
        m = mlist[0]
        title = str(m.get("title") or "")
        orig = str(m.get("original_title") or "")
        dls = dict(m.get("deeplinks") or {})
        for plat in ("Amazon Prime Video", "aha"):
            info = dls.get(plat)
            if info and info.get("is_direct") and info.get("web_url"):
                probe_jobs.setdefault((plat, str(info["web_url"])), (title, orig, plat))

    probe_sess: Any = session
    if isinstance(session, requests.Session):
        probe_sess = requests.Session()
        probe_sess.headers.update(
            {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-IN,en;q=0.9",
            }
        )

    bad_urls: dict[tuple[str, str], str] = {}
    if probe_jobs:
        with ThreadPoolExecutor(max_workers=12) as ex:
            futs = {
                ex.submit(_probe_live_ott_url, probe_sess, plat, title, orig, url): (plat, url)
                for (plat, url), (title, orig, _) in probe_jobs.items()
            }
            for fut in as_completed(futs):
                key = futs[fut]
                reason = fut.result()
                if reason:
                    bad_urls[key] = reason

    pruned: list[str] = []
    if bad_urls:
        for mid, mlist in movies_by_id.items():
            for m in mlist:
                plats = list(m.get("platforms") or [])
                dls = dict(m.get("deeplinks") or {})
                changed = False
                for plat in list(plats):
                    info = dls.get(plat) or {}
                    key = (plat, str(info.get("web_url") or ""))
                    if key not in bad_urls:
                        continue
                    reason = bad_urls[key]
                    changed = True
                    pruned.append(f"{m.get('title')} [{plat}: {reason}]")
                    if plat == "Amazon Prime Video" and len(plats) == 1:
                        dls[plat] = build_platform_fallback_deeplink(plat, str(m.get("title") or ""))
                    else:
                        plats.remove(plat)
                        dls.pop(plat, None)
                if changed:
                    m["platforms"] = plats
                    m["deeplinks"] = dls
                    m["deeplinks"] = ensure_movie_deeplinks(m) if plats else {}

    return len(probe_jobs), sorted(set(pruned))


def _load_prior_direct_deeplinks(index_path: Path | None = None) -> dict[int, dict[str, dict[str, Any]]]:
    """Extract verified direct OTT actions from existing index.html to survive CI rate limits."""
    target = index_path or (Path(__file__).resolve().parent / "index.html")
    if not target.exists():
        return {}
    try:
        html_text = target.read_text(encoding="utf-8")
        m = re.search(r'<script id="ht-catalog-data" type="application/json">(.*?)</script>', html_text, re.S)
        if not m:
            return {}
        catalog = json.loads(m.group(1))
    except (OSError, ValueError):
        return {}
    if not isinstance(catalog, dict):
        return {}
    prior: dict[int, dict[str, dict[str, Any]]] = {}
    for mid_key, mv in catalog.items():
        if not isinstance(mv, dict):
            continue
        try:
            mid = int(mv.get("id") or mid_key)
        except (TypeError, ValueError):
            continue
        if mid <= 0 or mid >= 9_000_000:
            continue
        per_plat: dict[str, dict[str, Any]] = {}
        for act in mv.get("actions") or []:
            if not isinstance(act, dict) or not act.get("is_direct"):
                continue
            plat = str(act.get("platform") or "")
            web_url = str(act.get("web_url") or "").strip()
            tv_url = str(act.get("tv_url") or "").strip()
            if (
                plat in OTT_PLATFORMS
                and web_url.startswith("https://")
                and _is_host_allowed_for_platform(plat, web_url)
                and tv_url
            ):
                per_plat[plat] = {
                    "platform": plat,
                    "package": str(act.get("package") or OTT_PLATFORMS[plat]["package"]),
                    "launch_url": str(act.get("launch_url") or web_url),
                    "tv_url": tv_url,
                    "web_url": web_url,
                    "is_direct": True,
                }
        if per_plat:
            prior[mid] = per_plat
    return prior


class CatalogEnricher:
    """Thread-pooled deduplicating enricher for TMDB providers, JustWatch deeplinks & Social Pulse."""

    def __init__(self, session: requests.Session, api_key: str, live_reddit_hits: dict[str, int]) -> None:
        self.session = session
        self.api_key = api_key
        self.live_reddit_hits = live_reddit_hits
        self.providers_cache: dict[int, list[str]] = {}
        self.provider_details_cache: dict[int, dict[str, Any]] = {}
        self.credits_cache: dict[int, dict[str, str]] = {}
        self.deeplinks_cache: dict[int, dict[str, dict[str, str]]] = {}
        self.search_cache: dict[str, dict[str, Any] | None] = {}
        self.prior_direct_deeplinks = _load_prior_direct_deeplinks()

    def search_title(
        self,
        title: str,
        year: int | None = None,
        languages: tuple[str, ...] = ("te", "ta"),
    ) -> dict[str, Any] | None:
        lang_set = tuple(languages)
        cache_key = f"{norm_title_key(title)}:{year or ''}:{','.join(lang_set)}"
        if cache_key in self.search_cache:
            return self.search_cache[cache_key]
        params: dict[str, Any] = {"query": title.strip(), "include_adult": "false"}
        if year:
            params["primary_release_year"] = year
        results = _tmdb_get(self.session, self.api_key, "/search/movie", params).get("results") or []
        # TMDB mis-tags Telugu films as Tamil (and vice versa) — accept requested languages, Gemini corrects labels later.
        matches = [m for m in results if m.get("original_language") in lang_set and m.get("id")]
        if not matches and year:
            # Retry without strict year in case theatrical/OTT year shifted by 1
            results2 = _tmdb_get(
                self.session,
                self.api_key,
                "/search/movie",
                {"query": title.strip(), "include_adult": "false"},
            ).get("results") or []
            for m in results2:
                if m.get("original_language") in lang_set and m.get("id"):
                    ry = str(m.get("release_date") or "")[:4]
                    if not ry.isdigit() or abs(int(ry) - year) <= 1:
                        matches.append(m)
        chosen = dict(matches[0]) if matches else None
        self.search_cache[cache_key] = chosen
        return chosen

    def search_telugu_title(self, title: str, year: int | None = None) -> dict[str, Any] | None:
        return self.search_title(title, year, ("te", "ta"))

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
                    ex.submit(extract_india_provider_details, self.session, self.api_key, mid): mid
                    for mid in missing_prov
                }
                for fut in as_completed(futs):
                    mid = futs[fut]
                    det = fut.result()
                    self.provider_details_cache[mid] = det
                    self.providers_cache[mid] = list(det.get("platforms") or [])

        selected: list[dict[str, Any]] = []
        for m in pool:
            mid = int(m["id"])
            plats = self.providers_cache.get(mid) or []
            if require_ott and not plats:
                continue
            item = self._decorate_movie(m, plats)
            det = self.provider_details_cache.get(mid) or {}
            if det.get("ott_access"):
                item["ott_access"] = det["ott_access"]
            selected.append(item)
            if len(selected) >= limit:
                break

        missing_cred = [
            int(item["id"])
            for item in selected
            if int(item["id"]) not in self.credits_cache
            and (not item.get("director") or not item.get("cast"))
        ]
        if missing_cred:
            with ThreadPoolExecutor(max_workers=8) as ex:
                cfuts = {
                    ex.submit(extract_movie_credits, self.session, self.api_key, mid): mid
                    for mid in missing_cred
                }
                for fut in as_completed(cfuts):
                    self.credits_cache[cfuts[fut]] = fut.result()
        for item in selected:
            cred = self.credits_cache.get(int(item["id"])) or {}
            if cred.get("director") and not item.get("director"):
                item["director"] = cred["director"]
            if cred.get("cast") and not item.get("cast"):
                item["cast"] = cred["cast"]

        today_iso = datetime.now(timezone.utc).date().isoformat()
        need_dl = [
            item
            for item in selected
            if int(item["id"]) not in self.deeplinks_cache
            and (
                item["platforms"]
                or (not require_ott and str(item.get("release_date") or "")[:10] <= today_iso)
            )
        ]
        if need_dl:
            with ThreadPoolExecutor(max_workers=4) as ex:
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
                            str(item.get("original_title") or ""),
                            str(item.get("original_language") or "te").lower(),
                        )
                    ] = mid
                for fut in as_completed(dl_futs):
                    self.deeplinks_cache[dl_futs[fut]] = fut.result()

        for item in selected:
            mid = int(item["id"])
            resolved = self.deeplinks_cache.get(mid) or {}
            tmdb_plats = set(item["platforms"])
            filtered_resolved: dict[str, dict[str, Any]] = {}
            for p_name, info in resolved.items():
                is_dub_only = bool(info.get("_dub_only"))
                if is_dub_only and p_name not in tmdb_plats:
                    # Skip JustWatch-only platforms when JustWatch only returned a non-Telugu dub
                    continue
                if p_name not in item["platforms"]:
                    item["platforms"].append(p_name)
                if is_dub_only:
                    filtered_resolved[p_name] = build_platform_fallback_deeplink(
                        p_name, str(item.get("title") or "")
                    )
                else:
                    clean_info = {k: v for k, v in info.items() if not str(k).startswith("_")}
                    filtered_resolved[p_name] = clean_info
            prior_map = self.prior_direct_deeplinks.get(mid) or {}
            for p_name in item["platforms"]:
                if p_name not in filtered_resolved and p_name in prior_map:
                    filtered_resolved[p_name] = dict(prior_map[p_name])
            item["deeplinks"] = {p: filtered_resolved[p] for p in filtered_resolved if p in item["platforms"]}
            item["deeplinks"] = ensure_movie_deeplinks(item)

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
    """Quality × social × freshness. Delegates to recommender.quality_score so the
    build order and the client taste picks cannot drift apart."""
    if not movie.get("social"):
        movie["social"] = compute_social_pulse(movie)
    return quality_score(movie, seed_boost=seed_boost)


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

    def _append_deduped(target: list[dict[str, Any]], items: list[dict[str, Any]]) -> None:
        seen = {int(x["id"]) for x in target if x.get("id")}
        for item in items:
            mid = int(item.get("id") or 0)
            if mid and mid not in seen:
                seen.add(mid)
                target.append(item)

    extra_fresh_seeds: dict[str, tuple[str, ...]] = {
        "hi": (
            "Stree 2", "Laapataa Ladies", "Chhaava", "Sector 36", "Kill",
            "Madgaon Express", "Amar Singh Chamkila", "Crew", "Munjya",
            "Shaitaan", "Do Patti", "Sikandar Ka Muqaddar", "Khel Khel Mein",
            "Bhool Bhulaiyaa 3", "Jigra", "Teri Baaton Mein Aisa Uljha Jiya",
        ),
        "en": (
            "Dune: Part Two", "The Wild Robot", "Anora", "Sinners", "Inside Out 2",
            "The Fall Guy", "Alien: Romulus", "Deadpool & Wolverine", "Conclave",
            "Gladiator II", "Furiosa: A Mad Max Saga", "Civil War",
            "A Quiet Place: Day One", "Companion", "Carry-On", "Twisters",
        ),
    }
    extra_classic_seeds: dict[str, tuple[str, ...]] = {
        "hi": tuple(dict.fromkeys([
            *EXTRA_LANG_CLASSIC_2000S_SEEDS.get("hi", ()),
            "Lagaan", "Swades", "Veer-Zaara", "Om Shanti Om", "Don", "Ghajini",
            "Wake Up Sid", "Khosla Ka Ghosla", "Omkara", "Lakshya", "Phir Hera Pheri",
            "Lage Raho Munna Bhai", "Welcome", "Jodhaa Akbar", "Race", "Dhoom 2",
            "Gangaajal", "Sarkar", "Black Friday",
        ])),
        "en": tuple(dict.fromkeys([
            *EXTRA_LANG_CLASSIC_2000S_SEEDS.get("en", ()),
            "The Lord of the Rings: The Fellowship of the Ring",
            "The Lord of the Rings: The Return of the King",
            "Memento", "Zodiac", "No Country for Old Men", "The Bourne Ultimatum",
            "Ocean's Eleven", "Batman Begins", "Spider-Man 2", "WALL·E", "Up",
            "Ratatouille", "The Incredibles", "Shaun of the Dead",
            "Pride & Prejudice", "The Notebook", "28 Days Later", "The Others",
        ])),
    }
    extra_mood_seeds: dict[str, dict[str, tuple[str, ...]]] = {
        "hi": {
            "comedy": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("hi") or {}).get("comedy", ()),
                "Stree", "Welcome", "Phir Hera Pheri", "Chup Chup Ke",
                "Bareilly Ki Barfi", "Badhaai Ho", "Ludo", "Dream Girl",
            ])),
            "thriller": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("hi") or {}).get("thriller", ()),
                "Raazi", "Badla", "Johnny Gaddaar", "A Wednesday!",
                "Special 26", "Ittefaq", "Jaane Jaan", "Merry Christmas",
            ])),
            "edge_of_seat": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("hi") or {}).get("edge_of_seat", ()),
                "Andhadhun", "Kahaani", "A Wednesday!", "Sector 36",
                "Raman Raghav 2.0", "Baby", "Raazi", "Shaitaan", "Tumbbad",
            ])),
            "adventure": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("hi") or {}).get("adventure", ()),
                "Pathaan", "Jawan", "Bajrangi Bhaijaan", "Fighter",
                "Tanhaji: The Unsung Warrior", "Brahmāstra: Part One – Shiva", "Swades",
            ])),
            "romance": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("hi") or {}).get("romance", ()),
                "Barfi!", "Tamasha", "Veer-Zaara", "Wake Up Sid",
                "Zindagi Na Milegi Dobara", "Qala", "Laila Majnu", "Kal Ho Naa Ho",
            ])),
            "family": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("hi") or {}).get("family", ()),
                "Chhichhore", "Chak De! India", "English Vinglish", "Mimi",
                "OMG 2", "Kapoor & Sons", "Swades", "3 Idiots",
            ])),
            "horror": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("hi") or {}).get("horror", ()),
                "Bulbbul", "Pari", "1920", "Raat Akeli Hai", "Chhorii", "Bhool Bhulaiyaa 3",
            ])),
        },
        "en": {
            "comedy": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("en") or {}).get("comedy", ()),
                "Deadpool & Wolverine", "Knives Out", "Glass Onion",
                "Shaun of the Dead", "Hot Fuzz", "The Nice Guys", "Crazy Rich Asians",
            ])),
            "thriller": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("en") or {}).get("thriller", ()),
                "Zodiac", "Nightcrawler",
                "Conclave", "Memento", "Carry-On", "Mystic River",
            ])),
            "edge_of_seat": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("en") or {}).get("edge_of_seat", ()),
                "Prisoners", "Gone Girl", "Shutter Island",
                "Nightcrawler", "Whiplash", "Mad Max: Fury Road", "A Quiet Place", "Get Out",
            ])),
            "adventure": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("en") or {}).get("adventure", ()),
                "Avengers: Endgame", "Avatar: The Way of Water", "Inception",
                "The Dark Knight", "The Batman",
            ])),
            "romance": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("en") or {}).get("romance", ()),
                "Pride & Prejudice", "The Notebook",
                "Little Women", "500 Days of Summer",
            ])),
            "family": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("en") or {}).get("family", ()),
                "WALL·E", "Up", "Ratatouille", "The Incredibles",
                "Spider-Man: Into the Spider-Verse", "Harry Potter and the Prisoner of Azkaban",
            ])),
            "horror": tuple(dict.fromkeys([
                *(EXTRA_LANG_MOOD_SEEDS.get("en") or {}).get("horror", ()),
                "It", "Smile", "Talk to Me", "Nope", "28 Days Later", "Don't Breathe",
            ])),
        },
    }

    # 1. Fresh OTT Drops: pure Telugu first, then Hindi & English
    fresh_pool: dict[int, dict[str, Any]] = {}
    for days in (30, 75, 165, 270):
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
                    "with_original_language": "te",
                    "primary_release_date.gte": since,
                    "primary_release_date.lte": today.isoformat(),
                    "sort_by": "primary_release_date.desc",
                    "include_adult": "false",
                    "page": page,
                },
            )
            for m in payload.get("results") or []:
                if m.get("id") and m.get("original_language") == "te":
                    fresh_pool.setdefault(int(m["id"]), dict(m))
        if len(fresh_pool) >= 24:
            break

    fresh_sorted = sorted(
        fresh_pool.values(),
        key=lambda m: (str(m.get("release_date") or ""), _rank_score(m)),
        reverse=True,
    )
    fresh_ott = enricher.enrich_batch(fresh_sorted, limit=16, require_ott=True)

    # 1b. Daily Indian Digital/OTT Releases (release_type=4, last 30 days):
    #     Catches Telugu movies whose theatrical premiere was weeks/months ago
    #     and landed on OTT today/this week, plus recent TA/ML/KN/HI/EN titles
    #     with verified Telugu audio/dub evidence.
    recent_digital_pool: dict[int, dict[str, Any]] = {}
    digital_since = (today - timedelta(days=30)).isoformat()
    for page in (1, 2):
        payload = _tmdb_get(
            session,
            api_key,
            "/discover/movie",
            {
                "region": "IN",
                "watch_region": "IN",
                "with_release_type": "4",
                "with_watch_monetization_types": "flatrate|free|ads",
                "with_watch_providers": all_provider_ids,
                "with_original_language": "te",
                "release_date.gte": digital_since,
                "release_date.lte": today.isoformat(),
                "sort_by": "release_date.desc",
                "include_adult": "false",
                "page": page,
            },
        )
        for m in payload.get("results") or []:
            if m.get("id") and m.get("original_language") == "te":
                recent_digital_pool.setdefault(int(m["id"]), dict(m))

    recent_digital_sorted = sorted(
        recent_digital_pool.values(),
        key=lambda m: (str(m.get("release_date") or ""), _rank_score(m)),
        reverse=True,
    )
    recent_ott_te = enricher.enrich_batch(recent_digital_sorted, limit=24, require_ott=True)
    _append_deduped(fresh_ott, recent_ott_te)

    # Discover recent TA/ML/KN/HI/EN digital OTT drops in India and keep ONLY
    # those with verified Telugu audio/dub evidence (TMDB spoken_languages or
    # explicit JustWatch Telugu offer URL/slug).
    dub_candidate_pool: dict[int, dict[str, Any]] = {}
    for src_lang in ("ta", "ml", "kn", "hi", "en"):
        payload = _tmdb_get(
            session,
            api_key,
            "/discover/movie",
            {
                "region": "IN",
                "watch_region": "IN",
                "with_release_type": "4",
                "with_watch_monetization_types": "flatrate|free|ads",
                "with_watch_providers": all_provider_ids,
                "with_original_language": src_lang,
                "release_date.gte": digital_since,
                "release_date.lte": today.isoformat(),
                "sort_by": "release_date.desc",
                "include_adult": "false",
                "page": 1,
            },
        )
        for m in payload.get("results") or []:
            if m.get("id") and m.get("original_language") == src_lang:
                dub_candidate_pool.setdefault(int(m["id"]), dict(m))

    recent_dub_candidates = sorted(
        dub_candidate_pool.values(),
        key=lambda m: (str(m.get("release_date") or ""), _rank_score(m)),
        reverse=True,
    )[:36]
    enriched_dub_candidates = enricher.enrich_batch(recent_dub_candidates, limit=30, require_ott=True)
    recent_telugu_dubs: list[dict[str, Any]] = []
    dub_detail_ids = [int(m["id"]) for m in enriched_dub_candidates if m.get("id")]
    spoken_map: dict[int, list[str]] = {}
    if dub_detail_ids:
        def _fetch_spoken(mid: int) -> tuple[int, list[str]]:
            det = _tmdb_get(session, api_key, f"/movie/{mid}")
            langs = [
                str(sp.get("iso_639_1") or "").strip().lower()
                for sp in (det.get("spoken_languages") or [])
                if isinstance(sp, dict) and sp.get("iso_639_1")
            ]
            return mid, langs

        with ThreadPoolExecutor(max_workers=6) as ex:
            for mid, langs in ex.map(_fetch_spoken, dub_detail_ids):
                spoken_map[mid] = langs

    for item in enriched_dub_candidates:
        mid = int(item.get("id") or 0)
        src_lang = str(item.get("original_language") or "").lower()
        if not src_lang or src_lang == "te" or not item.get("platforms"):
            continue
        spoken = spoken_map.get(mid) or []
        dl_blob = " ".join(
            f"{info.get('web_url', '')} {info.get('launch_url', '')} {info.get('tv_url', '')}".lower()
            for info in (item.get("deeplinks") or {}).values()
        )
        has_te_evidence = ("te" in spoken) or bool(re.search(r"(?<!\w)telugu(?!\w)", dl_blob))
        if has_te_evidence:
            item["is_dub"] = True
            item["is_dubbed"] = True
            item["dub_lang"] = "te"
            audio_set = {src_lang, "te", *[l for l in spoken if l]}
            item["audio_langs"] = sorted(audio_set)
            item["audio_languages"] = sorted(audio_set)
            cats = list(item.get("categories") or [])
            if "telugu_dubbed" not in cats:
                cats.append("telugu_dubbed")
            item["categories"] = cats
            recent_telugu_dubs.append(item)

    for lang in ("hi", "en"):
        lang_fresh_pool: dict[int, dict[str, Any]] = {}
        lang_fresh_seed_ids: set[int] = set()
        with ThreadPoolExecutor(max_workers=8) as ex:
            f_futs = {
                ex.submit(enricher.search_title, s, None, (lang,)): s
                for s in extra_fresh_seeds.get(lang, ())
            }
            for fut in as_completed(f_futs):
                found = fut.result()
                if found and found.get("id"):
                    mid = int(found["id"])
                    lang_fresh_pool[mid] = found
                    lang_fresh_seed_ids.add(mid)
        for days in (45, 120, 270):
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
                        "with_original_language": lang,
                        "primary_release_date.gte": since,
                        "primary_release_date.lte": today.isoformat(),
                        "sort_by": "primary_release_date.desc",
                        "include_adult": "false",
                        "page": page,
                    },
                )
                for m in payload.get("results") or []:
                    if m.get("id") and m.get("original_language") == lang:
                        lang_fresh_pool.setdefault(int(m["id"]), dict(m))
            if len(lang_fresh_pool) >= 28:
                break
        lang_fresh_sorted = sorted(
            lang_fresh_pool.values(),
            key=lambda m: (
                str(m.get("release_date") or "")[:4],
                _rank_score(m, seed_boost=1.8 if int(m["id"]) in lang_fresh_seed_ids else 0.0),
                str(m.get("release_date") or ""),
            ),
            reverse=True,
        )
        _append_deduped(fresh_ott, enricher.enrich_batch(lang_fresh_sorted, limit=14, require_ott=True))

    # 2. 2000s Golden Classics (2000-2009): Telugu first, then Hindi & English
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

    for lang in ("hi", "en"):
        lang_classic_pool: dict[int, dict[str, Any]] = {}
        lang_classic_seeds: set[int] = set()
        with ThreadPoolExecutor(max_workers=8) as ex:
            seed_futs = {
                ex.submit(enricher.search_title, s, None, (lang,)): s
                for s in extra_classic_seeds.get(lang, ())
            }
            for fut in as_completed(seed_futs):
                found = fut.result()
                if found and found.get("id"):
                    ry = str(found.get("release_date") or "")[:4]
                    if not ry.isdigit() or 1999 <= int(ry) <= 2010:
                        mid = int(found["id"])
                        lang_classic_pool[mid] = found
                        lang_classic_seeds.add(mid)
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
                        "with_original_language": lang,
                        "primary_release_date.gte": "2000-01-01",
                        "primary_release_date.lte": "2009-12-31",
                        "vote_count.gte": 40 if sort_by == "vote_average.desc" else 8,
                        "sort_by": sort_by,
                        "include_adult": "false",
                        "page": page,
                    },
                )
                for m in res.get("results") or []:
                    if m.get("id") and m.get("original_language") == lang:
                        lang_classic_pool.setdefault(int(m["id"]), dict(m))
        lang_classic_ranked = sorted(
            lang_classic_pool.values(),
            key=lambda m: _rank_score(m, seed_boost=2.4 if int(m["id"]) in lang_classic_seeds else 0.0),
            reverse=True,
        )
        _append_deduped(classics_2000s, enricher.enrich_batch(lang_classic_ranked, limit=14, require_ott=True))

    # 3. Netflix-Style Mood Rails (all 7 moods across Telugu, Hindi & English)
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
        rail_items = enricher.enrich_batch(m_ranked, limit=15, require_ott=True)

        for lang in ("hi", "en"):
            lm_pool: dict[int, dict[str, Any]] = {}
            lm_seed_ids: set[int] = set()
            with ThreadPoolExecutor(max_workers=8) as ex:
                s_futs = {
                    ex.submit(enricher.search_title, s, None, (lang,)): s
                    for s in (extra_mood_seeds.get(lang) or {}).get(mood_key, ())
                }
                for fut in as_completed(s_futs):
                    found = fut.result()
                    if found and found.get("id"):
                        mid = int(found["id"])
                        lm_pool[mid] = found
                        lm_seed_ids.add(mid)
            for sort_by in ("popularity.desc", "vote_average.desc"):
                for page in (1, 2):
                    q_params = {
                        "watch_region": "IN",
                        "with_watch_monetization_types": "flatrate|free|ads",
                        "with_watch_providers": all_provider_ids,
                        "with_original_language": lang,
                        "with_genres": cfg["tmdb_genres"],
                        "vote_count.gte": 40 if sort_by == "vote_average.desc" else 8,
                        "sort_by": sort_by,
                        "include_adult": "false",
                        "page": page,
                    }
                    if cfg["without_genres"]:
                        q_params["without_genres"] = cfg["without_genres"]
                    res = _tmdb_get(session, api_key, "/discover/movie", q_params)
                    for m in res.get("results") or []:
                        if m.get("id") and m.get("original_language") == lang:
                            lm_pool.setdefault(int(m["id"]), dict(m))
            lm_ranked = sorted(
                lm_pool.values(),
                key=lambda m: _rank_score(m, seed_boost=2.2 if int(m["id"]) in lm_seed_ids else 0.0),
                reverse=True,
            )
            _append_deduped(rail_items, enricher.enrich_batch(lm_ranked, limit=12, require_ott=True))

        mood_rails[mood_key] = rail_items

    # 4. Social Pulse Rail: Trending Across X, Instagram Reels & Reddit (te + hi + en)
    all_verified_by_id: dict[int, dict[str, Any]] = {}
    for bucket in [fresh_ott, classics_2000s, *mood_rails.values()]:
        for item in bucket:
            all_verified_by_id.setdefault(int(item["id"]), item)

    def _trend_key(m: dict[str, Any]) -> tuple[float, float]:
        return (
            float((m.get("social") or {}).get("social_score") or 0.0),
            float((m.get("social") or {}).get("bayesian") or 0.0),
        )

    verified_vals = list(all_verified_by_id.values())
    te_trend = sorted(
        [m for m in verified_vals if str(m.get("original_language") or "te").lower() == "te"],
        key=_trend_key,
        reverse=True,
    )[:16]
    hi_trend = sorted(
        [m for m in verified_vals if str(m.get("original_language") or "").lower() == "hi"],
        key=_trend_key,
        reverse=True,
    )[:12]
    en_trend = sorted(
        [m for m in verified_vals if str(m.get("original_language") or "").lower() == "en"],
        key=_trend_key,
        reverse=True,
    )[:12]
    social_trending = sorted([*te_trend, *hi_trend, *en_trend], key=_trend_key, reverse=True)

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

    # Targeted TMDB lookup for scraped titles across all released months so posters & OTT deep links resolve
    lookup_months = list(range(1, min(12, current_month + 1) + 1))
    scraped_lookup_titles = [
        entry["title"]
        for m_num in lookup_months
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
    seen_month_keys: dict[int, set[tuple[str, str]]] = {m: set() for m in range(1, 13)}

    def _month_lang_group(raw_lang: Any) -> str:
        lc = str(raw_lang or "te").lower()
        return "te" if lc in ("te", "ta", "") else lc

    for item in enriched_year_movies:
        tmdb_by_norm.setdefault(norm_title_key(str(item.get("title") or "")), item)

    # Merge Scrapling monthly entries with TMDB enriched metadata first (preserves exact Indian release dates, cast, director)
    synthetic_id = 9_000_001
    for m_num in range(1, 13):
        for w_entry in scraped_months.get(m_num, []):
            nkey = norm_title_key(w_entry["title"])
            mkey = (nkey, "te")
            if not nkey or mkey in seen_month_keys[m_num]:
                continue
            seen_month_keys[m_num].add(mkey)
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

    # Also resolve JustWatch India OTT offers for released Wikipedia-only synthetic entries
    today_iso = today.isoformat()
    synth_released = [
        item
        for m_num in range(1, min(12, current_month) + 1)
        for item in monthly_buckets[m_num]
        if int(item["id"]) >= 9_000_000 and str(item.get("release_date") or "")[:10] <= today_iso
    ]
    if synth_released:
        with ThreadPoolExecutor(max_workers=4) as ex:
            synth_futs = {
                ex.submit(
                    resolve_deeplinks,
                    session,
                    int(item["id"]),
                    str(item.get("title") or ""),
                    current_year,
                    "",
                    str(item.get("original_language") or "te").lower(),
                ): item
                for item in synth_released
            }
            for fut in as_completed(synth_futs):
                item = synth_futs[fut]
                resolved = fut.result()
                valid = {
                    p: {k: v for k, v in info.items() if not str(k).startswith("_")}
                    for p, info in resolved.items()
                    if not info.get("_dub_only")
                }
                if valid:
                    item["platforms"] = list(valid.keys())
                    item["deeplinks"] = valid
                    item["deeplinks"] = ensure_movie_deeplinks(item)

    # Also add any TMDB year movies whose release_date falls in month m_num and wasn't in Wikipedia table
    for item in enriched_year_movies:
        rdate = str(item.get("release_date") or "")
        if len(rdate) >= 7 and rdate[:4] == str(current_year) and rdate[5:7].isdigit():
            m_num = int(rdate[5:7])
            if 1 <= m_num <= 12:
                nkey = norm_title_key(str(item.get("title") or ""))
                mkey = (nkey, _month_lang_group(item.get("original_language")))
                if nkey and mkey not in seen_month_keys[m_num]:
                    seen_month_keys[m_num].add(mkey)
                    monthly_buckets[m_num].append(item)

    # Fetch & merge English and Hindi releases across all released months (balanced per month)
    for lang in ("en", "hi"):
        lang_year_pool: dict[int, dict[str, Any]] = {}
        for sort_by in ("popularity.desc", "primary_release_date.desc"):
            for page in (1, 2):
                res = _tmdb_get(
                    session,
                    api_key,
                    "/discover/movie",
                    {
                        "watch_region": "IN",
                        "with_watch_monetization_types": "flatrate|free|ads",
                        "with_watch_providers": all_provider_ids,
                        "with_original_language": lang,
                        "primary_release_year": current_year,
                        "sort_by": sort_by,
                        "include_adult": "false",
                        "page": page,
                    },
                )
                for m in res.get("results") or []:
                    if m.get("id") and m.get("original_language") == lang:
                        lang_year_pool.setdefault(int(m["id"]), dict(m))

        # Backfill any released month (especially current_month) that has < 4 candidates
        # using a direct month-range query without restricting to OTT providers so new
        # theatrical & fresh-month releases are always represented.
        by_month: dict[int, list[dict[str, Any]]] = {m: [] for m in range(1, 13)}
        for m in lang_year_pool.values():
            rd = str(m.get("release_date") or "")
            if len(rd) >= 7 and rd[:4] == str(current_year) and rd[5:7].isdigit():
                mn = int(rd[5:7])
                if 1 <= mn <= 12:
                    by_month[mn].append(m)
        for m_num in range(1, current_month + 1):
            if m_num != current_month and len(by_month[m_num]) >= 3:
                continue
            last_day = calendar.monthrange(current_year, m_num)[1]
            res = _tmdb_get(
                session,
                api_key,
                "/discover/movie",
                {
                    "with_original_language": lang,
                    "primary_release_date.gte": f"{current_year:04d}-{m_num:02d}-01",
                    "primary_release_date.lte": f"{current_year:04d}-{m_num:02d}-{last_day:02d}",
                    "sort_by": "popularity.desc",
                    "include_adult": "false",
                    "page": 1,
                },
            )
            for m in res.get("results") or []:
                if m.get("id") and m.get("original_language") == lang:
                    mid = int(m["id"])
                    if mid not in lang_year_pool:
                        lang_year_pool[mid] = dict(m)
                        by_month[m_num].append(lang_year_pool[mid])

        # Select balanced per-month top titles (prevents early-year blockbusters from
        # crowding out later months like September or December).
        selected_year_cands: dict[int, dict[str, Any]] = {}
        for m_num in range(1, 13):
            ranked_m = sorted(
                by_month[m_num],
                key=lambda m: (float(m.get("popularity") or 0.0), str(m.get("release_date") or "")),
                reverse=True,
            )[:8]
            for m in ranked_m:
                selected_year_cands[int(m["id"])] = m

        enriched_lang_year = enricher.enrich_batch(
            list(selected_year_cands.values()),
            limit=len(selected_year_cands),
            require_ott=False,
        )
        for item in enriched_lang_year:
            rdate = str(item.get("release_date") or "")
            if len(rdate) >= 7 and rdate[:4] == str(current_year) and rdate[5:7].isdigit():
                m_num = int(rdate[5:7])
                if 1 <= m_num <= 12:
                    nkey = norm_title_key(str(item.get("title") or ""))
                    mkey = (nkey, lang)
                    if nkey and mkey not in seen_month_keys[m_num]:
                        seen_month_keys[m_num].add(mkey)
                        monthly_buckets[m_num].append(item)

    # Ensure current-year fresh_ott releases (te/en/hi) also land in their release month
    for item in fresh_ott:
        rdate = str(item.get("release_date") or "")
        if len(rdate) >= 7 and rdate[:4] == str(current_year) and rdate[5:7].isdigit():
            m_num = int(rdate[5:7])
            if 1 <= m_num <= 12:
                nkey = norm_title_key(str(item.get("title") or ""))
                mkey = (nkey, _month_lang_group(item.get("original_language")))
                if nkey and mkey not in seen_month_keys[m_num]:
                    seen_month_keys[m_num].add(mkey)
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

    # Offline / empty-TMDB fallback: synthesize clean te/hi/en seeds if network returned 0 items
    if not fresh_ott and not classics_2000s and not any(mood_rails.values()):
        fb_id = 8_500_001
        fb_specs = (
            ("te", "Hi Nanna", "2023-12-07", [18, 10749, 10751], ["Netflix"], "Warm Telugu father-daughter drama."),
            ("te", "Kshanam", "2016-02-26", [53, 9648], ["aha", "Sun NXT"], "Relentless Telugu kidnap mystery thriller."),
            ("te", "Athadu", "2005-08-10", [28, 53, 35], ["Amazon Prime Video"], "2005 Telugu action-comedy classic."),
            ("hi", "Laapataa Ladies", "2024-03-01", [35, 18, 10751], ["Netflix"], "Heartfelt Hindi comedy-drama."),
            ("hi", "Andhadhun", "2018-10-05", [53, 80, 35], ["Netflix", "JioHotstar"], "Twisty Hindi crime thriller."),
            ("hi", "3 Idiots", "2009-12-25", [35, 18, 10751], ["Amazon Prime Video"], "Evergreen Hindi friendship classic."),
            ("en", "Dune: Part Two", "2024-03-01", [12, 878, 28], ["JioHotstar", "Amazon Prime Video"], "Epic sci-fi adventure."),
            ("en", "Prisoners", "2013-09-20", [53, 80, 9648], ["Netflix", "Amazon Prime Video"], "Tense disappearance thriller."),
            ("en", "The Dark Knight", "2008-07-18", [28, 80, 53], ["Netflix", "Amazon Prime Video"], "Iconic crime thriller classic."),
        )
        for fb_lang, fb_title, fb_date, fb_genres, fb_plats, fb_ov in fb_specs:
            fb_item = enricher._decorate_movie(
                {
                    "id": fb_id,
                    "title": fb_title,
                    "original_title": fb_title,
                    "original_language": fb_lang,
                    "release_date": fb_date,
                    "vote_average": 8.2,
                    "vote_count": 320,
                    "popularity": 42.0,
                    "genre_ids": fb_genres,
                    "overview": fb_ov,
                },
                fb_plats,
            )
            fb_item["deeplinks"] = ensure_movie_deeplinks(fb_item)
            fresh_ott.append(fb_item)
            social_trending.append(fb_item)
            if "200" in fb_date[:3]:
                classics_2000s.append(fb_item)
            for mk in MOOD_CONFIG:
                mood_rails.setdefault(mk, []).append(fb_item)
            monthly_buckets[current_month].append(fb_item)
            fb_id += 1

    # 6. Genre expansion: top every selectable genre up to >50 fan-acclaimed
    #    titles (overall, and per language where TMDB supply allows). Fan
    #    evidence comes from Agent Reach (Reddit polls + web IMDb/JustWatch
    #    lists) when installed; TMDB top-rated discover is always available.
    #    Scarce combinations (e.g. Telugu Sci-Fi) are filled to their rated
    #    ceiling and reported in genre_expansion_report — never padded with
    #    dubs or low-vote filler. Disable with HT_GENRE_EXPAND=0.
    genre_expansion: list[dict[str, Any]] = []
    genre_expansion_report: dict[str, Any] = {}
    if os.getenv("HT_GENRE_EXPAND", "1").strip() not in ("0", "false", "False", ""):
        seen_existing: dict[int, dict[str, Any]] = {}
        for bucket in [fresh_ott, classics_2000s, social_trending, *mood_rails.values(), *monthly_buckets.values()]:
            for m in bucket or []:
                if isinstance(m, dict) and m.get("id"):
                    seen_existing.setdefault(int(m["id"]), m)

        def _genre_discover(*, lang, genre_id, sort_by, vote_gte, ott_only, pages):
            rows: list[dict[str, Any]] = []
            for page in pages:
                q_params: dict[str, Any] = {
                    "with_genres": str(genre_id),
                    "vote_count.gte": vote_gte,
                    "sort_by": sort_by,
                    "include_adult": "false",
                    "page": page,
                }
                if lang:
                    q_params["with_original_language"] = lang
                    if lang == "en":
                        q_params["primary_release_date.gte"] = "2000-01-01"
                if ott_only:
                    q_params["watch_region"] = "IN"
                    q_params["with_watch_monetization_types"] = "flatrate|free|ads"
                    q_params["with_watch_providers"] = all_provider_ids
                payload = _tmdb_get(session, api_key, "/discover/movie", q_params)
                rows.extend(payload.get("results") or [])
            return rows

        def _genre_search(title: str, lang: str | None):
            langs = (lang,) if lang else ("te", "hi", "en")
            return enricher.search_title(title, None, langs)

        def _genre_enrich(candidates: list[dict[str, Any]], require_ott: bool):
            return enricher.enrich_batch([dict(c) for c in candidates], limit=len(candidates), require_ott=require_ott)

        _agent_enabled = os.getenv("HT_GENRE_AGENT_REACH", "1").strip() not in ("0", "false", "False", "")
        try:
            _agent_timeout = float(os.getenv("HT_GENRE_AGENT_TIMEOUT", "30") or 30)
        except ValueError:
            _agent_timeout = 30.0
        def _agent_fetch(genre_name: str, lang_code: str):
            return fetch_agent_signals(genre_name, lang_code, timeout=_agent_timeout)

        genre_expansion, genre_expansion_report = expand_genres(
            existing_movies=list(seen_existing.values()),
            discover_fn=_genre_discover,
            search_fn=_genre_search,
            enrich_fn=_genre_enrich,
            agent_fetch_fn=_agent_fetch if _agent_enabled else None,
        )
        print(
            f"genre-expansion: added={genre_expansion_report.get('added', 0)} "
            f"shortfalls={len(genre_expansion_report.get('shortfalls_remaining') or [])} "
            f"agent_calls={genre_expansion_report.get('agent_calls', 0)}"
        )

    hero_candidates = (
        [m for m in fresh_ott if m.get("backdrop_url") and str(m.get("original_language") or "te").lower() == "te"]
        or [m for m in fresh_ott if m.get("backdrop_url")]
        or social_trending
        or fresh_ott
    )
    hero_movie = hero_candidates[0] if hero_candidates else None

    return {
        "year": current_year,
        "current_month": current_month,
        "hero": hero_movie,
        "fresh_ott": fresh_ott,
        "recent_telugu_dubs": recent_telugu_dubs,
        "social_trending": social_trending,
        "classics_2000s": classics_2000s,
        "mood_rails": mood_rails,
        "monthly": {str(k): v for k, v in monthly_buckets.items()},
        "genre_expansion": genre_expansion,
        "genre_expansion_report": genre_expansion_report,
    }


from ott_freshness import (  # noqa: E402
    OTT_SEEN_DATES_PATH,
    build_new_this_week_ott as _build_new_this_week_ott_core,
    has_verified_telugu_dub,
    is_telugu_or_dub,
    ist_today as _ist_today,
    load_ott_seen_dates,
    parse_iso_day as _parse_iso_day,
    save_ott_seen_dates,
    stamp_ott_first_seen,
)


def _has_valid_ott_mapping(movie: dict[str, Any]) -> bool:
    """Return True iff every platform listed has an allowlisted HTTPS OTT action/deeplink."""
    plats = [str(p).strip() for p in (movie.get("platforms") or []) if str(p).strip()]
    if not plats:
        return False
    dls = ensure_movie_deeplinks(movie)
    if not dls:
        return False
    for p in plats:
        info = dls.get(p)
        if not isinstance(info, dict):
            return False
        url = str(info.get("web_url") or info.get("launch_url") or "").strip()
        if not url.startswith("https://"):
            return False
        if p in PLATFORM_ALLOWED_HOSTS and not _is_host_allowed_for_platform(p, url):
            return False
    movie["deeplinks"] = dls
    return True


def build_new_this_week_ott(
    movies: Iterable[dict[str, Any]],
    build_day: date,
    *,
    window_days: int = 7,
    fallback_days: int = 30,
    limit: int = 30,
) -> tuple[list[dict[str, Any]], list[int], bool, dict[str, Any]]:
    """Build strictly OTT-verified ``New This Week · Telugu & Dubbed`` using host-allowlisted links."""
    return _build_new_this_week_ott_core(
        movies,
        build_day,
        window_days=window_days,
        fallback_days=fallback_days,
        limit=limit,
        validate_movie=lambda m: _is_publishable_movie(m, build_day),
        validate_ott=_has_valid_ott_mapping,
    )


def _resolve_build_day(
    catalog: dict[str, Any],
    *,
    today: date | None = None,
    now_day: date | None = None,
) -> date:
    """Resolve the catalog build day without letting future unreleased titles pull freshness forward."""
    if today is not None:
        return today
    real_today = now_day or datetime.now(timezone.utc).date()
    # Anchor to the newest *already-released* streaming title at or before real_today
    # only when real_today itself is missing data; never jump forward past real_today.
    _ = catalog
    return real_today


def finalize_catalog(
    catalog: dict[str, Any],
    *,
    today: date | None = None,
    ott_seen_state: dict[str, Any] | None = None,
    persist_ott_seen: bool = False,
) -> dict[str, Any]:
    """Classifier pass: tag every title, then rebuild the rails it feeds.

    Runs after TMDB/JustWatch/Wikipedia collection and after Gemini enrichment, so the
    language truth (Telugu original vs dubbed), mood labels and best-OTT pick that the
    cards show all come from one place: the free classifier ensemble.
    """
    build_day = _resolve_build_day(catalog, today=today)
    outlier_counts: dict[str, int] = {}
    for key in ("fresh_ott", "recent_telugu_dubs", "social_trending", "classics_2000s", "edge_of_seat", "new_arrivals", "new_this_week", "genre_expansion", "nov_spotlight"):
        if isinstance(catalog.get(key), list):
            modern_items = [m for m in catalog[key] if _is_publishable_movie(m, build_day)]
            dropped_old = len(catalog[key]) - len(modern_items)
            if dropped_old:
                outlier_counts["unreleased_or_pre_2000"] = outlier_counts.get("unreleased_or_pre_2000", 0) + dropped_old
            clean, rejected = detect_catalog_outliers(modern_items, min_year=MIN_RELEASE_YEAR)
            catalog[key] = clean
            for item in rejected:
                r = str(item.get("reason") or "outlier")
                outlier_counts[r] = outlier_counts.get(r, 0) + 1
    for mood_key, rail_items in list((catalog.get("mood_rails") or {}).items()):
        if isinstance(rail_items, list):
            modern_items = [m for m in rail_items if _is_publishable_movie(m, build_day)]
            dropped_old = len(rail_items) - len(modern_items)
            if dropped_old:
                outlier_counts["unreleased_or_pre_2000"] = outlier_counts.get("unreleased_or_pre_2000", 0) + dropped_old
            clean, rejected = detect_catalog_outliers(modern_items, min_year=MIN_RELEASE_YEAR)
            catalog["mood_rails"][mood_key] = clean
            for item in rejected:
                r = str(item.get("reason") or "outlier")
                outlier_counts[r] = outlier_counts.get(r, 0) + 1
    for month_key, month_items in list((catalog.get("monthly") or {}).items()):
        if isinstance(month_items, list):
            modern_items = [m for m in month_items if _is_publishable_movie(m, build_day)]
            dropped_old = len(month_items) - len(modern_items)
            if dropped_old:
                outlier_counts["unreleased_or_pre_2000"] = outlier_counts.get("unreleased_or_pre_2000", 0) + dropped_old
            clean, rejected = detect_catalog_outliers(modern_items, min_year=MIN_RELEASE_YEAR)
            catalog["monthly"][month_key] = clean
            for item in rejected:
                r = str(item.get("reason") or "outlier")
                outlier_counts[r] = outlier_counts.get(r, 0) + 1
    if catalog.get("hero") and not _is_publishable_movie(catalog["hero"], build_day):
        outlier_counts["unreleased_or_pre_2000"] = outlier_counts.get("unreleased_or_pre_2000", 0) + 1
        catalog["hero"] = (catalog.get("fresh_ott") or [None])[0]
    _fc_by_id: dict[int, dict[str, Any]] = {}
    for _ge_item in catalog.get("genre_expansion") or []:
        if isinstance(_ge_item, dict):
            if not (_ge_item.get("fan_consensus") or {}).get("score"):
                _ge_item["fan_consensus"] = fan_consensus_score(_ge_item)
            if _ge_item.get("id"):
                _fc_by_id[int(_ge_item["id"])] = _ge_item["fan_consensus"]
    if _fc_by_id:
        for _bk in ("fresh_ott", "social_trending", "classics_2000s", "edge_of_seat", "new_arrivals", "nov_spotlight"):
            for _m in catalog.get(_bk) or []:
                if isinstance(_m, dict) and _m.get("id") and int(_m["id"]) in _fc_by_id and not (_m.get("fan_consensus") or {}).get("score"):
                    _m["fan_consensus"] = _fc_by_id[int(_m["id"])]
        for _mv in (catalog.get("mood_rails") or {}).values():
            for _m in _mv or []:
                if isinstance(_m, dict) and _m.get("id") and int(_m["id"]) in _fc_by_id and not (_m.get("fan_consensus") or {}).get("score"):
                    _m["fan_consensus"] = _fc_by_id[int(_m["id"])]
        for _mv in (catalog.get("monthly") or {}).values():
            for _m in _mv or []:
                if isinstance(_m, dict) and _m.get("id") and int(_m["id"]) in _fc_by_id and not (_m.get("fan_consensus") or {}).get("score"):
                    _m["fan_consensus"] = _fc_by_id[int(_m["id"])]
    catalog["outlier_report"] = outlier_counts

    tv_packages = {name: str(meta.get("package") or "") for name, meta in OTT_PLATFORMS.items()}
    metrics = classify_catalog(catalog, tv_packages)
    classifier: TeluguClassifier = metrics["classifier"]
    router: OTTRouter = metrics["router"]
    engine = classifier.tier

    mood_rails: dict[str, list[dict[str, Any]]] = catalog.get("mood_rails") or {}
    thriller_ids = {int(m["id"]) for m in mood_rails.get("thriller", []) if m.get("id")}

    def is_telugu(m: dict[str, Any]) -> bool:
        return int(m.get("telugu_conf") or 0) >= 50

    def is_catalog_original(m: dict[str, Any]) -> bool:
        return is_telugu(m) or (
            str(m.get("original_language") or "").lower() in ("en", "hi") and not m.get("is_dub")
        )

    # 1. Build Just Added (daily 00:00 IST section) first so its top 6 titles can
    #    be soft-penalized in adjacent discovery rails (avoiding duplicate openers).
    # (build_day resolved at top of finalize_catalog so release gates share one clock.)

    # Pick the hero billboard from fresh Telugu originals before soft-penalizing
    # new_arrivals overlaps so the featured premiere stays the newest Telugu drop.
    hero_pool = [m for m in (catalog.get("fresh_ott") or []) if m.get("backdrop_url")]
    telugu_heroes = (
        [m for m in hero_pool if is_telugu(m) and str(m.get("original_language") or "te").lower() == "te"]
        or [m for m in hero_pool if is_telugu(m)]
    )
    if telugu_heroes:
        catalog["hero"] = telugu_heroes[0]
    elif hero_pool and not is_telugu(catalog.get("hero") or {}):
        catalog["hero"] = hero_pool[0]

    just_added_pool: dict[int, dict[str, Any]] = {}
    for bucket in (
        catalog.get("fresh_ott") or [],
        catalog.get("social_trending") or [],
        catalog.get("nov_spotlight") or [],
        catalog.get("classics_2000s") or [],
        catalog.get("genre_expansion") or [],
        *mood_rails.values(),
        *(catalog.get("monthly") or {}).values(),
    ):
        for m in bucket:
            mid = int(m.get("id") or 0)
            if mid and is_new(m.get("release_date"), build_day):
                just_added_pool.setdefault(mid, m)

    if not just_added_pool:
        # Never ship an empty daily rail: fall back to the freshest streaming titles.
        for m in (catalog.get("fresh_ott") or []):
            if int(m.get("id") or 0):
                just_added_pool.setdefault(int(m["id"]), m)

    # Interleave languages so the rail is never empty after the default Telugu
    # filter (or after a switch to Hindi/English). Telugu leads because that is
    # the hub's default language.
    def _just_added_bucket(m: dict[str, Any]) -> str:
        lang = str(m.get("original_language") or "te").lower()
        if is_telugu(m):
            return "te"
        if lang == "hi" and not m.get("is_dub"):
            return "hi"
        if lang == "en" and not m.get("is_dub"):
            return "en"
        return ""

    buckets: dict[str, list[dict[str, Any]]] = {"te": [], "hi": [], "en": []}
    for m in just_added_pool.values():
        if not m.get("platforms"):
            continue
        bucket = _just_added_bucket(m)
        if bucket:
            buckets[bucket].append(m)

    def _just_added_subscore(m: dict[str, Any]) -> float:
        return quality_score(m, build_day) + (0.9 if m.get("platforms") else 0.0)

    ranked_buckets = {
        lang: diverse_pick(
            items,
            12,
            score_fn=_just_added_subscore,
            penalty=0.5,
            dedupe_lead_words=True,
        )
        for lang, items in buckets.items()
    }
    interleaved: list[dict[str, Any]] = []
    depth = max((len(items) for items in ranked_buckets.values()), default=0)
    for index in range(depth):
        for lang in ("te", "hi", "en"):
            items = ranked_buckets[lang]
            if index < len(items):
                interleaved.append(items[index])
                if len(interleaved) >= 24:
                    break
        if len(interleaved) >= 24:
            break

    catalog["new_arrivals"] = interleaved
    catalog["new_arrivals_day"] = build_day.isoformat()

    # 1b. Stamp ott_first_seen_at / ott_verified_at across all publishable movies
    #     and build the strictly OTT-verified "New This Week · Telugu & Dubbed" rail.
    all_catalog_movies: list[dict[str, Any]] = []
    for _bk in (
        "fresh_ott",
        "recent_telugu_dubs",
        "new_arrivals",
        "social_trending",
        "nov_spotlight",
        "classics_2000s",
        "edge_of_seat",
        "genre_expansion",
        "telugu_dubbed_ml",
        "telugu_dubbed_ta",
        "underrated_gems_te_ml_ta",
    ):
        for _m in (catalog.get(_bk) or []):
            if isinstance(_m, dict):
                all_catalog_movies.append(_m)
    for _mv in (mood_rails or {}).values():
        for _m in (_mv or []):
            if isinstance(_m, dict):
                all_catalog_movies.append(_m)
    for _mv in (catalog.get("monthly") or {}).values():
        for _m in (_mv or []):
            if isinstance(_m, dict):
                all_catalog_movies.append(_m)

    seen_state = ott_seen_state if ott_seen_state is not None else (
        load_ott_seen_dates() if persist_ott_seen else {"initialized_on": "", "items": {}}
    )
    stamp_ott_first_seen(all_catalog_movies, seen_state, build_day, allow_new_today=True)
    if persist_ott_seen:
        save_ott_seen_dates(OTT_SEEN_DATES_PATH, seen_state)

    ntw_items, ntw_today_ids, ntw_fallback, ntw_window = build_new_this_week_ott(
        all_catalog_movies,
        build_day,
        window_days=7,
        fallback_days=30,
        limit=30,
    )
    catalog["new_this_week"] = ntw_items
    catalog["released_today"] = ntw_today_ids
    catalog["new_this_week_fallback"] = ntw_fallback
    catalog["new_this_week_window"] = ntw_window

    # Promote an OTT-verified New This Week Telugu/dubbed premiere with backdrop as hero when present.
    ntw_heroes = [m for m in ntw_items if m.get("backdrop_url") and is_telugu(m)]
    if ntw_heroes and not ntw_fallback:
        catalog["hero"] = ntw_heroes[0]

    new_top6_ids: set[int] = {
        int(m["id"]) for m in (catalog.get("new_arrivals") or [])[:6] if m.get("id")
    }

    # 2. Re-rank fresh_ott & social_trending with soft penalty for Just Added top-6
    #    and franchise/lead-word dedupe, keeping Telugu originals first on fresh_ott.
    fresh_items = list(catalog.get("fresh_ott") or [])
    if fresh_items:
        fresh_te = [m for m in fresh_items if is_telugu(m)]
        fresh_other = [m for m in fresh_items if not is_telugu(m)]
        fresh_score = lambda m: quality_score(m, build_day) + (1.4 if m.get("platforms") else 0.0)
        catalog["fresh_ott"] = (
            diverse_pick(
                fresh_te,
                len(fresh_te),
                score_fn=fresh_score,
                penalty=0.45,
                max_run=2,
                soft_penalize_ids=new_top6_ids,
                soft_penalty=3.5,
                dedupe_lead_words=True,
            )
            + diverse_pick(
                fresh_other,
                len(fresh_other),
                score_fn=fresh_score,
                penalty=0.45,
                max_run=2,
                soft_penalize_ids=new_top6_ids,
                soft_penalty=3.5,
                dedupe_lead_words=True,
            )
        )

    social_items = list(catalog.get("social_trending") or [])
    if social_items:
        catalog["social_trending"] = diverse_pick(
            social_items,
            len(social_items),
            score_fn=lambda m: (
                float((m.get("social") or {}).get("social_score") or 0.0) / 10.0
                + float((m.get("social") or {}).get("bayesian") or 0.0) * 0.5
                + (0.6 if is_telugu(m) else 0.0)
            ),
            penalty=0.45,
            max_run=2,
            soft_penalize_ids=new_top6_ids,
            soft_penalty=3.5,
            dedupe_lead_words=True,
        )

    # 3. {Month} Spotlight rail: the current month's titles, streaming ones first.
    month = int(catalog.get("current_month") or 1)
    year = int(catalog.get("year") or 2026)
    month_items = list((catalog.get("monthly") or {}).get(str(month)) or [])
    fresh_month = [
        m for m in (catalog.get("fresh_ott") or [])
        if str(m.get("release_date") or "").startswith(f"{year:04d}-{month:02d}")
    ]
    spotlight_pool: dict[int, dict[str, Any]] = {}
    for m in (*fresh_month, *month_items):
        if m.get("id"):
            spotlight_pool.setdefault(int(m["id"]), m)

    def spotlight_key(m: dict[str, Any]) -> tuple:
        # Streaming Telugu originals first, then anything streaming (even a dubbed
        # release), then the month's still-in-theatres Telugu titles, then the rest —
        # so the "Streaming Now" promise and the Telugu-correctness check both hold.
        tier = (
            2 if (m.get("platforms") and is_telugu(m))
            else 1 if m.get("platforms")
            else 0 if is_telugu(m)
            else -1
        )
        return (
            tier,
            1 if (m.get("ott_pick") or {}).get("platform") else 0,
            int(m.get("edge_score") or 0) // 4,
            round(float((m.get("social") or {}).get("match_pct") or 0)),
        )

    def _spotlight_pick_score(m: dict[str, Any]) -> float:
        tier = (
            2 if (m.get("platforms") and is_telugu(m))
            else 1 if m.get("platforms")
            else 0 if is_telugu(m)
            else -1
        )
        return (
            tier * 10.0
            + (1.0 if (m.get("ott_pick") or {}).get("platform") else 0.0)
            + (int(m.get("edge_score") or 0) // 4) * 0.1
            + float((m.get("social") or {}).get("match_pct") or 0.0) * 0.02
        )

    spotlight = sorted(spotlight_pool.values(), key=spotlight_key, reverse=True)
    streaming = [m for m in spotlight if m.get("platforms")]
    theatrical = [m for m in spotlight if not m.get("platforms")]
    te_spot_pure = [m for m in spotlight if str(m.get("original_language") or "te").lower() == "te" and not m.get("is_dub")]
    te_spot = te_spot_pure if len(te_spot_pure) >= 8 else [
        m for m in spotlight if is_telugu(m) or str(m.get("original_language") or "").lower() not in ("en", "hi")
    ]

    def _lang_spotlight(target_lang: str, cap: int = 10) -> list[dict[str, Any]]:
        cands = [
            m for m in spotlight
            if not is_telugu(m) and str(m.get("original_language") or "").lower() == target_lang and not m.get("is_dub")
        ]
        seen_ids = {int(m["id"]) for m in cands if m.get("id")}
        # Early in a new month, backfill with recent fresh_ott drops in that language so the rail is never sparse
        if len(cands) < cap:
            for m in (catalog.get("fresh_ott") or []):
                mid = int(m.get("id") or 0)
                if (
                    mid and mid not in seen_ids
                    and str(m.get("original_language") or "").lower() == target_lang
                    and not m.get("is_dub")
                ):
                    seen_ids.add(mid)
                    cands.append(m)
                    if len(cands) >= cap:
                        break
        return cands[:cap]

    te_spot_ranked = diverse_pick(
        te_spot,
        min(16, len(te_spot)),
        score_fn=_spotlight_pick_score,
        penalty=0.45,
        soft_penalize_ids=new_top6_ids,
        soft_penalty=3.5,
        dedupe_lead_words=True,
    )
    hi_spot = diverse_pick(
        _lang_spotlight("hi", 10),
        10,
        score_fn=_spotlight_pick_score,
        penalty=0.45,
        soft_penalize_ids=new_top6_ids,
        soft_penalty=3.5,
        dedupe_lead_words=True,
    )
    en_spot = diverse_pick(
        _lang_spotlight("en", 10),
        10,
        score_fn=_spotlight_pick_score,
        penalty=0.45,
        soft_penalize_ids=new_top6_ids,
        soft_penalty=3.5,
        dedupe_lead_words=True,
    )
    seen_spot: set[int] = set()
    final_spotlight: list[dict[str, Any]] = []
    for m in [*te_spot_ranked, *hi_spot, *en_spot]:
        mid = int(m["id"])
        if mid not in seen_spot:
            seen_spot.add(mid)
            final_spotlight.append(m)
            if len(final_spotlight) >= 36:
                break
    catalog["nov_spotlight"] = final_spotlight
    catalog["nov_stats"] = {
        "month": month,
        "year": year,
        "total": len(spotlight),
        "streaming": len(streaming),
        "theatrical": len(theatrical),
        "ott_titles": sum(1 for m in month_items if m.get("platforms")),
        "telugu_verified": sum(1 for m in spotlight if is_telugu(m)),
    }

    # 4. Re-rank each mood rail with classifier score + diversity + anti-opener overlap.
    rail_openers: set[int] = set(new_top6_ids)
    for m in (*(catalog.get("fresh_ott") or [])[:3], *(catalog.get("nov_spotlight") or [])[:3], *(catalog.get("social_trending") or [])[:3]):
        if m.get("id"):
            rail_openers.add(int(m["id"]))

    for mood, rail in list(mood_rails.items()):
        ranked = [m for m in rail if is_catalog_original(m)]
        if len(ranked) < 8:  # never empty a rail because of a language re-tag
            ranked = list(rail)
        # Relevance alone produces rows of near-identical picks (the classic
        # overspecialisation failure). Break genre/mood runs and sequel clusters
        # while keeping the classifier mood score dominant.
        mood_rails[mood] = diverse_pick(
            ranked,
            len(ranked),
            score_fn=lambda m, _mood=mood: (
                float((m.get("mood_scores") or {}).get(_mood, 0.0)) * 1.35
                + float((m.get("social") or {}).get("bayesian") or 6.6) / 10.0
                + freshness_score(m.get("release_date"), build_day) * 0.8
            ),
            penalty=0.45,
            max_run=2,
            soft_penalize_ids=rail_openers,
            soft_penalty=1.35,
            dedupe_lead_words=True,
        )
        for m in (*mood_rails[mood][:3], *[x for x in mood_rails[mood] if is_telugu(x)][:3]):
            if m.get("id"):
                rail_openers.add(int(m["id"]))

    # 5. Edge-of-seat rail: highest classifier tension across the whole catalog, with a
    #    deliberate anti-overlap rule per language so it does not read as a copy of Thriller.
    edge_pool: dict[int, dict[str, Any]] = {}
    for bucket in (catalog.get("fresh_ott") or [], catalog.get("social_trending") or [],
                   catalog.get("classics_2000s") or [], catalog.get("genre_expansion") or [],
                   *mood_rails.values()):
        for m in bucket:
            if m.get("id") and is_catalog_original(m) and (m.get("platforms") or []):
                edge_pool.setdefault(int(m["id"]), m)

    def _edge_sort_key(m: dict[str, Any]) -> tuple[int, float, float]:
        return (
            int(m.get("edge_score") or 0),
            float((m.get("social") or {}).get("social_score") or 0.0),
            float(m.get("vote_average") or 0.0),
        )

    def _pick_edge_lang(cands: list[dict[str, Any]], cap: int) -> list[dict[str, Any]]:
        ordered = sorted(cands, key=_edge_sort_key, reverse=True)
        picked: list[dict[str, Any]] = []
        deferred: list[dict[str, Any]] = []
        thriller_cap = 6 if cap >= 15 else 4
        for m in ordered:
            if int(m["id"]) in thriller_ids and len(picked) >= thriller_cap:
                deferred.append(m)
                continue
            picked.append(m)
            if len(picked) >= cap:
                break
        if len(picked) < cap and deferred:
            for m in deferred:
                picked.append(m)
                if len(picked) >= cap:
                    break
        return picked

    # Enforce audit gate floor (edge_score >= 82) whenever catalog has >= 5 high-tension titles;
    # fall back to full edge_pool only on tiny unit-test fixtures (< 5 high-edge items).
    high_edge_vals = [m for m in edge_pool.values() if int(m.get("edge_score") or 0) >= 82]
    active_edge_vals = high_edge_vals if len(high_edge_vals) >= 5 else list(edge_pool.values())

    te_edge_cands = [m for m in active_edge_vals if is_telugu(m) and str(m.get("original_language") or "te").lower() == "te"]
    if len(te_edge_cands) < 5:
        te_edge_cands = [m for m in active_edge_vals if is_telugu(m)]
    te_edge = _pick_edge_lang(te_edge_cands, 15)
    hi_edge = _pick_edge_lang(
        [m for m in active_edge_vals if not is_telugu(m) and str(m.get("original_language") or "").lower() == "hi"],
        12,
    )
    en_edge = _pick_edge_lang(
        [m for m in active_edge_vals if not is_telugu(m) and str(m.get("original_language") or "").lower() == "en"],
        12,
    )
    edge_rail = sorted([*te_edge, *hi_edge, *en_edge], key=_edge_sort_key, reverse=True)
    catalog["edge_of_seat"] = edge_rail
    if edge_rail:
        mood_rails["edge_of_seat"] = list(edge_rail)
        catalog["mood_rails"] = mood_rails
        stamp_rail_moods(catalog)

    # Every copy (monthly merge duplicates dicts) gets the same freshness facts and
    # a plain-language reason, so the card and the modal cannot disagree.
    def _decorate(m: dict[str, Any]) -> None:
        m["freshness"] = freshness_score(m.get("release_date"), build_day)
        m["is_new"] = is_new(m.get("release_date"), build_day)
        existing_why = str(m.get("why") or "").strip()
        if not existing_why or re.search(r"\b\d+%\s*match\b", existing_why, re.IGNORECASE):
            m["why"] = why_text(m, build_day)
        elif " · " in existing_why:
            # Migrate reasons cached by the previous build: middle-dot meta strings
            # are a Hallmark Floor failure, commas read the same.
            m["why"] = existing_why.replace(" · ", ", ")

    for bucket in (
        catalog.get("fresh_ott") or [],
        catalog.get("social_trending") or [],
        catalog.get("nov_spotlight") or [],
        catalog.get("classics_2000s") or [],
        catalog.get("new_arrivals") or [],
        catalog.get("edge_of_seat") or [],
        catalog.get("genre_expansion") or [],
        *mood_rails.values(),
        *(catalog.get("monthly") or {}).values(),
    ):
        for m in bucket:
            if isinstance(m, dict):
                _decorate(m)

    metrics["edge_titles"] = len(edge_rail)
    metrics["genre_expansion_titles"] = len(catalog.get("genre_expansion") or [])
    _genre_unique: dict[int, dict[str, Any]] = {}
    for _bucket in (
        catalog.get("fresh_ott") or [],
        catalog.get("social_trending") or [],
        catalog.get("nov_spotlight") or [],
        catalog.get("classics_2000s") or [],
        catalog.get("new_arrivals") or [],
        catalog.get("edge_of_seat") or [],
        catalog.get("genre_expansion") or [],
        *mood_rails.values(),
        *(catalog.get("monthly") or {}).values(),
    ):
        for _m in _bucket or []:
            if isinstance(_m, dict) and _m.get("id"):
                _genre_unique.setdefault(int(_m["id"]), _m)
    if catalog.get("hero") and isinstance(catalog["hero"], dict) and catalog["hero"].get("id"):
        _genre_unique.setdefault(int(catalog["hero"]["id"]), catalog["hero"])
    # Classify first, count second: genre_ids/lang_code are final only now.
    catalog["genre_counts"] = count_by_genre_language(list(_genre_unique.values()))
    metrics["genre_counts"] = catalog["genre_counts"]
    metrics["spotlight_titles"] = len(catalog["nov_spotlight"])
    metrics["nov_stats"] = catalog["nov_stats"]
    metrics["_engine"] = engine
    catalog["classifier_engine"] = engine
    catalog["classifier_model"] = classifier.export_client()
    catalog["classifier_stats"] = {
        k: v for k, v in (metrics.get("stats") or {}).items() if k in ("trained", "docs", "vocab", "holdout", "nli_teacher_titles")
    }
    return metrics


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
            item["deeplinks"] = ensure_movie_deeplinks(item)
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
    deeplinks = ensure_movie_deeplinks(m)
    best_platform = str((m.get("ott_pick") or {}).get("platform") or "")
    ordered_platforms = (
        [best_platform] + [p for p in platforms if p != best_platform]
        if best_platform in platforms
        else platforms
    )
    actions = []
    for p in ordered_platforms:
        info = deeplinks.get(p)
        if info and (info.get("web_url") or info.get("launch_url")):
            actions.append(
                {
                    "platform": p,
                    "package": info.get("package") or OTT_PLATFORMS.get(p, {}).get("package", ""),
                    "launch_url": info.get("launch_url") or info["web_url"],
                    "tv_url": info.get("tv_url") or info.get("launch_url") or info["web_url"],
                    "web_url": info.get("web_url") or info["launch_url"],
                    "is_direct": bool(info.get("is_direct", True)),
                }
            )
    title = str(m.get("title") or "Untitled")
    year = str(m.get("release_date") or "")[:4] or "2026"
    lang_code = str(m.get("lang_code") or m.get("original_language") or "te").lower()
    lang_label = LANGUAGE_LABELS.get(lang_code, GEMINI_LANGUAGE_LABELS.get(lang_code, lang_code.upper() or "Unknown"))
    is_lang_verified = lang_code in ("te", "hi", "en") and (
        lang_code != "te"
        or "verify before" not in str(m.get("telugu_verdict") or "").lower()
    )
    raw_ott_access = str(m.get("ott_access") or "").strip()
    ott_access = raw_ott_access if raw_ott_access else "Unknown"
    raw_runtime = m.get("runtime")
    runtime_val = int(raw_runtime) if isinstance(raw_runtime, (int, float)) and raw_runtime > 0 else None
    raw_keywords = m.get("keywords") or []
    keywords_val = [str(k).strip() for k in raw_keywords if str(k).strip()] if isinstance(raw_keywords, (list, tuple)) else []
    yt_query = quote_plus(f"{title} {year} {lang_label} trailer")
    mood_scores = dict(m.get("mood_scores") or {})
    ott_pick = dict(m.get("ott_pick") or {})
    classifier_view = {
        "mood_scores": {k: round(float(v), 3) for k, v in mood_scores.items()},
        "top_moods": [
            {"key": k, "pct": int(round(float(v) * 100))}
            for k, v in sorted(mood_scores.items(), key=lambda kv: -kv[1])[:4]
        ],
        "edge_score": int(m.get("edge_score") or 0),
        "telugu_conf": int(m.get("telugu_conf") or 0),
        "telugu_verdict": str(m.get("telugu_verdict") or ""),
        "engine": str(m.get("classifier_engine") or "rules"),
        "ott_pick": {
            "platform": str(ott_pick.get("platform") or ""),
            "reason": str(ott_pick.get("reason") or ""),
            "score": round(float(ott_pick.get("score") or 0.0), 3),
        },
    }
    return {
        "id": mid,
        "title": title,
        "release_date": str(m.get("release_date") or "TBA"),
        "year": year,
        "score": f"{vote:.1f} / 10" if vote > 0 else "New Release",
        "genres": genres,
        "genre_ids": [int(g) for g in (m.get("genre_ids") or [])],
        "moods": list(m.get("moods") or []),
        "categories": list(m.get("categories") or []),
        "is_family_safe": bool(m.get("is_family_safe", 27 not in (m.get("genre_ids") or []))),
        "why": str(m.get("why") or ""),
        "freshness": round(float(m.get("freshness") or 0.0), 3),
        "is_new": bool(m.get("is_new")),
        "ott_first_seen_at": str(m.get("ott_first_seen_at") or "")[:10] or None,
        "ott_verified_at": str(m.get("ott_verified_at") or "")[:10] or None,
        "ott_platform_added_at": str(m.get("ott_platform_added_at") or "")[:10] or None,
        "is_released_today": bool(m.get("is_released_today")),
        "ott_added_today": bool(m.get("ott_added_today")),
        "is_released_this_week": bool(m.get("is_released_this_week")),
        "ott_added_this_week": bool(m.get("ott_added_this_week")),
        "release_freshness_date": str(m.get("release_freshness_date") or "")[:10] or None,
        "overview": str(m.get("overview") or f"{lang_label} feature film."),
        "director": str(m.get("director") or ""),
        "cast": str(m.get("cast") or ""),
        "poster_url": str(m.get("poster_url") or ""),
        "backdrop_url": str(m.get("backdrop_url") or m.get("poster_url") or ""),
        "platforms": platforms,
        "ott_access": ott_access,
        "runtime": runtime_val,
        "vote_count": int(m.get("vote_count") or 0),
        "keywords": keywords_val,
        "original_title": str(m.get("original_title") or title),
        "media_type": str(m.get("media_type") or "movie"),
        "actions": actions,
        "language": lang_label,
        "lang_code": lang_code,
        "is_lang_verified": is_lang_verified,
        "is_dub": bool(m.get("is_dub")),
        "dub_lang": str(m.get("dub_lang") or ""),
        "dub_title": str(m.get("dub_title") or ""),
        "is_gem": bool(m.get("is_gem")),
        "personas": list(m.get("personas") or []),
        "real_buzz_mentions": int(social.get("real_buzz_mentions") or 0),
        "buzz_source": str(social.get("buzz_source") or "unavailable"),
        "trailer_url": f"https://www.youtube.com/results?search_query={yt_query}",
        "social": social,
        "fan_consensus": dict(m.get("fan_consensus") or {}),
        "classifier": classifier_view,
    }


def _render_card(m: dict[str, Any], section_key: str) -> str:
    mid = int(m.get("id") or 0)
    title = str(m.get("title") or "Untitled")
    rdate = str(m.get("release_date") or "")
    year = rdate[:4] or "2026"
    vote = float(m.get("vote_average") or 0.0)
    score_txt = f"★ {vote:.1f}" if vote > 0 else "New"
    genres = ", ".join(GENRE_NAMES[g] for g in (m.get("genre_ids") or []) if g in GENRE_NAMES)[:34]
    platforms = list(m.get("platforms") or [])
    deeplinks = ensure_movie_deeplinks(m)
    poster_url = str(m.get("poster_url") or "")
    moods = list(m.get("moods") or [])
    social = m.get("social") or {}
    match_pct = int(social.get("match_pct") or 85)
    social_badge = str(social.get("badge") or "Telugu Pick")
    is_family_safe = "1" if 27 not in (m.get("genre_ids") or []) else "0"
    lang_code = str(m.get("original_language") or "te").lower()
    base_lang_label = GEMINI_LANGUAGE_LABELS.get(lang_code, "Telugu")
    lang_label = f"{base_lang_label} (Dub)" if (m.get("is_dub") and lang_code not in ("en", "hi")) else base_lang_label
    why_line = str(m.get("why") or "").strip()
    is_new_flag = "1" if m.get("is_new") else "0"
    new_badge = '<span class="ht-new-badge" aria-hidden="true">New</span>' if is_new_flag == "1" else ""

    if poster_url:
        match_html = f'<span class="ht-match-pill">{match_pct}% Match</span>' if match_pct >= 75 else ""
        poster_html = (
            f'<div class="ht-poster-frame">'
            f'<img src="{html.escape(poster_url)}" alt="{html.escape(title)} poster" loading="lazy" decoding="async">'
            f"{new_badge}"
            f"{match_html}"
            f"</div>"
        )
    else:
        fb_accent = MOOD_ACCENTS.get((moods[0] if moods else "family"), "#9aa4ff")
        fb_glyph = (title[:1] or "T").upper()
        match_html = f'<span class="ht-match-pill">{match_pct}% Match</span>' if match_pct >= 75 else ""
        poster_html = (
            f'<div class="ht-poster-fallback" style="--fb-accent: var(--mood-{html.escape(moods[0] if moods else "family")}, var(--mood-fallback))">'
            f"{new_badge}"
            f"{match_html}"
            f'<span class="ht-poster-fallback-glyph" aria-hidden="true">{html.escape(fb_glyph)}</span>'
            f'<div class="ht-poster-fallback-title">{html.escape(title)}</div>'
            f'<div class="ht-poster-fallback-meta">{html.escape(lang_label)} · {html.escape(rdate or year)}</div>'
            f"</div>"
        )

    best_platform = str((m.get("ott_pick") or {}).get("platform") or "")
    ordered_platforms = (
        [best_platform] + [p for p in platforms if p != best_platform]
        if best_platform in platforms
        else platforms
    )

    if ordered_platforms:
        chip_parts: list[str] = []
        for p in ordered_platforms[:3]:
            info = deeplinks[p]
            cls = "ht-ott-chip ht-ott-launch" + (" ht-ott-chip--best" if p == best_platform else "")
            prefix = "▶ " if p == best_platform else ""
            chip_parts.append(
                f'<a class="{cls}" href="{html.escape(info["web_url"])}" '
                f'rel="noopener noreferrer" '
                f'data-movie-id="{mid}" data-platform="{html.escape(p)}" '
                f'data-pkg="{html.escape(info["package"])}" '
                f'data-tv-url="{html.escape(info["tv_url"])}" '
                f'data-web="{html.escape(info["web_url"])}" tabindex="-1">'
                f"{prefix}{html.escape(p)}</a>"
            )
        ott_chips = "".join(chip_parts)
    else:
        ott_chips = '<span class="ht-ott-chip ht-ott-chip--theatrical">Theatrical / OTT Soon</span>'

    edge_score = int(m.get("edge_score") or 0)
    telugu_conf = int(m.get("telugu_conf") or 90)
    is_dub = bool(m.get("is_dub"))
    lang_badge = f'<span class="ht-edge-chip{" is-hot" if edge_score >= 80 else ""}">{edge_score} edge</span>' if edge_score >= 78 else ""
    dub_lang_attr = str(m.get("dub_lang") or "").lower()
    is_gem_flag = "1" if m.get("is_gem") else "0"
    personas_attr = ",".join(str(p) for p in (m.get("personas") or []))
    dub_title_str = str(m.get("dub_title") or "").strip()
    display_title = (
        f"{dub_title_str} ({title})"
        if (is_dub and dub_lang_attr == "te" and dub_title_str and dub_title_str.lower() != title.lower())
        else title
    )
    if lang_code == "ml" and is_dub and dub_lang_attr == "te":
        lang_badge += '<span class="ht-dub-chip">Malayalam · Telugu Dub</span>'
    elif lang_code == "ta" and is_dub and dub_lang_attr == "te":
        lang_badge += '<span class="ht-dub-chip">Tamil · Telugu Dub</span>'
    elif lang_code not in ("en", "hi") and (is_dub or telugu_conf < 50):
        lang_badge += '<span class="ht-dub-chip">Dub / Non-Telugu</span>'

    if ordered_platforms:
        p0 = ordered_platforms[0]
        info0 = deeplinks[p0]
        primary_cta = (
            f'<a class="ht-quick-play ht-ott-launch" href="{html.escape(info0["web_url"])}" '
            f'rel="noopener noreferrer" '
            f'data-movie-id="{mid}" data-platform="{html.escape(p0)}" '
            f'data-pkg="{html.escape(info0["package"])}" '
            f'data-tv-url="{html.escape(info0["tv_url"])}" '
            f'data-web="{html.escape(info0["web_url"])}" tabindex="-1">'
            f"Play on {html.escape(p0)}</a>"
        )
    else:
        yt_q = quote_plus(f"{title} {year} {base_lang_label} trailer")
        trailer_href = f"https://www.youtube.com/results?search_query={yt_q}"
        primary_cta = (
            f'<a class="ht-quick-play" href="{html.escape(trailer_href)}" '
            f'rel="noopener noreferrer" tabindex="-1">Watch Trailer</a>'
        )

    cta_row_html = (
        f'<div class="ht-card-cta-row">'
        f"{primary_cta}"
        f'<button type="button" class="ht-info-btn" data-open-movie="{mid}" tabindex="-1" '
        f'aria-label="Details and all OTT options for {html.escape(title)}">Details</button>'
        f"</div>"
    )
    # D-pad mode prompt: a clean "OK · Open & Play on ZEE5" chip shown only while
    # the card is focused (the pointer CTA row is hidden in D-pad modality).
    prompt_label = (
        f"Open &amp; Play on {html.escape(ordered_platforms[0])}"
        if ordered_platforms
        else "View details &amp; trailer"
    )
    prompt_html = (
        f'<span class="ht-prompt" aria-hidden="true">'
        f'<kbd>OK</kbd><span>{prompt_label}</span></span>'
    )

    plats_attr = ",".join(platforms) if platforms else "THEATRICAL"
    moods_attr = ",".join(moods)
    aria_action = (
        f"open directly on {ordered_platforms[0]}"
        if ordered_platforms
        else "view trailer and details"
    )

    return (
        f'<article class="ht-card" tabindex="0" role="button" '
        f'aria-label="{html.escape(title)} ({html.escape(year)}), press OK to {html.escape(aria_action)}" '
        f'data-movie-id="{mid}" data-section="{html.escape(section_key)}" '
        f'data-platforms="{html.escape(plats_attr)}" data-moods="{html.escape(moods_attr)}" '
        f'data-lang="{html.escape(lang_code)}" '
        f'data-dub-lang="{html.escape(dub_lang_attr)}" '
        f'data-is-gem="{is_gem_flag}" '
        f'data-personas="{html.escape(personas_attr)}" '
        f'data-edge="{edge_score}" data-telugu="{telugu_conf}" '
        f'data-is-new="{is_new_flag}" '
        f'data-ott="{html.escape(best_platform)}" '
        f'data-family-safe="{is_family_safe}" data-title-search="{html.escape(_fold_search_text(display_title))}">'
        f"{poster_html}"
        f'<div class="ht-card-body">'
        f'<h3 class="ht-movie-title">{html.escape(display_title)}</h3>'
        f'<div class="ht-meta-row">'
        f'<span class="ht-meta-score">{html.escape(score_txt)}</span>'
        f"<span>{html.escape(year)}</span>"
        f"<span>{html.escape(lang_label)}</span>"
        + (f"<span>{html.escape(genres)}</span>" if genres else "")
        + lang_badge
        + "</div>"
        + (f'<p class="ht-why-line">{html.escape(why_line)}</p>' if why_line else "")
        + f'<div class="ht-ott-row">{ott_chips}</div>'
        f"{cta_row_html}"
        f"{prompt_html}"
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
        cards_html = '<div class="ht-empty">No titles in this rail yet. Try another mood.</div>'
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
        <button type="button" class="ht-viewall-card" data-viewall-rail="{html.escape(rail_id)}" data-viewall-title="{html.escape(title)}" aria-label="View all {len(movies)} titles in {html.escape(title)}">
          <span class="ht-viewall-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/></svg></span>
          <span class="ht-viewall-label">View All</span>
          <span class="ht-viewall-count">{len(movies)} titles</span>
        </button>
      </div>
    </section>"""


def render_html(feeds: dict[str, Any], updated_utc: str | None = None) -> str:
    catalog = _normalize_legacy_feeds(feeds)
    render_day = _resolve_build_day(catalog)
    # Hard global released-only + year >= 2000 hygiene before rendering any card or embedding CATALOG.
    for _bk in ("new_arrivals", "fresh_ott", "nov_spotlight", "edge_of_seat", "social_trending", "classics_2000s", "genre_expansion"):
        if isinstance(catalog.get(_bk), list):
            catalog[_bk] = [m for m in catalog[_bk] if _is_publishable_movie(m, render_day)]
    if isinstance(catalog.get("mood_rails"), dict):
        catalog["mood_rails"] = {
            _mk: [m for m in _mv if _is_publishable_movie(m, render_day)] if isinstance(_mv, list) else _mv
            for _mk, _mv in catalog["mood_rails"].items()
        }
    if isinstance(catalog.get("monthly"), dict):
        catalog["monthly"] = {
            _mk: [m for m in _mv if _is_publishable_movie(m, render_day)] if isinstance(_mv, list) else _mv
            for _mk, _mv in catalog["monthly"].items()
        }
    if catalog.get("hero") and not _is_publishable_movie(catalog["hero"], render_day):
        catalog["hero"] = (catalog.get("fresh_ott") or [None])[0]
    stamp_date = updated_utc or datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    year = int(catalog.get("year") or datetime.now(timezone.utc).year)
    current_month = int(catalog.get("current_month") or datetime.now(timezone.utc).month)
    classifier_engine = str(catalog.get("classifier_engine") or "rules")
    nov_stats = dict(catalog.get("nov_stats") or {})

    # Collect modal metadata dictionary across all movies
    modal_registry: dict[str, dict[str, Any]] = {}

    def _register_list(items: list[dict[str, Any]], section_key: str = "") -> None:
        for item in items:
            if not _is_publishable_movie(item, render_day):
                continue
            mid = str(int(item.get("id") or 0))
            if not mid:
                continue
            if mid not in modal_registry:
                modal_registry[mid] = _serialize_movie_for_modal(item)
            elif (item.get("fan_consensus") or {}).get("score") and not (modal_registry[mid].get("fan_consensus") or {}).get("score"):
                modal_registry[mid]["fan_consensus"] = dict(item["fan_consensus"])
            if section_key:
                cats = modal_registry[mid].setdefault("categories", [])
                if section_key not in cats:
                    cats.append(section_key)

    if catalog.get("hero"):
        _register_list([catalog["hero"]])
    _register_list(catalog.get("new_this_week") or [], "new_this_week")
    _register_list(catalog.get("recent_telugu_dubs") or [], "telugu_dubbed")
    _register_list(catalog.get("new_arrivals") or [], "new_arrivals")
    _register_list(catalog.get("fresh_ott") or [], "fresh_ott")
    _register_list(catalog.get("nov_spotlight") or [], "nov_spotlight")
    _register_list(catalog.get("edge_of_seat") or [], "edge_of_seat")
    _register_list(catalog.get("social_trending") or [], "social_trending")
    _register_list(catalog.get("classics_2000s") or [], "classics_2000s")
    _register_list(catalog.get("genre_expansion") or [], "genre_expansion")
    _register_list(catalog.get("telugu_dubbed_ml") or [], "telugu_dubbed")
    _register_list(catalog.get("telugu_dubbed_ta") or [], "telugu_dubbed")
    _register_list(catalog.get("underrated_gems_te_ml_ta") or [], "underrated_gems")
    for mk_key, m_items in (catalog.get("mood_rails") or {}).items():
        _register_list(m_items, f"mood_{mk_key}")
    for m_key, m_items in (catalog.get("monthly") or {}).items():
        _register_list(m_items, f"month_{m_key}")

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
        h_dls = ensure_movie_deeplinks(hero)
        h_best = str((hero.get("ott_pick") or {}).get("platform") or "")
        h_ordered = (
            [h_best] + [p for p in h_plats if p != h_best]
            if h_best in h_plats
            else h_plats
        )
        if h_ordered:
            hp = h_ordered[0]
            h_info = h_dls[hp]
            hero_cta = (
                f'<a class="ht-btn ht-btn--primary ht-ott-launch" id="ht-hero-play-btn" '
                f'href="{html.escape(h_info["web_url"])}" rel="noopener noreferrer" '
                f'data-movie-id="{h_id}" data-platform="{html.escape(hp)}" '
                f'data-pkg="{html.escape(h_info["package"])}" '
                f'data-tv-url="{html.escape(h_info["tv_url"])}" '
                f'data-web="{html.escape(h_info["web_url"])}">Play on {html.escape(hp)}</a>'
            )
        else:
            h_yt_q = quote_plus(f"{h_title} {h_year} Telugu trailer")
            hero_cta = (
                f'<a class="ht-btn ht-btn--primary" id="ht-hero-play-btn" '
                f'href="https://www.youtube.com/results?search_query={html.escape(h_yt_q)}" '
                f'rel="noopener noreferrer" '
                f'data-movie-id="{h_id}">Watch Trailer</a>'
            )

        hero_style = (
            f'style="--hero-bg: url(\'{html.escape(h_bg)}\');"' if h_bg else ""
        )
        h_telugu_conf = int(hero.get("telugu_conf") or 90)
        h_lang_label = (
            "Telugu Original"
            if h_telugu_conf >= 50
            else ("Telugu (Dub)" if hero.get("is_dub") else "Dub / Non-Telugu")
        )
        hero_html = f"""
    <section class="ht-hero" id="ht-hero-banner" {hero_style}>
      <div class="ht-hero-content">
        <div class="ht-hero-eyebrow">
          <span>Spotlight · {int(h_social.get("match_pct") or 92)}% match</span>
          <span class="ht-hero-badge">{html.escape(str(h_social.get("badge") or "Trending on OTT"))}</span>
        </div>
        <h2 class="ht-hero-title" id="ht-hero-title">{html.escape(h_title)}</h2>
        <div class="ht-hero-meta" id="ht-hero-meta">
          <span class="ht-meta-score">★ {float(hero.get("vote_average") or 7.4):.1f}</span>
          <span>{html.escape(h_year)}</span>
          <span>{html.escape(h_lang_label)}</span>
          <span>{html.escape(" · ".join(h_plats) if h_plats else "India OTT")}</span>
        </div>
        <p class="ht-hero-overview" id="ht-hero-overview">{html.escape(h_overview)}</p>
        <div class="ht-hero-actions" data-tv-row="controls">
          {hero_cta}
          <button type="button" class="ht-btn ht-btn--secondary" id="ht-hero-more-btn" data-open-movie="{h_id}">Details</button>
        </div>
      </div>
    </section>"""
    else:
        hero_html = ""

    # Animated mood/genre menu. Every entry carries its accent colour + glyph so both the
    # CSS spring menu and the react-three-fiber crystal row can animate off the same data.
    menu_entries: list[dict[str, str]] = [
        {
            "key": "ALL",
            "label": "All Telugu",
            "color": "#9aa4ff",
            "icon": (
                '<path d="M4 12h16M12 4v16" stroke="currentColor" stroke-width="2" '
                'stroke-linecap="round"/><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/>'
            ),
        },
        {
            "key": "comedy",
            "label": MOOD_CONFIG["comedy"]["label"],
            "color": "#ffc44d",
            "icon": (
                '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/>'
                '<path d="M8 14.5s1.5 2 4 2 4-2 4-2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
                '<path d="M9 9.5h.01M15 9.5h.01" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>'
            ),
        },
        {
            "key": "thriller",
            "label": MOOD_CONFIG["thriller"]["label"],
            "color": "#ff6b57",
            "icon": (
                '<path d="M12 3l7 4v5c0 4.4-3 8-7 9-4-1-7-4.6-7-9V7l7-4z" stroke="currentColor" stroke-width="2" '
                'stroke-linejoin="round"/><path d="M12 9v4M12 15.5h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
            ),
        },
        {
            "key": "edge_of_seat",
            "label": MOOD_CONFIG["edge_of_seat"]["label"],
            "color": "#ff2d6f",
            "icon": (
                '<path d="M13 2L5 13h6l-1 9 9-12h-6l0-8z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
            ),
        },
        {
            "key": "adventure",
            "label": MOOD_CONFIG["adventure"]["label"],
            "color": "#ff8a3d",
            "icon": (
                '<path d="M12 3c4 2 6 6 6 10l-6 8-6-8c0-4 2-8 6-10z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
                '<circle cx="12" cy="10" r="2.2" stroke="currentColor" stroke-width="2"/>'
            ),
        },
        {
            "key": "romance",
            "label": MOOD_CONFIG["romance"]["label"],
            "color": "#ff7ab8",
            "icon": (
                '<path d="M12 20s-7-4.4-7-9.3C5 7.9 7.2 6 9.6 6c1.5 0 2.4.8 2.4 1.8C12 6.8 12.9 6 14.4 6 16.8 6 19 7.9 19 10.7 19 15.6 12 20 12 20z" '
                'stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
            ),
        },
        {
            "key": "family",
            "label": MOOD_CONFIG["family"]["label"],
            "color": "#4dd6a1",
            "icon": (
                '<path d="M4 11l8-6 8 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
                '<path d="M6.5 10.5V20h11v-9.5" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
            ),
        },
        {
            "key": "horror",
            "label": MOOD_CONFIG["horror"]["label"],
            "color": "#9d6bff",
            "icon": (
                '<path d="M5 20V11a7 7 0 0114 0v9l-2.4-1.6L14.2 20 12 18.4 9.8 20l-2.4-1.6L5 20z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
                '<path d="M9.5 11h.01M14.5 11h.01" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>'
            ),
        },
        {
            "key": "classics_2000s",
            "label": "2000s Classics",
            "color": "#e0b25c",
            "icon": (
                '<rect x="3.5" y="5.5" width="17" height="13" rx="2" stroke="currentColor" stroke-width="2"/>'
                '<path d="M8 5.5v13M16 5.5v13M3.5 12h17" stroke="currentColor" stroke-width="1.6"/>'
            ),
        },
        {
            "key": "library",
            "label": "My Library",
            "color": "#a3e635",
            "icon": (
                '<path d="M7 4.5h10a1 1 0 011 1V20l-6-4.2L6 20V5.5a1 1 0 011-1z" stroke="currentColor" '
                'stroke-width="2" stroke-linejoin="round"/>'
            ),
        },
        {
            "key": "monthly_only",
            "label": f"Monthly ({MONTH_NAMES[current_month][:3]})",
            "color": "#43c6ff",
            "icon": (
                '<rect x="3.5" y="5" width="17" height="15" rx="2" stroke="currentColor" stroke-width="2"/>'
                '<path d="M3.5 9.5h17M8 3.5v3M16 3.5v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
            ),
        },
    ]
    # Single source of truth for mood colours (menu, aurora, chips, poster fallbacks)
    for _entry in menu_entries:
        _entry["color"] = MOOD_ACCENTS.get(_entry["key"], _entry["color"])

    mood_buttons: list[str] = []
    for idx, entry in enumerate(menu_entries):
        active = " is-active" if idx == 0 else ""
        selected = "true" if idx == 0 else "false"
        # Ofcom finding: number keys 1-9 are the most successful remote pattern
        # for older/novice viewers — badge the first 9 mood pills with their key.
        key_badge = (
            f'<span class="ht-key-badge" aria-hidden="true">{idx + 1}</span>'
            if idx < 9
            else ""
        )
        pill_icon = entry["icon"].replace('stroke-width="2"', 'stroke-width="1.5"').replace('stroke-width="2.4"', 'stroke-width="1.8"')
        mood_buttons.append(
            f'<button type="button" class="ht-mood-pill{active}" '
            f'style="--pill-color: var(--mood-{html.escape(entry["key"])})" '
            f'data-mood-filter="{html.escape(entry["key"])}" data-mood-color="{html.escape(entry["color"])}" '
            f'data-mood-index="{idx}" data-mood-hotkey="{idx + 1 if idx < 9 else ""}" role="tab" aria-selected="{selected}">'
            f'<span class="ht-pill-glyph" aria-hidden="true">'
            f'<svg width="18" height="18" viewBox="0 0 24 24" fill="none">{pill_icon}</svg></span>'
            f'<span class="ht-pill-label">{html.escape(entry["label"])}</span>'
            f'<span class="ht-pill-count" aria-hidden="true"></span>'
            f'{key_badge}'
            f'<span class="ht-pill-spark" aria-hidden="true"></span>'
            f"</button>"
        )

    # Platform filter buttons + Family Safe profile toggle (keeps Family (Telugu Focus) & My Taste accessible!)
    # data-platform is stamped on each pill so injectOttIcon draws the brand logo.
    # A pill only renders when the catalog actually carries the platform on a
    # rendered rail/monthly card in the default view (a platform appearing only on
    # unrendered genre_expansion entries must never lead to an empty grid).
    _rail_rendered_cats = {
        "new_this_week", "new_arrivals", "fresh_ott", "nov_spotlight", "edge_of_seat",
        "social_trending", "classics_2000s",
    } | {f"mood_{mk}" for mk in (catalog.get("mood_rails") or {})} | {
        f"month_{mk}" for mk in (catalog.get("monthly") or {})
    }
    te_entries = [
        entry for entry in modal_registry.values()
        if str(entry.get("lang_code") or "te").lower() == "te"
        and any(c in _rail_rendered_cats for c in (entry.get("categories") or []))
    ]
    pill_source = te_entries if te_entries else list(modal_registry.values())
    catalog_platforms = {
        p for entry in pill_source for p in (entry.get("platforms") or [])
    }
    plat_buttons = [
        '<button type="button" class="ht-chip is-active" data-filter-plat="ALL">All OTTs</button>'
    ]
    for plat in OTT_PLATFORMS:
        if plat not in catalog_platforms:
            continue
        plat_buttons.append(
            f'<button type="button" class="ht-chip" data-filter-plat="{html.escape(plat)}" '
            f'data-platform="{html.escape(plat)}" aria-label="Filter {html.escape(plat)} titles">{html.escape(plat)}</button>'
        )

    # First rail on Home page: New This Week & Today (OTT-verified Telugu + Telugu-dubbed)
    ntw_items = list(catalog.get("new_this_week") or [])
    ntw_window = catalog.get("new_this_week_window") or {}
    ntw_today_cnt = int(ntw_window.get("today_count") or 0)
    ntw_dub_cnt = int(ntw_window.get("dubbed_count") or 0)
    ntw_fallback = bool(catalog.get("new_this_week_fallback"))
    if ntw_items:
        ntw_sub_parts = []
        if ntw_today_cnt:
            ntw_sub_parts.append(f"{ntw_today_cnt} new today")
        ntw_sub_parts.append(
            "Latest Telugu & dubbed movies streaming now"
            if ntw_fallback or not ntw_today_cnt
            else "Streaming now across your OTT apps"
        )
        if ntw_dub_cnt:
            ntw_sub_parts.append(f"{ntw_dub_cnt} Telugu dubbed")
        ntw_cards = "\n".join(_render_card(m, "new_this_week") for m in ntw_items)
        new_this_week_html = f"""
      <section class="ht-rail-section" id="section-new_this_week" data-mood-section="ALL" data-new-this-week="1" data-ntw-fallback="{'1' if ntw_fallback else '0'}">
        <div class="ht-rail-header">
          <div>
            <h2>New This Week · Telugu &amp; Dubbed</h2>
            <p class="ht-rail-sub" id="ht-new-this-week-sub">{" · ".join(ntw_sub_parts)}</p>
          </div>
          <div class="ht-rail-paddles" aria-hidden="true">
            <button type="button" class="ht-paddle" data-rail-scroll="-1" data-target-rail="rail-new_this_week" tabindex="-1" title="Scroll left"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
            <button type="button" class="ht-paddle" data-rail-scroll="1" data-target-rail="rail-new_this_week" tabindex="-1" title="Scroll right"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          </div>
        </div>
        <div class="ht-rail" id="rail-new_this_week" data-tv-row="rail">
          {ntw_cards}
        </div>
      </section>"""
    else:
        new_this_week_html = ""

    # "Just Added" is rebuilt by finalize_catalog; legacy/unit-test fixtures that
    # skip finalize still get the rail from their freshest titles.
    just_added = list(catalog.get("new_arrivals") or [])
    if not just_added:
        just_added = rank_rail(
            [m for m in (catalog.get("fresh_ott") or []) if is_new(m.get("release_date"))],
            24,
        ) or list(catalog.get("fresh_ott") or [])[:12]

    # Rails HTML
    rails_parts: list[str] = [
        _render_rail_section(
            "new_arrivals",
            "Just Added · New This Week",
            "Recently added releases streaming now across your OTT apps",
            just_added,
            mood_tag="ALL",
        ),
        _render_rail_section(
            "fresh_ott",
            "New Telugu OTT Releases",
            "Streaming now across your OTT apps",
            catalog.get("fresh_ott") or [],
            mood_tag="ALL",
        ),
        _render_rail_section(
            "nov_spotlight",
            f"{MONTH_NAMES[current_month]} {year} Spotlight: Streaming Now & In Theatres",
            f"{MONTH_NAMES[current_month]} {year} releases, "
            f"{len([m for m in (catalog.get('nov_spotlight') or []) if m.get('platforms')])} streaming today",
            catalog.get("nov_spotlight") or [],
            mood_tag="ALL",
        ),
        _render_rail_section(
            "social_trending",
            "Trending on X, Instagram Reels & r/tollywood",
            "Telugu word-of-mouth from X, Instagram and Reddit",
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

    # Hidden Gems: high Bayesian quality, modest popularity, outside the Just
    # Added window. JustWatch's power-user lane — titles the hype passed by,
    # for viewers who have already seen the popular ones. The popularity cap
    # is the pool's 60th percentile so the gate scales with the catalog, and
    # the rail interleaves te/hi/en (Telugu first) so it stays populated under
    # any language filter, mirroring the Just Added rail.
    gem_pool: list[dict[str, Any]] = []
    gem_seen: set[int] = set()
    for source in ("fresh_ott", "classics_2000s", "nov_spotlight", "social_trending", "genre_expansion"):
        for m in catalog.get(source) or []:
            mid = int(m.get("id") or 0)
            if mid and mid not in gem_seen:
                gem_seen.add(mid)
                gem_pool.append(m)

    def _gem_lang_bucket(m: dict[str, Any]) -> str:
        lang = str(m.get("original_language") or "te").lower()
        if int(m.get("telugu_conf") or 0) >= 50:
            return "te"
        if lang == "hi" and not m.get("is_dub"):
            return "hi"
        if lang == "en" and not m.get("is_dub"):
            return "en"
        return ""

    pop_values = sorted(float(m.get("popularity") or 0.0) for m in gem_pool)
    gem_cap = pop_values[int(len(pop_values) * 0.6)] if pop_values else 0.0
    hidden_gems = interleave_rail_by_language(
        [m for m in gem_pool if is_hidden_gem(m, gem_cap, today=catalog.get("new_arrivals_day") or render_day)],
        18,
        bucket_fn=_gem_lang_bucket,
        dedupe_lead_words=True,
    )
    if len(hidden_gems) >= 8:
        rails_parts.append(
            _render_rail_section(
                "hidden_gems",
                "Hidden Gems · Big Quality, Little Noise",
                "Top-rated titles the hype passed by",
                hidden_gems,
                mood_tag="ALL",
            )
        )

    # Special Section 1: Malayalam & Tamil Movies Dubbed in Telugu (persona & taste ranked)
    dub_ml = list(catalog.get("telugu_dubbed_ml") or [])
    dub_ta = list(catalog.get("telugu_dubbed_ta") or [])
    dub_interleaved: list[dict[str, Any]] = []
    dub_seen: set[int] = set()
    for i in range(max(len(dub_ml), len(dub_ta), 0)):
        for bucket in (dub_ml, dub_ta):
            if i < len(bucket):
                cand = bucket[i]
                cid = int(cand.get("id") or 0)
                if cid and cid not in dub_seen:
                    dub_seen.add(cid)
                    dub_interleaved.append(cand)
    if dub_interleaved:
        dub_cards = "\n".join(_render_card(m, "telugu_dubbed") for m in dub_interleaved)
        rails_parts.append(f"""
    <section class="ht-rail-section" id="section-telugu_dubbed" data-mood-section="ALL" data-special-rail="telugu_dubbed">
      <div class="ht-rail-header">
        <div>
          <h2>Telugu-Dubbed Hits · Malayalam &amp; Tamil</h2>
          <p class="ht-rail-sub">Reddit-loved Malayalam &amp; Tamil films dubbed in Telugu — ranked for your taste profile</p>
        </div>
        <div class="ht-rail-paddles" aria-hidden="true">
          <button type="button" class="ht-paddle" data-rail-scroll="-1" data-target-rail="rail-telugu_dubbed" tabindex="-1" title="Scroll left"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" class="ht-paddle" data-rail-scroll="1" data-target-rail="rail-telugu_dubbed" tabindex="-1" title="Scroll right"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
      <div class="ht-subfilter-bar" role="group" aria-label="Filter Telugu-dubbed movies by original language">
        <button type="button" class="ht-subfilter-chip is-active" data-subfilter-rail="rail-telugu_dubbed" data-subfilter-lang="ALL">All Dubs ({len(dub_interleaved)})</button>
        <button type="button" class="ht-subfilter-chip" data-subfilter-rail="rail-telugu_dubbed" data-subfilter-lang="ml">Malayalam → Telugu ({len(dub_ml)})</button>
        <button type="button" class="ht-subfilter-chip" data-subfilter-rail="rail-telugu_dubbed" data-subfilter-lang="ta">Tamil → Telugu ({len(dub_ta)})</button>
      </div>
      <div class="ht-rail" id="rail-telugu_dubbed" data-tv-row="rail">
        {dub_cards}
        <button type="button" class="ht-viewall-card" data-viewall-rail="telugu_dubbed" data-viewall-title="Telugu-Dubbed Hits · Malayalam &amp; Tamil" aria-label="View all {len(dub_interleaved)} Telugu-dubbed titles">
          <span class="ht-viewall-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/></svg></span>
          <span class="ht-viewall-label">View All</span>
          <span class="ht-viewall-count">{len(dub_interleaved)} titles</span>
        </button>
      </div>
    </section>""")

    # Special Section 2: Underrated Gems across Telugu, Malayalam & Tamil
    ug_items = list(catalog.get("underrated_gems_te_ml_ta") or [])
    if ug_items:
        ug_te = sum(1 for m in ug_items if str(m.get("original_language") or "").lower() == "te")
        ug_ml = sum(1 for m in ug_items if str(m.get("original_language") or "").lower() == "ml")
        ug_ta = sum(1 for m in ug_items if str(m.get("original_language") or "").lower() == "ta")
        ug_cards = "\n".join(_render_card(m, "underrated_gems") for m in ug_items)
        rails_parts.append(f"""
    <section class="ht-rail-section" id="section-underrated_gems" data-mood-section="ALL" data-special-rail="underrated_gems">
      <div class="ht-rail-header">
        <div>
          <h2>Underrated Gems · Telugu, Malayalam &amp; Tamil</h2>
          <p class="ht-rail-sub">Sleeper hits from r/tollywood, r/MalayalamMovies &amp; r/kollywood with verified OTT links</p>
        </div>
        <div class="ht-rail-paddles" aria-hidden="true">
          <button type="button" class="ht-paddle" data-rail-scroll="-1" data-target-rail="rail-underrated_gems" tabindex="-1" title="Scroll left"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
          <button type="button" class="ht-paddle" data-rail-scroll="1" data-target-rail="rail-underrated_gems" tabindex="-1" title="Scroll right"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        </div>
      </div>
      <div class="ht-subfilter-bar" role="group" aria-label="Filter underrated gems by language">
        <button type="button" class="ht-subfilter-chip is-active" data-subfilter-rail="rail-underrated_gems" data-subfilter-lang="ALL">All 3 Languages ({len(ug_items)})</button>
        <button type="button" class="ht-subfilter-chip" data-subfilter-rail="rail-underrated_gems" data-subfilter-lang="te">Telugu ({ug_te})</button>
        <button type="button" class="ht-subfilter-chip" data-subfilter-rail="rail-underrated_gems" data-subfilter-lang="ml">Malayalam ({ug_ml})</button>
        <button type="button" class="ht-subfilter-chip" data-subfilter-rail="rail-underrated_gems" data-subfilter-lang="ta">Tamil ({ug_ta})</button>
      </div>
      <div class="ht-rail" id="rail-underrated_gems" data-tv-row="rail">
        {ug_cards}
        <button type="button" class="ht-viewall-card" data-viewall-rail="underrated_gems" data-viewall-title="Underrated Gems · Telugu, Malayalam &amp; Tamil" aria-label="View all {len(ug_items)} underrated gems">
          <span class="ht-viewall-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/></svg></span>
          <span class="ht-viewall-label">View All</span>
          <span class="ht-viewall-count">{len(ug_items)} titles</span>
        </button>
      </div>
    </section>""")

    rails_parts.append(
        _render_rail_section(
            "classics_2000s",
            "2000s Golden Telugu Classics (2000 to 2009)",
            "Evergreen 2000s hits and comfort rewatches",
            catalog.get("classics_2000s") or [],
            mood_tag="classics_2000s",
        )
    )

    # My Library: populated on the TV from the local watch list (the build cannot know
    # it), plus taste-based recommendations the classifier computes from that list.
    rails_parts.append(f"""
    <section class="ht-rail-section ht-library-section" id="section-my_library" data-mood-section="library" hidden>
      <div class="ht-rail-header">
        <div>
          <h2>Your Library</h2>
          <p class="ht-rail-sub">Titles you marked watched on this TV</p>
        </div>
      </div>
      <div class="ht-rail" id="rail-my_library" data-tv-row="rail"><div class="ht-empty">Nothing watched yet. Press OK on a title, then Mark Watched.</div></div>
      <div class="ht-rail-header ht-library-subhead" id="ht-foryou-head" hidden>
        <div>
          <h2>Recommended for your taste</h2>
          <p class="ht-rail-sub" id="ht-foryou-sub"></p>
        </div>
      </div>
      <div class="ht-rail" id="rail-for_you" data-tv-row="rail"></div>
    </section>""")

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
        active_cls = " is-active is-live" if is_cur else ""
        hidden_attr = "" if is_cur else " hidden"

        month_tabs_html.append(
            f'<button type="button" class="ht-month-tab{active_cls}" '
            f'data-month-tab="{m_num}" aria-selected="{"true" if is_cur else "false"}">'
            + ('<span class="ht-live-dot" aria-hidden="true"></span>' if is_cur else "")
            + f'{html.escape(MONTH_NAMES[m_num][:3])} {year}{html.escape(badge_suffix)} '
            f'<span class="ht-month-count">{len(m_items)}</span></button>'
        )

        if m_items:
            m_cards = "\n".join(_render_card(item, f"month_{m_num}") for item in m_items)
        else:
            m_cards = f'<div class="ht-empty">No {html.escape(MONTH_NAMES[m_num])} {year} releases yet.</div>'

        month_viewall = (
            f'<button type="button" class="ht-viewall-card" data-viewall-rail="month_{m_num}" '
            f'data-viewall-title="{html.escape(MONTH_NAMES[m_num])} {year} Releases" '
            f'aria-label="View all {len(m_items)} titles in {html.escape(MONTH_NAMES[m_num])} {year}">'
            f'<span class="ht-viewall-icon" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" stroke="currentColor" stroke-width="1.5"/></svg></span>'
            f'<span class="ht-viewall-label">View All</span>'
            f'<span class="ht-viewall-count">{len(m_items)} titles</span>'
            f'</button>'
        )

        month_panels_html.append(
            f'<div class="ht-monthly-grid" data-month-panel="{m_num}" data-tv-row="grid"{hidden_attr}>{m_cards}\n{month_viewall}</div>'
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

    # Escape `</` and `<!--` inside JSON so `<script type="application/json">` cannot
    # be prematurely closed or dropped into a script-data-escaped state.
    def _script_safe(blob: str) -> str:
        return blob.replace("</", "<\\/").replace("<!--", "<\\!--")

    safe_json_blob = _script_safe(json.dumps(modal_registry, ensure_ascii=False))
    safe_model_blob = _script_safe(json.dumps(catalog.get("classifier_model") or {}, ensure_ascii=False))
    safe_menu_blob = _script_safe(
        json.dumps(
            [
                {"key": e["key"], "label": e["label"], "color": e["color"]}
                for e in menu_entries
            ],
            ensure_ascii=False,
        )
    )

    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="Home Theatre AI: Netflix-style Telugu OTT cinema hub with smooth TV D-pad navigation, moods, monthly releases, and 2000s classics.">
  <link rel="icon" type="image/svg+xml" href="logo.svg">
  <title>Home Theatre AI · Telugu Cinema TV</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet" media="print" onload="this.media='all'">
  <noscript><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet"></noscript>
  <!-- 3D genre menu (react-three-fiber). Ignored by WebViews that predate import maps,
       in which case the CSS spring menu still animates on its own. -->
  <script type="importmap">
  {{"imports": {{
    "react": "https://esm.sh/react@19",
    "react-dom": "https://esm.sh/react-dom@19",
    "react/jsx-runtime": "https://esm.sh/react@19/jsx-runtime",
    "three": "https://esm.sh/three@0.169.0",
    "@react-three/fiber": "https://esm.sh/@react-three/fiber@9?external=react,react-dom,three"
  }}}}
  </script>
  <style>
/* Hallmark · shape: app screen · genre: atmospheric · theme: Matinee Charcoal & Vermilion
 * axes: dark/grotesk-sans/warm · posture: committed · signature: left rail + hero billboard + D-pad OTT rails
 * built: the project · refresh: UI/UX Pro Max insights + Hallmark Floor/Reflex sweep
 * pre-emit critique: P5 H5 E5 S4 R5 V4 · weakest: S, off-4px spacing, glass blur chrome,
 * duplicate sticky rule, and missing skip-link/selection tokens; snapped to 4px rhythm,
 * switched chrome to solid elevated surfaces, added skip link and mobile scroll-padding-bottom
 * waive 10b · the topbar fold changes outer height · scroll state, not an entrance
 * waive 58 · word count (movie catalog) · app screen of data rails, not marketing copy
 * waive F7 · container repeats (rail system) · one chrome recipe per role across TV rails
 * waive 19 · "world-class", "Game Changer", "John Doe" are verbatim TMDB catalog entries
 * waive F2 · "Ante... Sundaraniki!" is the film's real TMDB title
 * waive 63 · "LGBT - A Legal Battle" is the film's real TMDB title, dash and all
 * copy: verbatim for the catalog · real TMDB titles and overviews preserved as found
 * dropped none · kept every link, field, handler, id and test hook
 */
:root {{
  color-scheme: dark;
  /* Palette system: Matinee Charcoal & Vermilion (warm espresso neutral ramp
     + ticket-stub ivory ink + Cinema Vermilion accent + brass star semantic) */
  --bg-canvas: #131210;
  --bg-elevated: #181613;
  --bg-card: #1b1916;
  --bg-card-hover: #25221d;
  --bg-glass: rgba(19, 18, 16, 0.94);
  --ink-primary: #f0ebe1;
  --ink-secondary: #b5ada0;
  --ink-muted: #8f877b;
  --line-subtle: rgba(240, 235, 225, 0.08);
  --line-strong: rgba(240, 235, 225, 0.18);
  --accent-cinema: #e66c49;
  --accent-cinema-hover: #ee7e5e;
  --accent-gold: #c9a461;
  --accent-match: #63b58b;
  --ink-on-gold: #120d0b;
  --paper-bright-hover: #f7f3eb;
  --ring-inset: rgba(240, 235, 225, 0.14);
  --ink-a14: rgba(19, 18, 16, 0.14);
  --ink-a25: rgba(19, 18, 16, 0.25);
  --gold-a14: rgba(230, 108, 73, 0.14);
  --gold-a35: rgba(230, 108, 73, 0.36);
  --focus-ring: #f2d08a;
  --paper-bright: #f0ebe1;
  --edge-fade: #000000;
  --bg-deep: #0e0d0b;
  --bg-deep-2: #131210;
  --bg-nav: #181613;
  --bg-hero-fallback: #1f1c18;
  --glow-cinema: transparent;
  --glow-gold: transparent;
  --focus-halo: rgba(242, 208, 138, 0.24);
  --focus-shadow: rgba(0, 0, 0, 0.72);
  --glass-header: rgba(19, 18, 16, 0.94);
  --glass-dock: rgba(24, 22, 19, 0.88);
  --scrim-modal: rgba(10, 9, 8, 0.86);
  --scrim-96: rgba(14, 13, 11, 0.96);
  --scrim-95: rgba(14, 13, 11, 0.95);
  --scrim-84: rgba(14, 13, 11, 0.84);
  --scrim-82: rgba(14, 13, 11, 0.82);
  --scrim-32: rgba(14, 13, 11, 0.32);
  --scrim-black-32: rgba(0, 0, 0, 0.32);
  --paper-a06: rgba(240, 235, 225, 0.06);
  --paper-a09: rgba(240, 235, 225, 0.09);
  --paper-a10: rgba(240, 235, 225, 0.10);
  --paper-a12: rgba(240, 235, 225, 0.12);
  --paper-a14: rgba(240, 235, 225, 0.14);
  --paper-a22: rgba(240, 235, 225, 0.20);
  --paper-a24: rgba(240, 235, 225, 0.24);
  --pulse-a45: rgba(230, 108, 73, 0.42);
  --pulse-a16: rgba(230, 108, 73, 0.14);
  --match-a45: rgba(99, 181, 139, 0.42);
  --gold-a12: rgba(201, 164, 97, 0.12);
  --radius-sm: 6px;
  --radius-md: 8px;
  --radius-lg: 12px;
  --radius-pill: 8px;
  /* Cross-device multi-ratio safe-area & target-size tokens (v3.0 manual) */
  --tv-safe-x: clamp(48px, 4.2vw, 80px);
  --tv-safe-y: clamp(28px, 4.2vh, 60px);
  --stage-max-width: 1960px;
  --touch-min-target: 44px;
  --pointer-min-target: 24px;
  --duration-fast-min: 120ms;
  --duration-fast: 160ms;
  --duration-fast-max: 180ms;
  --duration-medium-min: 240ms;
  --duration-medium: 320ms;
  --duration-medium-max: 400ms;
  --duration-exit: var(--duration-fast);
  --ease-standard: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-entrance: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-move: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-exit: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-glide: var(--ease-standard);
  --card-w: 340px;
  --gutter: 48px;
  --font-sans: "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace;
  /* Quiet desaturated matinee pigments for mood tags (zero neon) */
  --mood-all: #c9a461;
  --mood-comedy: #d99d52;
  --mood-thriller: #d96b57;
  --mood-edge_of_seat: #e66c49;
  --mood-adventure: #cf7c48;
  --mood-romance: #c77d8a;
  --mood-family: #63b58b;
  --mood-horror: #9b88b5;
  --mood-classics_2000s: #b89c6a;
  --mood-library: #8fa876;
  --mood-monthly_only: #6ca1b0;
  --mood-fallback: #c9a461;
  --accent-rose: #c77d8a;
  --accent-amber: #d99d52;
  --accent-ember: #cf7c48;
  --accent-magenta: #e66c49;
  --accent-mauve: #9b88b5;
  --accent-lime: #8fa876;
  --ink-on-accent: #120d0b;
  --ink-on-match: #0e1a14;
  --paper-scan: #f7f3eb;
  --key-gold: #f2d08a;  --gold-a16: rgba(242, 208, 138, 0.16);
  --gold-a45: rgba(242, 208, 138, 0.45);
  --gold-a55: rgba(242, 208, 138, 0.55);
  --amber-a16: rgba(217, 157, 82, 0.16);
  --amber-a40: rgba(217, 157, 82, 0.40);
  --rose-a45: rgba(199, 125, 138, 0.42);
  --magenta-a50: rgba(230, 108, 73, 0.45);
  --match-glow: transparent;
  --scrim-poster: rgba(12, 11, 9, 0.84);
  --scrim-ai-head: rgba(14, 13, 11, 0.65);
  --scrim-ai-badge: rgba(14, 13, 11, 0.72);
  --scrim-prompt: rgba(14, 13, 11, 0.94);
  --scrim-dock: rgba(14, 13, 11, 0.94);
  --scrim-toast: rgba(24, 22, 19, 0.96);
  --scrim-tv-solid: rgba(14, 13, 11, 0.97);
  --shadow-dock: rgba(0, 0, 0, 0.60);
  --shadow-tv-focus: rgba(0, 0, 0, 0.85);
  --shadow-poster-text: rgba(0, 0, 0, 0.60);
  --shadow-drawer: rgba(0, 0, 0, 0.55);
  --scrim-backdrop: rgba(10, 9, 8, 0.62);
  --scrim-backdrop-strong: rgba(10, 9, 8, 0.76);
  --scrollbar-thumb: #3f3a33;
}}
*, *::before, *::after {{ box-sizing: border-box; }}
html {{
  overflow-x: clip;
  overflow-anchor: none;
  scroll-padding-top: 192px;
  background: var(--bg-canvas);
  color: var(--ink-primary);
  font-family: var(--font-sans);
  font-size: 24px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
  scrollbar-color: var(--scrollbar-thumb) var(--bg-canvas);
}}
::selection {{ background: var(--gold-a35); color: var(--ink-primary); }}
input, textarea, select {{ caret-color: var(--accent-cinema); }}
.ht-skip-link {{
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 200;
  padding: 12px 16px;
  background: var(--bg-elevated);
  color: var(--ink-primary);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
  font-size: 0.9rem;
  font-weight: 600;
  text-decoration: none;
  transform: translateY(-200%);
}}
.ht-skip-link:focus-visible {{
  transform: translateY(0);
  outline: 3px solid var(--focus-ring) !important;
  outline-offset: 2px;
}}
button, a, select, summary, [role="button"] {{ touch-action: manipulation; }}
.ht-match-pill, .ht-month-count, .ht-stat-chip strong, .ht-taste-home-count, .ht-viewall-count {{
  font-variant-numeric: tabular-nums;
}}
.ht-hero-title, .ht-modal-title, .ht-pair-title, .ht-viewall-head h2, .ht-taste-home-head h2 {{
  text-wrap: balance;
  overflow-wrap: break-word;
  min-width: 0;
}}
@media (min-width: 1600px) {{
  :root {{ --card-w: 340px; }}
  html {{ font-size: 21px; }}
}}
body {{
  margin: 0;
  overflow-x: clip;
  background: var(--bg-canvas);
  padding-bottom: 72px;
}}
[hidden] {{ display: none !important; }}
/* Gate 26b: a consistent dead state — opacity alone is never the whole story */
button:disabled, input:disabled, a[aria-disabled="true"] {{
  opacity: 0.55;
  cursor: not-allowed;
}}
button:disabled *, input:disabled * {{ pointer-events: none; }}

/* High-visibility 10-foot TV D-pad focus ring (zero layout shift, GPU composited) */
:focus {{ outline: none; }}
:focus-visible, .is-tv-focused {{
  outline: 3px solid var(--accent-cinema) !important;
  outline-offset: 2px;
  box-shadow: 0 0 0 2px var(--bg-canvas) !important;
}}

/* Sticky Cinema Navigation Header */
.ht-header {{
  z-index: 40;
  background: var(--bg-deep);
  border-bottom: 1px solid var(--line-subtle);
  padding: 12px var(--gutter);
}}
.ht-topbar {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  transition: none;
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
  padding: 4px 12px;
  background: var(--accent-cinema);
  color: var(--ink-on-accent);
  font-weight: 600;
  font-size: 0.82rem;
  letter-spacing: 0;
  border-radius: var(--radius-sm);
}}
h1 {{
  margin: 0;
  text-wrap: balance;
  font-size: 1.5rem;
  font-weight: 500;
  letter-spacing: -0.02em;
}}
.ht-header-meta {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  font-size: 0.82rem;
  color: var(--ink-secondary);
}}
.ht-remote-hint {{
  padding: 4px 12px;
  border-radius: var(--radius-pill);
  background: var(--bg-elevated);
  border: 1px solid var(--line-subtle);
  color: var(--ink-secondary);
}}
.ht-updated {{
  color: var(--ink-muted);
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-variant-numeric: tabular-nums;
}}
.ht-credit {{
  color: var(--ink-muted);
  font-size: 0.76rem;
}}
.ht-credit strong {{ color: var(--ink-secondary); font-weight: 500; }}
.ht-footer {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px var(--gutter) 40px;
  color: var(--ink-secondary);
  font-size: 0.86rem;
  text-align: center;
}}
.ht-footer-credit strong {{ color: var(--accent-gold); font-weight: 600; }}
.ht-footer-sep {{ color: var(--ink-muted); }}
/* 720p living-room TVs: drop header chrome, the rails are the product */
@media (max-width: 1350px) and (min-width: 761px) {{
  html:not(.is-tv) .ht-remote-hint {{ display: none; }}
  html:not(.is-tv) .ht-updated {{ border: none; background: transparent; padding-inline: 0; }}
}}
/* Calibrated TV panels: fold the metadata chrome so the brand row stays one line */
html.is-tv .ht-updated {{ display: none; }}

/* Horizontal Scrollable Mood, Dock & Filter Bars (TV & Touch friendly) */
.ht-dock, .ht-mood-bar, .ht-filter-bar {{
  position: relative;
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
.ht-filter-bar {{ margin-top: 8px; }}
.ht-filter-bar .ht-chip, .ht-filter-bar .ht-profile-btn {{ font-size: 1.08rem; padding: 12px 24px; min-height: 48px; }}

.ht-dock-btn, .ht-mood-pill, .ht-chip, .ht-profile-btn {{
  flex: 0 0 auto;
  cursor: pointer;
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font: inherit;
  font-size: 0.88rem;
  font-weight: 500;
  padding: 8px 16px;
  min-height: 44px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated);
  color: var(--ink-secondary);
  border: 1px solid var(--line-subtle);
  transition: transform 160ms var(--ease-glide), background-color 160ms var(--ease-glide), color 160ms var(--ease-glide), border-color 160ms var(--ease-glide);
}}
.ht-lang-select {{
  flex: 0 0 auto;
  cursor: pointer;
  font: inherit;
  font-size: 0.95rem;
  font-weight: 500;
  padding: 8px 16px;
  min-height: 48px;
  border-radius: var(--radius-md);
  background: var(--bg-card);
  color: var(--ink-primary);
  border: 1px solid var(--line-strong);
  transition: background-color 160ms var(--ease-glide), border-color 160ms var(--ease-glide);
}}
.ht-lang-select:hover {{ background: var(--bg-card-hover); }}
html.ht-easy .ht-lang-select {{ min-height: 62px; font-size: 1.18rem; padding: 12px 20px; }}
.ht-dock-btn {{
  background: var(--paper-a06);
  color: var(--ink-primary);
}}
.ht-dock-btn:hover, .ht-mood-pill:hover, .ht-chip:hover, .ht-profile-btn:hover {{
  background: var(--bg-card-hover);
  color: var(--ink-primary);
  border-color: var(--line-strong);
}}
/* Press settle: fast, subtle — these fire dozens of times per session */
.ht-dock-btn:active, .ht-chip:active, .ht-profile-btn:active {{ transform: scale(0.96); }}
.ht-mood-pill.is-active {{
  background: var(--accent-cinema);
  color: var(--ink-on-gold);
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
  scroll-margin-top: 192px;
  margin: 20px var(--gutter) 28px;
  border-radius: var(--radius-lg);
  overflow: hidden;
  background:
    linear-gradient(90deg, var(--scrim-96) 0%, var(--scrim-82) 48%, var(--scrim-32) 100%),
    linear-gradient(0deg, var(--scrim-95) 0%, transparent 45%),
    var(--hero-bg, var(--bg-hero-fallback));
  background-size: cover;
  background-position: center 22%;
  border: 1px solid var(--line-subtle);
  height: 360px;
  min-height: 360px;
  max-height: 360px;
  display: flex;
  align-items: flex-end;
  padding: 40px;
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
  font-size: 2.65rem;
  font-weight: 600;
  line-height: 1.08;
  letter-spacing: -0.025em;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}}
.ht-hero-meta {{
  display: flex;
  flex-wrap: nowrap;
  overflow: hidden;
  align-items: center;
  gap: 12px;
  font-size: 0.92rem;
  color: var(--ink-secondary);
  margin-bottom: 12px;
}}
.ht-hero-overview {{
  margin: 0 0 16px;
  color: var(--ink-secondary);
  font-size: 0.96rem;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}}
.ht-hero-actions {{
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}}

/* Buttons */
.ht-btn {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-decoration: none;
  cursor: pointer;
  font: inherit;
  font-size: 0.92rem;
  font-weight: 600;
  min-height: 44px;
  padding: 12px 20px;
  white-space: nowrap;
  border-radius: var(--radius-md);
  border: 1px solid var(--line-subtle);
  transition: transform 180ms var(--ease-glide), background-color 180ms var(--ease-glide), border-color 180ms var(--ease-glide);
}}
.ht-btn--primary {{
  background: var(--ink-primary);
  color: var(--bg-canvas);
  border-color: var(--ink-primary);
  box-shadow: inset 0 1px 0 var(--ring-inset);
}}
.ht-btn--primary:hover {{
  background: var(--paper-bright-hover);
  border-color: var(--paper-bright-hover);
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
  margin-bottom: 32px;
  scroll-margin-top: 192px;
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
  font-size: 1.35rem;
  font-weight: 500;
  letter-spacing: -0.015em;
}}
.ht-rail-sub {{
  margin: 2px 0 0;
  font-size: 0.84rem;
  color: var(--ink-muted);
}}
.ht-rail-paddles {{
  display: flex;
  gap: 8px;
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
  transition: background-color var(--duration-fast-min) var(--ease-standard), transform var(--duration-fast-min) var(--ease-move);
}}
.ht-paddle:hover {{ background: var(--bg-card-hover); }}
.ht-paddle:active {{ transform: scale(0.92); }}
@media (hover: hover) and (pointer: fine) {{
  .ht-paddle:hover {{ background: var(--bg-card-hover); }}
}}

.ht-rail {{
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 16px;
  overflow-x: auto;
  overflow-y: visible;
  padding: 16px var(--gutter) 24px;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
  scroll-behavior: auto;
}}
.ht-rail::-webkit-scrollbar {{ display: none; }}
/* Cards render immediately at full opacity — no replaying fade/scale on rail reorder or re-render. */
.ht-rail .ht-card {{ opacity: 1; transform: translate3d(0, 0, 0) scale(1); }}

/* GPU-Animated TV Movie Card */
.ht-card {{
  flex: 0 0 var(--card-w);
  width: var(--card-w);
  background: var(--bg-card);
  color: var(--ink-primary);
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-md);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  contain: layout style paint;
  transform: translate3d(0, 0, 0) scale(1);
  /* Selection motion: exactly ONE effect — the lift. Color states flip
   * instantly; the poster stays still so the scales don't compound. */
  transition: transform var(--duration-fast) var(--ease-move);
}}
/* D-pad focus lifts are always live (the TV has no hover); mouse hover motion
 * is pointer-gated so a touch tap can't fire a false hover lift. */
.ht-card:focus-visible, .ht-card.is-tv-focused {{
  transform: translate3d(0, -3px, 0);
  background: var(--bg-card-hover);
  border-color: var(--line-strong);
  z-index: 5;
}}
@media (hover: hover) and (pointer: fine) {{
  .ht-card:hover {{
    transform: translate3d(0, -3px, 0);
    background: var(--bg-card-hover);
    border-color: var(--line-strong);
    z-index: 5;
  }}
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
}}
.ht-poster-fallback {{
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  padding: 16px;
  background: linear-gradient(160deg, var(--bg-hero-fallback) 0%, var(--bg-nav) 60%, var(--bg-deep-2) 100%);
}}
.ht-poster-fallback::after {{
  content: "";
  position: absolute;
  inset: auto 0 0 0;
  height: 62%;
  background: linear-gradient(0deg, var(--scrim-poster) 0%, transparent 100%);
  pointer-events: none;
}}
.ht-poster-fallback-glyph {{
  position: absolute;
  right: 8px;
  top: 34px;
  z-index: 1;
  font-size: 4.4rem;
  font-weight: 600;
  line-height: 1;
  color: var(--fb-accent, var(--mood-fallback));
  opacity: 0.22;
  pointer-events: none;
}}
.ht-poster-fallback-title {{
  position: relative;
  z-index: 2;
  font-size: 1.05rem;
  font-weight: 600;
  line-height: 1.25;
  text-shadow: 0 2px 12px var(--shadow-poster-text);
}}
.ht-poster-fallback-meta {{
  position: relative;
  z-index: 2;
  font-size: 0.8rem;
  color: var(--ink-muted);
  margin-top: 4px;
}}

.ht-new-badge {{
  position: absolute;
  top: 8px;
  right: 8px;
  z-index: 3;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--accent-cinema);
  color: var(--ink-on-accent);
  font-size: 0.68rem;
  font-weight: 600;
}}
html.ht-easy .ht-new-badge {{
  font-size: 0.74rem;
  padding: 4px 12px;
}}
.ht-match-pill {{
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  background: var(--scrim-84);
  border: 1px solid var(--match-a45);
  color: var(--accent-match);
  font-size: 0.72rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}}
.ht-card-body {{
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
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
  gap: 8px;
  font-size: 0.78rem;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}}
.ht-meta-score {{ color: var(--accent-gold); font-weight: 600; }}
.ht-ott-row {{
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: auto;
  padding-top: 4px;
}}
.ht-ott-chip {{
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--paper-a09);
  color: var(--ink-secondary);
  text-decoration: none;
  font-size: 0.7rem;
  font-weight: 600;
  border: 1px solid transparent;
  transition: background-color var(--duration-fast-min) var(--ease-standard), border-color var(--duration-fast-min) var(--ease-standard), color var(--duration-fast-min) var(--ease-standard);
}}
a.ht-ott-chip:hover {{
  background: var(--accent-cinema);
  border-color: var(--accent-cinema);
  color: var(--ink-on-gold);
}}
.ht-ott-chip--best {{
  background: var(--pulse-a16);
  border-color: var(--pulse-a45);
  color: var(--paper-bright);
}}
.ht-ott-chip--theatrical {{
  background: var(--gold-a12);
  color: var(--accent-gold);
}}
/* Per-OTT brand logos: every platform keeps its own icon in chips and buttons */
.ht-ott-ico {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 1.25em;
  height: 1.25em;
  border-radius: 3px;
  overflow: hidden;
  vertical-align: middle;
}}
.ht-ott-ico svg {{
  width: 100%;
  height: 100%;
  display: block;
}}
.ht-card-cta-row {{
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}}
.ht-quick-play {{
  flex: 1 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--pulse-a16);
  border: 1px solid var(--pulse-a45);
  color: var(--paper-bright);
  text-decoration: none;
  font-size: 0.76rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.ht-quick-play:hover {{ background: var(--accent-cinema); }}
.ht-info-btn {{
  flex: 0 0 auto;
  cursor: pointer;
  font: inherit;
  font-size: 0.72rem;
  font-weight: 600;
  padding: 8px 8px;
  border-radius: var(--radius-sm);
  background: var(--paper-a06);
  border: 1px solid var(--line-subtle);
  color: var(--ink-secondary);
}}
.ht-info-btn:hover {{
  background: var(--paper-a14);
  border-color: var(--line-strong);
  color: var(--ink-primary);
}}

/* Monthly Telugu Releases Explorer */
.ht-monthly-section {{
  margin: 40px var(--gutter);
  padding: 24px;
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
  color: var(--ink-primary);
  border: 1px solid var(--line-subtle);
  scroll-margin-top: 152px;
}}
.ht-monthly-top {{
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}}
.ht-monthly-top h2 {{ margin: 0; font-size: 1.6rem; }}
.ht-search-input {{
  font: inherit;
  font-size: 1.4rem;
  min-width: 340px;
  min-height: 68px;
  padding: 16px 24px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--line-subtle);
  background: var(--bg-canvas);
  color: var(--ink-primary);
  /* Feedback: the field answers focus fast (175ms) via border/background only.
   * The halo appears unanimated on :focus — one paint, no per-frame cost. */
  transition: border-color var(--duration-fast-min) var(--ease-standard),
    background-color var(--duration-fast-min) var(--ease-standard);
}}
.ht-search-input:focus {{
  border-color: var(--accent-match);
  background: var(--bg-card);
  box-shadow: 0 0 0 3px var(--focus-halo);
  outline: none;
}}
.ht-month-tabs {{
  position: relative;
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding: 4px 2px 16px;
  scrollbar-width: none;
}}
.ht-month-tabs::-webkit-scrollbar {{ display: none; }}
.ht-month-tab {{
  flex: 0 0 auto;
  cursor: pointer;
  font: inherit;
  font-size: 0.85rem;
  font-weight: 600;
  padding: 8px 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line-subtle);
  background: var(--bg-card);
  color: var(--ink-secondary);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  transition: background-color var(--duration-fast-min) var(--ease-standard), border-color var(--duration-fast-min) var(--ease-standard), color var(--duration-fast-min) var(--ease-standard), transform var(--duration-fast-min) var(--ease-move);
}}
.ht-month-tab:active {{ transform: scale(0.96); }}
.ht-month-tab.is-active {{
  background: var(--accent-cinema);
  border-color: var(--accent-cinema);
  color: var(--ink-on-gold);
}}
.ht-month-count {{
  padding: 1px 8px;
  border-radius: var(--radius-pill);
  background: var(--scrim-black-32);
  font-size: 0.74rem;
}}
.ht-monthly-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(205px, 1fr));
  gap: 16px;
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
  color: var(--ink-primary);
  border: 1px solid var(--line-subtle);
}}
.ht-insights-grid {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 16px;
  margin-top: 16px;
}}
.ht-insight-card {{
  padding: 16px;
  border-radius: var(--radius-md);
  background: var(--bg-card);
  color: var(--ink-primary);
  border: 1px solid var(--line-subtle);
  font-size: 0.84rem;
  display: flex;
  flex-direction: column;
  gap: 8px;
}}
.ht-insight-source {{
  font-size: 0.74rem;
  font-weight: 600;
  color: var(--accent-gold);
}}
.ht-insight-prob {{ color: var(--ink-secondary); }}
.ht-insight-fix {{ color: var(--ink-primary); }}

/* Selectable Title Detail Modal (TV Remote Focus-Trapped) */
.ht-modal-backdrop {{
  position: fixed;
  inset: 0;
  /* Above the search overlay (110): a movie opened from search results must be
     visible, not hidden behind the still-open results panel. */
  z-index: 120;
  background: var(--scrim-95);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 48px;
  animation: htFadeIn var(--duration-fast) var(--ease-standard);
}}
.ht-modal {{
  width: min(980px, 100%);
  max-height: calc(var(--vh-fit, 100vh) * 0.9);
  overflow-y: auto;
  background: var(--bg-elevated);
  border-radius: var(--radius-lg);
  box-shadow: 0 32px 64px var(--focus-shadow);
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  gap: 28px;
  padding: 28px;
  animation: htScaleIn var(--duration-medium-min) var(--ease-standard);
}}
/* Poster column stays pinned while the modal scrolls (no blank half-screen);
 * align-self:start keeps the column short so sticky actually has room to travel.
 * Gate 56: offset from the page header's sticky anchor — this one sticks 24px
 * into the modal's own scroll container. */
.ht-modal > div:first-child {{
  position: sticky;
  top: 24px;
  align-self: start;
}}
.ht-modal-poster {{
  width: 100%;
  aspect-ratio: 2 / 3;
  border-radius: var(--radius-md);
  object-fit: cover;
  background: var(--bg-card);
}}
.ht-modal-title {{ margin: 0 0 8px; font-size: 2rem; line-height: 1.15; }}
.ht-modal-sub {{ display: flex; flex-wrap: wrap; gap: 12px; color: var(--ink-secondary); font-size: 0.9rem; margin-bottom: 12px; }}
.ht-modal-overview {{ color: var(--ink-secondary); font-size: 0.96rem; line-height: 1.6; margin: 0 0 16px; }}
.ht-modal-credits {{ font-size: 0.85rem; color: var(--ink-muted); margin-bottom: 16px; }}
.ht-modal-genres {{ display: flex; flex-wrap: wrap; gap: 8px; margin: -8px 0 16px; }}
.ht-rate-box {{
  margin: 0 0 12px; padding: 12px 12px;
  background: var(--bg-card); border: 1px solid var(--line-subtle);
  border-radius: var(--radius-md);
}}
.ht-rate-head {{ display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }}
.ht-rate-title {{ font-size: 0.78rem; color: var(--ink-muted); }}
.ht-rate-hint {{ font-size: 0.68rem; color: var(--ink-muted); }}
.ht-rate-control {{
  display: flex; align-items: center; gap: 12px;
  margin-top: 4px; padding: 4px; border-radius: var(--radius-md);
}}
.ht-rate-control:focus-visible {{ outline: 3px solid var(--focus-ring); outline-offset: 3px; }}
.ht-rate-stars {{ display: flex; align-items: center; gap: 2px; }}
.ht-rate-star {{
  position: relative; width: 44px; height: 44px;
  display: grid; place-items: center; color: var(--ink-muted); cursor: pointer;
  border-radius: 50%;
  transition: transform var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard);
}}
.ht-rate-star:active {{ transform: scale(0.92); }}
@media (hover: none) and (pointer: coarse) {{
  .ht-rate-star {{ width: 48px; height: 48px; }}
  .ht-modal-primary .ht-btn, .ht-modal-actions .ht-btn, .ht-taste-spot-actions .ht-btn {{ min-height: 44px; }}
}}
.ht-rate-star svg {{ width: 30px; height: 30px; overflow: visible; }}
.ht-star-outline {{ fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linejoin: round; }}
.ht-star-fill {{
  fill: var(--accent-cinema); transform: scale(0); transform-origin: 12px 12px;
  transition: transform 220ms var(--ease-standard);
}}
.ht-rate-star.is-on {{ color: var(--accent-cinema); }}
.ht-rate-star.is-on .ht-star-fill {{ transform: scale(1); }}
.ht-rate-star.is-pop svg {{ animation: htStarPop 380ms var(--ease-standard); }}
.ht-rate-star.is-pop::after {{
  content: ""; position: absolute; inset: -6px; border-radius: 50%;
  border: 1px solid var(--gold-a35);
  opacity: 0; animation: htStarGlow 360ms var(--ease-standard); pointer-events: none;
}}
.ht-rate-value {{ font-size: 0.82rem; color: var(--ink-secondary); }}
html.ht-easy .ht-rate-star {{ width: 52px; height: 52px; }}
html.ht-easy .ht-rate-star svg {{ width: 38px; height: 38px; }}
html.ht-easy .ht-rate-value {{ font-size: 0.98rem; }}
@keyframes htStarPop {{
  0% {{ transform: scale(1); }}
  45% {{ transform: scale(1.22); }}
  100% {{ transform: scale(1); }}
}}
@keyframes htStarGlow {{
  0% {{ opacity: 0; }}
  30% {{ opacity: 1; }}
  100% {{ opacity: 0; }}
}}
@media (prefers-reduced-motion: reduce) {{
  .ht-star-fill {{ transition: none; }}
  .ht-rate-star.is-pop svg, .ht-rate-star.is-pop::after {{ animation: none; }}
}}
.ht-genre-chip {{
  padding: 4px 12px; border-radius: var(--radius-pill); font-size: 0.8rem; font-weight: 600;
  background: var(--paper-a10); color: var(--ink-primary); border: 1px solid var(--line-subtle);
}}
.ht-genre-chip--btn {{ cursor: pointer; font-family: inherit; transition: background-color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard); }}
.ht-genre-chip--btn:hover, .ht-genre-chip--btn:focus-visible {{ background: var(--bg-card-hover); border-color: var(--accent-cinema); }}
.ht-pulse-box {{
  padding: 16px;
  border-radius: var(--radius-md);
  background: var(--bg-card);
  border: 1px solid var(--line-subtle);
  margin-bottom: 16px;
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
.ht-modal-actions {{ display: flex; flex-wrap: wrap; gap: 12px; }}
.ht-empty {{ padding: 24px; color: var(--ink-muted); background: var(--bg-card); border-radius: var(--radius-md); }}
.ht-why-line {{ margin: 0 0 12px; color: var(--ink-secondary); font-size: 0.85rem; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }}


@keyframes htFadeIn {{ from {{ opacity: 0; }} to {{ opacity: 1; }} }}
@keyframes htScaleIn {{ from {{ opacity: 0; transform: scale(0.96) translateY(8px); }} to {{ opacity: 1; transform: scale(1) translateY(0); }} }}
/* Exit motion: modal leaves quickly and off to rest (Astryx --ease-exit) so
 * Back always feels immediate — duration is capped at --duration-exit (fast). */
.ht-modal-backdrop.is-closing {{ animation: htFadeOut var(--duration-exit) var(--ease-exit) forwards; pointer-events: none; }}
.ht-modal-backdrop.is-closing .ht-modal {{ animation: htScaleOut var(--duration-exit) var(--ease-exit) forwards; }}
@keyframes htFadeOut {{ from {{ opacity: 1; }} to {{ opacity: 0; }} }}
@keyframes htScaleOut {{ from {{ opacity: 1; transform: scale(1) translateY(0); }} to {{ opacity: 0; transform: scale(0.97) translateY(6px); }} }}

@media (max-width: 960px) and (min-width: 761px) {{
  html:not(.is-tv) .ht-modal {{
    grid-template-columns: 210px minmax(0, 1fr);
    gap: 20px;
    padding: 24px;
  }}
  html:not(.is-tv) .ht-modal-title {{ font-size: 1.65rem; }}
  html:not(.is-tv) .ht-taste-home-body {{ gap: 16px; }}
}}
@media (max-width: 760px) {{
  :root:not(.is-tv) {{ --card-w: 176px; --gutter: 16px; font-size: 16px; }}
  html:not(.is-tv) .ht-header {{ position: static; }}
  html:not(.is-tv) .ht-hero {{ height: auto; min-height: 240px; max-height: none; padding: 20px 16px; margin: 12px var(--gutter) 16px; }}
  html:not(.is-tv) .ht-hero-title {{ font-size: 1.75rem; }}
  html:not(.is-tv) .ht-hero-meta {{ flex-wrap: wrap; }}
  html:not(.is-tv) .ht-monthly-section {{ margin: 24px var(--gutter); padding: 16px; }}
  html:not(.is-tv) .ht-month-search-row {{ flex-wrap: wrap; width: 100%; }}
  html:not(.is-tv) .ht-search-input {{ min-width: 0; font-size: 1rem; min-height: 48px; padding: 12px 16px; }}
  html:not(.is-tv) .ht-insights-section {{ margin: 24px var(--gutter) 0; padding: 16px; }}
  html:not(.is-tv) .ht-modal {{ grid-template-columns: minmax(0, 1fr); gap: 16px; padding: 16px; max-height: calc(var(--vh-fit, 100vh) * 0.92); }}
  html:not(.is-tv) .ht-modal > div:first-child {{ position: static; }}
  html:not(.is-tv) .ht-modal-poster {{ max-width: 160px; margin: 0 auto; display: block; }}
  html:not(.is-tv) .ht-modal-title {{ font-size: 1.5rem; }}
  html:not(.is-tv) .ht-rate-control {{ flex-wrap: wrap; gap: 8px; }}
  html:not(.is-tv) .ht-rate-stars {{ gap: 0; }}
  html:not(.is-tv) .ht-modal-primary .ht-btn, html:not(.is-tv) .ht-modal-actions .ht-btn {{ min-height: 44px; }}
  html:not(.is-tv) .ht-pulse-bars {{ grid-template-columns: minmax(0, 1fr); }}
}}
/* Short living-room viewports (720p/1080p TV windows): keep cards compact so
   each focused title fits cleanly between the sticky header and bottom fold,
   while keeping interactive OTT chips & Details accessible. */
@media (max-height: 880px) and (min-width: 761px) {{
  :root:not(.is-tv) {{ --card-w: clamp(160px, 14.5vw, 190px); }}
  .ht-card-body {{ padding: 12px; gap: 4px; }}
  #ht-rails-container .ht-why-line, .ht-quick-play, .ht-rail-sub {{ display: none; }}
  .ht-card-cta-row {{ margin-top: 4px; }}
  .ht-info-btn {{ width: 100%; padding: 4px 8px; font-size: 0.68rem; }}
  .ht-meta-row {{ font-size: 0.7rem; gap: 4px; flex-wrap: wrap; }}
  .ht-meta-row .ht-social-tag {{ display: none; }}
  .ht-movie-title {{ font-size: 0.92rem; }}
  .ht-rail-header {{ margin-bottom: 8px; }}
  .ht-rail {{ padding-top: 8px; padding-bottom: 16px; }}
  @media (hover: hover) and (pointer: fine) {{
    .ht-card:hover {{ transform: translate3d(0, -3px, 0); }}
  }}
  .ht-card:focus-visible, .ht-card.is-tv-focused {{
    transform: translate3d(0, -3px, 0);
  }}
}}
/* ---------------------------------------------------------------
 * Animated mood / genre menu — spring pills + aurora + 3D crystal row
 * (the <canvas> is driven by react-three-fiber; CSS keeps a full
 *  animated fallback when ESM/WebGL is unavailable on an older TV)
 * --------------------------------------------------------------- */
.ht-mood-bar {{ position: relative; display: block; overflow: hidden; padding: 8px 2px 8px; isolation: isolate; border-radius: var(--radius-lg); }}
.ht-mood-pills {{ position: relative; z-index: 3; display: flex; align-items: center; gap: 8px; overflow-x: auto; scrollbar-width: none; padding: 4px 2px; }}
.ht-mood-pills::-webkit-scrollbar {{ display: none; }}
.ht-mood-aurora {{ display: none; }}
.ht-menu-canvas {{ display: none !important; }}

.ht-mood-pill {{
  position: relative; overflow: hidden; gap: 8px;
  font-size: 1.08rem;
  font-weight: 500;
  padding: 12px 20px;
  min-height: 48px;
  border-radius: var(--radius-md);
  background: var(--bg-elevated); color: var(--ink-secondary);
  border-color: var(--line-subtle);
  transition: background-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard);
}}
.ht-mood-pill .ht-pill-glyph {{ display: inline-flex; color: var(--ink-muted); }}
.ht-mood-pill .ht-pill-glyph svg {{ width: 18px; height: 18px; }}
.ht-mood-pill .ht-pill-label {{ white-space: nowrap; }}
.ht-mood-pill .ht-pill-count {{ font-family: var(--font-mono); font-size: 0.72rem; opacity: 0.78; }}
.ht-mood-pill .ht-pill-spark {{ display: none; }}
.ht-mood-pill:focus {{ color: var(--ink-primary); background: var(--bg-card-hover); border-color: var(--accent-cinema); }}
@media (hover: hover) and (pointer: fine) {{
  .ht-mood-pill:hover {{ color: var(--ink-primary); background: var(--bg-card-hover); border-color: var(--line-strong); }}
}}
.ht-mood-pill.is-active {{ background: var(--ink-primary); color: var(--bg-canvas); border-color: var(--ink-primary); }}
.ht-mood-pill.is-active .ht-pill-glyph {{ color: var(--bg-canvas); }}

.ht-engine-chip {{
  font-size: 0.72rem; font-weight: 600; letter-spacing: 0.03em; padding: 4px 8px;
  border-radius: var(--radius-pill); color: var(--accent-match);
  background: var(--paper-a10); border: 1px solid var(--line-subtle); cursor: default;
}}

/* Rail / menu swap motion: switching genre or mood re-enters the rails with a stagger */
#ht-rails-container.is-swapping .ht-rail-section:not([hidden]) {{ animation: htRailIn var(--duration-medium) var(--ease-entrance) both; }}
#ht-rails-container.is-swapping .ht-rail-section:nth-child(2):not([hidden]) {{ animation-delay: 55ms; }}
#ht-rails-container.is-swapping .ht-rail-section:nth-child(3):not([hidden]) {{ animation-delay: 110ms; }}
#ht-rails-container.is-swapping .ht-rail-section:nth-child(4):not([hidden]) {{ animation-delay: 165ms; }}
#ht-rails-container.is-swapping .ht-rail-section:nth-child(5):not([hidden]) {{ animation-delay: 220ms; }}
@keyframes htRailIn {{ from {{ opacity: 0; transform: translate3d(0, 10px, 0); }} to {{ opacity: 1; transform: none; }} }}
.ht-card {{ transition: transform var(--duration-fast) var(--ease-move), opacity var(--duration-fast) var(--ease-standard); }}
.ht-card.is-revealing {{ animation: htCardIn var(--duration-medium) var(--ease-entrance) both; }}
@keyframes htCardIn {{ from {{ opacity: 0; transform: translateY(16px) scale(0.97); }} to {{ opacity: 1; transform: none; }} }}

/* Classifier panel in the title modal */
.ht-ai-box {{
  padding: 16px; border-radius: var(--radius-md); margin-bottom: 16px;
  background: var(--bg-card);
  border: 1px solid var(--line-subtle);
  animation: htScaleIn var(--duration-fast-max) var(--ease-entrance);
}}
.ht-ai-head {{ display: flex; align-items: center; gap: 8px; font-size: 0.75rem; font-weight: 600; color: var(--accent-gold); background: var(--scrim-ai-head); padding: 4px 12px; border-radius: var(--radius-pill); width: fit-content; margin-bottom: 12px; }}
@keyframes htPulse {{ 0%, 100% {{ box-shadow: 0 0 0 0 var(--match-glow); }} 70% {{ box-shadow: 0 0 0 7px transparent; }} }}
.ht-ai-badge {{ margin-left: auto; padding: 2px 8px; border-radius: var(--radius-pill); background: var(--scrim-ai-badge); color: var(--accent-rose); border: 1px solid var(--rose-a45); text-transform: none; letter-spacing: 0; }}
.ht-ai-moods {{ display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }}
.ht-mood-chip {{
  min-width: 104px; padding: 8px 12px; border-radius: 10px; font-size: 0.75rem;
  background: var(--paper-a06); border: 1px solid var(--line-subtle); display: grid; gap: 4px;
}}
.ht-mood-chip b {{ font-size: 0.95rem; color: var(--ink-primary); }}
.ht-mood-chip .ht-bar-fill {{ background: var(--chip-color, var(--accent-match)); transition: transform 620ms var(--ease-glide); transform-origin: left center; }}
.ht-ai-metric {{ display: grid; grid-template-columns: 190px minmax(0, 1fr) 58px; gap: 12px; align-items: center; font-size: 0.8rem; color: var(--ink-secondary); margin-bottom: 8px; }}
.ht-ai-metric strong {{ text-align: right; color: var(--ink-primary); }}
/* Bar fills animate transform only (gate 10a): the resting width comes from
   the markup, the fill animation is a scaleX with a left origin. */
.ht-bar-fill {{ transform-origin: left center; transition: transform 620ms var(--ease-glide); }}
.ht-bar-fill--edge {{ background: var(--accent-cinema); }}
.ht-ai-ott {{ display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 12px; border-radius: 10px; background: var(--paper-a06); border: 1px dashed var(--line-strong); font-size: 0.84rem; }}
.ht-ai-ott strong {{ color: var(--ink-primary); }}
.ht-ai-verdict {{ margin: 8px 0 0; font-size: 0.78rem; color: var(--ink-muted); }}

/* "More like this" — classifier similarity row inside the modal */
.ht-similar-head {{
  flex-basis: 100%; margin-top: 8px; font-size: 0.75rem; font-weight: 600;
  color: var(--accent-gold);
}}
.ht-similar-btn {{
  flex: 1 1 250px; display: flex; align-items: center; gap: 12px; padding: 8px 12px;
  border-radius: 10px; background: var(--paper-a06); border: 1px solid var(--line-subtle);
  color: var(--ink-primary); cursor: pointer; font: inherit; text-align: left; min-height: 0;
}}
.ht-similar-btn img {{
  width: 42px; height: 62px; object-fit: cover; border-radius: 6px;
  flex: 0 0 42px; background: var(--bg-card);
}}
.ht-similar-btn .ht-similar-meta {{ display: grid; gap: 4px; min-width: 0; font-size: 0.84rem; }}
.ht-similar-btn .ht-similar-meta b {{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
.ht-similar-btn .ht-similar-plat {{ font-size: 0.72rem; color: var(--ink-muted); }}
.ht-similar-btn {{
  transition: border-color var(--duration-fast) var(--ease-standard), background-color var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-move);
}}
.ht-similar-btn:active {{ transform: translateY(0); }}
.ht-similar-btn:focus {{
  border-color: var(--accent-match); background: var(--bg-card-hover);
  transform: translateY(-2px);
}}
@media (hover: hover) and (pointer: fine) {{
  .ht-similar-btn:hover {{
    border-color: var(--accent-match); background: var(--bg-card-hover);
    transform: translateY(-2px);
  }}
}}

/* Search trigger (always visible in the mood bar) + full-catalog search overlay.
 * Gate: occasional action (tens of opens/day) -> standard animation. Purpose:
 * spatial consistency + feedback (panel in/out mirrors the movie modal), and
 * per-keystroke feedback (a 30ms cascade when a new result set arrives).
 * Tool: CSS transitions/keyframes, transform+opacity only; no will-change
 * (animations are transient — permanent layer promotion wastes TV GPU memory).
 * Typing itself is keyboard-initiated and high-frequency: no motion, ever. */
.ht-mood-bar {{ display: flex; align-items: center; gap: 12px; }}
.ht-mood-pills {{ flex: 1 1 auto; min-width: 0; }}
.ht-search-trigger {{
  position: relative; z-index: 3; flex: 0 0 auto;
  height: 48px; min-height: 48px; border-radius: var(--radius-md);
  display: inline-flex; align-items: center; justify-content: center;
  gap: 8px; padding: 0 16px;
  color: var(--ink-primary); background: var(--bg-elevated);
  border: 1px solid var(--line-subtle); cursor: pointer;
  font: inherit; font-size: 0.96rem; font-weight: 500;
  transition: transform var(--duration-fast-min) var(--ease-move), color var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard), background-color var(--duration-fast) var(--ease-standard);
}}
.ht-search-trigger svg {{ width: 24px; height: 24px; }}
.ht-search-trigger:active {{ transform: scale(0.94); }}
.ht-search-trigger[aria-expanded="true"] {{
  color: var(--accent-match); border-color: var(--accent-match);
  box-shadow: 0 0 0 3px var(--focus-halo);
}}
/* Labeled Search pill + Voice button + A+ Easy toggle (v3.3). One filled
   primary per screen: the Search pill is the page's primary; Voice and Phone
   stay outlined siblings (F4). */
.ht-voice-btn {{ color: var(--ink-primary); background: transparent; border-color: var(--line-strong); }}
.ht-voice-btn[hidden] {{ display: none; }}
.ht-phone-btn {{ color: var(--ink-primary); background: transparent; border-color: var(--line-strong); }}
.ht-phone-btn[hidden] {{ display: none; }}
.ht-key-badge {{
  flex: 0 0 auto;
  min-width: 22px; height: 22px;
  margin-left: 4px;
  border-radius: 4px;
  background: var(--paper-a09);
  border: 1px solid var(--line-subtle);
  color: var(--ink-muted);
  font-family: var(--font-sans);
  font-size: 0.72rem; font-weight: 600;
  display: inline-flex; align-items: center; justify-content: center;
}}
.ht-mood-pill.is-active .ht-key-badge {{ background: var(--ink-a14); border-color: var(--ink-a25); color: var(--bg-canvas); }}
html.ht-easy .ht-key-badge {{ min-width: 30px; height: 30px; font-size: 0.95rem; }}
@media (hover: hover) and (pointer: fine) {{
  .ht-search-trigger:hover {{ color: var(--accent-match); border-color: var(--accent-match); transform: translateY(-2px); }}
}}

.ht-search-overlay {{
  position: fixed; inset: 0; z-index: 110;
  background: var(--scrim-95);
  display: flex; align-items: flex-start; justify-content: center;
  padding: 64px 48px;
  animation: htFadeIn var(--duration-fast) var(--ease-standard);
}}
.ht-search-panel {{
  width: min(1100px, 100%); max-height: calc(var(--vh-fit, 100vh) * 0.88); overflow-y: auto;
  scroll-padding-top: 72px;
  background: var(--bg-elevated); color: var(--ink-primary);
  border-radius: var(--radius-lg); box-shadow: 0 32px 64px var(--focus-shadow);
  padding: 24px;
  /* 230ms (was 310ms): a search overlay is read-first, not a ceremony —
   * still a "dialog" duration, just one step snappier on the D-pad. */
  animation: htSearchIn var(--duration-fast-max) var(--ease-entrance);
}}
@keyframes htSearchIn {{ from {{ opacity: 0; transform: translateY(10px) scale(0.97); }} to {{ opacity: 1; transform: none; }} }}
/* Exit mirrors the modal's is-closing pattern so Back/Clear feels immediate,
 * not teleported: overlay fades, the panel leaves to rest (down + shrink,
 * --ease-exit, capped at --duration-exit). Same animationend + timer fallback. */
.ht-search-overlay.is-closing {{ animation: htFadeOut var(--duration-exit) var(--ease-exit) forwards; pointer-events: none; }}
.ht-search-overlay.is-closing .ht-search-panel {{ animation: htSearchOut var(--duration-exit) var(--ease-exit) forwards; }}
@keyframes htSearchOut {{ from {{ opacity: 1; transform: none; }} to {{ opacity: 0; transform: translateY(8px) scale(0.98); }} }}
/* Phone-as-mic pairing overlay (v3.3.2): the TV's microphone hardware can be
 * dead on some panels — the phone becomes the mic + keyboard over an ephemeral
 * Supabase Realtime broadcast channel. 10-foot safe: giant code digits. */
.ht-pair-overlay {{
  position: fixed; inset: 0; z-index: 120;
  background: var(--scrim-95);
  display: flex; align-items: center; justify-content: center;
  padding: 48px;
  animation: htFadeIn var(--duration-fast) var(--ease-standard);
}}
.ht-pair-overlay.is-closing {{ animation: htFadeOut var(--duration-exit) var(--ease-exit) forwards; pointer-events: none; }}
.ht-pair-panel {{
  width: min(720px, 100%); max-height: calc(var(--vh-fit, 100vh) * 0.9); overflow-y: auto;
  background: var(--bg-elevated); color: var(--ink-primary);
  border-radius: var(--radius-lg); box-shadow: 0 32px 64px var(--focus-shadow);
  padding: 24px 32px; text-align: center;
  animation: htSearchIn var(--duration-fast-max) var(--ease-entrance);
}}
.ht-pair-overlay.is-closing .ht-pair-panel {{ animation: htSearchOut var(--duration-exit) var(--ease-exit) forwards; }}
.ht-pair-title {{ margin: 0 0 8px; font-size: 2rem; }}
.ht-pair-sub {{ margin: 0 0 16px; color: var(--ink-secondary); font-size: 1.05rem; }}
.ht-pair-qr {{ background: var(--paper-scan); padding: 16px; border-radius: var(--radius-md); display: inline-block; min-height: 200px; min-width: 200px; }}
.ht-pair-qr canvas {{ display: block; width: 220px; height: 220px; }}
.ht-pair-url {{ margin: 12px 0 4px; font-size: 1rem; word-break: break-all; color: var(--ink-secondary); }}
.ht-pair-code-row {{ display: flex; align-items: center; justify-content: center; gap: 16px; margin: 8px 0 12px; flex-wrap: wrap; }}
.ht-pair-code {{ font-size: 3.2rem; letter-spacing: 0.35em; font-weight: 600; color: var(--accent-cinema); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }}
.ht-pair-status {{ min-height: 32px; font-size: 1.1rem; color: var(--ink-secondary); margin-bottom: 8px; }}
.ht-pair-status.is-connected {{ color: var(--accent-match); font-weight: 600; }}
.ht-pair-actions {{ display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; }}
.ht-pair-actions .ht-chip {{ font-size: 1.08rem; padding: 12px 24px; min-height: 48px; }}
.ht-pair-hotline {{ margin: 4px 0 8px; font-size: 1.08rem; color: var(--ink-secondary); }}
.ht-pair-hotline strong {{ color: var(--ink-primary); }}
html.ht-tv .ht-pair-overlay,
html.ht-tv .ht-pair-panel {{
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  background: var(--scrim-tv-solid) !important;
}}
.ht-search-top {{ display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }}
.ht-search-glyph {{ flex: 0 0 auto; color: var(--accent-match); }}
/* 10-foot sizing: the search field is a primary TV control */
.ht-search-top .ht-search-input {{ font-size: 1.6rem; min-width: 380px; min-height: 84px; padding: 16px 32px; }}
.ht-search-top .ht-chip {{ font-size: 1.15rem; padding: 12px 24px; min-height: 56px; }}
.ht-search-glyph svg {{ width: 36px; height: 36px; }}
.ht-search-trigger svg {{ width: 30px; height: 30px; }}
.ht-search-top .ht-search-input {{
  flex: 1 1 auto; min-width: 0;
  font-size: 1.8rem;
  min-height: 84px;
  padding: 20px 32px;
}}
.ht-search-top .ht-chip {{ font-size: 1.08rem; padding: 12px 24px; min-height: 48px; }}
.ht-search-glyph svg {{ width: 32px; height: 32px; }}
.ht-search-results {{
  display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px;
}}
.ht-search-similar-wrap {{ margin-top: 20px; }}
.ht-search-similar-title {{ margin: 0 0 12px; font-size: 1rem; font-weight: 600; color: var(--ink-primary); }}
.ht-search-similar .ht-card {{ width: 100%; flex: initial; }}
.ht-search-similar-wrap[hidden] {{ display: none; }}
.ht-search-hit {{
  display: flex; align-items: center; gap: 12px; padding: 8px 12px; text-align: left;
  border-radius: 10px; background: var(--paper-a06); border: 1px solid var(--line-subtle);
  color: var(--ink-primary); cursor: pointer; font: inherit; min-height: 0;
  transition: border-color var(--duration-fast) var(--ease-standard), background-color var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-move);
  /* Feedback for a fresh result set: a 30ms cascade (JS sets --hit-i, capped
   * at 8 -> max 240ms). fill:backwards holds the "from" frame while a hit
   * queues its delay slot, then releases the transform to :focus/:active. */
  animation: htHitIn var(--duration-fast) var(--ease-entrance) backwards;
  animation-delay: calc(var(--hit-i, 0) * 30ms);
}}
@keyframes htHitIn {{ from {{ opacity: 0; transform: translateY(8px) scale(0.97); }} to {{ opacity: 1; transform: none; }} }}
.ht-search-hit:active {{ transform: scale(0.985); }}
.ht-search-hit img {{
  width: 42px; height: 62px; object-fit: cover; border-radius: 6px;
  flex: 0 0 42px; background: var(--bg-card);
}}
.ht-search-hit .ht-hit-meta {{ display: grid; gap: 4px; min-width: 0; font-size: 0.84rem; }}
.ht-search-hit .ht-hit-meta b {{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
.ht-search-hit .ht-hit-plat {{ font-size: 0.72rem; color: var(--ink-muted); }}
/* D-pad/keyboard focus: always give the lift (the TV has no hover). Mouse
 * hover is gated so touch taps don't fire false hover lifts. */
.ht-search-hit:focus {{
  border-color: var(--accent-match); background: var(--bg-card-hover); transform: translateY(-2px);
}}
@media (hover: hover) and (pointer: fine) {{
  .ht-search-hit:hover {{ border-color: var(--accent-match); background: var(--bg-card-hover); transform: translateY(-2px); }}
}}
.ht-search-hint {{ margin: 16px 0 0; font-size: 0.8rem; color: var(--ink-muted); }}

/* My Library: watch list + classifier taste picks (client-populated) */
.ht-library-section .ht-rail {{ min-height: 80px; }}
.ht-library-subhead {{ margin-top: 24px; }}

.ht-search-results:empty {{ display: none; }}

/* Launch toast: feedback while the OTT app cold-starts on the TV */
.ht-toast {{
  position: fixed; left: 50%; bottom: 34px; z-index: 130;
  transform: translateX(-50%) translateY(16px);
  padding: 12px 20px; border-radius: var(--radius-md);
  font-size: 0.95rem; font-weight: 600; color: var(--paper-bright);
  background: var(--scrim-toast); border: 1px solid var(--accent-match);
  opacity: 0; pointer-events: none;
  transition: opacity 220ms var(--ease-glide), transform 280ms var(--ease-glide);
}}
.ht-toast.is-visible {{ opacity: 1; transform: translateX(-50%) translateY(0); }}

/* Search result feedback for the monthly grid */
.ht-search-count {{ display: block; margin-top: 8px; font-size: 0.8rem; font-weight: 600; color: var(--accent-match); }}

/* Card chips: classifier verdicts straight on the poster */
.ht-ott-chip--best {{ background: var(--accent-match); color: var(--ink-on-match); border-color: var(--accent-match); font-weight: 600; }}
.ht-edge-chip {{
  font-size: 0.7rem; font-weight: 600; padding: 2px 8px; border-radius: var(--radius-pill);
  background: var(--paper-a12); color: var(--ink-primary); border: 1px solid var(--line-subtle);
}}
.ht-edge-chip.is-hot {{ background: var(--gold-a14); color: var(--accent-cinema); border-color: var(--gold-a35); }}
.ht-dub-chip {{ font-size: 0.7rem; font-weight: 500; padding: 2px 8px; border-radius: var(--radius-sm); background: var(--paper-a06); color: var(--ink-secondary); border: 1px solid var(--line-subtle); }}
.ht-subfilter-bar {{ display: flex; flex-wrap: wrap; gap: 8px; padding: 0 0 12px; }}
.ht-subfilter-chip {{ appearance: none; cursor: pointer; font: inherit; font-size: 0.82rem; font-weight: 500; min-height: 36px; padding: 4px 12px; border-radius: var(--radius-md); border: 1px solid var(--line-subtle); background: var(--bg-elevated); color: var(--ink-secondary); touch-action: manipulation; transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease; }}
.ht-subfilter-chip:hover, .ht-subfilter-chip:focus-visible {{ outline: 2px solid var(--focus-ring, var(--key-gold)); outline-offset: 2px; color: var(--ink-primary); border-color: var(--key-gold); }}
.ht-subfilter-chip.is-active {{ background: var(--accent-cinema); border-color: var(--accent-cinema); color: #120d0b; font-weight: 600; }}
@media (max-width: 640px) {{ .ht-subfilter-chip {{ min-height: 44px; padding: 8px 12px; }} }}

/* Monthly stats strip + live month tab */
.ht-month-stats {{ display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }}
.ht-stat-chip {{ font-size: 0.76rem; padding: 4px 12px; border-radius: var(--radius-pill); background: var(--paper-a08); border: 1px solid var(--line-subtle); color: var(--ink-secondary); }}
.ht-stat-chip strong {{ color: var(--ink-primary); }}
.ht-stat-chip.is-live {{ border-color: var(--magenta-a50); color: var(--accent-rose); }}
.ht-stat-chip.is-live strong {{ color: var(--accent-magenta); }}
.ht-month-tab.is-live .ht-live-dot {{ display: inline-block; width: 7px; height: 7px; margin-right: 8px; border-radius: 50%; background: var(--accent-match); }}
.ht-month-tab .ht-live-dot {{ display: none; }}

@media (max-width: 1350px) {{
  html:not(.is-tv) .ht-ai-metric {{ grid-template-columns: 150px minmax(0, 1fr) 52px; }}
  html:not(.is-tv) .ht-mood-pill {{ font-size: 0.95rem; padding: 8px 16px; }}
}}
@media (prefers-reduced-motion: reduce) {{
  *, *::before, *::after {{ animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }}
  /* animation-delay survives the duration clamp above — a staggered hit would
   * still pop in up to 240ms late, so clear its queue too. */
  .ht-search-hit {{ animation-delay: 0ms !important; }}
  .ht-rail {{ scroll-behavior: auto; }}
}}
/* Low-RAM 10-foot Android TV GPU relief mode + 5% overscan safe-zone inset */
html.ht-tv {{
  --gutter: max(48px, 5vw);
  --tv-overscan-y: max(24px, 5vh);
  scroll-padding-top: calc(192px + var(--tv-overscan-y));
}}
html.ht-tv body {{
  padding-top: 0;
  padding-bottom: max(96px, calc(var(--tv-overscan-y) + 64px));
}}
html.ht-tv .ht-header {{
  padding-top: max(12px, var(--tv-overscan-y));
}}
html.ht-tv .ht-header,
html.ht-tv .ht-modal-backdrop,
html.ht-tv .ht-modal-card,
html.ht-tv .ht-search-overlay,
html.ht-tv .ht-search-panel {{
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  background: var(--scrim-tv-solid) !important;
}}
html.ht-tv .ht-mood-aurora {{
  display: none !important;
  filter: none !important;
  animation: none !important;
}}
html.ht-reduce3d .ht-mood-aurora,
html.ht-reduce3d .ht-menu-canvas {{
  display: none !important;
  animation: none !important;
}}
/* v3.3 3-cue focus system (Android TV focus guide): thick gold outline +
   dark inner contrast rim + elevation. All static, zero GPU blur. */
html.ht-tv :focus-visible,
html.ht-tv .is-tv-focused {{
  outline: 4px solid var(--key-gold) !important;
  outline-offset: 2px;
  box-shadow: inset 0 0 0 2px var(--bg-canvas) !important;
}}
/* Tactile pressed state + edge-bump: instant feedback that the OK press landed */
html.ht-tv .is-tv-pressed {{
  outline-width: 6px !important;
  filter: brightness(1.14);
}}
html.ht-tv .is-edge-bump {{
  transform: translate3d(2px, 0, 0) !important;
}}
html.ht-tv .ht-card {{
  transition: transform 120ms ease-out !important;
}}
html.ht-tv .ht-card:hover .ht-poster-frame img,
html.ht-tv .ht-card:focus-visible .ht-poster-frame img {{
  transform: none !important;
}}
html.ht-tv .ht-rail .ht-card,
html.ht-tv #ht-rails-container.is-swapping .ht-rail-section,
html.ht-tv .ht-card.is-revealing,
html.ht-tv .ht-mood-pill.is-swapping {{
  animation: none !important;
  filter: none !important;
}}
/* --- Live-TV audit fixes (961x541 class panels + v3.2 shell) --- */
/* Focused vs active must never collide: the active pill is solid white, so the
   TV focus ring is gold on every interactive control. */
html.ht-tv :focus-visible,
html.ht-tv .is-tv-focused {{
  outline-color: var(--key-gold) !important;
  box-shadow: inset 0 0 0 2px var(--bg-canvas) !important;
}}
/* One-screen zero-scroll modal: the action row (Play / Trailer / Watched /
   Close) sits above the fold right under the title; buzz + classifier panels
   live below it. */
html.ht-tv .ht-modal-backdrop {{ padding: 24px; }}
html.ht-tv .ht-modal {{
  /* Wide 10-foot presentation: 980px caps into a half-width strip on big panels.
     --vw-fit is the zoom-safe viewport width (plain vw double-scales under zoom). */
  width: 100%;
  max-width: min(1560px, calc(var(--vw-fit, 100vw) * 0.94));
  grid-template-columns: 380px minmax(0, 1fr);
  max-height: calc(var(--vh-fit, 100vh) - 48px);
  gap: 24px;
}}
html.ht-tv .ht-modal > div:last-child {{ display: flex; flex-direction: column; min-width: 0; }}
html.ht-tv .ht-modal-primary {{ display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 16px; }}
html.ht-tv .ht-modal-actions {{ margin-top: 4px; }}
html.ht-tv .ht-quick-play, html.ht-tv .ht-info-btn {{ white-space: nowrap; }}
/* --- TV smoothness: kill every continuously-composited effect, keep motion snappy --- */
/* The drifting blurred aurora repaints every frame on weak GPUs: disable it on TV. */
html.ht-tv .ht-mood-aurora {{
  display: none !important;
  animation: none !important;
  filter: none !important;
  transform: none !important;
}}
/* Snappier, cheaper pill transitions; gold outline is the only focus affordance. */
html.ht-tv .ht-mood-pill {{
  transition-duration: 150ms !important;
}}
html.ht-tv .ht-mood-pill:focus,
html.ht-tv .ht-mood-pill:hover {{
  box-shadow: none !important;
  transform: none !important;
}}
html.ht-tv .ht-mood-pill.is-swapping {{ animation: none !important; }}
html.ht-tv .ht-search-trigger {{ transition: none !important; }}
/* Containment: cards/rails/hero repaint only their own box on scroll & focus. */
html.ht-tv .ht-card,
html.ht-tv .ht-rail,
html.ht-tv .ht-hero,
html.ht-tv .ht-pulse-box,
html.ht-tv .ht-ai-box,
html.ht-tv .ht-insight-card,
html.ht-tv .ht-monthly-grid {{ contain: layout style; }}
/* Offscreen sections skip rendering entirely: the 50-card monthly grid and the
   diagnostics panel no longer rasterize while the user scrolls the rails,
   which is where the frame jank lived on low-RAM panels. */
html.ht-tv .ht-insights-section {{
  content-visibility: auto;
  contain-intrinsic-size: auto 560px;
}}
html.ht-tv .ht-footer {{
  content-visibility: auto;
  contain-intrinsic-size: auto 96px;
}}

/* =================================================================
 * v3.3 "Every-Age One-Press" upgrades
 * ================================================================= */

/* --- Bigger OTT brand logos on every launch surface (user request) --- */
.ht-card .ht-ott-ico {{ width: 1.45em; height: 1.45em; border-radius: 4px; }}
.ht-quick-play .ht-ott-ico {{ width: 20px; height: 20px; }}
.ht-btn .ht-ott-ico {{ margin-right: 4px; }}
html.ht-tv .ht-btn .ht-ott-ico,
html.ht-tv .ht-quick-play .ht-ott-ico {{ width: 26px; height: 26px; }}
html.ht-tv .ht-card .ht-ott-ico {{ width: 24px; height: 24px; }}
html.ht-tv .ht-chip .ht-ott-ico {{ width: 26px; height: 26px; }}
html.ht-tv .ht-modal-primary .ht-ott-ico {{ width: 30px; height: 30px; }}

/* --- Pointer/touch targets >= 44px (WCAG 2.5.8; 48px on touch devices) --- */
.ht-quick-play, .ht-info-btn {{ min-height: 44px; padding: 8px 12px; }}
a.ht-ott-chip {{ min-height: 44px; padding: 4px 12px; font-size: 0.78rem; }}
.ht-paddle {{ width: 44px; height: 44px; }}
@media (hover: none) and (pointer: coarse) {{
  .ht-quick-play, .ht-info-btn, a.ht-ott-chip {{ min-height: 48px; }}
  .ht-paddle {{ width: 48px; height: 48px; }}
}}

/* --- D-pad modality: clean card prompt, hide unreachable inner buttons --- */
html.ht-input-dpad .ht-card .ht-card-cta-row {{ display: none; }}
html.ht-input-dpad .ht-card .ht-prompt {{ display: none; }}
html.ht-input-dpad .ht-card.is-tv-focused .ht-prompt {{ display: flex; }}
.ht-prompt {{
  display: none;
  align-items: center;
  gap: 8px;
  position: absolute;
  left: 50%; bottom: 10px;
  transform: translateX(-50%);
  max-width: calc(100% - 20px);
  padding: 8px 12px;
  border-radius: var(--radius-pill);
  background: var(--scrim-prompt);
  border: 1px solid var(--gold-a55);
  color: var(--paper-bright);
  font-size: 0.82rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  z-index: 3;
}}
.ht-prompt kbd {{
  font: inherit;
  padding: 1px 8px;
  border-radius: 5px;
  background: var(--key-gold);
  color: var(--bg-canvas);
  font-weight: 600;
}}
.ht-card {{ position: relative; }}

/* --- Header filter grouping: audience vs OTT apps divider --- */
.ht-filter-sep {{
  flex: 0 0 2px;
  align-self: stretch;
  margin: 4px 12px;
  border-radius: 2px;
  background: linear-gradient(180deg, transparent, var(--line-strong), transparent);
}}

/* --- Bottom Remote Helper Dock: fixed live key hints inside the 5% safe zone --- */
.ht-helper-dock {{
  position: fixed;
  left: 50%;
  bottom: max(18px, 5vh);
  transform: translateX(-50%);
  z-index: 60;
  display: none;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-radius: var(--radius-pill);
  background: var(--scrim-dock);
  border: 1px solid var(--gold-a45);
  max-width: calc(100% - 10vw);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 0.95rem;
  color: var(--ink-primary);
  transition: opacity 180ms var(--ease-glide), transform 220ms var(--ease-glide);
}}
/* Gate 62: the dock is visible with scripting off; the script-scoped class
   is what hides it for the entrance. `html.ht-js` is added by the first
   inline script, so a failed script can never ship a blank page. */
html.has-js .ht-helper-dock:not(.is-visible) {{ opacity: 0; transform: translateX(-50%) translateY(8px); }}
.ht-helper-dock.is-visible {{ display: inline-flex; opacity: 1; transform: translateX(-50%) translateY(0); }}
.ht-helper-dock kbd {{
  font: inherit;
  padding: 2px 8px;
  border-radius: 5px;
  background: var(--key-gold);
  color: var(--bg-canvas);
  font-weight: 600;
  flex: 0 0 auto;
}}
html.ht-tv .ht-helper-dock {{ display: inline-flex; opacity: 1; transform: translateX(-50%); }}
html:not(.ht-tv) .ht-helper-dock {{ display: none !important; }}

/* --- A+ Easy Mode: large print, giant buttons, simplified screens --- */
html.ht-easy {{ font-size: 23px; }}
html.ht-easy .ht-mood-pill,
html.ht-easy .ht-profile-btn,
html.ht-easy .ht-chip {{ min-height: 62px; font-size: 1.18rem; padding: 12px 24px; }}
html.ht-easy .ht-quick-play,
html.ht-easy .ht-info-btn {{ min-height: 56px; font-size: 1rem; }}
html.ht-easy a.ht-ott-chip {{ min-height: 52px; font-size: 0.95rem; }}
html.ht-easy .ht-btn {{ min-height: 56px; font-size: 1.1rem; }}
html.ht-easy .ht-modal-primary .ht-btn {{ min-height: 62px; }}
html.ht-easy .ht-card {{ --card-w: 430px; }}
html.ht-easy :focus-visible,
html.ht-easy .is-tv-focused {{ outline-width: 5px !important; }}
html.ht-easy .ht-pulse-box,
html.ht-easy .ht-ai-box {{ display: none !important; }}
html.ht-easy .ht-insights-section {{ display: none !important; }}
html.ht-easy .ht-meta-row {{ font-size: 1rem; }}
html.ht-easy .ht-movie-title {{ font-size: 1.45rem; }}
html.ht-easy .ht-ott-ico {{ transform: scale(1.25); transform-origin: left center; }}
html.ht-easy .ht-helper-dock {{ font-size: 1.1rem; }}
html.ht-easy.is-tv, html.ht-easy.ht-tv {{ font-size: 26px; }}

/* --- Quick-search chips row (monthly + global overlays) --- */
.ht-quick-chips {{
  display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  margin-top: 12px;
}}
.ht-quick-chips-label {{ font-size: 0.85rem; font-weight: 600; color: var(--ink-muted); }}
.ht-quick-search {{ font-size: 0.95rem; }}
html.ht-easy .ht-quick-search {{ font-size: 1.1rem; }}
.ht-month-search-row {{ display: flex; align-items: center; gap: 12px; min-width: 0; }}
.ht-month-search-row .ht-search-input {{ flex: 1 1 auto; min-width: 0; }}

/* --- Header horizontal scroll fades (spill-off cue, only when overflowing) --- */
.ht-mood-bar, .ht-filter-bar {{ position: relative; min-width: 0; }}
.ht-mood-pills, .ht-filter-bar {{ overflow-x: auto; scrollbar-width: none; }}
.ht-mood-pills::-webkit-scrollbar, .ht-filter-bar::-webkit-scrollbar {{ display: none; }}
.ht-mood-pills.is-overflowing, .ht-filter-bar.is-overflowing {{
  -webkit-mask-image: linear-gradient(90deg, var(--edge-fade) 90%, transparent);
  mask-image: linear-gradient(90deg, var(--edge-fade) 90%, transparent);
}}
/* View All card at end of every rail sequence + View All grid overlay */
.ht-viewall-card {{
  flex: 0 0 180px;
  width: 180px;
  min-height: 280px;
  align-self: stretch;
  background: var(--bg-elevated);
  color: var(--ink-primary);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-md);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px;
  cursor: pointer;
  font: inherit;
  text-align: center;
  transition: background-color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-move);
}}
.ht-viewall-card:focus-visible, .ht-viewall-card.is-tv-focused {{
  background: var(--bg-card-hover);
  border-style: solid;
  border-color: var(--accent-cinema);
  transform: translate3d(0, -4px, 0);
}}
@media (hover: hover) and (pointer: fine) {{
  .ht-viewall-card:hover {{
    background: var(--bg-card-hover);
    border-style: solid;
    border-color: var(--line-strong);
  }}
}}
.ht-viewall-icon {{ color: var(--ink-secondary); display: inline-flex; }}
.ht-viewall-label {{ font-size: 1rem; font-weight: 500; }}
.ht-viewall-count {{ font-family: var(--font-mono); font-size: 0.78rem; color: var(--ink-muted); }}
html.ht-easy .ht-viewall-card {{ flex: 0 0 220px; width: 220px; }}
.ht-viewall-overlay {{
  position: fixed; inset: 0; z-index: 110;
  background: var(--scrim-95);
  display: flex; align-items: flex-start; justify-content: center;
  padding: 48px;
  animation: htFadeIn var(--duration-fast) var(--ease-standard);
}}
.ht-viewall-overlay.is-closing {{ animation: htFadeOut var(--duration-exit) var(--ease-exit) forwards; pointer-events: none; }}
.ht-viewall-panel {{
  width: min(1280px, 100%); max-height: calc(var(--vh-fit, 100vh) * 0.9); overflow-y: auto;
  scroll-padding-top: 72px;
  background: var(--bg-elevated); color: var(--ink-primary);
  border-radius: var(--radius-lg); box-shadow: 0 32px 64px var(--focus-shadow);
  padding: 24px;
  animation: htSearchIn var(--duration-fast-max) var(--ease-entrance);
}}
.ht-viewall-overlay.is-closing .ht-viewall-panel {{ animation: htSearchOut var(--duration-exit) var(--ease-exit) forwards; }}
.ht-viewall-head {{ display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 16px; }}
.ht-viewall-head h2 {{ margin: 0; font-size: 1.4rem; font-weight: 500; }}
.ht-viewall-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 16px; }}
.ht-viewall-grid .ht-card {{ width: 100%; flex: initial; }}
.ht-monthly-grid .ht-viewall-card {{ width: 100%; flex: initial; min-height: 220px; }}
html.ht-tv .ht-viewall-overlay, html.ht-tv .ht-viewall-panel {{ backdrop-filter: none !important; -webkit-backdrop-filter: none !important; background: var(--scrim-tv-solid) !important; }}
.ht-likes-overlay {{
  position: fixed; inset: 0; z-index: 112;
  background: var(--scrim-modal);
  display: flex; align-items: flex-start; justify-content: center;
  padding: 48px;
}}
.ht-likes-overlay[hidden] {{ display: none; }}
.ht-likes-panel {{
  width: min(860px, 100%); max-height: calc(var(--vh-fit, 100vh) * 0.9); overflow-y: auto;
  background: var(--bg-elevated); color: var(--ink-primary);
  border-radius: var(--radius-lg); box-shadow: 0 32px 64px var(--focus-shadow);
  padding: 24px;
}}
.ht-likes-head {{ display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }}
.ht-likes-head h2 {{ margin: 0; font-size: 1.4rem; font-weight: 500; }}
.ht-likes-list {{
  display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 8px; margin: 16px 0;
}}
.ht-like-row {{
  display: flex; align-items: center; gap: 12px; min-height: 48px;
  padding: 12px 12px; text-align: left;
  background: var(--bg-card); color: var(--ink-primary);
  border: 1px solid var(--line-subtle); border-radius: var(--radius-md);
}}
.ht-like-row[aria-pressed="true"] {{ border-color: var(--accent-cinema); background: var(--paper-a09); }}
.ht-like-box {{
  flex: 0 0 auto; width: 18px; height: 18px;
  border: 1px solid var(--line-strong); border-radius: 4px;
  display: grid; place-items: center;
}}
.ht-like-row[aria-pressed="true"] .ht-like-box {{
  background: var(--accent-cinema); border-color: var(--accent-cinema);
}}
.ht-like-row[aria-pressed="true"] .ht-like-box::after {{
  content: ""; width: 8px; height: 4px;
  border-left: 2px solid var(--ink-on-gold); border-bottom: 2px solid var(--ink-on-gold);
  transform: rotate(-45deg) translateY(-1px);
}}
.ht-like-title {{ font-size: 0.95rem; font-weight: 600; }}
.ht-like-meta {{ margin-left: auto; font-size: 0.72rem; color: var(--ink-muted); white-space: nowrap; }}
.ht-likes-actions {{ display: flex; align-items: center; justify-content: flex-end; gap: 12px; }}
.ht-likes-count {{ margin-right: auto; color: var(--ink-muted); font-size: 0.85rem; }}
html.ht-easy .ht-like-row {{ min-height: 60px; }}
html.ht-easy .ht-like-title {{ font-size: 1.1rem; }}
html.ht-tv .ht-likes-overlay {{ backdrop-filter: none !important; background: var(--scrim-tv-solid) !important; }}
/* --- Cold-start Pick 3 prompt: non-blocking, TV-focusable, never auto-opens --- */
.ht-taste-onboard {{
  display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
  margin: 16px var(--gutter) 4px; padding: 16px;
  background: var(--bg-elevated); border: 1px solid var(--line-strong);
  border-radius: var(--radius-md);
}}
.ht-taste-onboard-text {{ min-width: 0; flex: 1 1 320px; }}
.ht-taste-onboard-title {{ margin: 0; font-size: 1.05rem; font-weight: 600; color: var(--ink-primary); }}
.ht-taste-onboard-sub {{ margin: 0; font-size: 0.85rem; color: var(--ink-secondary); }}
.ht-taste-onboard-actions {{ display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }}
html.ht-easy .ht-taste-onboard-title {{ font-size: 1.25rem; }}
html.ht-easy .ht-taste-onboard-sub {{ font-size: 1rem; }}
.ht-header-tagline {{
  font-size: 0.84rem;
  color: var(--ink-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 44vw;
}}
.ht-genre-bar {{
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 12px var(--gutter) 4px;
  min-height: 44px;
  mask-image: linear-gradient(90deg, #000 0, #000 94%, transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0, #000 94%, transparent 100%);
}}
.ht-genre-bar::-webkit-scrollbar {{ display: none; }}
.ht-genre-pill {{
  flex: 0 0 auto;
  gap: 8px;
}}
.ht-genre-pill .ht-pill-count {{
  font-family: var(--font-mono);
  font-size: 0.72rem;
  opacity: 0.78;
}}
.ht-genre-pill.is-active {{
  background: var(--ink-primary);
  color: var(--bg-canvas);
  border-color: var(--ink-primary);
}}
.ht-genre-showcase {{
  padding: 12px var(--gutter) 32px;
}}
.ht-showcase-head {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}}
.ht-showcase-title-wrap h2 {{
  margin: 0 0 4px;
  font-size: 1.45rem;
  font-weight: 500;
}}
.ht-showcase-sub {{
  margin: 0;
  color: var(--ink-secondary);
  font-size: 0.9rem;
}}
.ht-showcase-streaming-wrap {{
  margin-bottom: 24px;
}}
.ht-showcase-streaming-title {{
  margin: 0 0 12px;
  font-size: 1.05rem;
  font-weight: 500;
  color: var(--ink-primary);
}}
.ht-genre-grid {{
  margin-top: 8px;
}}

/* --- Home taste section: "Movies for your taste" (rating-driven, live) --- */
.ht-taste-home {{
  margin: 24px var(--gutter) 28px;
  scroll-margin-top: 192px;
}}
.ht-taste-home-shell {{
  padding: 16px 24px 12px;
  border-radius: var(--radius-lg);
  border: 1px solid var(--line-subtle);
  background: var(--bg-elevated);
  overflow: hidden;
}}
.ht-taste-home-head {{
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 8px;
}}
.ht-taste-home-copy {{ min-width: 0; }}
.ht-taste-home-live {{
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--line-subtle);
  background: var(--paper-a06);
  color: var(--accent-match);
  font-size: 0.76rem;
  font-weight: 600;
  white-space: nowrap;
}}
.ht-taste-home-live .ht-live-dot {{
  width: 7px;
  height: 7px;
  background: var(--accent-match);
}}
.ht-taste-home-head h2 {{
  margin: 0;
  font-size: 1.5rem;
  line-height: 1.15;
  font-weight: 600;
  letter-spacing: -0.02em;
  text-wrap: balance;
}}
.ht-taste-home-sub {{
  margin: 4px 0 0;
  max-width: 64ch;
  font-size: 0.84rem;
  color: var(--ink-secondary);
}}
.ht-taste-home-actions {{ display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }}
.ht-taste-tune {{ gap: 8px; }}
.ht-taste-home-dna {{
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  margin-bottom: 8px;
  border: 1px solid var(--line-subtle);
  border-radius: var(--radius-md);
  background: var(--paper-a06);
  overflow: hidden;
}}
.ht-taste-dna-cell {{
  min-width: 0;
  padding: 8px 12px 8px;
  border-right: 1px solid var(--line-subtle);
  display: flex;
  flex-direction: column;
  gap: 1px;
}}
.ht-taste-dna-cell:last-child {{ border-right: 0; }}
.ht-taste-dna-label {{
  font-size: 0.7rem;
  font-weight: 500;
  color: var(--ink-muted);
}}
.ht-taste-dna-value {{
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 0.92rem;
  font-weight: 600;
  color: var(--ink-primary);
}}
.ht-taste-dna-text {{
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}}
.ht-taste-dna-dot {{ flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; }}
.ht-taste-dna-value .ht-ott-ico {{ width: 20px; height: 20px; flex: 0 0 auto; }}
.ht-taste-dna-pct {{
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 0.7rem;
  font-weight: 500;
  color: var(--ink-muted);
  font-variant-numeric: tabular-nums;
}}
.ht-taste-dna-track {{
  display: block;
  height: 3px;
  margin-top: 4px;
  border-radius: var(--radius-pill);
  background: var(--paper-a10);
  overflow: hidden;
}}
.ht-taste-dna-track i {{
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--dna-color, var(--accent-cinema));
  transform-origin: left center;
  transition: transform var(--duration-medium) var(--ease-entrance);
}}
.ht-taste-dna-cell.is-avoid .ht-taste-dna-value {{ color: var(--ink-secondary); }}
.ht-taste-home-body {{
  display: grid;
  grid-template-columns: minmax(330px, 0.8fr) minmax(0, 1.9fr);
  gap: 16px;
  align-items: stretch;
}}
.ht-taste-spotlight {{
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  height: 100%;
  border-radius: var(--radius-md);
  border: 1px solid var(--line-subtle);
  background: var(--bg-card);
  overflow: hidden;
}}
.ht-taste-spot-media {{
  position: relative;
  flex: 1 1 210px;
  min-height: 200px;
  background: linear-gradient(140deg, var(--bg-card-hover) 0%, var(--bg-deep) 100%);
  overflow: hidden;
}}
.ht-taste-spot-media img {{
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: 50% 24%;
  display: block;
}}
.ht-taste-spot-media::after {{
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, var(--scrim-32) 0%, transparent 36%, var(--scrim-95) 100%);
  pointer-events: none;
}}
.ht-taste-spot-kicker {{
  position: absolute;
  top: 12px;
  left: 12px;
  z-index: 1;
  padding: 4px 12px;
  border-radius: var(--radius-pill);
  background: var(--accent-cinema);
  color: var(--ink-on-gold);
  font-size: 0.7rem;
  font-weight: 600;
}}
.ht-taste-spot-match {{
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 1;
  display: flex;
  align-items: baseline;
  gap: 4px;
  padding: 4px 12px;
  border-radius: var(--radius-md);
  background: var(--scrim-84);
  border: 1px solid var(--match-a45);
  color: var(--accent-match);
  font-variant-numeric: tabular-nums;
}}
.ht-taste-spot-match strong {{ font-size: 1.12rem; font-weight: 600; line-height: 1; }}
.ht-taste-spot-match span {{ font-size: 0.7rem; font-weight: 600; }}
.ht-taste-spot-body {{
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 0 0 auto;
  padding: 12px 16px 16px;
}}
.ht-taste-spot-meta {{
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-height: 1.2em;
  font-size: 0.76rem;
  font-weight: 500;
  color: var(--ink-muted);
}}
.ht-taste-spot-meta .ht-meta-score {{ color: var(--accent-cinema); }}
.ht-taste-spot-title {{
  margin: 0;
  font-size: 1.36rem;
  line-height: 1.12;
  font-weight: 600;
  letter-spacing: -0.02em;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}}
.ht-taste-spot-reason {{
  margin: 0;
  color: var(--ink-secondary);
  font-size: 0.86rem;
  line-height: 1.42;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}}
.ht-taste-spot-actions {{
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}}
.ht-taste-spot-actions .ht-btn {{
  min-height: 44px;
  padding: 8px 16px;
  font-size: 0.84rem;
}}
.ht-taste-spot-actions .ht-taste-spot-dismiss {{
  padding-inline: 12px;
  background: transparent;
  border-color: transparent;
  color: var(--ink-muted);
  font-weight: 500;
}}
.ht-taste-spot-actions .ht-taste-spot-dismiss:hover {{
  color: var(--ink-primary);
  background: var(--paper-a06);
  border-color: var(--line-subtle);
}}
.ht-taste-home-picks {{
  display: flex;
  flex-direction: column;
  min-width: 0;
}}
.ht-taste-home-railhead {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 2px 2px 0;
}}
.ht-taste-home-railhead h3 {{
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
  color: var(--ink-primary);
}}
.ht-taste-home-count {{
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.ht-taste-home-empty, .ht-global-empty {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin: 12px 0 4px;
}}
.ht-global-empty {{
  margin: 16px var(--gutter) 24px;
}}
.ht-empty-msg {{
  margin: 0;
  color: var(--ink-secondary);
}}
.ht-taste-rail {{
  --card-w: 236px;
  gap: 16px;
  margin: 0 -24px 0 -4px;
  padding: 4px 24px 4px 4px;
}}
.ht-taste-rail .ht-card {{
  --card-w: 236px;
  flex: 0 0 236px;
  width: 236px;
  animation: none;
}}
/* The personal reason is the point of this shelf: keep it visible even on
   short living-room viewports where the other rails drop their why-lines. */
.ht-taste-rail .ht-why-line {{ display: -webkit-box; }}
.ht-taste-rail .ht-card-body {{ padding: 8px 12px 8px; gap: 4px; }}
.ht-taste-rail .ht-movie-title {{ font-size: 0.94rem; }}
.ht-taste-rail .ht-why-line {{ font-size: 0.8rem; margin-bottom: 2px; }}
/* The whole card opens the detail modal, so the per-card CTA row is redundant
   in this shelf; keeping OTT chips on one line holds the section to one screen. */
.ht-taste-rail .ht-card-cta-row {{ display: none; }}
.ht-taste-rail .ht-ott-row {{ flex-wrap: nowrap; overflow: hidden; padding-top: 2px; }}
.ht-taste-rail .ht-ott-chip {{ flex: 0 0 auto; }}
.ht-match-pill--taste {{
  background: var(--scrim-95);
  border-color: var(--accent-match);
}}
html.ht-easy .ht-taste-home-head h2 {{ font-size: 1.9rem; }}
html.ht-easy .ht-taste-dna-value {{ font-size: 1.05rem; }}
html.ht-easy .ht-taste-spot-title {{ font-size: 1.72rem; }}
html.ht-tv .ht-taste-spotlight,
html.ht-tv .ht-taste-home-shell,
html.ht-tv .ht-taste-dna-cell {{ contain: layout style; }}
@media (max-width: 1180px) {{
  html:not(.is-tv) .ht-taste-home-body {{ grid-template-columns: minmax(0, 1fr); }}
  html:not(.is-tv) .ht-taste-spot-media {{ flex: none; aspect-ratio: 16 / 9; min-height: 0; }}
  html:not(.is-tv) .ht-taste-home-dna {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }}
  html:not(.is-tv) .ht-taste-dna-cell:nth-child(2n) {{ border-right: 0; }}
  html:not(.is-tv) .ht-taste-dna-cell:nth-child(n + 3) {{ border-top: 1px solid var(--line-subtle); }}
}}
@media (max-width: 760px) {{
  html:not(.is-tv) .ht-taste-home {{ margin: 16px 12px 24px; }}
  html:not(.is-tv) .ht-taste-home-shell {{ padding: 16px 16px 16px; }}
  html:not(.is-tv) .ht-taste-home-head {{ flex-direction: column; align-items: flex-start; gap: 12px; }}
  html:not(.is-tv) .ht-taste-home-head h2 {{ font-size: 1.4rem; }}
  html:not(.is-tv) .ht-taste-home-sub {{ font-size: 0.82rem; }}
  html:not(.is-tv) .ht-taste-home-actions {{ width: 100%; }}
  html:not(.is-tv) .ht-taste-home-railhead {{ flex-wrap: wrap; }}
  html:not(.is-tv) .ht-taste-rail {{ margin-right: -16px; padding-right: 16px; }}
  html:not(.is-tv) .ht-taste-rail .ht-card {{ --card-w: 180px; flex-basis: 180px; width: 180px; }}
  html:not(.is-tv) .ht-taste-spot-actions {{ gap: 8px; }}
  html:not(.is-tv) .ht-taste-spot-actions .ht-taste-spot-dismiss {{ width: 100%; }}
  html:not(.is-tv) .ht-search-overlay,
  html:not(.is-tv) .ht-viewall-overlay,
  html:not(.is-tv) .ht-likes-overlay,
  html:not(.is-tv) .ht-pair-overlay,
  html:not(.is-tv) .ht-modal-backdrop {{ padding: 12px; }}
  html:not(.is-tv) .ht-search-panel,
  html:not(.is-tv) .ht-viewall-panel,
  html:not(.is-tv) .ht-likes-panel,
  html:not(.is-tv) .ht-pair-panel {{ padding: 16px; }}
  html:not(.is-tv) .ht-search-top {{ flex-wrap: wrap; }}
  html:not(.is-tv) .ht-search-top .ht-search-input {{ min-width: 0; font-size: 1.1rem; min-height: 52px; padding: 12px 16px; }}
  html:not(.is-tv) .ht-search-top .ht-chip {{ font-size: 0.95rem; padding: 8px 16px; min-height: 44px; }}
}}

/* =====================================================================
 * Direction B: Left navigation rail + clean canvas + mobile bottom tabs
 * ===================================================================== */
.ht-brand-mark {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: 0 0 34px;
  border-radius: 9px;
  background: var(--accent-cinema);
  color: var(--ink-on-gold);
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: -0.02em;
}}
.ht-brand-text {{ min-width: 0; display: flex; flex-direction: column; gap: 1px; }}
.ht-nav-toggle,
.ht-drawer-head,
.ht-nav-backdrop,
.ht-bottom-nav {{ display: none; }}
.ht-header-quick {{ display: flex; align-items: center; gap: 8px; flex: 0 0 auto; }}
.ht-header-quick .ht-lang-select {{ min-height: 40px; padding: 8px 12px; font-size: 0.84rem; }}
.ht-nav-drawer {{ display: contents; }}

/* --- Shared vertical sidebar layout (TV 1080p logical + Laptop 1:1) --- */
html.ht-tv .ht-header,
html:not(.ht-tv) .ht-header {{
  scrollbar-width: none;
}}
html.ht-tv .ht-header::-webkit-scrollbar,
html:not(.ht-tv) .ht-header::-webkit-scrollbar {{ display: none; }}

/* TV (calibrated 1920x1080 logical -> 1280x720 physical) */
html.ht-tv {{
  --gutter: 40px;
  --tv-overscan-y: 22px;
  scroll-padding-top: 24px;
}}
html.ht-tv .ht-header {{
  position: fixed;
  left: 0;
  top: 0;
  bottom: 0;
  width: 304px;
  z-index: 45;
  padding: 20px 16px 36px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
  overflow-x: hidden;
  border-right: 1px solid var(--line-subtle);
  border-bottom: 0;
  background: var(--bg-elevated) !important;
}}
html.ht-tv .ht-topbar {{
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  margin-bottom: 4px;
  padding: 0 4px 12px;
  border-bottom: 1px solid var(--line-subtle);
}}
html.ht-tv .ht-brand {{ gap: 12px; min-width: 0; width: 100%; overflow: hidden; }}
html.ht-tv .ht-brand-text {{ min-width: 0; flex: 1 1 auto; overflow: hidden; }}
html.ht-tv .ht-brand h1 {{ font-size: 1.02rem; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
html.ht-tv .ht-header-tagline {{ display: block; font-size: 0.58rem; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
html.ht-tv .ht-header-meta {{ display: none; }}
html.ht-tv .ht-header-quick {{ width: 100%; }}
html.ht-tv .ht-header-quick .ht-lang-select {{ width: 100%; min-height: 44px; font-size: 0.85rem; }}
html.ht-tv .ht-mood-bar,
html.ht-tv .ht-mood-pills,
html.ht-tv .ht-filter-bar {{
  display: flex;
  flex-direction: column;
  align-items: stretch;
  overflow: visible;
  gap: 8px;
  padding: 0;
  margin: 0;
  -webkit-mask-image: none !important;
  mask-image: none !important;
}}
html.ht-tv .ht-filter-bar {{
  padding-top: 12px;
  border-top: 1px solid var(--line-subtle);
}}
html.ht-tv .ht-filter-sep {{
  flex: 0 0 1px;
  height: 1px;
  width: 100%;
  margin: 8px 0;
  background: var(--line-subtle);
}}
html.ht-tv .ht-mood-bar .ht-chip,
html.ht-tv .ht-mood-pill,
html.ht-tv .ht-filter-bar .ht-chip,
html.ht-tv .ht-filter-bar .ht-profile-btn {{
  width: 100%;
  justify-content: flex-start;
  text-align: left;
  min-height: 44px;
  padding: 8px 12px;
  font-size: 0.78rem;
  border-radius: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
html.ht-tv .ht-mood-pill .ht-pill-label {{
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}}
html.ht-tv .ht-mood-pill .ht-mood-count,
html.ht-tv .ht-mood-pill kbd {{
  flex: 0 0 auto;
}}
html.ht-tv .ht-mood-pill .ht-mood-count {{ margin-left: auto; }}
html.ht-tv .ht-mood-pill.is-active {{
  background: var(--gold-a14);
  color: var(--ink-primary);
  border-color: var(--gold-a35);
  box-shadow: inset 3px 0 0 var(--accent-cinema);
}}
html.ht-tv .ht-mood-pill.is-active .ht-key-badge {{
  background: var(--paper-a12);
  border-color: var(--line-strong);
  color: var(--ink-primary);
}}
html.ht-tv .ht-filter-bar .ht-chip .ht-ott-ico {{ width: 20px; height: 20px; }}
html.ht-tv #ht-main,
html.ht-tv .ht-footer {{
  margin-left: 304px;
  width: calc(100% - 304px);
}}
html.ht-tv .ht-hero {{
  margin: 24px var(--gutter) 12px;
  height: 360px;
  min-height: 360px;
  max-height: 360px;
  padding: 28px 40px;
}}
html.ht-tv .ht-hero-title {{ font-size: 2rem; line-height: 1.08; }}
html.ht-tv .ht-genre-bar {{
  padding: 4px var(--gutter) 8px;
  min-height: 44px;
}}
html.ht-tv .ht-genre-bar .ht-genre-pill {{
  min-height: 40px;
  padding: 8px 16px;
  font-size: 0.78rem;
}}
html.ht-tv .ht-taste-onboard {{
  margin: 8px var(--gutter) 12px;
  padding: 12px 16px;
  gap: 12px;
}}
html.ht-tv .ht-taste-onboard-title {{ font-size: 0.9rem; }}
html.ht-tv .ht-taste-onboard-sub {{ font-size: 0.74rem; }}
html.ht-tv .ht-taste-onboard-actions .ht-btn,
html.ht-tv .ht-taste-onboard-actions .ht-chip {{ min-height: 40px; padding: 8px 16px; font-size: 0.78rem; }}
html.ht-tv .ht-rail-section {{ margin-bottom: 24px; }}
html.ht-tv .ht-rail-header {{ margin-bottom: 8px; }}
html.ht-tv .ht-rail-header h2 {{ font-size: 1.2rem; }}
html.ht-tv .ht-rail {{
  padding: 8px var(--gutter) 16px;
  gap: 16px;
}}
html.ht-tv .ht-rail .ht-card {{
  --card-w: 226px;
  flex: 0 0 226px;
  width: 226px;
}}
html.ht-tv .ht-card-body {{ padding: 8px 12px 12px; gap: 4px; }}
html.ht-tv .ht-movie-title {{ font-size: 0.88rem; -webkit-line-clamp: 1; }}
html.ht-tv .ht-meta-row {{ font-size: 0.68rem; }}
html.ht-tv .ht-ott-chip {{ font-size: 0.68rem; padding: 2px 8px; }}
html.ht-tv .ht-helper-dock {{
  left: auto;
  right: max(32px, var(--tv-safe-x));
  bottom: max(18px, var(--tv-safe-y));
  transform: none;
  font-size: 0.78rem;
  padding: 8px 16px;
  max-width: 52%;
  z-index: 80;
}}
html.ht-tv .ht-rail {{
  padding-right: max(var(--gutter), var(--tv-safe-x));
}}
html.ht-tv.ht-easy .ht-header {{ width: 312px; }}
html.ht-tv.ht-easy #ht-main,
html.ht-tv.ht-easy .ht-footer {{ margin-left: 312px; width: calc(100% - 312px); }}
html.ht-tv.ht-easy .ht-mood-bar .ht-chip,
html.ht-tv.ht-easy .ht-mood-pill,
html.ht-tv.ht-easy .ht-filter-bar .ht-chip,
html.ht-tv.ht-easy .ht-filter-bar .ht-profile-btn {{ min-height: 58px; font-size: 0.96rem; }}

/* Laptop / Desktop (native 1:1 scale, zero TV zoom) */
@media (min-width: 1025px) {{
  html:not(.ht-tv):not(.is-tv) {{
    font-size: 14.5px;
    --gutter: 24px;
    --card-w: 176px;
    scroll-padding-top: 16px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-header {{
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    width: 240px;
    padding: 12px 12px 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    overflow-y: auto;
    overflow-x: hidden;
    background: var(--bg-elevated);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    border-right: 1px solid var(--line-subtle);
    border-bottom: 0;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-topbar {{
    flex-direction: column;
    align-items: stretch;
    gap: 4px;
    margin: 0;
    padding: 0 4px 8px;
    border-bottom: 1px solid var(--line-subtle);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-brand {{ gap: 8px; min-width: 0; }}
  html:not(.ht-tv):not(.is-tv) .ht-brand-mark {{ width: 28px; height: 28px; flex-basis: 28px; border-radius: var(--radius-sm); }}
  html:not(.ht-tv):not(.is-tv) .ht-brand-text {{ min-width: 0; flex: 1 1 auto; }}
  html:not(.ht-tv):not(.is-tv) .ht-brand h1 {{ font-size: 0.96rem; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
  html:not(.ht-tv):not(.is-tv) .ht-header-tagline {{ font-size: 0.7rem; max-width: 100%; display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
  html:not(.ht-tv):not(.is-tv) .ht-header-meta {{ display: flex; flex-direction: column; align-items: flex-start; gap: 2px; font-size: 0.68rem; margin-top: 2px; }}
  html:not(.ht-tv):not(.is-tv) .ht-updated {{ display: none; }}
  html:not(.ht-tv):not(.is-tv) .ht-header-quick {{ width: 100%; }}
  html:not(.ht-tv):not(.is-tv) .ht-header-quick .ht-lang-select {{ width: 100%; min-height: 32px; padding: 4px 8px; font-size: 0.8rem; border-radius: var(--radius-md); }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-bar,
  html:not(.ht-tv):not(.is-tv) .ht-mood-pills {{
    display: flex;
    flex-direction: column;
    align-items: stretch;
    overflow: visible;
    gap: 2px;
    padding: 0;
    margin: 0;
    -webkit-mask-image: none !important;
    mask-image: none !important;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar {{
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: stretch;
    overflow: visible;
    gap: 4px;
    padding: 8px 0 0;
    margin: 0;
    border-top: 1px solid var(--line-subtle);
    -webkit-mask-image: none !important;
    mask-image: none !important;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-filter-sep {{
    flex: 0 0 100%;
    height: 1px;
    width: 100%;
    margin: 4px 0;
    background: var(--line-subtle);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-bar .ht-chip,
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill,
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar .ht-profile-btn {{
    width: 100%;
    justify-content: flex-start;
    text-align: left;
    min-height: 28px;
    padding: 4px 8px;
    gap: 8px;
    font-size: 0.78rem;
    border-radius: var(--radius-md);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar .ht-chip {{
    flex: 1 1 calc(50% - 4px);
    min-width: 0;
    width: auto;
    justify-content: center;
    text-align: center;
    min-height: 26px;
    padding: 4px 8px;
    font-size: 0.72rem;
    border-radius: var(--radius-sm);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar .ht-chip[data-filter-plat="Amazon Prime Video"] {{
    flex: 1 1 100%;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-search-trigger {{
    height: 32px;
    min-height: 32px;
    padding: 4px 8px;
    font-size: 0.78rem;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-search-trigger svg {{ width: 14px; height: 14px; }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill .ht-pill-label {{
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill .ht-mood-count,
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill kbd {{
    flex: 0 0 auto;
    font-size: 0.68rem;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill kbd {{
    padding: 0 4px;
    min-width: 16px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill .ht-mood-count {{ margin-left: auto; }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill.is-active {{
    background: var(--gold-a14);
    color: var(--ink-primary);
    border-color: var(--gold-a35);
    box-shadow: inset 3px 0 0 var(--accent-cinema);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill.is-active .ht-key-badge {{
    background: var(--paper-a12);
    border-color: var(--line-strong);
    color: var(--ink-primary);
  }}
  html:not(.ht-tv):not(.is-tv) #ht-main,
  html:not(.ht-tv):not(.is-tv) .ht-footer {{
    margin-left: 240px;
    width: calc(100% - 240px);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero {{
    margin: 12px var(--gutter) 8px;
    height: 256px;
    min-height: 256px;
    max-height: 256px;
    padding: 20px 24px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero-title {{ font-size: 2rem; margin-bottom: 4px; }}
  html:not(.ht-tv):not(.is-tv) .ht-hero-meta {{ font-size: 0.84rem; margin-bottom: 8px; }}
  html:not(.ht-tv):not(.is-tv) .ht-hero-overview {{ font-size: 0.88rem; line-height: 1.4; margin-bottom: 12px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }}
  html:not(.ht-tv):not(.is-tv) .ht-hero-actions .ht-btn {{ min-height: 36px; padding: 8px 16px; font-size: 0.84rem; border-radius: var(--radius-md); }}
  html:not(.ht-tv):not(.is-tv) .ht-genre-bar {{ padding: 4px var(--gutter) 8px; gap: 8px; }}
  html:not(.ht-tv):not(.is-tv) .ht-genre-bar .ht-genre-pill {{ min-height: 28px; padding: 4px 8px; font-size: 0.76rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-taste-onboard {{ margin: 4px var(--gutter) 8px; padding: 8px 16px; }}
  html:not(.ht-tv):not(.is-tv) .ht-taste-onboard .ht-btn {{ min-height: 32px; padding: 4px 12px; font-size: 0.8rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-rail-section {{ margin-top: 8px; }}
  html:not(.ht-tv):not(.is-tv) .ht-rail-header {{ margin: 0 var(--gutter) 4px; padding: 0; }}
  html:not(.ht-tv):not(.is-tv) .ht-rail-header h2 {{ font-size: 1.12rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-paddle {{ width: 28px; height: 28px; font-size: 1rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-rail {{ gap: 12px; padding: 8px var(--gutter) 16px; }}
  html:not(.ht-tv):not(.is-tv) .ht-card-body {{ padding: 8px 12px; gap: 4px; }}
  html:not(.ht-tv):not(.is-tv) .ht-movie-title {{ font-size: 0.88rem; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; }}
  html:not(.ht-tv):not(.is-tv) .ht-meta-row {{ font-size: 0.7rem; gap: 4px; white-space: nowrap; overflow: hidden; flex-wrap: nowrap; }}
  html:not(.ht-tv):not(.is-tv) .ht-meta-row .ht-social-tag {{ display: none; }}
  html:not(.ht-tv):not(.is-tv) #ht-rails-container .ht-why-line,
  html:not(.ht-tv):not(.is-tv) .ht-quick-play {{ display: none; }}
  html:not(.ht-tv):not(.is-tv) .ht-ott-row {{ display: flex; flex-wrap: nowrap; overflow: hidden; gap: 4px; min-height: 22px; }}
  html:not(.ht-tv):not(.is-tv) .ht-ott-chip {{ padding: 4px 8px; font-size: 0.68rem; white-space: nowrap; }}
  html:not(.ht-tv):not(.is-tv) .ht-card-cta-row {{ margin-top: 2px; gap: 4px; }}
  html:not(.ht-tv):not(.is-tv) .ht-info-btn {{ width: 100%; min-height: 24px; padding: 4px 8px; font-size: 0.7rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-modal {{ width: min(880px, 100%); grid-template-columns: 220px minmax(0, 1fr); }}
}}
@media (min-width: 1025px) and (max-height: 820px) {{
  html:not(.ht-tv):not(.is-tv) {{
    --card-w: 168px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero {{
    margin: 8px var(--gutter) 4px;
    height: 204px;
    min-height: 204px;
    max-height: 204px;
    padding: 16px 24px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero-title {{ font-size: 1.8rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-genre-bar {{ padding: 2px var(--gutter) 4px; }}
  html:not(.ht-tv):not(.is-tv) .ht-taste-onboard {{ margin: 4px var(--gutter) 4px; padding: 8px 12px; }}
  html:not(.ht-tv):not(.is-tv) .ht-rail-section {{ margin-top: 4px; }}
  html:not(.ht-tv):not(.is-tv) .ht-rail {{ padding: 4px var(--gutter) 12px; }}
  html:not(.ht-tv):not(.is-tv) .ht-rail-sub {{ display: none; }}
  html:not(.ht-tv):not(.is-tv) .ht-card-body {{ padding: 8px; gap: 4px; }}
}}

/* Ultrawide 21:9 / 32:9 theater stage cap (centered beside 240px rail) */
@media (min-width: 2100px) {{
  html:not(.ht-tv):not(.is-tv) #ht-main,
  html:not(.ht-tv):not(.is-tv) .ht-footer {{
    max-width: var(--stage-max-width);
    margin-left: calc(240px + max(0px, (100% - 240px - var(--stage-max-width)) / 2));
    margin-right: auto;
  }}
}}

/* Tablet (761px..1024px): crisp native scale + icon-only left rail (expands on tap) */
@media (max-width: 1024px) and (min-width: 761px) {{
  html:not(.ht-tv):not(.is-tv) {{
    font-size: 15.5px;
    --gutter: 20px;
    --card-w: 192px;
    scroll-padding-top: 20px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-header {{
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    width: 68px;
    z-index: 55;
    padding: 16px 12px 20px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    overflow: hidden;
    background: var(--bg-elevated);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    border-right: 1px solid var(--line-subtle);
    border-bottom: 0;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-topbar {{
    flex-direction: column;
    align-items: center;
    margin: 0;
    padding: 0;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-brand-text,
  html:not(.ht-tv):not(.is-tv) .ht-header-tagline,
  html:not(.ht-tv):not(.is-tv) .ht-header-meta,
  html:not(.ht-tv):not(.is-tv) .ht-header-quick .ht-lang-select,
  html:not(.ht-tv):not(.is-tv) .ht-nav-drawer {{ display: none; }}
  html:not(.ht-tv):not(.is-tv) .ht-nav-toggle {{
    display: inline-flex;
    width: 44px;
    height: 44px;
    padding: 0;
    min-height: 44px;
    justify-content: center;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-nav-toggle-label {{ display: none; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-header {{
    width: 280px;
    align-items: stretch;
    padding: 16px 16px 24px;
    overflow-y: auto;
    box-shadow: 24px 0 48px var(--shadow-drawer);
  }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-topbar {{ flex-direction: row; justify-content: space-between; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-brand-text,
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-header-tagline {{ display: flex; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-brand h1 {{ font-size: 1rem; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-header-quick {{ width: 100%; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-header-quick .ht-lang-select {{ display: block; flex: 1; min-height: 44px; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-nav-drawer {{ display: flex; flex-direction: column; gap: 12px; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-drawer-head {{ display: flex; align-items: center; justify-content: space-between; font-size: 0.86rem; font-weight: 600; color: var(--ink-secondary); padding-bottom: 8px; border-bottom: 1px solid var(--line-subtle); }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-mood-bar,
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-mood-pills,
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-filter-bar {{
    display: flex;
    flex-direction: column;
    align-items: stretch;
    overflow: visible;
    gap: 8px;
    padding: 0;
    margin: 0;
  }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-mood-bar .ht-chip,
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-mood-pill,
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-filter-bar .ht-chip,
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-filter-bar .ht-profile-btn {{
    width: 100%;
    justify-content: flex-start;
    min-height: 44px;
    font-size: 0.9rem;
  }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-nav-backdrop {{
    display: block;
    position: fixed;
    inset: 0;
    z-index: 50;
    background: var(--scrim-backdrop);
  }}
  html:not(.ht-tv):not(.is-tv) #ht-main,
  html:not(.ht-tv):not(.is-tv) .ht-footer {{
    margin-left: 68px;
    width: calc(100% - 68px);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero {{
    margin: 16px var(--gutter) 12px;
    height: 310px;
    min-height: 310px;
    max-height: 310px;
    padding: 24px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero-title {{ font-size: 2.15rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-genre-bar {{ padding: 4px var(--gutter) 8px; }}
  html:not(.ht-tv):not(.is-tv) .ht-genre-bar .ht-genre-pill {{ min-height: 44px; font-size: 0.85rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-taste-onboard {{ margin: 8px var(--gutter) 12px; padding: 12px 16px; }}
  html:not(.ht-tv):not(.is-tv) .ht-modal {{
    grid-template-columns: 200px minmax(0, 1fr);
    gap: 20px;
    padding: 24px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-pulse-bars {{ grid-template-columns: minmax(0, 1fr); }}
  html:not(.ht-tv):not(.is-tv) .ht-modal-primary .ht-btn,
  html:not(.ht-tv):not(.is-tv) .ht-modal-actions .ht-btn {{ min-height: 44px; }}
}}

/* Mobile (<= 760px): slim 56px top bar + bottom-sheet drawer + fixed bottom tab bar */
@media (max-width: 760px) {{
  html:not(.ht-tv):not(.is-tv) {{
    font-size: 16px;
    --card-w: 162px;
    --gutter: 16px;
    scroll-padding-top: 68px;
    scroll-padding-bottom: calc(80px + env(safe-area-inset-bottom));
  }}
  html:not(.ht-tv):not(.is-tv) body {{
    padding-bottom: calc(76px + env(safe-area-inset-bottom));
  }}
  html:not(.ht-tv):not(.is-tv) .ht-header {{
    position: sticky;
    top: 0;
    z-index: 45;
    padding: 8px 16px;
    display: flex;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 56px;
    background: var(--bg-canvas);
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    border-bottom: 1px solid var(--line-subtle);
  }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-header {{
    z-index: 96;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-topbar {{
    margin: 0;
    min-width: 0;
    flex: 1 1 auto;
    flex-wrap: nowrap;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-brand {{ gap: 8px; min-width: 0; }}
  html:not(.ht-tv):not(.is-tv) .ht-brand-mark {{ width: 30px; height: 30px; flex-basis: 30px; font-size: 0.72rem; border-radius: 8px; }}
  html:not(.ht-tv):not(.is-tv) .ht-brand h1 {{ font-size: 0.88rem; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
  html:not(.ht-tv):not(.is-tv) .ht-header-tagline,
  html:not(.ht-tv):not(.is-tv) .ht-header-meta {{ display: none; }}
  html:not(.ht-tv):not(.is-tv) .ht-header-quick {{ gap: 8px; }}
  html:not(.ht-tv):not(.is-tv) .ht-header-quick .ht-lang-select {{
    min-height: 44px;
    max-width: 100px;
    padding: 4px 8px;
    font-size: 0.82rem;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-nav-toggle {{
    display: inline-flex;
    min-width: 44px;
    min-height: 44px;
    padding: 0 12px;
    gap: 4px;
    font-size: 0.8rem;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-nav-drawer {{
    display: none;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    top: auto;
    z-index: 98;
    max-height: 82vh;
    overflow-y: auto;
    padding: 16px 16px calc(24px + env(safe-area-inset-bottom));
    background: var(--bg-elevated);
    border-top: 1px solid var(--line-strong);
    border-radius: 16px 16px 0 0;
    flex-direction: column;
    gap: 12px;
  }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-nav-drawer {{ display: flex; }}
  html:not(.ht-tv):not(.is-tv).ht-nav-open .ht-nav-backdrop {{
    display: block;
    position: fixed;
    inset: 0;
    z-index: 90;
    background: var(--scrim-backdrop-strong);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-drawer-head {{
    position: sticky;
    top: -16px;
    z-index: 2;
    background: var(--bg-elevated);
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 0.95rem;
    font-weight: 600;
    color: var(--ink-primary);
    margin: -16px -16px 0;
    padding: 16px 16px 12px;
    border-bottom: 1px solid var(--line-subtle);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-bar,
  html:not(.ht-tv):not(.is-tv) .ht-mood-pills,
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar {{
    display: flex;
    flex-wrap: wrap;
    overflow: visible;
    gap: 8px;
    padding: 0;
    margin: 0;
    -webkit-mask-image: none !important;
    mask-image: none !important;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar {{
    padding-top: 12px;
    border-top: 1px solid var(--line-subtle);
  }}
  html:not(.ht-tv):not(.is-tv) .ht-filter-sep {{ display: none; }}
  html:not(.ht-tv):not(.is-tv) .ht-mood-bar .ht-chip,
  html:not(.ht-tv):not(.is-tv) .ht-mood-pill,
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar .ht-chip,
  html:not(.ht-tv):not(.is-tv) .ht-filter-bar .ht-profile-btn {{
    min-height: 44px;
    padding: 8px 12px;
    font-size: 0.88rem;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero {{
    margin: 12px var(--gutter) 12px;
    height: 276px;
    min-height: 276px;
    max-height: 276px;
    padding: 16px 16px;
    overflow: hidden;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-hero-title {{ display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }}
  html:not(.ht-tv):not(.is-tv) .ht-genre-bar {{ padding: 2px var(--gutter) 8px; }}
  html:not(.ht-tv):not(.is-tv) .ht-genre-bar .ht-genre-pill {{ min-height: 44px; padding: 8px 12px; font-size: 0.82rem; }}
  html:not(.ht-tv):not(.is-tv) .ht-taste-onboard {{ margin: 4px var(--gutter) 12px; padding: 12px 16px; }}
  html:not(.ht-tv):not(.is-tv) .ht-modal-primary {{
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-modal-primary .ht-btn:first-child {{
    grid-column: 1 / -1;
    width: 100%;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-modal-primary .ht-btn {{
    width: 100%;
    min-height: 46px;
    padding: 12px 12px;
    font-size: 0.88rem;
    justify-content: center;
  }}
  html:not(.ht-tv):not(.is-tv) .ht-bottom-nav {{
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 60;
    min-height: calc(64px + env(safe-area-inset-bottom));
    padding: 8px 8px calc(8px + env(safe-area-inset-bottom));
    background: var(--bg-elevated);
    border-top: 1px solid var(--line-subtle);
  }}
  .ht-bottom-tab {{
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-height: 48px;
    padding: 4px 2px;
    background: transparent;
    border: 0;
    color: var(--ink-muted);
    font: inherit;
    font-size: 0.68rem;
    font-weight: 500;
    cursor: pointer;
    text-decoration: none;
  }}
  .ht-drawer-close {{ background: transparent; border: 1px solid var(--line-strong); color: var(--ink-primary); min-height: 44px; padding: 8px 12px; }}
  .ht-bottom-tab.is-active {{ color: var(--accent-cinema); font-weight: 600; }}
  .ht-bottom-tab svg {{ width: 20px; height: 20px; }}
}}
html.ht-tv .ht-bottom-nav {{ display: none !important; }}
  .ht-plus-fab {{
    position: fixed;
    right: 20px;
    bottom: 76px;
    z-index: 950;
    width: 48px;
    height: 48px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line-strong);
    background: var(--accent-cinema);
    color: var(--ink-on-accent);
    font-size: 24px;
    line-height: 1;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 4px 12px var(--shadow-dock);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background-color var(--duration-fast) var(--ease-standard), transform var(--duration-fast-min) var(--ease-standard);
  }}
  .ht-plus-fab:hover {{ background: var(--accent-cinema-hover); }}
  .ht-plus-fab:active {{ transform: scale(0.97); }}
  .ht-plus-fab:focus-visible {{ outline: 2px solid var(--focus-ring); outline-offset: 2px; }}
  @media (min-width: 769px) {{ .ht-plus-fab {{ width: 44px; height: 44px; bottom: 20px; right: 20px; font-size: 22px; }} }}
  html.ht-tv .ht-plus-fab {{ width: 68px; height: 68px; right: 32px; bottom: 32px; font-size: 32px; }}
  html.ht-nav-open .ht-plus-fab {{ opacity: 0; pointer-events: none; }}
  .ht-plus-backdrop {{
    position: fixed;
    inset: 0;
    z-index: 1100;
    background: var(--scrim-modal);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }}
  .ht-plus-backdrop[hidden] {{ display: none; }}
  .ht-plus-modal {{
    width: min(780px, 100%);
    max-height: 86vh;
    overflow-y: auto;
    background: var(--bg-elevated);
    color: var(--ink-primary);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-lg);
    padding: 20px;
    box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
  }}
  .ht-plus-head {{ display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid var(--line-subtle); }}
  .ht-plus-title {{ margin: 0; font-size: 1.2rem; font-weight: 600; letter-spacing: -0.015em; color: var(--ink-primary); }}
  .ht-plus-tabs {{ display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }}
  .ht-plus-tab {{
    min-height: 44px;
    padding: 8px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--line-strong);
    background: transparent;
    color: var(--ink-primary);
    cursor: pointer;
    font: inherit;
    font-size: 0.9rem;
    font-weight: 500;
    transition: background-color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), transform var(--duration-fast-min) var(--ease-standard);
  }}
  .ht-plus-tab:hover {{ background: var(--bg-card-hover); }}
  .ht-plus-tab:active {{ transform: scale(0.97); }}
  .ht-plus-tab.is-active {{ background: var(--accent-cinema); border-color: transparent; color: var(--ink-on-accent); font-weight: 600; }}
  .ht-plus-tab.is-active:hover {{ background: var(--accent-cinema-hover); }}
  .ht-plus-input, .ht-plus-textarea {{
    width: 100%;
    box-sizing: border-box;
    padding: 8px 12px;
    min-height: 44px;
    border-radius: var(--radius-md);
    border: 1px solid var(--line-strong);
    background: var(--paper-a06);
    color: var(--ink-primary);
    font: inherit;
    font-size: 0.9rem;
  }}
  .ht-plus-results {{ margin-top: 12px; }}
  .ht-plus-import-copy {{ margin-top: 0; margin-bottom: 8px; }}
  .ht-plus-select {{ margin-bottom: 8px; }}
  .ht-plus-import-actions {{ display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }}
  .ht-plus-row {{ display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 0; border-bottom: 1px solid var(--line-subtle); flex-wrap: wrap; }}
  .ht-plus-row-title {{ font-weight: 600; color: var(--ink-primary); }}
  .ht-plus-row-actions {{ display: flex; gap: 4px; flex-wrap: wrap; }}
  .ht-plus-chip {{
    min-height: 36px;
    min-width: 36px;
    padding: 4px 8px;
    border-radius: var(--radius-md);
    border: 1px solid var(--line-strong);
    background: var(--paper-a06);
    color: var(--ink-primary);
    cursor: pointer;
    font: inherit;
    font-size: 0.85rem;
    font-variant-numeric: tabular-nums;
    transition: background-color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), transform var(--duration-fast-min) var(--ease-standard);
  }}
  .ht-plus-chip:hover {{ background: var(--bg-card-hover); }}
  .ht-plus-chip:active {{ transform: scale(0.97); }}
  .ht-plus-chip.is-on {{ background: var(--accent-cinema); border-color: transparent; color: var(--ink-on-accent); font-weight: 600; }}
  .ht-plus-profile-head {{ margin: 0 0 8px; font-weight: 600; color: var(--ink-primary); }}
  .ht-plus-stage {{ margin: 8px 0 4px; font-size: 0.88rem; color: var(--ink-secondary); font-variant-numeric: tabular-nums; }}
  .ht-plus-bar {{ height: 8px; border-radius: var(--radius-sm); background: var(--paper-a12); overflow: hidden; margin: 8px 0; }}
  .ht-plus-bar > div {{ height: 100%; background: var(--accent-cinema); }}
  /* Inspo-guided Netflix × Criterion multi-profile switcher & editorial studio */
  .ht-account-bar {{ display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 8px 0 6px; }}
  .ht-account-pill {{
    display: inline-flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
    padding: 6px 14px 6px 6px;
    border-radius: var(--radius-md);
    border: 1px solid var(--line-subtle);
    background: var(--bg-card);
    color: var(--ink-secondary);
    cursor: pointer;
    font: inherit;
    font-size: 0.88rem;
    font-weight: 500;
    transition: background-color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), transform var(--duration-fast-min) var(--ease-standard);
  }}
  .ht-account-pill:hover {{ background: var(--bg-card-hover); color: var(--ink-primary); transform: translate3d(0, -1px, 0); }}
  .ht-account-pill:focus-visible {{ outline: 2px solid var(--focus-ring); outline-offset: 2px; }}
  .ht-account-pill.is-active {{ border-color: var(--accent-cinema); background: var(--paper-a06); color: var(--ink-primary); font-weight: 600; }}
  .ht-account-avatar {{
    width: 32px;
    height: 32px;
    border-radius: 6px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 600;
    font-size: 0.86rem;
    letter-spacing: 0.02em;
    color: var(--ink-on-accent);
    flex-shrink: 0;
  }}
  .ht-account-add {{
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-height: 44px;
    padding: 6px 14px;
    border-radius: var(--radius-md);
    border: 1px dashed var(--line-strong);
    background: transparent;
    color: var(--ink-secondary);
    cursor: pointer;
    font: inherit;
    font-size: 0.86rem;
    font-weight: 600;
    transition: background-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard);
  }}
  .ht-account-add:hover {{ background: var(--bg-card-hover); color: var(--ink-primary); border-style: solid; border-color: var(--accent-cinema); }}
  .ht-account-add:focus-visible {{ outline: 2px solid var(--focus-ring); outline-offset: 2px; }}
  .ht-prof-hero {{
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    padding: 16px;
    margin-top: 12px;
    border-radius: var(--radius-md);
    background: var(--bg-card);
    border: 1px solid var(--line-subtle);
    flex-wrap: wrap;
  }}
  .ht-prof-hero-main {{ display: flex; align-items: center; gap: 14px; min-width: 0; flex: 1 1 260px; }}
  .ht-prof-hero-avatar {{
    width: 52px;
    height: 52px;
    border-radius: 10px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 1.3rem;
    font-weight: 600;
    color: var(--ink-on-accent);
    flex-shrink: 0;
  }}
  .ht-prof-hero-name-row {{ display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }}
  .ht-prof-hero-name {{ margin: 0; font-size: 1.15rem; font-weight: 600; letter-spacing: -0.01em; color: var(--ink-primary); }}
  .ht-prof-badge {{
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 4px;
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.02em;
    background: var(--paper-a06);
    color: var(--ink-secondary);
    border: 1px solid var(--line-subtle);
    white-space: nowrap;
  }}
  .ht-prof-badge.is-primary {{ background: rgba(230, 108, 73, 0.16); color: var(--accent-cinema); border-color: rgba(230, 108, 73, 0.35); }}
  .ht-prof-badge.is-rating {{ background: rgba(201, 164, 97, 0.16); color: var(--accent-gold); border-color: rgba(201, 164, 97, 0.35); font-variant-numeric: tabular-nums; }}
  .ht-prof-badge.is-match {{ background: rgba(99, 181, 139, 0.16); color: var(--accent-match); border-color: rgba(99, 181, 139, 0.35); font-variant-numeric: tabular-nums; }}
  .ht-prof-badge.is-dislike {{ background: rgba(230, 108, 73, 0.14); color: var(--ink-primary); border-color: rgba(230, 108, 73, 0.3); }}
  .ht-prof-genres {{ display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }}
  .ht-prof-boards {{ display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 12px; }}
  @media (max-width: 680px) {{ .ht-prof-boards {{ grid-template-columns: 1fr; }} }}
  .ht-prof-section {{ padding: 14px; border-radius: var(--radius-md); background: var(--bg-card); border: 1px solid var(--line-subtle); margin-top: 12px; }}
  .ht-prof-boards .ht-prof-section {{ margin-top: 0; }}
  .ht-prof-section-wide {{ grid-column: 1 / -1; }}
  .ht-prof-section-title {{ margin: 0 0 10px; font-size: 0.9rem; font-weight: 600; color: var(--ink-primary); display: flex; justify-content: space-between; align-items: center; letter-spacing: -0.005em; }}
  .ht-prof-list {{ display: flex; flex-direction: column; gap: 6px; max-height: 200px; overflow-y: auto; padding-right: 2px; }}
  .ht-prof-item {{ display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 6px; background: var(--paper-a06); font-size: 0.84rem; }}
  .ht-prof-item-title {{ color: var(--ink-primary); font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
  .ht-prof-item-meta {{ color: var(--ink-secondary); font-size: 0.76rem; flex-shrink: 0; text-align: right; max-width: 55%; }}
  .ht-prof-grid {{ display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px; margin-top: 12px; }}
  @media (max-width: 680px) {{ .ht-prof-grid {{ grid-template-columns: repeat(3, minmax(0, 1fr)); }} }}
  .ht-prof-stat {{ padding: 10px 8px; border-radius: 6px; background: var(--bg-card); border: 1px solid var(--line-subtle); text-align: center; min-width: 0; }}
  .ht-prof-stat-val {{ font-size: 1.12rem; font-weight: 600; color: var(--ink-primary); font-variant-numeric: tabular-nums; line-height: 1.2; }}
  .ht-prof-stat-lbl {{ font-size: 0.72rem; color: var(--ink-muted); margin-top: 2px; letter-spacing: 0.01em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
  .ht-prof-form {{ display: flex; flex-direction: column; gap: 8px; }}
  .ht-prof-row-2 {{ display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }}
  @media (max-width: 520px) {{ .ht-prof-row-2 {{ grid-template-columns: 1fr; }} }}
  .ht-plus-meta {{ font-size: 0.85rem; color: var(--ink-muted); font-variant-numeric: tabular-nums; }}
  @media (max-width: 760px) {{
    .ht-plus-tabs {{ display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }}
    .ht-plus-tab {{ padding: 8px 4px; font-size: 0.82rem; text-align: center; white-space: nowrap; }}
    .ht-plus-chip {{ min-height: 44px; min-width: 44px; padding: 8px 12px; }}
  }}
  </style>
</head>
<body>
  <a class="ht-skip-link" href="#ht-main">Skip to movies</a>
  <header class="ht-header" id="ht-sidebar">
    <div class="ht-topbar">
      <div class="ht-brand">
        <span class="ht-brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none" aria-hidden="true" style="width:100%;height:100%;display:block"><rect width="32" height="32" rx="7" fill="var(--accent-cinema)"/><rect x="6.5" y="8" width="4.5" height="16" rx="1.2" fill="var(--ink-on-accent)"/><rect x="21" y="8" width="4.5" height="16" rx="1.2" fill="var(--ink-on-accent)"/><path d="M12.6 11.2L19.4 16L12.6 20.8V11.2Z" fill="var(--ink-on-accent)"/></svg></span>
        <div class="ht-brand-text">
          <h1>Home Theatre AI</h1>
          <span class="ht-header-tagline" id="ht-header-tagline">Picked for your mood · Telugu Cinema</span>
        </div>
      </div>
      <div class="ht-header-meta">
        <span class="ht-updated">Refreshed {html.escape(stamp_date)} · Daily 00:00 IST</span>
        <span class="ht-credit">Curated by <strong>Anjani Kumar</strong></span>
      </div>
    </div>

    <div class="ht-header-quick">
      <select id="ht-movie-lang" class="ht-lang-select" aria-label="Preferred movie language">
        <option value="te" selected>Telugu</option>
        <option value="hi">Hindi</option>
        <option value="en">English</option>
        <option value="ALL">All Languages</option>
      </select>
      <button type="button" class="ht-chip ht-nav-toggle" id="ht-nav-toggle" aria-label="Open navigation and filters" aria-expanded="false" aria-controls="ht-nav-drawer">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
        <span class="ht-nav-toggle-label">Filters</span>
      </button>
    </div>

    <div class="ht-nav-drawer" id="ht-nav-drawer">
      <div class="ht-drawer-head">
        <span>Browse &amp; Filters</span>
        <button type="button" class="ht-chip ht-drawer-close" id="ht-nav-close">Close</button>
      </div>
      <div class="ht-mood-bar" id="ht-mood-bar" role="tablist" aria-label="Mood and genre categories" data-tv-row="controls">
        <canvas class="ht-menu-canvas" id="ht-menu-canvas" aria-hidden="true"></canvas>
        <button type="button" class="ht-chip ht-search-trigger" id="ht-search-trigger" title="Search titles, genres or moods" aria-label="Search movies" aria-haspopup="dialog" aria-expanded="false">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.5"/><path d="M16.2 16.2L21 21" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          <span class="ht-search-trigger-label">Search</span>
        </button>
        <button type="button" class="ht-chip ht-voice-btn" id="ht-voice-btn" title="Search by voice with the TV remote mic" aria-label="Search movies by voice" hidden>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="1.5"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          <span>Voice</span>
        </button>
        <button type="button" class="ht-chip ht-phone-btn" id="ht-phone-btn" title="Use your phone as the mic and keyboard" aria-label="Pair your phone for voice and typing" hidden>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 18.5h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          <span>Phone</span>
        </button>
        <div class="ht-mood-pills" id="ht-mood-pills">{"".join(mood_buttons)}</div>
      </div>

      <div class="ht-filter-bar" aria-label="Viewer profile and OTT filter" data-tv-row="controls">
        <div id="ht-account-bar" class="ht-account-bar" aria-label="Profiles"></div>
        <button type="button" class="ht-profile-btn is-active" data-profile-mode="all_telugu">My Taste (All Telugu)</button>
        <button type="button" class="ht-profile-btn" data-profile-mode="family_telugu">Family (Telugu Focus)</button>
        <button type="button" class="ht-chip" id="ht-easy-toggle" title="A+ Easy Mode: larger buttons, simpler screens" aria-pressed="false">A+ Easy</button>
        <button type="button" class="ht-chip" id="ht-pick-likes" title="Pick movies you like to tune this device's recommendations">Pick Likes</button>
        <div class="ht-filter-sep" role="separator" aria-label="OTT apps filter group"></div>
        {"".join(plat_buttons)}
        <button type="button" class="ht-chip" id="restore-watched" title="My Library: bring back titles you marked watched">Restore Watched</button>
        <button type="button" class="ht-chip" id="reset-ignored" title="My Library: bring back titles you hid with Not for me">Reset Hidden</button>
        <button type="button" class="ht-chip" id="ht-dice-btn" title="Pick one movie for tonight">Roll for tonight</button>
        <button type="button" class="ht-chip" id="ht-scroll-top" title="Jump back to the top of the page">Top</button>
      </div>
    </div>
  </header>

  <main id="ht-main">
    {hero_html}

    <section class="ht-taste-home" id="section-taste-home" aria-labelledby="ht-taste-home-title" hidden>
      <div class="ht-taste-home-shell">
        <div class="ht-taste-home-head" data-tv-row="controls">
          <div class="ht-taste-home-copy">
            <h2 id="ht-taste-home-title">Movies for your taste</h2>
            <p class="ht-taste-home-sub" id="ht-taste-home-sub"></p>
          </div>
          <div class="ht-taste-home-actions">
            <span class="ht-taste-home-live" title="Updates as soon as you rate, like or finish a title"><span class="ht-live-dot" aria-hidden="true"></span>Live</span>
            <button type="button" class="ht-chip ht-taste-tune" id="ht-taste-home-tune" title="Edit the titles you like to retune these picks">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="15" cy="7" r="2" stroke="currentColor" stroke-width="1.6"/><circle cx="9" cy="17" r="2" stroke="currentColor" stroke-width="1.6"/></svg>
              <span>Tune taste</span>
            </button>
          </div>
        </div>
        <div class="ht-taste-home-dna" id="ht-taste-home-dna" aria-label="Your taste profile" hidden></div>
        <div class="ht-taste-home-body">
          <article class="ht-taste-spotlight" id="ht-taste-home-spotlight" aria-live="polite"></article>
          <div class="ht-taste-home-picks">
            <div class="ht-taste-home-railhead">
              <h3>More matches for you</h3>
              <span class="ht-taste-home-count" id="ht-taste-home-count" role="status" aria-atomic="true"></span>
              <div class="ht-rail-paddles" id="ht-taste-home-paddles" aria-hidden="true">
                <button type="button" class="ht-paddle" data-rail-scroll="-1" data-target-rail="rail-taste_home" tabindex="-1" title="Scroll left"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M10 3L5 8l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
                <button type="button" class="ht-paddle" data-rail-scroll="1" data-target-rail="rail-taste_home" tabindex="-1" title="Scroll right"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
              </div>
            </div>
            <div class="ht-rail ht-taste-rail" id="rail-taste_home" data-tv-row="rail"></div>
          </div>
        </div>
        <div class="ht-empty ht-taste-home-empty" id="ht-taste-home-empty" hidden data-tv-row="controls">
          <p class="ht-empty-msg">No personalized matches for the active OTT or language filter.</p>
          <button type="button" class="ht-chip" id="ht-taste-home-reset-filters">Reset OTT &amp; language filters</button>
        </div>
      </div>
    </section>

    <nav class="ht-genre-bar" id="ht-genre-bar" aria-label="Classifier genre filter" data-tv-row="controls">
      <button type="button" class="ht-chip ht-genre-pill is-active" data-genre-filter="ALL" aria-pressed="true"><span class="ht-pill-label">All Genres</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Action" aria-pressed="false"><span class="ht-pill-label">Action</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Comedy" aria-pressed="false"><span class="ht-pill-label">Comedy</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Thriller" aria-pressed="false"><span class="ht-pill-label">Thriller</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Crime" aria-pressed="false"><span class="ht-pill-label">Crime</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Mystery" aria-pressed="false"><span class="ht-pill-label">Mystery</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Sci-Fi" aria-pressed="false"><span class="ht-pill-label">Sci-Fi</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Romance" aria-pressed="false"><span class="ht-pill-label">Romance</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Drama" aria-pressed="false"><span class="ht-pill-label">Drama</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Family" aria-pressed="false"><span class="ht-pill-label">Family</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Horror" aria-pressed="false"><span class="ht-pill-label">Horror</span><span class="ht-pill-count"></span></button>
      <button type="button" class="ht-chip ht-genre-pill" data-genre-filter="Adventure" aria-pressed="false"><span class="ht-pill-label">Adventure</span><span class="ht-pill-count"></span></button>
    </nav>

    <section id="ht-genre-showcase" class="ht-genre-showcase" hidden>
      <div class="ht-showcase-head" data-tv-row="controls">
        <div class="ht-showcase-title-wrap">
          <h2 id="ht-showcase-title">Genre Showcase</h2>
          <p class="ht-showcase-sub" id="ht-showcase-sub"></p>
        </div>
        <button type="button" class="ht-chip" id="ht-showcase-reset">← All Categories</button>
      </div>
      <div class="ht-showcase-streaming-wrap" id="ht-showcase-streaming-wrap" hidden>
        <h3 class="ht-showcase-streaming-title">Streaming Now</h3>
        <div class="ht-rail" id="ht-showcase-streaming" data-tv-row="rail"></div>
      </div>
      <div class="ht-viewall-grid ht-genre-grid" id="ht-genre-grid" data-tv-row="grid"></div>
    </section>

    <div id="ht-rails-container">
      <div class="ht-taste-onboard" id="ht-taste-onboard" hidden data-tv-row="controls">
        <div class="ht-taste-onboard-text">
          <p class="ht-taste-onboard-title">Sharper picks start with three titles</p>
          <p class="ht-taste-onboard-sub" id="ht-taste-onboard-sub">Pick three you love and this device tunes its rails to your taste. Stored on this device only.</p>
        </div>
        <div class="ht-taste-onboard-actions">
          <button type="button" class="ht-btn ht-btn--primary" id="ht-taste-start">Pick 3</button>
          <button type="button" class="ht-chip" id="ht-taste-skip">Not now</button>
        </div>
      </div>
      <div class="ht-empty ht-global-empty" id="ht-global-empty" hidden data-tv-row="controls">
        <p class="ht-empty-msg">No discovery titles match the active OTT, language, or profile filters.</p>
        <button type="button" class="ht-chip" id="ht-global-reset-filters">Reset filters</button>
      </div>
      <section class="ht-rail-section" id="section-continue_watching" data-mood-section="ALL" hidden>
        <div class="ht-rail-header">
          <div>
            <h2>Continue Watching</h2>
            <p class="ht-rail-sub" id="ht-continue-sub">Titles you opened in an OTT app, not yet marked watched</p>
          </div>
        </div>
        <div id="rail-continue_watching" data-tv-row="rail"></div>
      </section>
      {"".join(rails_parts)}
    </div>

    <section class="ht-monthly-section" id="ht-monthly-explorer">
      <div class="ht-monthly-top">
        <div>
          <h2>{year} Monthly Telugu Releases: Select Any Title</h2>
          <p class="ht-rail-sub">Monthly releases, OTT access, cast, and buzz</p>
          <div class="ht-month-stats" aria-label="{html.escape(MONTH_NAMES[current_month])} {year} release stats">
            <span class="ht-stat-chip"><strong data-stat="total">{int(nov_stats.get("total") or len(monthly_data.get(str(current_month)) or []))}</strong> {year} titles indexed</span>
            <span class="ht-stat-chip is-live"><strong data-stat="streaming">{int(nov_stats.get("streaming") or 0)}</strong> {html.escape(MONTH_NAMES[current_month])} titles streaming now</span>
            <span class="ht-stat-chip"><strong data-stat="ott">{int(nov_stats.get("ott_titles") or len([m for m in (monthly_data.get(str(current_month)) or []) if m.get("platforms")]))}</strong> with an OTT home</span>
            <span class="ht-stat-chip"><strong data-stat="lang">{int(nov_stats.get("telugu_verified") or 0)}</strong> <span data-stat-lang-label>Telugu-original verified</span></span>
          </div>
          <span class="ht-search-count" id="ht-search-count" hidden role="status" aria-live="polite" aria-atomic="true"></span>
        </div>
        <div class="ht-month-search-row" data-tv-row="controls" aria-label="Monthly release search controls">
          <input type="search" id="ht-title-search" class="ht-search-input" placeholder="Search movies or moods" aria-label="Search movie title or mood">
          <button type="button" class="ht-chip" id="ht-month-search-clear" title="Clear the monthly search">Clear</button>
          <button type="button" class="ht-chip ht-viewall-card" id="ht-month-viewall-btn" data-viewall-rail="month_{current_month}" data-viewall-title="{html.escape(MONTH_NAMES[current_month])} {year} Releases">View All (<span class="ht-viewall-count">{len(monthly_data.get(str(current_month)) or [])} titles</span>)</button>
        </div>
        <div class="ht-quick-chips" data-tv-row="controls" aria-label="One-tap quick search chips">
          <span class="ht-quick-chips-label" aria-hidden="true">Quick search:</span>
          <button type="button" class="ht-chip ht-quick-search" data-quick-search="comedy">Comedy</button>
          <button type="button" class="ht-chip ht-quick-search" data-quick-search="family">Family</button>
          <button type="button" class="ht-chip ht-quick-search" data-quick-search="thriller">Thriller</button>
          <button type="button" class="ht-chip ht-quick-search" data-quick-search="edge of seat">Edge of Seat</button>
          <button type="button" class="ht-chip ht-quick-search" data-quick-search="classic">2000s Classics</button>
        </div>
      </div>
      <div class="ht-month-tabs" role="tablist" aria-label="Release month selector" data-tv-row="controls">
        {"".join(month_tabs_html)}
      </div>
      {"".join(month_panels_html)}
    </section>

    <section class="ht-insights-section" id="ht-social-insights">
      <h2 style="margin:0;font-size:1.25rem;">How recommendations learn from X, Instagram and Reddit</h2>
      <p class="ht-rail-sub">Signals from Reddit, X and Instagram Reels, with fan hype damped</p>
      <div class="ht-insights-grid">
        {"".join(insights_cards)}
      </div>
    </section>
  </main>

  <footer class="ht-footer">
    <span class="ht-footer-brand">Home Theatre AI · Telugu Cinema TV Edition</span>
    <span class="ht-footer-sep" aria-hidden="true">•</span>
    <span class="ht-footer-credit">Made by <strong>ANJANI KUMAR</strong></span>
  </footer>

  <div class="ht-nav-backdrop" id="ht-nav-backdrop" hidden></div>
  <nav class="ht-bottom-nav" id="ht-bottom-nav" aria-label="Mobile navigation">
    <button type="button" class="ht-bottom-tab is-active" id="ht-tab-home" aria-label="Home">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 10.5L12 4l8 6.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
      <span>Home</span>
    </button>
    <button type="button" class="ht-bottom-tab" id="ht-tab-moods" aria-label="Browse moods">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3l2.1 5.9L20 11l-5.9 2.1L12 19l-2.1-5.9L4 11l5.9-2.1z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
      <span>Moods</span>
    </button>
    <button type="button" class="ht-bottom-tab" id="ht-tab-filters" aria-label="Open filters">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
      <span>Filters</span>
    </button>
    <button type="button" class="ht-bottom-tab" id="ht-tab-library" aria-label="My Library">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 5.5A2.5 2.5 0 0 1 7.5 3H19v17H7.5A2.5 2.5 0 0 0 5 22z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
      <span>Library</span>
    </button>
    <button type="button" class="ht-bottom-tab" id="ht-tab-remote" aria-label="Search or Phone Remote">
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5" stroke="currentColor" stroke-width="1.8"/><path d="M10.5 18.5h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
      <span>Remote</span>
    </button>
  </nav>

  <div class="ht-search-overlay" id="ht-search-overlay" hidden>
    <div class="ht-search-panel" role="dialog" aria-modal="true" aria-label="Search Telugu, Hindi and English cinema">
      <div class="ht-search-top" data-tv-row="controls">
        <svg class="ht-search-glyph" width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="2"/><path d="M16.2 16.2L21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input type="search" id="ht-global-search" class="ht-search-input" placeholder="Search Telugu, Hindi &amp; English titles, genres or moods…" autocomplete="off" spellcheck="false" aria-label="Search the full Telugu, Hindi and English catalog">
        <button type="button" class="ht-chip ht-voice-btn" id="ht-voice-btn-overlay" aria-label="Search by voice with the TV remote mic" hidden>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="2"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <span>Speak</span>
        </button>
        <button type="button" class="ht-chip ht-phone-btn" id="ht-phone-btn-overlay" aria-label="Pair your phone for voice and typing" hidden>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.5" stroke="currentColor" stroke-width="2"/><path d="M10.5 18.5h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
          <span>Phone</span>
        </button>
        <button type="button" class="ht-chip" id="ht-search-close">Close</button>
      </div>
      <div class="ht-quick-chips" data-tv-row="controls" aria-label="One-tap quick search chips">
        <span class="ht-quick-chips-label" aria-hidden="true">Try:</span>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="comedy">Comedy</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="family">Family</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="thriller">Thriller</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="action">Action</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="classic">2000s Classics</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="Netflix">Netflix</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="Amazon Prime Video">Prime Video</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="ZEE5">ZEE5</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="hindi">Hindi</button>
        <button type="button" class="ht-chip ht-quick-search" data-quick-search="english">English</button>
      </div>
      <div class="ht-search-results" id="ht-search-results" data-tv-row="grid" hidden></div>
      <div class="ht-search-similar-wrap" id="ht-search-similar-wrap" hidden>
        <h3 class="ht-search-similar-title" id="ht-search-similar-title"></h3>
        <div class="ht-search-results ht-search-similar" id="ht-search-similar" data-tv-row="grid"></div>
      </div>
      <p class="ht-search-hint" id="ht-search-hint">Type to search Telugu, Hindi &amp; English titles, genres or moods: try “thriller”, “family comedy” or a title.</p>
    </div>
  </div>

  <div class="ht-viewall-overlay" id="ht-viewall-overlay" hidden>
    <div class="ht-viewall-panel" role="dialog" aria-modal="true" aria-labelledby="ht-viewall-title">
      <div class="ht-viewall-head" data-tv-row="controls">
        <div>
          <h2 id="ht-viewall-title">All Titles</h2>
          <span class="ht-updated" id="ht-viewall-meta"></span>
        </div>
        <button type="button" class="ht-chip" id="ht-viewall-close">Close</button>
      </div>
      <div class="ht-viewall-grid" id="ht-viewall-grid" data-tv-row="grid"></div>
    </div>
  </div>

  <div class="ht-likes-overlay" id="ht-likes-overlay" hidden>
    <div class="ht-likes-panel" role="dialog" aria-modal="true" aria-labelledby="ht-likes-title">
      <div class="ht-likes-head" data-tv-row="controls">
        <div>
          <h2 id="ht-likes-title">Pick a few you like</h2>
          <p class="ht-rail-sub" id="ht-likes-sub">Saved on this device. No account, no upload.</p>
        </div>
        <button type="button" class="ht-chip" id="ht-likes-close">Close</button>
      </div>
      <div class="ht-likes-list" id="ht-likes-list" data-tv-row="grid"></div>
      <div class="ht-likes-actions" data-tv-row="controls">
        <span class="ht-likes-count" id="ht-likes-count" role="status" aria-live="polite" aria-atomic="true"></span>
        <button type="button" class="ht-btn ht-btn--secondary" id="ht-likes-cancel">Cancel</button>
        <button type="button" class="ht-btn ht-btn--primary" id="ht-likes-save">Save likes</button>
      </div>
    </div>
  </div>

  <!-- v3.3.2 Phone-as-mic pairing: QR + 4-digit code; the phone companion
       page (remote.html) sends speech/typed text over an ephemeral Supabase
       broadcast channel, which lands in the same htOnVoiceResult path. -->
  <div class="ht-pair-overlay" id="ht-pair-overlay" hidden>
    <div class="ht-pair-panel" role="dialog" aria-modal="true" aria-label="Pair your phone">
      <h2 class="ht-pair-title">Pair your phone</h2>
      <p class="ht-pair-sub">Scan with any phone, or open the link and enter the code. The phone becomes the TV’s mic &amp; keyboard.</p>
      <div class="ht-pair-qr" id="ht-pair-qr" aria-hidden="true"></div>
      <p class="ht-pair-url" id="ht-pair-url"></p>
      <div class="ht-pair-code-row" data-tv-row="controls">
        <span aria-hidden="true">Code</span>
        <strong class="ht-pair-code" id="ht-pair-code">••••</strong>
        <button type="button" class="ht-chip" id="ht-pair-shuffle" title="Generate a fresh pairing code">Shuffle</button>
      </div>
      <div class="ht-pair-status" id="ht-pair-status" role="status">Waiting for a phone…</div>
      <p class="ht-pair-hotline" id="ht-pair-hotline" hidden>Or call <strong id="ht-pair-hotline-number"></strong> and just speak your search</p>
      <div class="ht-pair-actions" data-tv-row="controls">
        <button type="button" class="ht-chip" id="ht-pair-close">Close</button>
      </div>
    </div>
  </div>

  <!-- Live contextual remote helper: shows exactly what OK will do, always visible in the 5% safe zone -->
  <div class="ht-helper-dock" id="ht-helper-dock" aria-live="polite" role="status">
    <kbd id="ht-dock-key">OK</kbd>
    <span id="ht-dock-text">Open title</span>
  </div>

  <div class="ht-modal-backdrop" id="ht-modal-backdrop" hidden>
    <div class="ht-modal" id="ht-modal" role="dialog" aria-modal="true" aria-labelledby="ht-modal-title">
      <div>
        <img class="ht-modal-poster" id="ht-modal-poster" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2' height='3'%3E%3Crect width='2' height='3' fill='%230b101b'/%3E%3C/svg%3E" alt="" data-slot="modal poster">
      </div>
      <div>
        <div class="ht-social-tag" id="ht-modal-badge"></div>
        <h2 class="ht-modal-title" id="ht-modal-title"></h2>
        <div class="ht-modal-sub" id="ht-modal-sub"></div>
        <div class="ht-rate-box" id="ht-rate-box">
          <div class="ht-rate-head">
            <span class="ht-rate-title">Your rating</span>
            <span class="ht-rate-hint" id="ht-rate-hint">Left / Right to rate</span>
          </div>
          <div class="ht-rate-control" id="ht-rate-control" role="slider" tabindex="0"
               aria-label="Rate this title from 0 to 5 stars"
               aria-valuemin="0" aria-valuemax="5" aria-valuenow="0" aria-valuetext="Not rated">
            <div class="ht-rate-stars" id="ht-rate-stars" aria-hidden="true"></div>
            <span class="ht-rate-value" id="ht-rate-value" aria-live="polite">Not rated</span>
          </div>
        </div>
        <div class="ht-modal-genres" id="ht-modal-genres" aria-label="Genres"></div>
        <div class="ht-modal-primary" id="ht-modal-primary"></div>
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

        <div class="ht-ai-box" id="ht-ai-box">
          <div class="ht-ai-head">
            <span id="ht-ai-engine">Classifier</span>
            <span class="ht-ai-badge" id="ht-ai-edge-badge"></span>
          </div>
          <div class="ht-ai-moods" id="ht-ai-moods"></div>
          <div class="ht-ai-metric">
            <span id="ht-ai-lang-label">Telugu-original confidence</span>
            <div class="ht-bar-track"><div class="ht-bar-fill" id="ht-ai-telugu-bar" style="width:90%"></div></div>
            <strong id="ht-ai-telugu-val">90%</strong>
          </div>
          <div class="ht-ai-metric">
            <span>Edge-of-seat tension</span>
            <div class="ht-bar-track"><div class="ht-bar-fill ht-bar-fill--edge" id="ht-ai-edge-bar" style="width:60%"></div></div>
            <strong id="ht-ai-edge-val">60</strong>
          </div>
          <div class="ht-ai-ott" id="ht-ai-ott"></div>
          <p class="ht-ai-verdict" id="ht-ai-verdict"></p>
        </div>

        <div class="ht-modal-actions" id="ht-modal-actions"></div>
      </div>
    </div>
  </div>

  <script id="ht-catalog-data" type="application/json">{safe_json_blob}</script>
  <script id="ht-menu-data" type="application/json">{safe_menu_blob}</script>
  <script id="ht-classifier-model" type="application/json">{safe_model_blob}</script>
  <script src="voice-config.js"></script>
  <script>
    (function () {{
      const IS_LOW_RAM_TV = Boolean(window.HTAndroidBridge)
        || /HomeTheatreTV|SmartTV|Android TV|BRAVIA|AFT|SHIELD|Chromecast|AI PONT|MiBOX|Amlogic/i.test(navigator.userAgent || "")
        || (typeof navigator.deviceMemory === "number" && navigator.deviceMemory <= 2);
      // Script present: gate 62's hidden-at-rest states (helper dock entrance)
      // only apply from here on, so a failed script can never ship a blank page.
      document.documentElement.classList.add("has-js");
      if (IS_LOW_RAM_TV) document.documentElement.classList.add("ht-tv");

      const STORAGE_KEY = "ht_ai_watched_v1";
      const IGNORE_KEY = "ht_ai_ignored_v1";
      const LAUNCH_KEY = "ht_ai_launch_v1";
      const DEVICE_KEY = "ht_device_v1";
      const CATALOG = JSON.parse(document.getElementById("ht-catalog-data").textContent || "{{}}");
      const CATALOG_LIST = Object.values(CATALOG);
      const CATALOG_LANGS = new Set(["te", "hi", "en"]);
      // Device class drives which signals win: a TV leans family/comfort, a
      // phone leans quick comedy/thriller. It is derived from the UA, never an IP.
      const IS_MOBILE_UA = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "")
        && !IS_LOW_RAM_TV;
      const DEVICE_CLASS = IS_LOW_RAM_TV ? "tv" : (IS_MOBILE_UA ? "mobile" : "desktop");
      // Low-RAM TVs: downsize baked poster URLs (w342 -> w185). Cards render at
      // ~215 design px, which is ~143 device px on a 961x541-class panel — the
      // w342 decode cost 5x the visible pixels and showed up as 200ms frame
      // spikes while scrolling. Hero backdrops keep w780 (full-bleed cover).
      if (IS_LOW_RAM_TV) {{
        CATALOG_LIST.forEach((m) => {{
          if (m && typeof m.poster_url === "string" && m.poster_url.includes("/w342/")) {{
            m.poster_url = m.poster_url.replace("/w342/", "/w185/");
          }}
        }});
      }}

      /* TV viewport calibration — MUST run before any layout-dependent code.
       * The 10-foot design is calibrated for 1920x1080; panels reporting other
       * logical sizes (720p TVs, 4K TVs, odd panels) get one uniform zoom so
              * cards, chrome and text keep the same angular size on every screen.
        * The floor stays BELOW the true fit scale so small logical panels
        * (a 961x541 WebView on a 720p-class TV -> scale 0.5) still render the
        * whole 1080p design inside the viewport: clamping to a higher floor
        * overflows and clips the header, the rails, the 6th card and the
        * modal, which is the clipping the live-TV audit captured. Overscan is
        * the launcher's job, not the design's.
        * Users can fine-tune their own panel with localStorage "ht_tv_zoom". */
      (function calibrateTvZoom() {{
        const saved = parseFloat((function () {{
          try {{ return localStorage.getItem("ht_tv_zoom") || ""; }} catch (_) {{ return ""; }}
        }})());
        const hasUserZoom = !isNaN(saved) && saved >= 0.5 && saved <= 3;
        function applyScale() {{
          try {{
            if (!hasUserZoom && !IS_LOW_RAM_TV) {{
              document.documentElement.style.zoom = "";
              document.documentElement.classList.remove("is-tv");
              document.documentElement.style.setProperty("--vh-fit", window.innerHeight + "px");
              document.documentElement.style.setProperty("--vw-fit", window.innerWidth + "px");
              return;
            }}
            let scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
            if (!isFinite(scale) || scale <= 0) return;
            scale = Math.min(2.4, Math.max(0.45, scale));
            if (hasUserZoom) scale = saved;
            document.documentElement.style.zoom = String(scale);
            // Calibrated panels keep the 1080p design: opt every viewport-dependent
            // media query out for them (is-tv), and expose a zoom-safe viewport unit.
            if (Math.abs(scale - 1) > 0.01) document.documentElement.classList.add("is-tv");
            else document.documentElement.classList.remove("is-tv");
            const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
            document.documentElement.style.setProperty("--vh-fit", Math.round(window.innerHeight / z) + "px");
            document.documentElement.style.setProperty("--vw-fit", Math.round(window.innerWidth / z) + "px");
          }} catch (err) {{ /* never block the app over calibration */ }}
        }}
        applyScale();
        // Safety nets: some TV WebViews report stale metrics for the first
        // moments after resume/install — re-measure shortly after startup.
        setTimeout(applyScale, 1200);
        setTimeout(applyScale, 3200);
        // v3.3.1 fix: some TV firmwares report pre-resize viewport metrics during
        // app install / resume transitions, which locked a wrong one-time zoom in.
        // Recalibrate (debounced) whenever the viewport settles to a new size.
        let lastW = -1, lastH = -1, resizeTimer = 0;
        window.addEventListener("resize", () => {{
          if (hasUserZoom) return; // a user-set zoom always wins
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {{
            if (window.innerWidth === lastW && window.innerHeight === lastH) return;
            lastW = window.innerWidth; lastH = window.innerHeight;
            applyScale();
          }}, 250);
        }}, {{ passive: true }});
      }})();
      const MENU = JSON.parse(document.getElementById("ht-menu-data").textContent || "[]");
      const CLIENT_MODEL = JSON.parse(document.getElementById("ht-classifier-model").textContent || "{{}}");
      const MOOD_COLORS = {{}};
      MENU.forEach((m) => {{ MOOD_COLORS[m.key] = m.color; MOOD_COLORS[m.key + "_label"] = m.label; }});

      /* OTT platform logos: every launch surface (card chips, quick-play, hero,
       * modal buttons) shows the platform's own brand icon before its label. */
      const OTT_ICONS = {{
        "Netflix": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#141414"/><path fill="#E50914" d="M6.5 4h3v16h-3zM14.5 4h3v16h-3zM9.5 4h3l2 16h-3z"/></svg>',
        "Amazon Prime Video": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#13344D"/><path d="M4.9 12.6q7.1 5.2 14.2 0" fill="none" stroke="#00A8E1" stroke-width="2.4" stroke-linecap="round"/><path d="M17 11.2l4.3-1.7-1.1 4.4z" fill="#00A8E1"/></svg>',
        "JioHotstar": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#0D1B4B"/><path fill="#1F80E0" d="M12 4.8l2 4 4.4.6-3.2 3.1.75 4.4L12 14.9l-3.95 2 .75-4.4-3.2-3.1 4.4-.6z"/><path fill="#FFB400" d="M12 9.4l.85 1.7 1.9.3-1.35 1.3.3 1.9-1.7-.9-1.7.9.3-1.9-1.35-1.3 1.9-.3z"/></svg>',
        "aha": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#E11D48"/><text x="12" y="16.6" font-family="Arial,Helvetica,sans-serif" font-size="9.2" font-weight="800" letter-spacing="-0.4" fill="#fff" text-anchor="middle">aha</text></svg>',
        "SonyLIV": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#1A237E"/><text x="12" y="16.1" font-family="Arial,Helvetica,sans-serif" font-size="9" font-weight="800" letter-spacing="-0.3" fill="#fff" text-anchor="middle">LIV</text></svg>',
        "ZEE5": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#2E1065"/><text x="12" y="15.9" font-family="Arial,Helvetica,sans-serif" font-size="7.4" font-weight="800" letter-spacing="-0.3" fill="#fff" text-anchor="middle">ZEE<tspan fill="#E879F9">5</tspan></text></svg>',
        "Sun NXT": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#F97A00"/><circle cx="12" cy="12" r="3.4" fill="#fff"/><g stroke="#fff" stroke-width="1.4" stroke-linecap="round"><path d="M12 4.6v2.4M12 17v2.4M4.6 12h2.4M17 12h2.4M6.9 6.9l1.7 1.7M15.4 15.4l1.7 1.7M17.1 6.9l-1.7 1.7M8.6 15.4l-1.7 1.7"/></g></svg>',
        "ETV Win": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#B91C1C"/><text x="12" y="16" font-family="Arial,Helvetica,sans-serif" font-size="8.2" font-weight="800" fill="#fff" text-anchor="middle">ETV</text></svg>',
        "Apple TV": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#111827"/><text x="12" y="15.8" font-family="Arial,Helvetica,sans-serif" font-size="7.5" font-weight="800" fill="#fff" text-anchor="middle">tv+</text></svg>',
        "Lionsgate Play": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#1E293B"/><text x="12" y="15.8" font-family="Arial,Helvetica,sans-serif" font-size="7.6" font-weight="800" fill="#38BDF8" text-anchor="middle">LGP</text></svg>',
        "MUBI": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#0F172A"/><text x="12" y="15.6" font-family="Arial,Helvetica,sans-serif" font-size="6.8" font-weight="800" fill="#fff" text-anchor="middle">MUBI</text></svg>',
        "Vi Movies & TV": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#BE123C"/><text x="12" y="16" font-family="Arial,Helvetica,sans-serif" font-size="8.8" font-weight="800" fill="#fff" text-anchor="middle">Vi</text></svg>',
        "YouTube": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#DC2626"/><path fill="#fff" d="M9.5 7.5v9l7-4.5z"/></svg>'
      }};
      const OTT_ICON_TEMPLATES = {{}};
      Object.keys(OTT_ICONS).forEach((plat) => {{
        const span = document.createElement("span");
        span.className = "ht-ott-ico";
        span.setAttribute("aria-hidden", "true");
        span.setAttribute("data-ico-plat", plat);
        span.innerHTML = OTT_ICONS[plat];
        OTT_ICON_TEMPLATES[plat] = span;
      }});
      function ottIconSpan(platform) {{
        const tpl = OTT_ICON_TEMPLATES[String(platform || "").trim()];
        return tpl ? tpl.cloneNode(true) : null;
      }}
      function injectOttIcon(el) {{
        if (!el) return;
        const first = el.firstElementChild;
        if (first && first.classList.contains("ht-ott-ico")) return;
        const ico = ottIconSpan(el.getAttribute("data-platform"));
        if (ico) el.insertBefore(ico, el.firstChild);
        /* The logo replaces the generic play arrow on chips/buttons. */
        let tn = el.lastChild;
        while (tn && tn.nodeType !== 3) tn = tn.previousSibling;
        if (tn && tn.nodeValue.indexOf("▶ ") === 0) tn.nodeValue = tn.nodeValue.slice(2);
      }}
      /* Rewrite a launch label without wiping its platform logo. */
      function setLaunchText(el, txt) {{
        if (!el) return;
        if (txt.indexOf("▶ ") === 0) txt = txt.slice(2);
        const ico = el.querySelector(".ht-ott-ico");
        if (ico) {{
          let tn = el.lastChild;
          while (tn && tn.nodeType !== 3) tn = tn.previousSibling;
          if (tn) tn.nodeValue = txt;
          else el.appendChild(document.createTextNode(txt));
          /* Keep the logo in sync if the preferred platform changed. */
          const plat = String(el.getAttribute("data-platform") || "").trim();
          if (ico.getAttribute("data-ico-plat") !== plat) {{
            const fresh = ottIconSpan(plat);
            if (fresh) el.replaceChild(fresh, ico);
          }}
        }} else {{
          el.textContent = txt;
          injectOttIcon(el);
        }}
      }}
      /* Stamp brand logos onto every statically rendered launch chip/button. */
      document.querySelectorAll("[data-platform]").forEach(injectOttIcon);

      const LANG_LABELS = {{ te: "Telugu", hi: "Hindi", en: "English", ml: "Malayalam", ta: "Tamil", ALL: "All" }};
      let activeMood = "ALL";
      let activeGenre = "ALL";
      let showcaseRenderToken = 0;
      const GENRE_MOODS = new Set(["comedy", "thriller", "edge_of_seat", "adventure", "romance", "family", "horror", "classics_2000s"]);
      const GENRE_TMDB_IDS = {{
        Action: 28, Comedy: 35, Thriller: 53, Crime: 80, Mystery: 9648,
        "Sci-Fi": 878, Romance: 10749, Drama: 18, Family: 10751, Horror: 27, Adventure: 12
      }};
      let activeProfile = "all_telugu";
      let activePlatform = "ALL";
      let activeMovieLang = "te";
      try {{ activeMovieLang = localStorage.getItem("ht_movie_lang") || "te"; }} catch (e) {{}}
      let activeMonth = "{current_month}";
      let searchQuery = "";
      let lastFocusedBeforeModal = null;
      let modalReturnContext = null;
      let pendingTasteHomeSync = false;
      let lastTasteHomeSig = "";
      let swapPillTimer = 0;
      let swapRailsTimer = 0;
      let revealCardTimers = [];

      /* ---------------------------------------------------------------
       * 1. Butter-Smooth 60fps Velocity-Preserving Glide Scroller
       *    Integer-safe and guaranteed to terminate on whole-pixel steps.
       * --------------------------------------------------------------- */
      const scrollAnimState = new WeakMap();

      function getGlideTarget(el, axis) {{
        const isWin = el === window;
        const keyObj = isWin ? document.documentElement : el;
        const st = scrollAnimState.get(keyObj);
        const isX = axis === "x";
        if (st && (isX ? st.rafX : st.rafY) && st[isX ? "x" : "y"] !== null) {{
          return st[isX ? "x" : "y"];
        }}
        return isX ? el.scrollLeft : (isWin ? window.scrollY : el.scrollTop);
      }}

      function glideScroll(el, axis, targetRaw, instant = false) {{
        if (!instant && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {{
          instant = true;
        }}
        const isWin = el === window;
        const maxScroll = isWin
          ? Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
          : (axis === "x" ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight);
        const target = Math.round(Math.max(0, Math.min(targetRaw, Math.max(0, maxScroll))));
        const keyObj = isWin ? document.documentElement : el;

        let st = scrollAnimState.get(keyObj);
        if (!st) {{
          st = {{
            x: null, y: null,
            px: 0, py: 0,
            vx: 0, vy: 0,
            v0x: 0, v0y: 0,
            rafX: 0, rafY: 0,
            sx: 0, sy: 0,
            tx: 0, ty: 0,
            lastX: 0, lastY: 0,
            dx: 220, dy: 220
          }};
          scrollAnimState.set(keyObj, st);
        }}

        const isX = axis === "x";
        const posKey = isX ? "x" : "y";
        const floatKey = isX ? "px" : "py";
        const velKey = isX ? "vx" : "vy";
        const v0Key = isX ? "v0x" : "v0y";
        const rafKey = isX ? "rafX" : "rafY";
        const startKey = isX ? "sx" : "sy";
        const t0Key = isX ? "tx" : "ty";
        const lastTsKey = isX ? "lastX" : "lastY";
        const durKey = isX ? "dx" : "dy";

        const read = () => (isX ? el.scrollLeft : isWin ? window.scrollY : el.scrollTop);
        const write = (v) => {{
          if (isX) el.scrollLeft = v;
          else if (isWin) window.scrollTo(0, v);
          else el.scrollTop = v;
        }};

        if (instant) {{
          if (st[rafKey]) {{ cancelAnimationFrame(st[rafKey]); st[rafKey] = 0; }}
          st[posKey] = target;
          st[floatKey] = target;
          st[velKey] = 0;
          st[v0Key] = 0;
          write(target);
          return;
        }}

        const now = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();
        if (!st[rafKey]) {{
          const curPos = read();
          st[floatKey] = curPos;
          st[velKey] = 0;
          st[startKey] = curPos;
          st[v0Key] = 0;
        }} else {{
          st[startKey] = st[floatKey];
          st[v0Key] = st[velKey];
        }}

        const v0 = st[v0Key] || 0;
        const absV0 = Math.abs(v0);
        const adaptiveDur = absV0 > 0.2
          ? Math.max(170, Math.round(230 - Math.min(60, (absV0 - 0.2) * 35)))
          : 220;

        st[t0Key] = now;
        st[lastTsKey] = now;
        st[durKey] = adaptiveDur;
        st[posKey] = target;
        if (st[rafKey]) return;

        const step = (ts) => {{
          const curTs = ts || ((typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now());
          const goal = st[posKey];
          const start = st[startKey];
          const dur = st[durKey] || 220;
          const segV0 = st[v0Key] || 0;
          const elapsed = Math.max(0, curTs - st[t0Key]);
          const dt = Math.max(1, curTs - (st[lastTsKey] || curTs));
          st[lastTsKey] = curTs;

          const t = dur <= 0 ? 1 : Math.min(1, elapsed / dur);
          const eased = 1 - Math.pow(1 - t, 3);
          const dist = goal - start;
          const k = Math.abs(dist) < 1 ? 0 : Math.max(1.25, Math.min(3, (segV0 * dur) / dist));
          const hermite = eased + (k - 3) * t * (1 - t) * (1 - t);
          const clampedProgress = Math.max(0, Math.min(1, hermite));
          const prevFloat = st[floatKey];
          const nextFloat = t >= 1 ? goal : (start + dist * clampedProgress);
          const curVel = (nextFloat - prevFloat) / dt;
          st[floatKey] = nextFloat;
          st[velKey] = curVel;

          write(Math.round(nextFloat));
          if (t >= 1 || (Math.abs(goal - nextFloat) < 0.5 && Math.abs(curVel) < 0.02)) {{
            write(goal);
            st[floatKey] = goal;
            st[velKey] = 0;
            st[v0Key] = 0;
            st[rafKey] = 0;
            return;
          }}
          st[rafKey] = requestAnimationFrame(step);
        }};
        st[rafKey] = requestAnimationFrame(step);
      }}

      function isSidebarHeader() {{
        const header = document.querySelector(".ht-header");
        if (!header) return false;
        const cs = getComputedStyle(header);
        const r = header.getBoundingClientRect();
        return cs.position === "fixed" && r.width > 0 && r.width <= 360 && r.height >= window.innerHeight * 0.65;
      }}

      function stickyHeaderHeight() {{
        if (isSidebarHeader()) return 16;
        const header = document.querySelector(".ht-header");
        return header ? Math.round(header.getBoundingClientRect().height) : 64;
      }}

      function centerElementInRow(el) {{
        const row = el.closest(".ht-rail, .ht-dock, .ht-mood-pills, .ht-mood-bar, .ht-filter-bar, .ht-month-tabs");
        if (!row) return;
        const rRect = row.getBoundingClientRect();
        const eRect = el.getBoundingClientRect();
        const z = (row.clientWidth && rRect.width)
          ? (rRect.width / row.clientWidth)
          : (parseFloat(getComputedStyle(document.documentElement).zoom) || 1);
        const elLeft = row.scrollLeft + (eRect.left - rRect.left) / z;
        const elWidth = eRect.width / z;
        const maxScroll = Math.max(0, row.scrollWidth - row.clientWidth);
        const items = getFocusableInRow(row);
        let targetLeft;
        if (items.length && el === items[0]) {{
          targetLeft = 0;
        }} else if (items.length && el === items[items.length - 1]) {{
          targetLeft = maxScroll;
        }} else {{
          targetLeft = elLeft - (row.clientWidth - elWidth) / 2;
        }}
        const clamped = Math.max(0, Math.min(maxScroll, targetLeft));
        if (Math.abs(clamped - getGlideTarget(row, "x")) < 1) return;
        glideScroll(row, "x", clamped);
      }}

      let lastWindowScrollAt = 0;

      function getVerticalComfortBand() {{
        const z = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
        const headerEl = document.querySelector(".ht-header");
        const headerBottom = isSidebarHeader()
          ? 0
          : (headerEl ? Math.round(headerEl.getBoundingClientRect().bottom) : stickyHeaderHeight());
        const comfortTop = Math.max(0, headerBottom) + 16 * z;
        let comfortBottom = window.innerHeight - 20 * z;
        const dockEl = document.getElementById("ht-helper-dock") || document.querySelector(".ht-helper-dock");
        if (dockEl && getComputedStyle(dockEl).display !== "none") {{
          const dockRect = dockEl.getBoundingClientRect();
          if (dockRect.height > 0 && dockRect.top > 0) {{
            comfortBottom = Math.min(comfortBottom, Math.round(dockRect.top - 12 * z));
          }}
        }}
        return {{ z, headerEl, comfortTop, comfortBottom }};
      }}

      function frameElementVertically(el) {{
        if (el.closest("#ht-modal")) return;
        if (el.closest(".ht-header") && isSidebarHeader()) return;
        if (el.closest(".ht-header") || el.closest(".ht-hero")) {{
          if (getGlideTarget(window, "y") > 2 || window.scrollY > 2) {{
            glideScroll(window, "y", 0);
          }}
          return;
        }}
        const scroller = el.closest(".ht-viewall-panel, .ht-search-panel, .ht-pair-panel, .ht-likes-panel");
        if (scroller) {{
          const sRect = scroller.getBoundingClientRect();
          const eRect = el.getBoundingClientRect();
          const z = (scroller.clientHeight && sRect.height)
            ? (sRect.height / scroller.clientHeight)
            : (parseFloat(getComputedStyle(document.documentElement).zoom) || 1);
          const padTopV = 72 * z;
          const padBottomV = 24 * z;
          const relTop = eRect.top - sRect.top;
          const relBottom = eRect.bottom - sRect.top;
          if (relTop < padTopV || relBottom > sRect.height - padBottomV) {{
            let targetRelTop = Math.max(padTopV, Math.round(sRect.height * 0.3));
            if (targetRelTop + eRect.height > sRect.height - padBottomV) {{
              targetRelTop = Math.max(padTopV, sRect.height - padBottomV - eRect.height);
            }}
            const desiredTop = scroller.scrollTop + (relTop - targetRelTop) / z;
            const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const clamped = Math.max(0, Math.min(maxTop, desiredTop));
            if (Math.abs(clamped - scroller.scrollTop) >= 1) {{
              glideScroll(scroller, "y", clamped);
            }}
          }}
          return;
        }}
        const {{ z, comfortTop, comfortBottom }} = getVerticalComfortBand();

        const rect = el.getBoundingClientRect();
        if (rect.top >= comfortTop && rect.bottom <= comfortBottom) return;

        const section = el.closest(".ht-rail-section, .ht-monthly-section, .ht-hero") || el;
        const secTop = section.getBoundingClientRect().top;

        const computeDeltaV = (cTop) => {{
          const cBand = comfortBottom - cTop;
          let dV = secTop - cTop;
          if (rect.height > cBand || (rect.bottom - dV) > comfortBottom) {{
            // Tall card, or the section-header framing would clip its bottom:
            // frame the card itself so it stays inside the comfort band.
            dV = rect.top - cTop;
            if ((rect.bottom - dV) > comfortBottom) {{
              dV = rect.bottom - comfortBottom;
            }}
          }} else if ((rect.top - dV) < cTop) {{
            dV = rect.top - cTop;
          }}
          return dV;
        }};

        const deltaV = computeDeltaV(comfortTop);
        const desiredY = Math.max(0, window.scrollY + deltaV);
        if (Math.abs(desiredY - window.scrollY) < 1) return;
        glideScroll(window, "y", desiredY);
      }}

      function compactHeaderHeight() {{
        return stickyHeaderHeight();
      }}

      let sectionPinToken = 0;
      /* Off-screen rail image recycling: defers/recycles img.src -> data-src for
       * rails >2 viewports away so decoded bitmaps stay capped on 1-2 GB TVs. */
      function restoreRailImages(root) {{
        if (!root || !root.querySelectorAll) return;
        if (root.getAttribute && root.getAttribute("data-imgs-restored") === "1") return;
        root.querySelectorAll("img[data-src]").forEach((img) => {{
          const s = img.getAttribute("data-src");
          if (s) {{
            img.setAttribute("src", s);
            img.removeAttribute("data-src");
            img.style.visibility = "";
          }}
        }});
        if (root.setAttribute) root.setAttribute("data-imgs-restored", "1");
      }}
      function recycleRailImages(root) {{
        if (!root || !root.querySelectorAll) return;
        if (root.removeAttribute) root.removeAttribute("data-imgs-restored");
        root.querySelectorAll("[data-imgs-restored]").forEach((n) => n.removeAttribute("data-imgs-restored"));
        root.querySelectorAll(".ht-poster-frame img[src]").forEach((img) => {{
          const s = img.getAttribute("src");
          if (s && s.indexOf("data:") !== 0) {{
            img.setAttribute("data-src", s);
            img.removeAttribute("src");
            img.style.visibility = "hidden";
          }}
        }});
      }}
      (function initRailImageObserver() {{
        if (typeof IntersectionObserver !== "function") return;
        const railSections = document.querySelectorAll(".ht-rail-section");
        if (!railSections.length) return;
        const io = new IntersectionObserver((entries) => {{
          entries.forEach((entry) => {{
            if (entry.isIntersecting) restoreRailImages(entry.target);
            else recycleRailImages(entry.target);
          }});
        }}, {{ rootMargin: "200% 0px 200% 0px", threshold: 0 }});
        railSections.forEach((sec) => io.observe(sec));
      }})();

      function scrollToSection(sec) {{
        if (!sec) return;
        restoreRailImages(sec);
        // Re-pin the target for ~1s: the fold transition and lazy-loaded posters
        // above the rail shift layout after the first jump, and a one-shot target
        // would land the rail title under the sticky header. The loop stops as
        // soon as the user navigates elsewhere or bumps the token (Top chip,
        // D-pad moves) so it can never fight manual scrolling.
        const startMood = activeMood;
        const token = ++sectionPinToken;
        let ticks = 0;
        const repin = () => {{
          ticks += 1;
          if (token !== sectionPinToken) return;
          if (!sec.isConnected || activeMood !== startMood) return;
          const docTop = sec.getBoundingClientRect().top + window.scrollY;
          const targetRaw = docTop - (stickyHeaderHeight() + 16);
          // The brand row folds away once scrollY passes 150, so a jump that crosses
          // that threshold must target the *folded* header height, not the current one.
          const headerAfter = targetRaw > 150 ? compactHeaderHeight() : stickyHeaderHeight();
          glideScroll(window, "y", docTop - (headerAfter + 16));
          if (ticks < 6) setTimeout(repin, 170);
        }};
        repin();
      }}

      /* ---------------------------------------------------------------
       * 2. Watched State & Multi-Faceted Telugu Filtering
       * --------------------------------------------------------------- */
      function getHidden() {{
        try {{
          return ProfileStore.getState().watched;
        }} catch (_) {{
          return new Set();
        }}
      }}

      // Multi-profile uncapped event store (Netflix-style; "Anjani" is always first as "primary").
      // Eliminates the legacy 60-item likes/ratings truncation and 20-item progress cap.
      const PROFILE_ID = "primary";
      const PROFILE_V3_KEY = "ht_profile_events_v3";
      const PROFILES_REGISTRY_KEY = "ht_profiles_registry_v1";
      const ACTIVE_PROFILE_ID_KEY = "ht_active_profile_id_v1";
      const PROFILE_COLORS = ["#e66c49", "#63b58b", "#c9a461", "#6c91c2", "#a57fb8", "#c26c84"];

      function _initialsFor(name) {{
        const parts = String(name || "U").trim().split(/\\s+/).filter(Boolean);
        if (!parts.length) return "U";
        if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
        return (parts[0].slice(0, 1) + parts[1].slice(0, 1)).toUpperCase();
      }}

      function _defaultPrimaryMeta() {{
        return {{
          id: PROFILE_ID,
          name: "Anjani",
          avatarInitials: "A",
          avatarColor: "#e66c49",
          bio: "",
          favoriteGenres: [],
          preferredLanguages: ["te", "hi", "en"],
          preferredPlatforms: [],
          notes: "",
          customInfo: [],
          isPrimary: true,
          sortOrder: 0,
          createdAt: Date.now(),
        }};
      }}

      function _sanitizeProfileMeta(p, idx) {{
        const isPrim = (p && p.id === PROFILE_ID);
        const name = String((p && p.name) || (isPrim ? "Anjani" : "Viewer")).trim().slice(0, 60) || (isPrim ? "Anjani" : "Viewer");
        return {{
          id: String((p && p.id) || PROFILE_ID),
          name: name,
          avatarInitials: _initialsFor(name),
          avatarColor: String((p && p.avatarColor) || PROFILE_COLORS[(idx || 0) % PROFILE_COLORS.length]),
          bio: String((p && p.bio) || "").slice(0, 400),
          favoriteGenres: Array.isArray(p && p.favoriteGenres) ? p.favoriteGenres.map((g) => String(g).trim()).filter(Boolean).slice(0, 20) : [],
          preferredLanguages: Array.isArray(p && p.preferredLanguages) && p.preferredLanguages.length ? p.preferredLanguages.map((l) => String(l).trim()).filter(Boolean).slice(0, 10) : ["te", "hi", "en"],
          preferredPlatforms: Array.isArray(p && p.preferredPlatforms) ? p.preferredPlatforms.map((pl) => String(pl).trim()).filter(Boolean).slice(0, 20) : [],
          notes: String((p && p.notes) || "").slice(0, 1000),
          customInfo: Array.isArray(p && p.customInfo) ? p.customInfo.filter((x) => x && x.label).slice(0, 50) : [],
          isPrimary: isPrim,
          sortOrder: isPrim ? 0 : (Number.isFinite(Number(p && p.sortOrder)) ? Math.max(1, Number(p.sortOrder)) : (idx + 1)),
          createdAt: Number(p && p.createdAt) || Date.now(),
        }};
      }}

      function _loadProfilesRegistry() {{
        try {{
          const parsed = JSON.parse(localStorage.getItem(PROFILES_REGISTRY_KEY) || "null");
          if (!Array.isArray(parsed) || !parsed.length) return [_defaultPrimaryMeta()];
          const mapped = parsed.filter((p) => p && typeof p === "object" && p.id).map((p, i) => _sanitizeProfileMeta(p, i));
          let hasPrimary = mapped.some((p) => p.id === PROFILE_ID);
          if (!hasPrimary) mapped.unshift(_defaultPrimaryMeta());
          mapped.sort((a, b) => (a.isPrimary ? -1 : b.isPrimary ? 1 : (a.sortOrder - b.sortOrder) || (a.createdAt - b.createdAt)));
          return mapped;
        }} catch (_) {{
          return [_defaultPrimaryMeta()];
        }}
      }}

      function _saveProfilesRegistry(list) {{
        try {{
          localStorage.setItem(PROFILES_REGISTRY_KEY, JSON.stringify(list));
          return true;
        }} catch (_) {{ return false; }}
      }}

      function _getActiveProfileId() {{
        try {{
          const id = String(localStorage.getItem(ACTIVE_PROFILE_ID_KEY) || "").trim();
          if (id && _loadProfilesRegistry().some((p) => p.id === id)) return id;
        }} catch (_) {{}}
        return PROFILE_ID;
      }}

      function _profileStorageKey(pid) {{
        const safe = String(pid || PROFILE_ID);
        return safe === PROFILE_ID ? PROFILE_V3_KEY : (PROFILE_V3_KEY + "__" + safe);
      }}

      function _emptyRawProfile(pid) {{
        return {{
          profileId: String(pid || PROFILE_ID),
          version: 3,
          ratings: {{}},
          likes: [],
          watched: [],
          ignored: [],
          watchlist: [],
          progress: [],
          launchCounts: {{}},
          events: [],
        }};
      }}

      function _loadRawProfile(pid) {{
        const targetId = String(pid || _getActiveProfileId());
        try {{
          const raw = JSON.parse(localStorage.getItem(_profileStorageKey(targetId)) || "null");
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) return _emptyRawProfile(targetId);
          return {{
            profileId: targetId,
            version: 3,
            ratings: (raw.ratings && typeof raw.ratings === "object" && !Array.isArray(raw.ratings)) ? raw.ratings : {{}},
            likes: Array.isArray(raw.likes) ? raw.likes.map(Number).filter(Boolean) : [],
            watched: Array.isArray(raw.watched) ? raw.watched.map(Number).filter(Boolean) : [],
            ignored: Array.isArray(raw.ignored) ? raw.ignored.map(Number).filter(Boolean) : [],
            watchlist: Array.isArray(raw.watchlist) ? raw.watchlist.map(Number).filter(Boolean) : [],
            progress: Array.isArray(raw.progress) ? raw.progress.filter((r) => r && Number(r.id)) : [],
            launchCounts: (raw.launchCounts && typeof raw.launchCounts === "object" && !Array.isArray(raw.launchCounts)) ? raw.launchCounts : {{}},
            events: Array.isArray(raw.events) ? raw.events : [],
          }};
        }} catch (_) {{
          return _emptyRawProfile(targetId);
        }}
      }}

      function _saveRawProfile(raw, pid) {{
        const targetId = String(pid || (raw && raw.profileId) || _getActiveProfileId());
        try {{
          localStorage.setItem(_profileStorageKey(targetId), JSON.stringify(raw));
          return true;
        }} catch (err) {{
          try {{ console.warn("ProfileStore save failed", err); }} catch (_) {{}}
          if (typeof window.__onProfileQuotaExceeded === "function") window.__onProfileQuotaExceeded(err);
          return false;
        }}
      }}

      function _normCsvTitle(text) {{
        return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      }}

      function _parseCsvLine(line) {{
        const cells = [];
        let cur = "";
        let inQ = false;
        for (let i = 0; i < line.length; i++) {{
          const ch = line[i];
          if (ch === '"') {{
            if (inQ && line[i + 1] === '"') {{ cur += '"'; i++; }}
            else {{ inQ = !inQ; }}
          }} else if (ch === "," && !inQ) {{
            cells.push(cur);
            cur = "";
          }} else {{
            cur += ch;
          }}
        }}
        cells.push(cur);
        return cells;
      }}

      function _uniquePush(arr, id) {{
        const num = Number(id) || 0;
        if (num && arr.indexOf(num) === -1) arr.push(num);
      }}

      function _removeId(arr, id) {{
        const num = Number(id) || 0;
        return arr.filter((x) => Number(x) !== num);
      }}

      function _mirrorLegacyFromRaw(raw) {{
        try {{
          const ratingMap = {{}};
          const tsMap = {{}};
          Object.keys(raw.ratings || {{}}).forEach((k) => {{
            const id = Number(k);
            const rec = raw.ratings[k];
            const stars = (rec && typeof rec === "object") ? Number(rec.stars) : Number(rec);
            if (id && stars >= 1 && stars <= 5) {{
              ratingMap[id] = stars;
              if (rec && rec.ts > 0) tsMap[id] = Number(rec.ts);
            }}
          }});
          localStorage.setItem(likesKey(), encodeIds(new Set(raw.likes || [])));
          localStorage.setItem(ratingsKey(), encodeRatings(ratingMap));
          localStorage.setItem(RATING_TS_KEY, JSON.stringify(tsMap));
          localStorage.setItem(STORAGE_KEY, JSON.stringify(raw.watched || []));
          localStorage.setItem(IGNORE_KEY, JSON.stringify(raw.ignored || []));
          localStorage.setItem(PROGRESS_KEY, JSON.stringify(raw.progress || []));
          localStorage.setItem(LAUNCH_KEY, JSON.stringify(raw.launchCounts || {{}}));
        }} catch (_) {{}}
      }}

      const ProfileStore = {{
        PROFILE_ID: PROFILE_ID,
        _parseSafeJson: function (text, fallback) {{
          try {{ return JSON.parse(text || ""); }} catch (_) {{ return fallback; }}
        }},
        listProfiles: function () {{
          return _loadProfilesRegistry();
        }},
        getActiveProfileId: function () {{
          return _getActiveProfileId();
        }},
        getActiveProfile: function () {{
          const activeId = _getActiveProfileId();
          const list = _loadProfilesRegistry();
          return list.find((p) => p.id === activeId) || list[0];
        }},
        createProfile: function (input) {{
          const data = (input && typeof input === "object") ? input : {{ name: String(input || "") }};
          const cleanName = String(data.name || "").trim().slice(0, 60);
          if (!cleanName) return null;
          const list = _loadProfilesRegistry();
          const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 20) || "user";
          const newId = "prof_" + slug + "_" + Date.now().toString(36).slice(-4);
          const meta = _sanitizeProfileMeta({{
            id: newId,
            name: cleanName,
            avatarColor: data.avatarColor || PROFILE_COLORS[list.length % PROFILE_COLORS.length],
            bio: data.bio || "",
            favoriteGenres: data.favoriteGenres || [],
            preferredLanguages: data.preferredLanguages || ["te", "hi", "en"],
            preferredPlatforms: data.preferredPlatforms || [],
            notes: data.notes || "",
            customInfo: data.customInfo || [],
            isPrimary: false,
            sortOrder: list.length,
            createdAt: Date.now(),
          }}, list.length);
          list.push(meta);
          _saveProfilesRegistry(list);
          _saveRawProfile(_emptyRawProfile(newId), newId);
          return meta;
        }},
        updateProfileInfo: function (profileId, patch) {{
          const targetId = String(profileId || _getActiveProfileId());
          const list = _loadProfilesRegistry();
          const idx = list.findIndex((p) => p.id === targetId);
          if (idx === -1) return null;
          const cur = list[idx];
          const updated = _sanitizeProfileMeta(Object.assign({{}}, cur, patch || {{}}, {{ id: cur.id, isPrimary: cur.isPrimary, sortOrder: cur.sortOrder }}), idx);
          list[idx] = updated;
          _saveProfilesRegistry(list);
          if (window.SyncAdapter && typeof window.SyncAdapter.enqueue === "function") {{
            try {{
              window.SyncAdapter.enqueue({{
                profile_id: targetId,
                client_event_id: "ev:prof:" + Date.now().toString(36) + ":" + Math.random().toString(36).slice(2, 6),
                type: "profile_info_update",
                itemId: 0,
                value: null,
                meta: {{ name: updated.name, bio: updated.bio, favoriteGenres: updated.favoriteGenres, preferredLanguages: updated.preferredLanguages, preferredPlatforms: updated.preferredPlatforms, notes: updated.notes, customInfo: updated.customInfo }},
                ts: Date.now(),
              }});
            }} catch (_) {{}}
          }}
          return updated;
        }},
        addProfileAddon: function (profileId, label, value) {{
          const cleanLabel = String(label || "").trim().slice(0, 64);
          const cleanVal = String(value || "").trim().slice(0, 500);
          if (!cleanLabel) return null;
          const targetId = String(profileId || _getActiveProfileId());
          const list = _loadProfilesRegistry();
          const cur = list.find((p) => p.id === targetId);
          if (!cur) return null;
          const key = cleanLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48) || ("info_" + Date.now().toString(36));
          const items = (cur.customInfo || []).filter((x) => x && x.key !== key);
          items.push({{ key: key, label: cleanLabel, value: cleanVal, updatedAt: Date.now() }});
          return this.updateProfileInfo(targetId, {{ customInfo: items }});
        }},
        removeProfileAddon: function (profileId, key) {{
          const targetId = String(profileId || _getActiveProfileId());
          const list = _loadProfilesRegistry();
          const cur = list.find((p) => p.id === targetId);
          if (!cur) return null;
          const items = (cur.customInfo || []).filter((x) => x && x.key !== key);
          return this.updateProfileInfo(targetId, {{ customInfo: items }});
        }},
        switchProfile: function (profileId) {{
          const targetId = String(profileId || PROFILE_ID);
          const list = _loadProfilesRegistry();
          if (!list.some((p) => p.id === targetId)) return false;
          try {{ localStorage.setItem(ACTIVE_PROFILE_ID_KEY, targetId); }} catch (_) {{}}
          const raw = _loadRawProfile(targetId);
          _mirrorLegacyFromRaw(raw);
          if (typeof window.htOnProfileSwitch === "function") {{
            try {{ window.htOnProfileSwitch(targetId); }} catch (_) {{}}
          }}
          return true;
        }},
        deleteProfile: function (profileId) {{
          const targetId = String(profileId || "");
          if (!targetId || targetId === PROFILE_ID) return false;
          const list = _loadProfilesRegistry();
          const next = list.filter((p) => p.id !== targetId);
          if (next.length === list.length) return false;
          _saveProfilesRegistry(next);
          try {{ localStorage.removeItem(_profileStorageKey(targetId)); }} catch (_) {{}}
          if (_getActiveProfileId() === targetId) this.switchProfile(PROFILE_ID);
          return true;
        }},
        migrateLegacy: function () {{
          const raw = _loadRawProfile(PROFILE_ID);
          const seenEv = new Set((raw.events || []).map((e) => e && e.client_event_id).filter(Boolean));
          let changed = false;
          const legacyTs = this._parseSafeJson(localStorage.getItem(RATING_TS_KEY), {{}}) || {{}};
          const safeTs = (id) => {{
            const v = legacyTs && typeof legacyTs === "object" ? Number(legacyTs[id] || 0) : 0;
            return (Number.isFinite(v) && v > 0) ? v : 0;
          }};
          const pushEv = (evId, type, itemId, value, ts) => {{
            if (seenEv.has(evId)) return;
            seenEv.add(evId);
            raw.events.push({{ client_event_id: evId, type: type, itemId: Number(itemId) || 0, value: value, meta: {{ source: "legacy_migration" }}, ts: ts || 0 }});
            changed = true;
          }};
          for (let i = 0; i < localStorage.length; i++) {{
            const key = localStorage.key(i) || "";
            if (key.indexOf("ht_likes_v2_") === 0) {{
              decodeIds(localStorage.getItem(key)).forEach((id) => {{
                if (raw.likes.indexOf(id) === -1) {{ raw.likes.push(id); changed = true; }}
                pushEv("mig:like:" + id, "like", id, 1, 0);
              }});
            }} else if (key.indexOf("ht_ratings_v2_") === 0) {{
              const decoded = decodeRatings(localStorage.getItem(key));
              Object.keys(decoded).forEach((k) => {{
                const id = Number(k);
                const stars = Number(decoded[k]);
                if (!id || stars < 1 || stars > 5) return;
                const ts = safeTs(id);
                const prev = raw.ratings[String(id)];
                if (!prev || ts > Number(prev.ts || 0) || (ts === Number(prev.ts || 0) && stars !== Number(prev.stars))) {{
                  raw.ratings[String(id)] = {{ stars: stars, ts: ts }};
                  changed = true;
                }}
                pushEv("mig:rate:" + id + ":" + stars, "rate", id, stars, ts);
              }});
            }}
          }}
          const watchedArr = this._parseSafeJson(localStorage.getItem(STORAGE_KEY), []);
          if (Array.isArray(watchedArr)) watchedArr.forEach((id) => {{
            const num = Number(id) || 0;
            if (num && raw.watched.indexOf(num) === -1) {{ raw.watched.push(num); changed = true; }}
          }});
          const ignoredArr = this._parseSafeJson(localStorage.getItem(IGNORE_KEY), []);
          if (Array.isArray(ignoredArr)) ignoredArr.forEach((id) => {{
            const num = Number(id) || 0;
            if (num && raw.ignored.indexOf(num) === -1) {{ raw.ignored.push(num); changed = true; }}
          }});
          const progArr = this._parseSafeJson(localStorage.getItem(PROGRESS_KEY), []);
          if (Array.isArray(progArr)) {{
            const byId = {{}};
            (raw.progress || []).forEach((r) => {{ if (r && Number(r.id)) byId[Number(r.id)] = r; }});
            progArr.forEach((r) => {{
              if (!r || !Number(r.id)) return;
              const id = Number(r.id);
              const ts = Number(r.ts || 0);
              if (!byId[id] || ts > Number(byId[id].ts || 0)) {{
                byId[id] = {{ id: id, ts: ts, platform: String(r.platform || "") }};
                changed = true;
              }}
            }});
            raw.progress = Object.values(byId).sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
          }}
          const launches = this._parseSafeJson(localStorage.getItem(LAUNCH_KEY), {{}});
          if (launches && typeof launches === "object" && !Array.isArray(launches)) {{
            Object.keys(launches).forEach((p) => {{
              const n = Number(launches[p] || 0);
              if (n > Number(raw.launchCounts[p] || 0)) {{ raw.launchCounts[p] = n; changed = true; }}
            }});
          }}
          if (changed || !localStorage.getItem(PROFILE_V3_KEY)) {{
            _saveRawProfile(raw, PROFILE_ID);
          }}
          if (!localStorage.getItem(PROFILES_REGISTRY_KEY)) {{
            _saveProfilesRegistry([_defaultPrimaryMeta()]);
          }}
          return this.getState(PROFILE_ID);
        }},
        getState: function (pid) {{
          const activeId = String(pid || _getActiveProfileId());
          const raw = _loadRawProfile(activeId);
          const meta = _loadProfilesRegistry().find((p) => p.id === activeId) || _defaultPrimaryMeta();
          const ratings = new Map();
          Object.keys(raw.ratings || {{}}).forEach((k) => {{
            const id = Number(k);
            const rec = raw.ratings[k];
            const stars = (rec && typeof rec === "object") ? Number(rec.stars) : Number(rec);
            const ts = (rec && typeof rec === "object") ? Number(rec.ts || 0) : 0;
            if (id && stars >= 1 && stars <= 5) ratings.set(id, {{ stars: stars, ts: ts }});
          }});
          return {{
            profileId: activeId,
            displayName: meta.name,
            profile: meta,
            ratings: ratings,
            likes: new Set((raw.likes || []).map(Number).filter(Boolean)),
            watched: new Set((raw.watched || []).map(Number).filter(Boolean)),
            ignored: new Set((raw.ignored || []).map(Number).filter(Boolean)),
            watchlist: new Set((raw.watchlist || []).map(Number).filter(Boolean)),
            progress: (raw.progress || []).slice(),
            launchCounts: Object.assign({{}}, raw.launchCounts || {{}}),
            events: (raw.events || []).slice(),
          }};
        }},
        recordEvent: function (type, itemId, value, meta) {{
          const activeId = _getActiveProfileId();
          const raw = _loadRawProfile(activeId);
          const id = Number(itemId) || 0;
          const m = (meta && typeof meta === "object") ? meta : {{}};
          const ts = Number(m.ts || Date.now());
          const ev = {{
            client_event_id: m.client_event_id || ("ev:" + ts.toString(36) + ":" + Math.random().toString(36).slice(2, 8)),
            type: String(type || ""),
            itemId: id,
            value: value,
            meta: m,
            ts: ts,
          }};
          if (ev.type === "rate") {{
            const stars = Math.max(1, Math.min(5, Math.round(Number(value) || 0)));
            if (id && stars >= 1 && stars <= 5) raw.ratings[String(id)] = {{ stars: stars, ts: ts }};
          }} else if (ev.type === "like") {{ _uniquePush(raw.likes, id); }}
          else if (ev.type === "unlike") {{ raw.likes = _removeId(raw.likes, id); }}
          else if (ev.type === "watch") {{ _uniquePush(raw.watched, id); }}
          else if (ev.type === "unwatch") {{ raw.watched = _removeId(raw.watched, id); }}
          else if (ev.type === "ignore") {{ _uniquePush(raw.ignored, id); }}
          else if (ev.type === "unignore") {{ raw.ignored = _removeId(raw.ignored, id); }}
          else if (ev.type === "watchlist_add") {{ _uniquePush(raw.watchlist, id); }}
          else if (ev.type === "watchlist_remove") {{ raw.watchlist = _removeId(raw.watchlist, id); }}
          else if (ev.type === "ott_launch") {{
            const plat = String(m.platform || value || "");
            if (plat) raw.launchCounts[plat] = Number(raw.launchCounts[plat] || 0) + 1;
            if (id) {{
              raw.progress = [{{ id: id, ts: ts, platform: plat }}].concat((raw.progress || []).filter((r) => Number(r.id) !== id));
            }}
          }}
          raw.events.push(ev);
          _saveRawProfile(raw, activeId);
          _mirrorLegacyFromRaw(raw);
          if (window.SyncAdapter && typeof window.SyncAdapter.enqueue === "function") {{
            try {{ window.SyncAdapter.enqueue(Object.assign({{ profile_id: activeId }}, ev)); }} catch (_) {{}}
          }}
          return ev;
        }},
        exportJson: function () {{
          return JSON.stringify(_loadRawProfile(), null, 2);
        }},
        importJson: function (jsonText) {{
          let incoming;
          try {{ incoming = JSON.parse(String(jsonText || "")); }} catch (_) {{ return {{ added: 0, skipped: 0, errors: 1 }}; }}
          if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return {{ added: 0, skipped: 0, errors: 1 }};
          const raw = _loadRawProfile();
          const seenEv = new Set((raw.events || []).map((e) => e && e.client_event_id).filter(Boolean));
          let added = 0;
          let skipped = 0;
          Object.keys(incoming.ratings || {{}}).forEach((k) => {{
            const id = Number(k);
            const rec = incoming.ratings[k];
            const stars = (rec && typeof rec === "object") ? Number(rec.stars) : Number(rec);
            const ts = (rec && typeof rec === "object") ? Number(rec.ts || 0) : 0;
            if (!id || stars < 1 || stars > 5) return;
            const prev = raw.ratings[String(id)];
            if (!prev || ts >= Number(prev.ts || 0)) {{ raw.ratings[String(id)] = {{ stars: stars, ts: ts }}; added++; }} else {{ skipped++; }}
          }});
          ["likes", "watched", "ignored", "watchlist"].forEach((field) => {{
            if (!Array.isArray(incoming[field])) return;
            incoming[field].forEach((id) => {{
              const num = Number(id) || 0;
              if (!num) return;
              if (raw[field].indexOf(num) === -1) {{ raw[field].push(num); added++; }} else {{ skipped++; }}
            }});
          }});
          if (Array.isArray(incoming.events)) {{
            incoming.events.forEach((ev) => {{
              if (!ev || !ev.client_event_id || seenEv.has(ev.client_event_id)) {{ skipped++; return; }}
              seenEv.add(ev.client_event_id);
              raw.events.push(ev);
              added++;
            }});
          }}
          _saveRawProfile(raw);
          _mirrorLegacyFromRaw(raw);
          return {{ added: added, skipped: skipped, errors: 0 }};
        }},
        importCsv: function (csvText, source) {{
          const lines = String(csvText || "").split(/\\r?\\n/).filter((l) => l.trim());
          if (lines.length < 2) return {{ matched: 0, unmatched: 0 }};
          const headers = _parseCsvLine(lines[0]).map((h) => h.trim().toLowerCase());
          const idx = (names) => {{
            for (let i = 0; i < names.length; i++) {{
              const pos = headers.indexOf(names[i]);
              if (pos !== -1) return pos;
            }}
            return -1;
          }};
          const iTitle = idx(["title", "name"]);
          const iYear = idx(["year"]);
          const iRating = idx(["your rating", "rating"]);
          const iDate = idx(["date rated", "date"]);
          if (iTitle === -1 || iRating === -1) return {{ matched: 0, unmatched: lines.length - 1 }};
          const isImdb = String(source || "").toLowerCase() === "imdb";
          const byTitleYear = new Map();
          const byTitleOnly = new Map();
          CATALOG_LIST.forEach((m) => {{
            const nt = _normCsvTitle(m.title);
            const yr = String(m.year || (m.release_date || "").slice(0, 4));
            if (nt) {{
              if (yr) byTitleYear.set(nt + "|" + yr, m.id);
              if (!byTitleOnly.has(nt)) byTitleOnly.set(nt, [m.id]);
              else byTitleOnly.get(nt).push(m.id);
            }}
          }});
          let matched = 0;
          let unmatched = 0;
          for (let r = 1; r < lines.length; r++) {{
            const cols = _parseCsvLine(lines[r]);
            const nt = _normCsvTitle(cols[iTitle]);
            const yr = iYear !== -1 ? String(cols[iYear] || "").trim().slice(0, 4) : "";
            const rawRating = parseFloat(cols[iRating]);
            if (!nt || !Number.isFinite(rawRating)) {{ unmatched++; continue; }}
            let mid = (yr && byTitleYear.get(nt + "|" + yr)) || 0;
            if (!mid) {{
              const cands = byTitleOnly.get(nt) || [];
              if (cands.length === 1) mid = cands[0];
            }}
            if (!mid) {{ unmatched++; continue; }}
            const stars = isImdb
              ? Math.max(1, Math.min(5, Math.round(rawRating / 2)))
              : Math.max(1, Math.min(5, Math.round(rawRating)));
            const dateStr = iDate !== -1 ? String(cols[iDate] || "").trim() : "";
            const parsedTs = dateStr ? Date.parse(dateStr) : NaN;
            this.recordEvent("rate", mid, stars, {{ source: isImdb ? "imdb_csv" : "letterboxd_csv", ts: Number.isFinite(parsedTs) ? parsedTs : Date.now() }});
            matched++;
          }}
          return {{ matched: matched, unmatched: unmatched }};
        }},
      }};
      window.ProfileStore = ProfileStore;

      // Offline-first SyncAdapter + ImpressionLogger (single profile: "primary").
      const SYNC_QUEUE_KEY = "ht_sync_queue_v1";
      const SYNC_OPT_IN_KEY = "ht_sync_opt_in_v1";
      const IMPRESSIONS_KEY = "ht_impressions_v1";
      const _seenImpressions = new Set();
      const _dwellTimers = new Map();

      const SyncAdapter = {{
        getQueue: function () {{
          try {{
            const raw = JSON.parse(localStorage.getItem(SYNC_QUEUE_KEY) || "[]");
            return Array.isArray(raw) ? raw : [];
          }} catch (_) {{ return []; }}
        }},
        enqueue: function (ev) {{
          if (!ev || !ev.client_event_id) return false;
          const q = this.getQueue();
          if (q.some((x) => x && x.client_event_id === ev.client_event_id)) return false;
          const activePid = (window.ProfileStore && typeof window.ProfileStore.getActiveProfileId === "function")
            ? window.ProfileStore.getActiveProfileId()
            : PROFILE_ID;
          q.push(Object.assign({{ profile_id: ev.profile_id || activePid }}, ev));
          try {{ localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(q)); }} catch (_) {{}}
          return true;
        }},
        isOptedIn: function () {{
          try {{
            return localStorage.getItem(SYNC_OPT_IN_KEY) === "true";
          }} catch (_) {{ return false; }}
        }},
        isConfigured: function () {{
          const cfg = window.HT_NEON_CONFIG || {{}};
          return Boolean(cfg.apiBaseUrl) && this.isOptedIn();
        }},
        flush: async function (accessToken) {{
          const cfg = window.HT_NEON_CONFIG || {{}};
          if (!cfg.apiBaseUrl || !this.isOptedIn()) return {{ status: "offline_unconfigured", sent: 0 }};
          const q = this.getQueue();
          if (!q.length) return {{ status: "empty", sent: 0 }};
          try {{
            const base = String(cfg.apiBaseUrl).replace(/\\/+$/, "");
            const events = q.map((ev) => ({{
              profile_id: ev.profile_id || PROFILE_ID,
              event_type: ev.type,
              tmdb_id: Number(ev.itemId) || 0,
              media_type: "movie",
              value: ev.value == null ? null : Number(ev.value),
              meta: ev.meta || {{}},
              device_class: DEVICE_CLASS,
              client_event_id: ev.client_event_id,
              created_at: new Date(Number(ev.ts || Date.now())).toISOString(),
            }}));
            const headers = {{
              "Content-Type": "application/json",
              "X-Requested-With": "HomeTheatreAI",
            }};
            if (accessToken) headers["Authorization"] = "Bearer " + accessToken;
            const res = await fetch(base + "/api/v1/events/batch", {{
              method: "POST",
              credentials: "include",
              headers: headers,
              body: JSON.stringify({{ events: events }}),
            }});
            if (!res.ok) return {{ status: "http_error", code: res.status, sent: 0 }};
            const data = await res.json().catch(() => ({{}}));
            const acked = new Set(Array.isArray(data.acked_ids) ? data.acked_ids : []);
            const remaining = acked.size > 0
              ? q.filter((ev) => !acked.has(ev.client_event_id))
              : [];
            localStorage.setItem(SYNC_QUEUE_KEY, JSON.stringify(remaining));
            return {{ status: "synced", sent: acked.size || events.length }};
          }} catch (_) {{
            return {{ status: "network_error", sent: 0 }};
          }}
        }},
      }};
      window.SyncAdapter = SyncAdapter;
      document.addEventListener("visibilitychange", function () {{
        if (document.visibilityState === "hidden" && SyncAdapter.isConfigured()) {{
          SyncAdapter.flush();
        }}
      }});

      const ImpressionLogger = {{
        getAll: function () {{
          try {{
            const raw = JSON.parse(localStorage.getItem(IMPRESSIONS_KEY) || "[]");
            return Array.isArray(raw) ? raw : [];
          }} catch (_) {{ return []; }}
        }},
        log: function (surface, position, tmdbId, score, modelVersion, isExplore, dwellMs) {{
          const id = Number(tmdbId) || 0;
          const surf = String(surface || "unknown");
          if (!id) return false;
          const dedupeKey = surf + ":" + id;
          if (_seenImpressions.has(dedupeKey)) return false;
          _seenImpressions.add(dedupeKey);
          const all = this.getAll();
          const cid = "imp_" + Date.now() + "_" + Math.random().toString(36).slice(2, 10);
          all.push({{
            client_impression_id: cid,
            profile_id: PROFILE_ID,
            surface: surf,
            position: Number(position) || 0,
            tmdb_id: id,
            score: Number(score) || 0,
            model_version: String(modelVersion || "stage0-v1"),
            is_explore: Boolean(isExplore),
            dwell_ms: Number(dwellMs) || 1500,
            clicked: false,
            shown_at: new Date().toISOString(),
          }});
          try {{ localStorage.setItem(IMPRESSIONS_KEY, JSON.stringify(all)); }} catch (_) {{}}
          return true;
        }},
        scheduleDwell: function (surface, position, tmdbId, score, modelVersion, isExplore) {{
          const key = String(surface || "unknown") + ":" + (Number(tmdbId) || 0);
          if (_dwellTimers.has(key)) return;
          const timer = setTimeout(() => {{
            _dwellTimers.delete(key);
            this.log(surface, position, tmdbId, score, modelVersion, isExplore, 1500);
          }}, 1500);
          _dwellTimers.set(key, timer);
        }},
        cancelDwell: function (surface, tmdbId) {{
          const key = String(surface || "unknown") + ":" + (Number(tmdbId) || 0);
          const timer = _dwellTimers.get(key);
          if (timer) {{
            clearTimeout(timer);
            _dwellTimers.delete(key);
          }}
        }},
        markClicked: function (surface, tmdbId) {{
          const id = Number(tmdbId) || 0;
          const surf = String(surface || "");
          if (!id) return false;
          const all = this.getAll();
          let updated = false;
          for (let i = all.length - 1; i >= 0; i--) {{
            if (Number(all[i].tmdb_id) === id && (!surf || all[i].surface === surf)) {{
              all[i].clicked = true;
              updated = true;
              break;
            }}
          }}
          if (updated) {{
            try {{ localStorage.setItem(IMPRESSIONS_KEY, JSON.stringify(all)); }} catch (_) {{}}
          }}
          return updated;
        }},
      }};
      window.ImpressionLogger = ImpressionLogger;

      function getIgnored() {{
        try {{
          return ProfileStore.getState().ignored;
        }} catch (_) {{
          return new Set();
        }}
      }}

      function saveIgnored(set) {{
        try {{
          const raw = _loadRawProfile();
          raw.ignored = Array.from(set || []).map(Number).filter(Boolean);
          _saveRawProfile(raw);
          localStorage.setItem(IGNORE_KEY, JSON.stringify(raw.ignored));
        }} catch (_) {{}}
      }}

      // Watched and ignored both disappear from discovery; the library keeps
      // only watched, so the two sets stay separate.
      function allHidden() {{
        const set = getHidden();
        getIgnored().forEach((id) => set.add(id));
        return set;
      }}

      // Most-recent taste signal: rating or watch, so the for-you rail can name
      // the title the viewer JUST acted on instead of an older one.
      const SIGNAL_KEY = "ht_last_signal_v1";
      const TASTE_DISMISS_KEY = "ht_taste_onboard_v1";
      function saveLastSignal(sig) {{
        try {{ localStorage.setItem(SIGNAL_KEY, JSON.stringify(sig)); }} catch (_) {{}}
      }}
      function getLastSignal() {{
        try {{ return JSON.parse(localStorage.getItem(SIGNAL_KEY) || "null"); }} catch (_) {{ return null; }}
      }}

      // Continue Watching shelf (launch-based, honest): uncapped in ProfileStore v3.
      const PROGRESS_KEY = "ht_in_progress_v1";
      function getInProgress() {{
        try {{
          const list = ProfileStore.getState().progress;
          return list
            .filter((rec) => rec && Number(rec.id))
            .map((rec) => ({{
              id: Number(rec.id),
              ts: Number(rec.ts || 0),
              platform: String(rec.platform || "")
            }}))
            .sort((a, b) => b.ts - a.ts);
        }} catch (_) {{
          return [];
        }}
      }}
      function saveInProgress(list) {{
        try {{
          const clean = (list || []).filter((rec) => rec && Number(rec.id));
          const raw = _loadRawProfile();
          raw.progress = clean;
          _saveRawProfile(raw);
          localStorage.setItem(PROGRESS_KEY, JSON.stringify(clean));
        }} catch (_) {{}}
      }}
      function recordInProgress(movieId, platform) {{
        const id = Number(movieId) || 0;
        if (!id || !CATALOG[String(id)]) return;
        const all = getInProgress();
        const old = all.find((rec) => rec.id === id);
        const next = [{{
          id: id,
          ts: Date.now(),
          platform: String(platform || (old && old.platform) || "")
        }}].concat(all.filter((rec) => rec.id !== id));
        saveInProgress(next);
        if (typeof renderContinueWatching === "function") renderContinueWatching();
        // A launched title moves to Continue Watching, so it must not stay the
        // top taste pick; re-rank the shelf immediately.
        if (typeof renderTasteHome === "function") renderTasteHome();
      }}
      function clearInProgress(movieId) {{
        const id = Number(movieId) || 0;
        if (!id) return;
        saveInProgress(getInProgress().filter((rec) => rec.id !== id));
        if (typeof renderContinueWatching === "function") renderContinueWatching();
      }}

      function getLaunches() {{
        try {{
          return ProfileStore.getState().launchCounts || {{}};
        }} catch (_) {{
          return {{}};
        }}
      }}

      function recordLaunch(platform) {{
        if (!platform) return;
        const raw = _loadRawProfile();
        raw.launchCounts[platform] = (raw.launchCounts[platform] || 0) + 1;
        _saveRawProfile(raw);
        try {{
          localStorage.setItem(LAUNCH_KEY, JSON.stringify(raw.launchCounts));
        }} catch (_) {{}}
      }}

      function topLaunchPlatform() {{
        const counts = getLaunches();
        return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || "";
      }}

      // Likes & ratings are now uncapped in ProfileStore v3 and mirrored compactly
      // to legacy keys (no slice(0, 60) truncation!).
      function getDeviceId() {{
        try {{
          let id = localStorage.getItem(DEVICE_KEY);
          if (!id) {{
            id = Math.random().toString(36).slice(2, 8);
            localStorage.setItem(DEVICE_KEY, id);
          }}
          return id;
        }} catch (_) {{
          return "local";
        }}
      }}

      function likesKey() {{
        return "ht_likes_v2_" + DEVICE_CLASS + "_" + getDeviceId();
      }}

      function encodeIds(set) {{
        return Array.from(set).map((id) => Number(id).toString(36)).join(".");
      }}

      function decodeIds(text) {{
        const out = new Set();
        String(text || "").split(".").forEach((part) => {{
          const id = parseInt(part, 36);
          if (id) out.add(id);
        }});
        return out;
      }}

      function getLikes() {{
        try {{
          return ProfileStore.getState().likes;
        }} catch (_) {{
          return new Set();
        }}
      }}

      function saveLikes(set) {{
        try {{
          const raw = _loadRawProfile();
          raw.likes = Array.from(set || []).map(Number).filter(Boolean);
          _saveRawProfile(raw);
          localStorage.setItem(likesKey(), encodeIds(new Set(raw.likes)));
        }} catch (_) {{}}
      }}

      function ratingsKey() {{
        return "ht_ratings_v2_" + DEVICE_CLASS + "_" + getDeviceId();
      }}

      function encodeRatings(map) {{
        return Object.keys(map)
          .map((id) => Number(id).toString(36) + ":" + Number(map[id]))
          .join(".");
      }}

      function decodeRatings(text) {{
        const out = {{}};
        String(text || "").split(".").forEach((part) => {{
          const bits = part.split(":");
          const id = parseInt(bits[0], 36);
          const value = parseInt(bits[1], 10);
          if (id && value >= 1 && value <= 5) out[id] = value;
        }});
        return out;
      }}

      function getRatings() {{
        try {{
          const out = {{}};
          ProfileStore.getState().ratings.forEach((rec, id) => {{ out[id] = rec.stars; }});
          return out;
        }} catch (_) {{
          return {{}};
        }}
      }}

      function saveRatings(map) {{
        try {{
          const raw = _loadRawProfile();
          const now = Date.now();
          const next = {{}};
          Object.keys(map || {{}}).forEach((k) => {{
            const id = Number(k);
            const stars = Number(map[k]);
            if (id && stars >= 1 && stars <= 5) {{
              const prev = raw.ratings[String(id)];
              next[String(id)] = {{ stars: stars, ts: (prev && prev.ts > 0) ? prev.ts : now }};
            }}
          }});
          raw.ratings = next;
          _saveRawProfile(raw);
          localStorage.setItem(ratingsKey(), encodeRatings(map));
        }} catch (_) {{}}
      }}

      const RATING_TS_KEY = "ht_rating_ts_v1";
      try {{ ProfileStore.migrateLegacy(); }} catch (_) {{}}
      function getRatingTimestamps() {{
        try {{
          const out = {{}};
          ProfileStore.getState().ratings.forEach((rec, id) => {{
            if (rec.ts > 0) out[id] = rec.ts;
          }});
          return out;
        }} catch (_) {{
          return {{}};
        }}
      }}

      function saveRatingTimestamps(map) {{
        try {{
          const raw = _loadRawProfile();
          Object.keys(map || {{}}).forEach((k) => {{
            const id = Number(k);
            const ts = Number(map[k] || 0);
            if (id && ts > 0 && raw.ratings[String(id)]) raw.ratings[String(id)].ts = ts;
          }});
          _saveRawProfile(raw);
          localStorage.setItem(RATING_TS_KEY, JSON.stringify(map || {{}}));
        }} catch (_) {{}}
      }}

      function ratingRecencyWeight(ts, nowMs) {{
        const stamp = Number(ts || 0);
        if (!stamp || stamp <= 0) return 1.0;
        const now = Number(nowMs || Date.now());
        const ageDays = Math.max(0, (now - stamp) / 86400000);
        return Math.max(0.55, Math.pow(0.5, ageDays / 180));
      }}

      function splitNormalizedNames(raw, limit) {{
        const items = Array.isArray(raw) ? raw : String(raw || "").split(",");
        const out = [];
        const seen = new Set();
        items.forEach((part) => {{
          const name = String(part || "").trim().toLowerCase();
          if (!name || seen.has(name)) return;
          seen.add(name);
          out.push(name);
        }});
        return limit ? out.slice(0, limit) : out;
      }}

      function saveHidden(set) {{
        try {{
          const raw = _loadRawProfile();
          raw.watched = Array.from(set || []).map(Number).filter(Boolean);
          _saveRawProfile(raw);
          localStorage.setItem(STORAGE_KEY, JSON.stringify(raw.watched));
        }} catch (_) {{}}
      }}

      let currentHeroId = null;

      function isSafeHttpsUrl(u) {{
        return typeof u === "string" && /^https:\\/\\/[^\\s]+$/i.test(u);
      }}

      function isSafeTvUrl(u) {{
        return typeof u === "string" && /^(https|hotstar|sonyliv|aha|zee5|sunnxt|etvwin):\\/\\/[^\\s]+$/i.test(u);
      }}

      function getOrderedActions(data) {{
        const acts = Array.isArray(data && data.actions) ? data.actions.slice() : [];
        if (activePlatform !== "ALL") {{
          acts.sort((a, b) => (a.platform === activePlatform ? -1 : b.platform === activePlatform ? 1 : 0));
        }} else {{
          // Classifier's best-OTT pick leads the list so OK/Play opens the right app.
          const pick = data && data.classifier && data.classifier.ott_pick && data.classifier.ott_pick.platform;
          if (pick) acts.sort((a, b) => (a.platform === pick ? -1 : b.platform === pick ? 1 : 0));
        }}
        return acts;
      }}

      function resolvePreferredAction(movieId, preferredPlatform) {{
        const data = CATALOG[String(movieId)];
        if (!data) return null;
        const acts = getOrderedActions(data);
        if (preferredPlatform) {{
          const exact = acts.find((a) => a.platform === preferredPlatform);
          if (exact) return exact;
        }}
        return acts.length ? acts[0] : null;
      }}

      function openInSameContext(url) {{
        if (!isSafeHttpsUrl(url) && !isSafeTvUrl(url)) return;
        window.location.assign(url);
      }}

      let toastTimer = 0;
      function showToast(message) {{
        let el = document.getElementById("ht-toast");
        if (!el) {{
          el = document.createElement("div");
          el.id = "ht-toast";
          el.className = "ht-toast";
          el.setAttribute("role", "status");
          el.setAttribute("aria-live", "polite");
          document.body.appendChild(el);
        }}
        el.textContent = message;
        el.classList.remove("is-visible");
        void el.offsetWidth;
        el.classList.add("is-visible");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove("is-visible"), 2600);
      }}

      function launchMovieAction(act, trailerFallbackUrl) {{
        if (!act) {{
          showToast("No OTT home yet — opening trailer & search");
          if (isSafeHttpsUrl(trailerFallbackUrl)) {{
            openInSameContext(trailerFallbackUrl);
          }}
          return;
        }}
        // v3.3 350ms double-launch guard: chattering remotes / held OK never
        // fire the OTT intent twice.
        if (!launchGuardOk()) return;
        showToast("▶ Opening " + (act.platform || "OTT app") + "…");
        const webUrl = isSafeHttpsUrl(act.web_url) ? act.web_url : (isSafeHttpsUrl(act.launch_url) ? act.launch_url : "");
        const tvUrl = isSafeTvUrl(act.tv_url) ? act.tv_url : (isSafeTvUrl(act.launch_url) ? act.launch_url : webUrl);
        if (!webUrl && !tvUrl) return;
        recordLaunch(act.platform);

        if (window.HTAndroidBridge && typeof window.HTAndroidBridge.launchOtt === "function") {{
          window.HTAndroidBridge.launchOtt(act.platform || "", act.package || "", tvUrl || webUrl, webUrl || tvUrl);
          return;
        }}

        const ua = navigator.userAgent || "";
        const isAndroid = /Android/i.test(ua);
        const isWebViewOrTv = /; wv\\)/i.test(ua) || /TV|SmartTV|BRAVIA|AFT|SHIELD|Chromecast|MIBOX|HomeTheatreTV/i.test(ua);
        if (isAndroid && isWebViewOrTv) {{
          // TV WebView without the v3.2 bridge: prefer the intent:// route (it
          // launches the OTT app and falls back to the web URL via
          // S.browser_fallback_url instead of dropping the user on an
          // ERR_UNKNOWN_URL_SCHEME page or navigating the hub away).
          if (act.package && tvUrl) {{
            const m = tvUrl.match(/^([a-zA-Z0-9+.-]+):\\/\\/(.*)$/);
            if (m) {{
              window.location.href =
                "intent://" + m[2] + "#Intent;scheme=" + m[1] +
                ";package=" + encodeURIComponent(act.package) +
                (webUrl ? ";S.browser_fallback_url=" + encodeURIComponent(webUrl) : "") +
                ";end";
              return;
            }}
          }}
          window.location.href = tvUrl || webUrl;
          return;
        }}

        if (isAndroid && act.package && tvUrl) {{
          const m = tvUrl.match(/^([a-zA-Z0-9+.-]+):\\/\\/(.*)$/);
          if (m) {{
            const intentUri =
              "intent://" + m[2] + "#Intent;scheme=" + m[1] +
              ";package=" + encodeURIComponent(act.package) +
              (webUrl ? ";S.browser_fallback_url=" + encodeURIComponent(webUrl) : "") +
              ";end";
            window.location.href = intentUri;
            return;
          }}
        }}

        const targetUrl = webUrl || tvUrl;
        openInSameContext(targetUrl);
      }}

      function applyLaunchAttrs(el, movieId, act) {{
        el.setAttribute("data-movie-id", String(movieId));
        el.setAttribute("data-platform", act.platform || "");
        el.setAttribute("data-pkg", act.package || "");
        el.setAttribute("data-tv-url", act.tv_url || act.launch_url || act.web_url || "");
        el.setAttribute("data-web", act.web_url || act.launch_url || "");
        el.href = act.web_url || act.launch_url || "#";
      }}

      function syncHeroToMovie(data) {{
        if (!data) return;
        // Same title already on the hero: bail out before touching the DOM so
        // fast D-pad sweeps never chain identical hero repaints on low-RAM TVs.
        if (currentHeroId === String(data.id)) return;
        currentHeroId = String(data.id);
        const banner = document.getElementById("ht-hero-banner");
        if (banner && data.backdrop_url) {{
          banner.style.setProperty("--hero-bg", "url('" + data.backdrop_url.replace(/'/g, "\\\\'") + "')");
        }}
        const tEl = document.getElementById("ht-hero-title");
        const oEl = document.getElementById("ht-hero-overview");
        const mBtn = document.getElementById("ht-hero-more-btn");
        const metaEl = document.getElementById("ht-hero-meta");
        const playBtn = document.getElementById("ht-hero-play-btn");
        if (tEl) tEl.textContent = data.title;
        if (oEl) oEl.textContent = data.overview;
        if (mBtn) mBtn.setAttribute("data-open-movie", String(data.id));
        if (metaEl) {{
          const scoreTxt = (data.score && data.score.indexOf("/") !== -1) ? ("★ " + data.score.split("/")[0].trim()) : "NEW";
          const platsTxt = (data.platforms && data.platforms.length) ? data.platforms.join(" · ") : "Theatrical / OTT Soon";
          metaEl.innerHTML = "";
          const teluguConf = data.classifier ? Number(data.classifier.telugu_conf || 90) : 90;
          const langCode = String(data.lang_code || "te").toLowerCase();
          const langTxt = (langCode === "en" || langCode === "hi")
            ? (data.language || "Original") + " Original"
            : data.is_dub
              ? (data.language || "Telugu") + " (Dub)"
              : (teluguConf < 50 ? "Dub / Non-Telugu" : "Telugu Original");
          [scoreTxt, data.year || "", langTxt, platsTxt].filter(Boolean).forEach((part, idx) => {{
            const sp = document.createElement("span");
            if (idx === 0) sp.className = "ht-meta-score";
            sp.textContent = part;
            metaEl.appendChild(sp);
          }});
        }}
        if (playBtn) {{
          const act = resolvePreferredAction(data.id);
          if (act) {{
            playBtn.classList.add("ht-ott-launch");
            applyLaunchAttrs(playBtn, data.id, act);
            setLaunchText(playBtn, "Play on " + act.platform);
          }} else {{
            playBtn.classList.remove("ht-ott-launch");
            playBtn.removeAttribute("data-platform");
            playBtn.removeAttribute("data-pkg");
            playBtn.removeAttribute("data-tv-url");
            playBtn.removeAttribute("data-web");
            playBtn.setAttribute("data-movie-id", String(data.id));
            playBtn.href = data.trailer_url || "#";
            playBtn.textContent = "Watch Trailer";
          }}
        }}
      }}

      const MIN_RECOMMEND_YEAR = 2000;
      const VERIFIED_PRE2000_IDS = new Set([289, 509, 694]);
      function isRecommendableMovie(cand) {{
        if (!cand) return false;
        const id = Number(cand.id || 0);
        if (id && VERIFIED_PRE2000_IDS.has(id)) return false;
        const rd = String(cand.release_date || "").trim().slice(0, 10);
        if (!/^\\d{{4}}-\\d{{2}}-\\d{{2}}$/.test(rd)) return false;
        const dt = new Date(rd + "T00:00:00Z");
        if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== rd) return false;
        const yr = Number(rd.slice(0, 4));
        if (!Number.isFinite(yr) || yr < MIN_RECOMMEND_YEAR) return false;
        const todayIso = new Date().toISOString().slice(0, 10);
        return rd <= todayIso;
      }}
      window.isRecommendableMovie = isRecommendableMovie;

      function matchesActiveFilters(cand, hiddenIds, ignoreHidden) {{
        if (!cand) return false;
        const id = Number(cand.id);
        if (!ignoreHidden && !isRecommendableMovie(cand)) return false;
        if (!ignoreHidden && hiddenIds && hiddenIds.has(id)) return false;
        const lang = String(cand.lang_code || "te").toLowerCase();
        if (!CATALOG_LANGS.has(lang)) return false;
        if (activeMovieLang !== "ALL" && lang !== activeMovieLang) return false;
        if (activeMovieLang === "te" && cand.is_dub) return false;
        const plats = cand.platforms && cand.platforms.length ? cand.platforms : ["THEATRICAL"];
        if (activePlatform !== "ALL" && plats.indexOf(activePlatform) === -1) return false;
        if (activeProfile === "family_telugu"
          && (cand.is_family_safe === false || (cand.moods || []).indexOf("horror") !== -1)) return false;
        return true;
      }}

      const STAGE0_EXPLORE_SLOTS = 2;
      const _LEAD_ARTICLES = new Set(["the", "a", "an"]);
      function leadWord(title) {{
        const parts = String(title || "").trim().toLowerCase().split(/[\\s:\\-–—]+/)
          .map((t) => t.replace(/[^a-z0-9]+/g, "")).filter(Boolean);
        if (!parts.length) return "";
        if (_LEAD_ARTICLES.has(parts[0]) && parts.length > 1) return parts[1];
        return parts[0];
      }}
      window.leadWord = leadWord;
      window.STAGE0_EXPLORE_SLOTS = STAGE0_EXPLORE_SLOTS;

      function getViewAllMovies(railId, hiddenIds) {{
        const key = String(railId || "");
        const hid = new Set(hiddenIds || allHidden());
        if (key === "my_library") {{
          return Array.from(getHidden())
            .map((id) => CATALOG[String(id)])
            .filter((cand) => cand && matchesActiveFilters(cand, hid, true));
        }}
        if (key === "for_you") {{
          const watched = Array.from(getHidden()).filter((id) => CATALOG[String(id)]);
          const liked = Array.from(getLikes()).filter((id) => CATALOG[String(id)]);
          const ratings = getRatings();
          const rated = Object.keys(ratings).map(Number).filter((id) => CATALOG[String(id)]);
          if (!watched.length && !liked.length && !rated.length) return [];
          const skip = new Set(hiddenIds || allHidden());
          liked.forEach((id) => skip.add(id));
          rated.forEach((id) => skip.add(id));
          getInProgress().forEach((r) => skip.add(Number(r.id)));
          const prof = tasteProfile(watched, liked, ratings, getRatingTimestamps(), Array.from(getIgnored()));
          const topPlatform = topLaunchPlatform();
          const rows = [];
          CATALOG_LIST.forEach((cand) => {{
            if (skip.has(Number(cand.id))) return;
            if (!isRecommendableMovie(cand)) return;
            if (!matchesActiveFilters(cand, skip, false)) return;
            const s = forYouScore(cand, prof, topPlatform);
            if (s > 0) rows.push({{ score: s, cand: cand }});
          }});
          rows.sort((a, b) => b.score - a.score);
          return rows.map((r) => r.cand);
        }}

        const all = CATALOG_LIST;
        const out = [];
        all.forEach((cand) => {{
          if (!matchesActiveFilters(cand, hid, false)) return;
          const moods = cand.moods || [];
          const cats = cand.categories || [];
          const cls = cand.classifier || {{}};
          const mScores = cls.mood_scores || {{}};
          const edgeScore = Number(cls.edge_score || 0);
          let match = false;
          let rank = Number((cand.social && cand.social.match_pct) || 75);

          if (key.indexOf("mood_") === 0 || MOOD_COLORS[key]) {{
            const mk = key.indexOf("mood_") === 0 ? key.slice(5) : key;
            const ms = Number(mScores[mk] || 0);
            if (moods.indexOf(mk) !== -1 || cats.indexOf(mk) !== -1 || cats.indexOf("mood_" + mk) !== -1 || ms >= 0.42 || (mk === "edge_of_seat" && edgeScore >= 82)) {{
              match = true;
              rank = ms * 100 + (mk === "edge_of_seat" ? edgeScore * 0.5 : 0) + rank * 0.1;
            }}
          }} else if (key === "edge_of_seat") {{
            if (cats.indexOf("edge_of_seat") !== -1 || moods.indexOf("edge_of_seat") !== -1 || edgeScore >= 82) {{
              match = true;
              rank = edgeScore + rank * 0.1;
            }}
          }} else if (key === "classics_2000s") {{
            const yr = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
            if (cats.indexOf("classics_2000s") !== -1 || moods.indexOf("classics_2000s") !== -1 || (yr >= 2000 && yr <= 2009)) {{
              match = true;
            }}
          }} else if (key === "fresh_ott") {{
            const yr = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
            if (cats.indexOf("fresh_ott") !== -1 || ((cand.actions || []).length > 0 && yr >= 2025)) {{
              match = true;
              rank += (cand.actions || []).length ? 20 : 0;
            }}
          }} else if (key === "nov_spotlight") {{
            const mPad = String(activeMonth).padStart(2, "0");
            const rDate = String(cand.release_date || "");
            if (cats.indexOf("nov_spotlight") !== -1 || cats.indexOf("month_" + activeMonth) !== -1 || rDate.slice(5, 7) === mPad) {{
              match = true;
              rank += (cand.actions || []).length ? 25 : 0;
            }}
          }} else if (key === "social_trending") {{
            const ss = Number((cand.social && cand.social.social_score) || 0);
            if (cats.indexOf("social_trending") !== -1 || ss >= 75) {{
              match = true;
              rank = ss + rank * 0.2;
            }}
          }} else if (key.indexOf("month_") === 0) {{
            const mStr = key.slice(6);
            const mPad = mStr.padStart(2, "0");
            const rDate = String(cand.release_date || "");
            if (cats.indexOf(key) !== -1 || rDate.slice(5, 7) === mPad) {{
              match = true;
              rank += (cand.actions || []).length ? 15 : 0;
            }}
          }} else if (key.indexOf("genre_") === 0) {{
            const gTarget = key.slice(6).toLowerCase();
            const gNames = (cand.genres || []).map((g) => String(g).toLowerCase());
            const gIds = (cand.genre_ids || []).map((g) => String(g));
            if (gNames.indexOf(gTarget) !== -1 || gIds.indexOf(gTarget) !== -1) {{
              match = true;
            }}
          }} else if (key.indexOf("field_") === 0) {{
            const fTarget = key.slice(6);
            if (fTarget === "streaming" && (cand.actions || []).length > 0) match = true;
            else if (fTarget === "family_safe" && cand.is_family_safe !== false) match = true;
            else if (fTarget === "edge_of_seat" && edgeScore >= 82) {{ match = true; rank = edgeScore; }}
            else if (fTarget.indexOf("ott_") === 0 && (cand.platforms || []).indexOf(fTarget.slice(4)) !== -1) match = true;
            else if (cats.indexOf(fTarget) !== -1) match = true;
          }} else if (cats.indexOf(key) !== -1) {{
            match = true;
          }}
          if (match) out.push({{ cand: cand, rank: rank }});
        }});
        out.sort((a, b) => b.rank - a.rank);
        return out.map((r) => r.cand);
      }}

      function syncEmptyState(container, visCount, msg) {{
        if (!container) return;
        let dyn = container.querySelector(":scope > .ht-empty-dynamic");
        const staticEmpty = container.querySelector(":scope > .ht-empty:not(.ht-empty-dynamic)");
        if (visCount === 0) {{
          if (!staticEmpty) {{
            if (!dyn) {{
              dyn = document.createElement("div");
              dyn.className = "ht-empty ht-empty-dynamic";
              container.appendChild(dyn);
            }}
            dyn.textContent = msg;
            dyn.hidden = false;
          }}
        }} else if (dyn) {{
          dyn.hidden = true;
        }}
      }}

      let lastAppliedPlatform = "ALL";
      function countCatalogMatchesBatch(railIds, monthNums, hiddenIds) {{
        const counts = {{}};
        const activeMonthKey = "month_" + activeMonth;
        const activeMonthList = [];
        const mPadActive = String(activeMonth).padStart(2, "0");
        const railSet = new Set(railIds);
        const monthKeys = monthNums.map((m) => "month_" + m);
        railIds.forEach((id) => {{ counts[id] = 0; }});
        monthKeys.forEach((mk) => {{ counts[mk] = 0; }});

        if (railSet.has("my_library")) {{
          counts["my_library"] = getViewAllMovies("my_library", hiddenIds).length;
        }}
        if (railSet.has("for_you")) {{
          counts["for_you"] = getViewAllMovies("for_you", hiddenIds).length;
        }}

        const all = CATALOG_LIST;
        for (let i = 0; i < all.length; i++) {{
          const cand = all[i];
          if (!matchesActiveFilters(cand, hiddenIds, false)) continue;
          const moods = cand.moods || [];
          const cats = cand.categories || [];
          const cls = cand.classifier || {{}};
          const mScores = cls.mood_scores || {{}};
          const edgeScore = Number(cls.edge_score || 0);
          const yr = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
          const rDate = String(cand.release_date || "");
          const rMonth = rDate.slice(5, 7);
          const hasActions = (cand.actions || []).length > 0;
          const ss = Number((cand.social && cand.social.social_score) || 0);

          for (let j = 0; j < railIds.length; j++) {{
            const key = railIds[j];
            if (key === "my_library" || key === "for_you") continue;
            let hit = false;
            if (key.indexOf("mood_") === 0 || MOOD_COLORS[key]) {{
              const mk = key.indexOf("mood_") === 0 ? key.slice(5) : key;
              const ms = Number(mScores[mk] || 0);
              hit = moods.indexOf(mk) !== -1 || cats.indexOf(mk) !== -1 || cats.indexOf("mood_" + mk) !== -1 || ms >= 0.42 || (mk === "edge_of_seat" && edgeScore >= 82);
            }} else if (key === "edge_of_seat") {{
              hit = cats.indexOf("edge_of_seat") !== -1 || moods.indexOf("edge_of_seat") !== -1 || edgeScore >= 82;
            }} else if (key === "classics_2000s") {{
              hit = cats.indexOf("classics_2000s") !== -1 || moods.indexOf("classics_2000s") !== -1 || (yr >= 2000 && yr <= 2009);
            }} else if (key === "fresh_ott") {{
              hit = cats.indexOf("fresh_ott") !== -1 || (hasActions && yr >= 2025);
            }} else if (key === "nov_spotlight") {{
              hit = cats.indexOf("nov_spotlight") !== -1 || cats.indexOf(activeMonthKey) !== -1 || rMonth === mPadActive;
            }} else if (key === "social_trending") {{
              hit = cats.indexOf("social_trending") !== -1 || ss >= 75;
            }} else if (cats.indexOf(key) !== -1) {{
              hit = true;
            }}
            if (hit) counts[key] += 1;
          }}

          for (let k = 0; k < monthNums.length; k++) {{
            const mKey = monthKeys[k];
            const mPad = String(monthNums[k]).padStart(2, "0");
            if (cats.indexOf(mKey) !== -1 || rMonth === mPad) {{
              counts[mKey] += 1;
              if (mKey === activeMonthKey) activeMonthList.push(cand);
            }}
          }}
        }}
        return {{ counts: counts, monthAll: activeMonthList }};
      }}

      function matchesGenreOrMood(cand, genre, mood) {{
        if (!cand) return false;
        if (genre && genre !== "ALL") {{
          const gLow = String(genre).toLowerCase();
          const gNames = (cand.genres || []).map((g) => String(g).toLowerCase());
          const gIds = (cand.genre_ids || []).map((g) => Number(g));
          const targetId = GENRE_TMDB_IDS[genre];
          const nameHit = gNames.indexOf(gLow) !== -1 || (gLow === "sci-fi" && gNames.indexOf("science fiction") !== -1);
          const idHit = Boolean(targetId && gIds.indexOf(targetId) !== -1);
          if (!nameHit && !idHit) return false;
        }}
        if (mood && mood !== "ALL" && GENRE_MOODS.has(mood)) {{
          const moods = cand.moods || [];
          const cats = cand.categories || [];
          const cls = cand.classifier || {{}};
          const mScores = cls.mood_scores || {{}};
          const edgeScore = Number(cls.edge_score || 0);
          const yr = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
          if (mood === "classics_2000s") {{
            if (cats.indexOf("classics_2000s") === -1 && moods.indexOf("classics_2000s") === -1 && !(yr >= 2000 && yr <= 2009)) return false;
          }} else {{
            const ms = Number(mScores[mood] || 0);
            if (moods.indexOf(mood) === -1 && cats.indexOf(mood) === -1 && cats.indexOf("mood_" + mood) === -1 && ms < 0.42 && !(mood === "edge_of_seat" && edgeScore >= 82)) {{
              return false;
            }}
          }}
        }}
        return true;
      }}

      function scoreGenreCandidate(cand, genre, mood) {{
        const cls = cand.classifier || {{}};
        const mScores = cls.mood_scores || {{}};
        const edgeScore = Number(cls.edge_score || 0);
        const matchPct = Number((cand.social && cand.social.match_pct) || 75);
        let score = matchPct;
        // Fan consensus (IMDb + Reddit + TMDB Bayesian + streaming) outranks
        // older picks when the viewer opens a genre: the best-rated fan
        // favourite in this genre leads the showcase.
        if (cand.fan_consensus && cand.fan_consensus.score) {{
          score += Number(cand.fan_consensus.score) * 0.35;
        }}
        if ((cand.actions || []).length > 0) score += 25;
        if (genre && genre !== "ALL") {{
          const gLow = String(genre).toLowerCase();
          const gNames = (cand.genres || []).map((g) => String(g).toLowerCase());
          const gIds = (cand.genre_ids || []).map((g) => Number(g));
          const targetId = GENRE_TMDB_IDS[genre];
          if (gNames.indexOf(gLow) !== -1 || (gLow === "sci-fi" && gNames.indexOf("science fiction") !== -1) || (targetId && gIds.indexOf(targetId) !== -1)) {{
            score += 30;
          }}
        }}
        if (mood && mood !== "ALL") {{
          score += Number(mScores[mood] || 0) * 60;
          if (mood === "edge_of_seat" || genre === "Thriller") score += edgeScore * 0.35;
        }}
        return score;
      }}

      function syncSectionCopy(secId, teTitle, nonTeTitle, teSub, nonTeSub, isTe) {{
        const sec = document.getElementById(secId);
        if (!sec) return;
        const h2 = sec.querySelector("h2");
        const sub = sec.querySelector(".ht-rail-sub");
        if (h2) {{
          if (!h2.dataset.teCopy) h2.dataset.teCopy = h2.textContent;
          h2.textContent = isTe ? (teTitle || h2.dataset.teCopy) : nonTeTitle;
        }}
        if (sub) {{
          if (!sub.dataset.teCopy) sub.dataset.teCopy = sub.textContent;
          sub.textContent = isTe ? (teSub || sub.dataset.teCopy) : nonTeSub;
        }}
      }}

      function syncLanguageAndGenreCopy() {{
        const isTe = activeMovieLang === "te";
        const langName = LANG_LABELS[activeMovieLang] || "Telugu";
        const langAdj = activeMovieLang === "ALL" ? "All-Language" : langName;
        const langTagText = activeMovieLang === "ALL" ? "Telugu, Hindi & English" : (langName + " Cinema");

        const taglineEl = document.getElementById("ht-header-tagline");
        if (taglineEl) {{
          const activeSuffix = activeGenre !== "ALL"
            ? " · " + activeGenre
            : (activeMood !== "ALL" && activeMood !== "monthly_only" && activeMood !== "library"
              ? " · " + (MOOD_COLORS[activeMood + "_label"] || activeMood)
              : "");
          taglineEl.textContent = "Picked for your mood · " + langTagText + activeSuffix;
        }}

        syncSectionCopy(
          "section-fresh_ott",
          null,
          "New " + langAdj + " OTT Releases",
          null,
          "Streaming now across your OTT apps",
          isTe
        );
        syncSectionCopy(
          "section-nov_spotlight",
          null,
          "{MONTH_NAMES[current_month]} {year} " + langAdj + " Spotlight: Streaming Now & In Theatres",
          null,
          "{MONTH_NAMES[current_month]} {year} releases, streaming first",
          isTe
        );
        syncSectionCopy(
          "section-social_trending",
          null,
          activeMovieLang === "ALL" ? "Trending Across Telugu, Hindi & English" : ("Trending " + langName + " Cinema on X, Reels & Reddit"),
          null,
          "Word-of-mouth from X, Instagram and Reddit",
          isTe
        );
        syncSectionCopy("section-mood_comedy", null, "Laugh-Out-Loud " + langAdj + " Comedies", null, "Laugh-out-loud " + langAdj + " comedies, old and new", isTe);
        syncSectionCopy("section-mood_thriller", null, "Taut " + langAdj + " Crime Thrillers & Mysteries", null, "Crime, spy and mystery stories that grip", isTe);
        syncSectionCopy("section-mood_edge_of_seat", null, "Edge-of-Seat: " + langAdj + " Films That Won't Let You Breathe", null, "High-tension " + langAdj + " thrillers, picked to grip", isTe);
        syncSectionCopy("section-mood_adventure", null, "Epic Quests, Sci-Fi & High-Octane " + langAdj + " Action", null, "Big-screen action, fantasy and spectacle", isTe);
        syncSectionCopy("section-mood_romance", null, "Poetic " + langAdj + " Love Stories & Comfort Watches", null, "Rom-coms, love stories and timeless songs", isTe);
        syncSectionCopy("section-mood_family", null, "Heartfelt " + langAdj + " Family Entertainers", null, "Warm stories for the whole living room", isTe);
        syncSectionCopy("section-mood_horror", null, langAdj + " Folk Horror & Supernatural Chills", null, "Village mysteries, occult tales and horror-comedy", isTe);
        syncSectionCopy(
          "section-classics_2000s",
          null,
          "2000s Golden " + langAdj + " Classics (2000 to 2009)",
          null,
          "Evergreen 2000s hits and comfort rewatches",
          isTe
        );
        syncSectionCopy(
          "ht-monthly-explorer",
          null,
          "{year} Monthly " + langAdj + " Releases: Select Any Title",
          null,
          "Every {MONTH_NAMES[current_month]} {year} release, with the OTT it streams on",
          isTe
        );

        const searchEl = document.getElementById("ht-global-search");
        if (searchEl) {{
          // Search always spans all three languages now; the active pill only
          // reorders results and filters the rails, never the search index.
          searchEl.placeholder = "Search Telugu, Hindi & English titles, genres or moods…";
          searchEl.setAttribute("aria-label", "Search the full Telugu, Hindi and English catalog");
        }}
      }}

      function renderGenreShowcase(hiddenIds) {{
        const showcase = document.getElementById("ht-genre-showcase");
        const grid = document.getElementById("ht-genre-grid");
        const streamWrap = document.getElementById("ht-showcase-streaming-wrap");
        const streamRail = document.getElementById("ht-showcase-streaming");
        const titleEl = document.getElementById("ht-showcase-title");
        const subEl = document.getElementById("ht-showcase-sub");
        if (!showcase || !grid) return;

        const token = ++showcaseRenderToken;
        grid.innerHTML = "";
        if (streamRail) streamRail.innerHTML = "";

        const scored = [];
        const all = CATALOG_LIST;
        for (let i = 0; i < all.length; i++) {{
          const cand = all[i];
          if (!matchesActiveFilters(cand, hiddenIds, false)) continue;
          if (!matchesGenreOrMood(cand, activeGenre, activeMood)) continue;
          scored.push({{ cand: cand, score: scoreGenreCandidate(cand, activeGenre, activeMood) }});
        }}
        scored.sort((a, b) => b.score - a.score);
        const matches = scored.map((r) => r.cand);
        const streamingMatches = matches.filter((c) => (c.actions || []).length > 0);

        const langName = activeMovieLang === "ALL" ? "All Languages" : ((LANG_LABELS[activeMovieLang] || "Telugu") + " Cinema");
        const parts = [];
        if (activeGenre !== "ALL") parts.push(activeGenre);
        if (activeMood !== "ALL" && GENRE_MOODS.has(activeMood)) {{
          const mLbl = MOOD_COLORS[activeMood + "_label"] || activeMood;
          if (parts.indexOf(mLbl) === -1) parts.push(mLbl);
        }}
        if (titleEl) titleEl.textContent = (parts.length ? parts.join(" · ") : "Genre Showcase") + " · " + langName;
        if (subEl) subEl.textContent = matches.length + " fan-ranked titles · " + streamingMatches.length + " streaming now · ranked by IMDb, Reddit & TMDB ratings";

        if (streamWrap && streamRail) {{
          if (streamingMatches.length >= 6) {{
            streamWrap.hidden = false;
            const sFrag = document.createDocumentFragment();
            streamingMatches.slice(0, 24).forEach((cand) => {{
              sFrag.appendChild(cardFromCatalog(cand, "showcase_streaming"));
            }});
            streamRail.appendChild(sFrag);
          }} else {{
            streamWrap.hidden = true;
          }}
        }}

        if (!matches.length) {{
          const empty = document.createElement("div");
          empty.className = "ht-empty";
          empty.textContent = "No matching titles for these filters. Try switching language or OTT platform.";
          grid.appendChild(empty);
          invalidateTvNavCache();
          return;
        }}

        const CHUNK_SIZE = 48;
        const firstSlice = matches.slice(0, CHUNK_SIZE);
        const firstFrag = document.createDocumentFragment();
        firstSlice.forEach((cand) => {{
          firstFrag.appendChild(cardFromCatalog(cand, "genre_showcase"));
        }});
        grid.appendChild(firstFrag);
        invalidateTvNavCache();

        if (matches.length > CHUNK_SIZE) {{
          let offset = CHUNK_SIZE;
          const appendChunk = () => {{
            if (token !== showcaseRenderToken || showcase.hidden) return;
            const end = Math.min(matches.length, offset + CHUNK_SIZE);
            const frag = document.createDocumentFragment();
            for (let i = offset; i < end; i++) {{
              frag.appendChild(cardFromCatalog(matches[i], "genre_showcase"));
            }}
            grid.appendChild(frag);
            offset = end;
            invalidateTvNavCache();
            if (offset < matches.length) {{
              if (typeof requestAnimationFrame === "function") requestAnimationFrame(appendChunk);
              else setTimeout(appendChunk, 16);
            }}
          }};
          if (typeof requestAnimationFrame === "function") requestAnimationFrame(appendChunk);
          else setTimeout(appendChunk, 16);
        }}
      }}

      function applyFilters(opts) {{
        opts = opts || {{}};
        const hiddenIds = allHidden();
        const langLabel = LANG_LABELS[activeMovieLang] || "Telugu";
        const platformChanged = activePlatform !== lastAppliedPlatform;
        syncLanguageAndGenreCopy();

        const showcaseActive = (activeGenre !== "ALL" || GENRE_MOODS.has(activeMood))
          && activeMood !== "library" && activeMood !== "monthly_only";
        const showcaseEl = document.getElementById("ht-genre-showcase");
        if (showcaseEl) {{
          showcaseEl.hidden = !showcaseActive;
          if (!showcaseActive) showcaseRenderToken += 1;
        }}
        const railsWrap = document.getElementById("ht-rails-container");
        if (railsWrap) {{
          railsWrap.hidden = showcaseActive || activeMood === "monthly_only";
        }}
        if (showcaseActive) {{
          renderGenreShowcase(hiddenIds);
        }}

        document.querySelectorAll("[data-mood-section]").forEach((sec) => {{
          const secMood = sec.getAttribute("data-mood-section");
          // My Library is a shelf, not a mood: it only appears when chosen.
          sec.hidden = secMood === "library"
            ? activeMood !== "library"
            : (activeMood !== "ALL" && activeMood !== "monthly_only" && secMood !== activeMood);
        }});

        document.querySelectorAll("[data-month-panel]").forEach((panel) => {{
          panel.hidden = panel.getAttribute("data-month-panel") !== String(activeMonth);
        }});

        // Hide platform pills that have 0 matching cards under active language/profile/search
        // so no visible pill can ever filter to an empty grid.
        const availPlats = new Set();
        document.querySelectorAll(".ht-card").forEach((card) => {{
          const id = Number(card.getAttribute("data-movie-id"));
          if (hiddenIds.has(id)) return;
          const moods = (card.getAttribute("data-moods") || "").split(",");
          const famSafe = card.getAttribute("data-family-safe") !== "0";
          const cardLang = (card.getAttribute("data-lang") || "te").toLowerCase();
          if (activeProfile === "family_telugu" && (!famSafe || moods.includes("horror"))) return;
          if (!CATALOG_LANGS.has(cardLang) || (activeMovieLang !== "ALL" && cardLang !== activeMovieLang)) return;
          (card.getAttribute("data-platforms") || "").split(",").forEach((p) => {{
            if (p && p !== "THEATRICAL") availPlats.add(p);
          }});
        }});
        document.querySelectorAll("[data-filter-plat]").forEach((btn) => {{
          const p = btn.getAttribute("data-filter-plat") || "ALL";
          btn.hidden = p !== "ALL" && !availPlats.has(p);
        }});
        if (activePlatform !== "ALL" && !availPlats.has(activePlatform)) {{
          activePlatform = "ALL";
          document.querySelectorAll("[data-filter-plat]").forEach((btn) => {{
            btn.classList.toggle("is-active", btn.getAttribute("data-filter-plat") === "ALL");
          }});
        }}

        document.querySelectorAll(".ht-card").forEach((card) => {{
          const id = Number(card.getAttribute("data-movie-id"));
          const plats = (card.getAttribute("data-platforms") || "").split(",");
          const moods = (card.getAttribute("data-moods") || "").split(",");
          const famSafe = card.getAttribute("data-family-safe") !== "0";
          const cardLang = (card.getAttribute("data-lang") || "te").toLowerCase();
          const titleStr = card.getAttribute("data-title-search") || "";
          const inMonthly = Boolean(card.closest("[data-month-panel]"));
          const inSpecialSec = card.closest("[data-special-rail]");
          const specialKey = inSpecialSec ? inSpecialSec.getAttribute("data-special-rail") : "";

          const platOk = activePlatform === "ALL" || plats.includes(activePlatform);
          const famOk = activeProfile !== "family_telugu" || (famSafe && !moods.includes("horror"));
          let langOk;
          if (specialKey) {{
            const subLang = (window.__htSubfilterLang && window.__htSubfilterLang[specialKey]) || "ALL";
            langOk = subLang === "ALL" || cardLang === subLang;
          }} else {{
            langOk = CATALOG_LANGS.has(cardLang)
              && (activeMovieLang === "ALL" || cardLang === activeMovieLang);
          }}
          const queryMood = searchQuery ? moodForQuery(searchQuery) : null;
          const titleOk = !searchQuery || titleStr.includes(foldText(searchQuery));
          const moodQueryOk = Boolean(queryMood && moods.indexOf(queryMood) !== -1);
          const searchOk = !inMonthly || titleOk || moodQueryOk;
          const moodOk = !inMonthly || activeMood === "ALL" || activeMood === "monthly_only" || moods.includes(activeMood);

          card.hidden = hiddenIds.has(id) || !platOk || !famOk || !langOk || !searchOk || !moodOk;

          if (platformChanged) {{
            const quickPlay = card.querySelector(".ht-quick-play.ht-ott-launch");
            if (quickPlay) {{
              const prefAct = resolvePreferredAction(id);
              if (prefAct) {{
                applyLaunchAttrs(quickPlay, id, prefAct);
                setLaunchText(quickPlay, "Play on " + prefAct.platform);
              }}
            }}
          }}
        }});
        lastAppliedPlatform = activePlatform;

        // Single-pass count over CATALOG for all rails + monthly panels
        const railEls = Array.from(document.querySelectorAll(".ht-rail"));
        const railIds = railEls.map((r) => {{
          const va = r.querySelector(".ht-viewall-card");
          return va ? (va.getAttribute("data-viewall-rail") || "") : "";
        }}).filter(Boolean);
        const panelEls = Array.from(document.querySelectorAll("[data-month-panel]"));
        const monthNums = panelEls.map((p) => p.getAttribute("data-month-panel")).filter(Boolean);
        const batch = countCatalogMatchesBatch(railIds, monthNums, hiddenIds);

        // Update View All counts on all rails using single-pass counts
        railEls.forEach((rail) => {{
          const vaBtn = rail.querySelector(".ht-viewall-card");
          const visCards = rail.querySelectorAll(".ht-card:not([hidden])").length;
          if (vaBtn) {{
            const railId = vaBtn.getAttribute("data-viewall-rail") || "";
            const totalMatches = batch.counts[railId] || 0;
            const cntEl = vaBtn.querySelector(".ht-viewall-count");
            if (cntEl) cntEl.textContent = totalMatches + " titles";
            vaBtn.hidden = totalMatches === 0 && visCards === 0;
          }}
          syncEmptyState(rail, visCards, "No matching " + (activeMovieLang === "ALL" ? "" : langLabel + " ") + "titles in this rail for the active filters.");
        }});

        // Update Monthly panels, tabs, stats & View All button
        panelEls.forEach((panel) => {{
          const mNum = panel.getAttribute("data-month-panel");
          const visCards = panel.querySelectorAll(".ht-card:not([hidden])").length;
          const totalMatches = batch.counts["month_" + mNum] || 0;
          const vaBtn = panel.querySelector(".ht-viewall-card");
          if (vaBtn) {{
            const cntEl = vaBtn.querySelector(".ht-viewall-count");
            if (cntEl) cntEl.textContent = totalMatches + " titles";
            vaBtn.hidden = totalMatches === 0 && visCards === 0;
          }}
          syncEmptyState(panel, visCards, "No matching " + (activeMovieLang === "ALL" ? "" : langLabel + " ") + "releases for this month.");
          const tab = document.querySelector('[data-month-tab="' + mNum + '"] .ht-month-count');
          if (tab) tab.textContent = String(totalMatches);
        }});

        const monthVaBtn = document.getElementById("ht-month-viewall-btn");
        if (monthVaBtn) {{
          const mTotal = batch.counts["month_" + activeMonth] || 0;
          monthVaBtn.setAttribute("data-viewall-rail", "month_" + activeMonth);
          const activeTab = document.querySelector('[data-month-tab="' + activeMonth + '"]');
          if (activeTab) {{
            const tabTxt = activeTab.textContent.replace(/\\s*\\d+\\s*$/, "").trim();
            monthVaBtn.setAttribute("data-viewall-title", tabTxt + " Releases");
          }}
          const mCnt = monthVaBtn.querySelector(".ht-viewall-count");
          if (mCnt) mCnt.textContent = mTotal + " titles";
          monthVaBtn.hidden = mTotal === 0;
        }}

        // Update Monthly stats strip for activeMonth + activeMovieLang
        const monthAll = batch.monthAll;
        invalidateTvNavCache();
        const statTotal = document.querySelector('[data-stat="total"]');
        const statStream = document.querySelector('[data-stat="streaming"]');
        const statOtt = document.querySelector('[data-stat="ott"]');
        const statLang = document.querySelector('[data-stat="lang"]');
        const statLangLbl = document.querySelector("[data-stat-lang-label]");
        if (statTotal) statTotal.textContent = String(monthAll.length);
        const streamCnt = monthAll.filter((c) => (c.actions || []).length > 0).length;
        if (statStream) statStream.textContent = String(streamCnt);
        if (statOtt) statOtt.textContent = String(streamCnt);
        if (statLang) {{
          const langVerified = activeMovieLang === "te"
            ? monthAll.filter((c) => (c.classifier && Number(c.classifier.telugu_conf || 0) >= 50)).length
            : monthAll.length;
          statLang.textContent = String(langVerified);
        }}
        if (statLangLbl) {{
          statLangLbl.textContent = activeMovieLang === "ALL"
            ? "multi-language titles"
            : activeMovieLang === "te"
              ? "Telugu-original verified"
              : langLabel + " titles";
        }}

        // Update Genre bar counts for active language + platform + profile
        const genrePills = Array.from(document.querySelectorAll(".ht-genre-pill[data-genre-filter]"));
        if (genrePills.length) {{
          const genreCounts = {{ ALL: 0 }};
          genrePills.forEach((p) => {{ genreCounts[p.getAttribute("data-genre-filter")] = 0; }});
          const allCatalog = CATALOG_LIST;
          for (let i = 0; i < allCatalog.length; i++) {{
            const c = allCatalog[i];
            if (!matchesActiveFilters(c, hiddenIds, false)) continue;
            genreCounts.ALL += 1;
            for (let gIdx = 0; gIdx < genrePills.length; gIdx++) {{
              const gk = genrePills[gIdx].getAttribute("data-genre-filter");
              if (gk !== "ALL" && matchesGenreOrMood(c, gk, "ALL")) genreCounts[gk] += 1;
            }}
          }}
          genrePills.forEach((p) => {{
            const gk = p.getAttribute("data-genre-filter");
            const cntEl = p.querySelector(".ht-pill-count");
            if (cntEl) cntEl.textContent = String(genreCounts[gk] || 0);
            const on = gk === activeGenre;
            p.classList.toggle("is-active", on);
            p.setAttribute("aria-pressed", on ? "true" : "false");
          }});
        }}

        // Update Mood bar labels & counts for active language
        document.querySelectorAll(".ht-mood-pill[data-mood-filter]").forEach((pill) => {{
          const mk = pill.getAttribute("data-mood-filter");
          const lblEl = pill.querySelector(".ht-pill-label");
          const cntEl = pill.querySelector(".ht-pill-count");
          if (mk === "ALL" && lblEl) {{
            lblEl.textContent = activeMovieLang === "ALL" ? "All Titles" : ("All " + langLabel);
          }}
          if (cntEl) {{
            let cnt = 0;
            if (mk === "ALL") {{
              cnt = CATALOG_LIST.filter((c) => matchesActiveFilters(c, hiddenIds, false)).length;
            }} else if (mk === "monthly_only") {{
              cnt = monthAll.length;
            }} else if (mk === "library") {{
              cnt = Array.from(hiddenIds).filter((id) => CATALOG[String(id)]).length;
            }} else if (mk === "classics_2000s") {{
              cnt = getViewAllMovies("classics_2000s", hiddenIds).length;
            }} else {{
              cnt = getViewAllMovies("mood_" + mk, hiddenIds).length;
            }}
            cntEl.textContent = String(cnt);
          }}
        }});

        // Update profile mode labels to match activeMovieLang
        const profAll = document.querySelector('[data-profile-mode="all_telugu"]');
        const profFam = document.querySelector('[data-profile-mode="family_telugu"]');
        if (profAll) profAll.textContent = activeMovieLang === "ALL" ? "My Taste (All)" : ("My Taste (All " + langLabel + ")");
        if (profFam) profFam.textContent = activeMovieLang === "ALL" ? "Family Safe" : ("Family (" + langLabel + " Focus)");

        // Search feedback: "N of M titles match" right under the search box
        const countEl = document.getElementById("ht-search-count");
        if (countEl) {{
          const monthCards = document.querySelectorAll(
            '[data-month-panel="' + activeMonth + '"] .ht-card'
          );
          const visible = Array.from(monthCards).filter((c) => !c.hidden).length;
          countEl.textContent = searchQuery
            ? visible + " of " + monthCards.length + ' titles match "' + searchQuery + '"'
            : "";
          countEl.hidden = !searchQuery;
        }}

        // Sync Hero to active language / visible spotlight
        let heroCand = currentHeroId ? CATALOG[currentHeroId] : null;
        if (!heroCand) {{
          const heroBtn = document.getElementById("ht-hero-more-btn");
          const hid = heroBtn ? heroBtn.getAttribute("data-open-movie") : "";
          if (hid && CATALOG[hid]) heroCand = CATALOG[hid];
        }}
        if (!heroCand || !matchesActiveFilters(heroCand, hiddenIds, false)) {{
          const firstVis = document.querySelector("#ht-rails-container .ht-card:not([hidden])")
            || document.querySelector(".ht-card:not([hidden])");
          const firstId = firstVis ? firstVis.getAttribute("data-movie-id") : "";
          if (firstId && CATALOG[firstId]) {{
            heroCand = CATALOG[firstId];
          }} else {{
            heroCand = CATALOG_LIST.find((c) => matchesActiveFilters(c, hiddenIds, false) && c.backdrop_url)
              || CATALOG_LIST.find((c) => matchesActiveFilters(c, hiddenIds, false))
              || heroCand;
          }}
        }}
        if (heroCand) syncHeroToMovie(heroCand);

        // v3.3 Focus must NEVER vanish on a D-pad device (Netflix TechBlog rule):
        // after watched/filter changes hide cards, re-land focus on the nearest
        // visible sibling in the same row, else the first visible card on screen.
        if (typeof renderLibrary === "function") renderLibrary({{ deferRailReorder: Boolean(opts.deferRailReorder) }});
        const globalEmptyEl = document.getElementById("ht-global-empty");
        if (globalEmptyEl) {{
          const discoveryCardsVis = document.querySelectorAll(
            "#ht-rails-container .ht-rail-section:not([hidden]) .ht-card:not([hidden])"
          ).length;
          globalEmptyEl.hidden = !(activeMood === "ALL" && !showcaseActive && discoveryCardsVis === 0);
        }}
        if (!opts.skipRecoverFocus) recoverFocus();
        syncAllRailPaddles();
      }}

      let currentTvFocusedEl = null;

      function recoverFocus() {{
        if (pairOverlayOpen) return;
        const likesEl = document.getElementById("ht-likes-overlay");
        if (likesEl && !likesEl.hidden) return;
        if (typeof searchOpen !== "undefined" && searchOpen) return;
        if (typeof viewAllOpen !== "undefined" && viewAllOpen) return;
        const active = document.activeElement;
        if (!document.documentElement.classList.contains("ht-tv")
            && document.documentElement.classList.contains("ht-input-pointer")
            && (!active || active === document.body || active === document.documentElement)) {{
          return; // pointer desktop load: do not paint a focus ring on Search before keyboard nav
        }}
        if (active && active !== document.body && active !== document.documentElement
            && active.offsetParent !== null) {{
          return; // focus is still on a visible element — nothing to recover
        }}
        // Walk up from the last remembered row and re-focus its remembered item.
        let candidates = [];
        document.querySelectorAll("[data-tv-row]").forEach((row) => {{
          if (!isVisible(row)) return;
          candidates = candidates.concat(getFocusableInRow(row));
        }});
        const visibleCards = candidates.filter((el) => !el.hidden && el.offsetParent !== null);
        const next = visibleCards[0];
        if (next) {{
          next.focus({{ preventScroll: true }});
          if (document.documentElement.classList.contains("ht-tv")) {{
            if (currentTvFocusedEl && currentTvFocusedEl !== next) currentTvFocusedEl.classList.remove("is-tv-focused");
            next.classList.add("is-tv-focused");
            currentTvFocusedEl = next;
          }}
          centerElementInRow(next);
          frameElementVertically(next);
        }}
      }}

      // Exposed to the Android shell: called from MainActivity.onResume() when
      // the user returns from Netflix / Prime / ZEE5 so focus is visible again.
      window.htRestoreFocus = function () {{
        const wasFocused = (currentTvFocusedEl && currentTvFocusedEl.isConnected && currentTvFocusedEl.classList.contains("is-tv-focused"))
          ? currentTvFocusedEl
          : document.querySelector(".is-tv-focused");
        if (wasFocused && wasFocused.offsetParent !== null) {{
          wasFocused.focus({{ preventScroll: true }});
          return;
        }}
        recoverFocus();
        syncAllRailPaddles();
      }};
      document.addEventListener("visibilitychange", () => {{
        if (!document.hidden) window.htRestoreFocus();
      }});

      /* ---------------------------------------------------------------
       * 3. Selectable Movie Detail Modal + TV Back Button Integration
       * --------------------------------------------------------------- */
      const backdrop = document.getElementById("ht-modal-backdrop");
      const modalActions = document.getElementById("ht-modal-actions");

      function openMovieModal(movieId, pushHash = true, triggerEl = null) {{
        const data = CATALOG[String(movieId)];
        if (!data || !backdrop) return;

        const originEl = (triggerEl && triggerEl.nodeType === 1) ? triggerEl : document.activeElement;
        lastFocusedBeforeModal = originEl;
        const originRow = (originEl && originEl.closest) ? originEl.closest("[data-tv-row]") : null;
        const originSec = (originEl && originEl.closest) ? originEl.closest(".ht-rail-section") : null;
        let cardIndex = 0;
        if (originRow) {{
          const rowItems = getFocusableInRow(originRow).filter((el) => !el.hidden && el.offsetParent !== null);
          const idx = rowItems.indexOf(originEl);
          if (idx >= 0) cardIndex = idx;
        }}
        modalReturnContext = {{
          rowId: (originRow && originRow.id) || "",
          sectionId: (originSec && originSec.id) || "",
          movieId: Number(movieId),
          cardIndex: cardIndex,
          scrollY: window.scrollY || window.pageYOffset || 0
        }};
        pendingTasteHomeSync = false;
        const posterEl = document.getElementById("ht-modal-poster");
        posterEl.src = data.poster_url || data.backdrop_url || "";
        posterEl.alt = data.title + " poster";
        posterEl.hidden = !(data.poster_url || data.backdrop_url);

        document.getElementById("ht-modal-badge").textContent =
          (data.social.match_pct || 88) + "% AI match: " + (data.social.badge || "Telugu Cinema");
        document.getElementById("ht-modal-title").textContent = data.title;
        const ottList = Array.isArray(data.platforms) && data.platforms.length
          ? "India OTT: " + data.platforms.join(", ") + (data.ott_access ? " (" + data.ott_access + ")" : "")
          : "India OTT: Theatrical / Coming Soon";
        document.getElementById("ht-modal-sub").textContent = [
          data.score,
          data.release_date,
          data.is_dub ? (data.language || "Telugu") + " (Dub)" : (data.language || "Telugu"),
          ottList
        ].filter(Boolean).join("  ·  ");
        currentRatingId = Number(data.id);
        paintRating(currentRatingId, false);

        // Genre chips: clickable to open that genre in the in-page Genre Showcase
        const genresEl = document.getElementById("ht-modal-genres");
        genresEl.innerHTML = "";
        (data.genres || []).forEach((g) => {{
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "ht-genre-chip ht-genre-chip--btn";
          chip.setAttribute("data-viewall-rail", "genre_" + g);
          chip.setAttribute("data-showcase-genre", g === "Science Fiction" ? "Sci-Fi" : g);
          chip.textContent = g;
          genresEl.appendChild(chip);
        }});
        document.getElementById("ht-modal-overview").textContent = data.overview;

        const creditsParts = [];
        if (data.director) creditsParts.push("Director: " + data.director);
        if (data.cast) creditsParts.push("Cast: " + data.cast);
        document.getElementById("ht-modal-credits").textContent = creditsParts.join("  |  ");

        const xVal = data.social.x_buzz || 82;
        const igVal = data.social.ig_buzz || 86;
        const rdVal = data.social.reddit_wom || 85;
        document.getElementById("ht-pulse-x-lbl").textContent = "X (#TeluguOTT) buzz: " + xVal + "%";
        document.getElementById("ht-pulse-ig-lbl").textContent = "Instagram Reels rewatch: " + igVal + "%";
        document.getElementById("ht-pulse-rd-lbl").textContent = "Reddit word-of-mouth: " + rdVal + "%";
        document.getElementById("ht-pulse-x-bar").style.width = "100%";
        document.getElementById("ht-pulse-x-bar").style.transform = "scaleX(" + (xVal / 100) + ")";
        document.getElementById("ht-pulse-ig-bar").style.width = "100%";
        document.getElementById("ht-pulse-ig-bar").style.transform = "scaleX(" + (igVal / 100) + ")";
        document.getElementById("ht-pulse-rd-bar").style.width = "100%";
        document.getElementById("ht-pulse-rd-bar").style.transform = "scaleX(" + (rdVal / 100) + ")";
        document.getElementById("ht-pulse-note").textContent = data.social.note || "";

        renderClassifierPanel(data);

        // Primary action row: rendered into #ht-modal-primary (top of the modal,
        // above the fold on TV); #ht-modal-actions keeps "More like this" below.
        const primaryActions = document.getElementById("ht-modal-primary") || modalActions;
        primaryActions.innerHTML = "";
        getOrderedActions(data).forEach((act, idx) => {{
          const a = document.createElement("a");
          a.className = (idx === 0 ? "ht-btn ht-btn--primary" : "ht-btn ht-btn--secondary") + " ht-ott-launch";
          a.rel = "noopener noreferrer";
          applyLaunchAttrs(a, data.id, act);
          a.textContent = "▶ Play on " + act.platform;
          injectOttIcon(a);
          primaryActions.appendChild(a);
        }});

        const trailerLink = document.createElement("a");
        trailerLink.className = (data.actions && data.actions.length) ? "ht-btn ht-btn--secondary" : "ht-btn ht-btn--primary";
        trailerLink.href = data.trailer_url;
        trailerLink.rel = "noopener";
        trailerLink.textContent = (data.actions && data.actions.length) ? "Watch Trailer" : "Watch Trailer / Check OTT";
        primaryActions.appendChild(trailerLink);

        const hideBtn = document.createElement("button");
        hideBtn.type = "button";
        hideBtn.className = "ht-btn ht-btn--ghost";
        hideBtn.textContent = "✓ Mark Watched";
        hideBtn.addEventListener("click", () => {{
          const set = getHidden();
          set.add(Number(data.id));
          saveHidden(set);
          clearInProgress(Number(data.id));
          saveLastSignal({{ type: "watched", id: Number(data.id), value: 0 }});
          applyFilters();
          renderLibrary();
          closeMovieModal();
        }});
        primaryActions.appendChild(hideBtn);

        const ignoreBtn = document.createElement("button");
        ignoreBtn.type = "button";
        ignoreBtn.className = "ht-btn ht-btn--ghost";
        ignoreBtn.textContent = "Not for me";
        ignoreBtn.addEventListener("click", () => {{
          const set = getIgnored();
          set.add(Number(data.id));
          saveIgnored(set);
          clearInProgress(Number(data.id));
          applyFilters();
          renderLibrary();
          closeMovieModal();
          showToast("Hidden from recommendations");
        }});
        primaryActions.appendChild(ignoreBtn);

        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "ht-btn ht-btn--ghost";
        closeBtn.textContent = "Close";
        closeBtn.addEventListener("click", () => closeMovieModal());
        primaryActions.appendChild(closeBtn);

        modalActions.innerHTML = "";
        // "More like this": classifier similarity over the catalog the TV already has
        renderModalAlike(modalActions, data, "More like this · classifier match", 6);

        backdrop.hidden = false;
        backdrop.classList.remove("is-closing");
        // Note: no history.pushState for modals — the TV Back key is forwarded to
        // window.htHandleBack() by the Android shell, so page history stays a single
        // entry and Back can never walk stale modal states or exit the hub.
        // Reopened modals keep their previous panel scroll — always start at the top
        const panelEl = document.getElementById("ht-modal");
        if (panelEl) panelEl.scrollTop = 0;
        const firstAction = primaryActions.querySelector("a, button");
        if (firstAction) firstAction.focus();
      }}

      function closeMovieModal(fromPopState = false) {{
        if (!backdrop || backdrop.hidden) return;
        // Exit motion: play the closing animation once, then hide. Reduced-motion
        // and old TV WebViews still fire animationend (immediately), and a
        // fallback timer guarantees the modal always ends up hidden.
        backdrop.classList.add("is-closing");
        let finished = false;
        const finish = () => {{
          if (finished) return;
          finished = true;
          backdrop.hidden = true;
          backdrop.classList.remove("is-closing");
          // Release heavy modal poster / backdrop / similar-title bitmaps for WebView GC
          const posterEl = document.getElementById("ht-modal-poster");
          if (posterEl) {{
            posterEl.removeAttribute("src");
            posterEl.hidden = true;
          }}
          backdrop.querySelectorAll("iframe, video").forEach((m) => m.removeAttribute("src"));
          if (modalActions) modalActions.innerHTML = "";
          // v3.3.1: restore focus only AFTER the modal is truly hidden — the
          // pre-modal card may have been hidden by the action inside (e.g.
          // "Mark Watched"), and while the exit animation runs the buttons are
          // still visible, which would make recoverFocus() bail out early.
          const savedCtx = modalReturnContext;
          if (pendingTasteHomeSync) {{
            pendingTasteHomeSync = false;
            applyFilters({{ skipRecoverFocus: true, deferRailReorder: false }});
          }}
          restoreFocusAfterModalClose(savedCtx);
        }};
        const onEnd = (e) => {{
          if (!finished && e.target === backdrop) {{
            backdrop.removeEventListener("animationend", onEnd);
            finish();
          }}
        }};
        backdrop.addEventListener("animationend", onEnd);
        setTimeout(finish, 300);
        if (!fromPopState && location.hash.startsWith("#title-")) {{
          try {{ history.back(); }} catch (_) {{}}
        }}
      }}

      function restoreFocusAfterModalClose(ctxOverride) {{
        const prevFocus = lastFocusedBeforeModal;
        const ctx = ctxOverride || modalReturnContext;
        lastFocusedBeforeModal = null;
        modalReturnContext = null;
        const restoreScrollIfDrifted = (fallbackEl) => {{
          if (!ctx || typeof ctx.scrollY !== "number") return;
          const nowY = window.scrollY || window.pageYOffset || 0;
          if (Math.abs(nowY - ctx.scrollY) > 36) {{
            if (fallbackEl && fallbackEl.closest && ctx.rowId) {{
              const rect = fallbackEl.getBoundingClientRect();
              const targetTop = Math.max(0, (window.scrollY || 0) + rect.top - Math.max(120, Math.round(window.innerHeight * 0.32)));
              if (Math.abs(targetTop - ctx.scrollY) <= window.innerHeight * 0.85) {{
                window.scrollTo({{ top: ctx.scrollY, behavior: "instant" }});
              }} else {{
                window.scrollTo({{ top: targetTop, behavior: "instant" }});
              }}
            }} else {{
              window.scrollTo({{ top: ctx.scrollY, behavior: "instant" }});
            }}
          }}
        }};
        if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === "function" && prevFocus.offsetParent !== null) {{
          prevFocus.focus({{ preventScroll: true }});
          if (document.documentElement.classList.contains("ht-tv") && prevFocus.classList) {{
            if (currentTvFocusedEl && currentTvFocusedEl !== prevFocus) currentTvFocusedEl.classList.remove("is-tv-focused");
            prevFocus.classList.add("is-tv-focused");
            currentTvFocusedEl = prevFocus;
          }}
          restoreScrollIfDrifted(prevFocus);
          return;
        }}
        // Re-locate the user's browsing row even when a re-render detached prevFocus
        // (e.g. after rating a title inside the modal), instead of jumping to top.
        let row = (ctx && ctx.rowId) ? document.getElementById(ctx.rowId) : null;
        if (!row && prevFocus && prevFocus.closest) {{
          row = prevFocus.closest("[data-tv-row]");
        }}
        if (!row && ctx && ctx.sectionId) {{
          const sec = document.getElementById(ctx.sectionId);
          if (sec) row = sec.querySelector("[data-tv-row]");
        }}
        if (row && isRowVisible(row)) {{
          const items = getFocusableInRow(row).filter((el) => !el.hidden && el.offsetParent !== null);
          if (items.length) {{
            let target = (ctx && ctx.movieId)
              ? items.find((el) => Number(el.getAttribute("data-movie-id") || 0) === ctx.movieId)
              : null;
            if (!target) {{
              const idx = ctx && typeof ctx.cardIndex === "number"
                ? Math.max(0, Math.min(ctx.cardIndex, items.length - 1))
                : 0;
              target = items[idx];
            }}
            target.focus({{ preventScroll: true }});
            if (document.documentElement.classList.contains("ht-tv")) {{
              if (currentTvFocusedEl && currentTvFocusedEl !== target) currentTvFocusedEl.classList.remove("is-tv-focused");
              target.classList.add("is-tv-focused");
              currentTvFocusedEl = target;
            }}
            centerElementInRow(target);
            restoreScrollIfDrifted(target);
            syncAllRailPaddles();
            return;
          }}
        }}
        if (ctx && typeof ctx.scrollY === "number" && ctx.scrollY > 80) {{
          window.scrollTo({{ top: ctx.scrollY, behavior: "instant" }});
          syncAllRailPaddles();
          return;
        }}
        recoverFocus();
        syncAllRailPaddles();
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
      const rowFocusMemory = new WeakMap();
      let cachedVisibleRows = null;
      let cachedRowFocusables = new WeakMap();
      let lastFocusTargetEl = null;
      let verticalAnchorX = null;
      let preserveHorizontalFocus = false;
      function updateVerticalAnchorX(el) {{
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.width > 0) verticalAnchorX = (r.left + r.right) / 2;
      }}
      function invalidateTvNavCache() {{
        cachedVisibleRows = null;
        cachedRowFocusables = new WeakMap();
      }}

      function isVisible(el) {{
        return Boolean(el && !el.hidden);
      }}

      function isRowVisible(row) {{
        if (!row || row.hidden || row.closest("[hidden]")) return false;
        if (document.documentElement.classList.contains("ht-easy") && row.closest(".ht-insights-section, .ht-pulse-box, .ht-ai-box")) return false;
        return true;
      }}

      function getFocusableInRow(row) {{
        if (!row) return [];
        const hit = cachedRowFocusables.get(row);
        if (hit) return hit;
        const items = Array.from(
          row.querySelectorAll(".ht-card, button:not([tabindex='-1']), a:not([tabindex='-1']), input, select:not([tabindex='-1'])")
        ).filter(isVisible);
        cachedRowFocusables.set(row, items);
        return items;
      }}

      let pairOverlayOpen = false;
      let pairReturnFocus = null;

      function getVisibleRows() {{
        if (cachedVisibleRows) return cachedVisibleRows;
        const likesEl = document.getElementById("ht-likes-overlay");
        const likesOpen = Boolean(likesEl && !likesEl.hidden);
        const sidebarMode = isSidebarHeader();
        cachedVisibleRows = Array.from(document.querySelectorAll("[data-tv-row]")).filter((row) => {{
          if (pairOverlayOpen && !row.closest("#ht-pair-overlay")) return false;
          if (likesOpen && !row.closest("#ht-likes-overlay")) return false;
          if (searchOpen && !row.closest("#ht-search-overlay")) return false;
          if (typeof viewAllOpen !== "undefined" && viewAllOpen && !row.closest("#ht-viewall-overlay")) return false;
          if (sidebarMode && !pairOverlayOpen && !likesOpen && !searchOpen && !(typeof viewAllOpen !== "undefined" && viewAllOpen) && row.closest(".ht-header")) return false;
          if (!isRowVisible(row)) return false;
          return getFocusableInRow(row).length > 0;
        }});
        return cachedVisibleRows;
      }}

      let reframeTimer = 0;
      function focusTarget(el, row, preserveHorizontal = false) {{
        if (!el) return;
        if (row) rowFocusMemory.set(row, el);
        // Batch layout reads before el.focus() so focus/focusin/dock writes
        // do not interleave a style recalc ahead of offsetLeft/getBoundingClientRect.
        let skipCenter = false;
        if (preserveHorizontal && row) {{
          const rRect = row.getBoundingClientRect();
          const eRect = el.getBoundingClientRect();
          if (eRect.left >= rRect.left - 4 && eRect.right <= rRect.right + 4) {{
            skipCenter = true;
          }}
        }}
        if (!skipCenter) centerElementInRow(el);
        frameElementVertically(el);
        lastFocusTargetEl = el;
        preserveHorizontalFocus = !!preserveHorizontal;
        el.focus({{ preventScroll: true }});
        preserveHorizontalFocus = false;
        lastFocusTargetEl = null;
        if (row) {{
          if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => restoreRailImages(row));
          else restoreRailImages(row);
        }}
        clearTimeout(reframeTimer);
        const target = el;
        reframeTimer = setTimeout(() => {{
          if (document.activeElement !== target) return;
          if (target.closest(".ht-header") || target.closest("#ht-modal") || target.closest(".ht-hero")) return;
          const scroller = target.closest(".ht-viewall-panel, .ht-search-panel, .ht-pair-panel, .ht-likes-panel");
          if (scroller) {{
            const sRect = scroller.getBoundingClientRect();
            const eRect = target.getBoundingClientRect();
            const z = (scroller.clientHeight && sRect.height)
              ? (sRect.height / scroller.clientHeight)
              : (parseFloat(getComputedStyle(document.documentElement).zoom) || 1);
            const relTop = eRect.top - sRect.top;
            const relBottom = eRect.bottom - sRect.top;
            if (relTop < 72 * z - 4 || relBottom > sRect.height - 24 * z + 4) {{
              frameElementVertically(target);
            }}
            return;
          }}
          const {{ comfortTop, comfortBottom }} = getVerticalComfortBand();
          const tRect = target.getBoundingClientRect();
          if (tRect.top < comfortTop - 4 || tRect.bottom > comfortBottom + 4) {{
            frameElementVertically(target);
          }}
        }}, 340);
      }}

      /* v3.3 remote-key normalizer: one table maps every TV remote select /
       * trick key to a semantic action so navigation never dies on a firmware
       * that remaps keys (Nine/9Now + BBC GEL practice). */
      const OK_KEYS = new Set(["Enter", "Select", "Accept", " "]);
      const OK_CODES = new Set([13, 23, 66, 160]);
      function normalizeRemoteKey(e) {{
        let key = e.key || "";
        if (!key && e.keyCode) {{
          const map = {{ 37: "ArrowLeft", 38: "ArrowUp", 39: "ArrowRight", 40: "ArrowDown", 13: "Enter", 27: "Escape" }};
          key = map[e.keyCode] || "";
        }}
        if (OK_KEYS.has(key) || OK_CODES.has(e.keyCode)) return "Enter";
        if (key === "MediaPlayPause" || e.keyCode === 85) return "MediaPlayPause";
        if (key === "MediaPlay" || e.keyCode === 126) return "MediaPlay";
        if (key === "MediaPause" || e.keyCode === 127) return "MediaPause";
        if (key === "Search" || e.keyCode === 84) return "Search";
        if (key === "ChannelUp" || e.keyCode === 166) return "ChannelUp";
        if (key === "ChannelDown" || e.keyCode === 167) return "ChannelDown";
        return key;
      }}
      /* Input modality tracker: pointer mode shows the >=44px CTA rows and
       * paddles; D-pad mode swaps them for the clean OK prompt chip. */
      function setPointerModality(isPointer) {{
        document.documentElement.classList.toggle("ht-input-pointer", isPointer);
        document.documentElement.classList.toggle("ht-input-dpad", !isPointer);
      }}
      const isDesktopPointerInit = !IS_LOW_RAM_TV
        && window.matchMedia
        && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
      setPointerModality(Boolean(isDesktopPointerInit));
      window.addEventListener("mousemove", () => setPointerModality(true), {{ passive: true }});
      window.addEventListener("mousedown", () => setPointerModality(true), {{ passive: true }});

      /* Native click feedback via the shell (respects the TV's system sound;
       * zero audio assets, zero GPU cost). */
      let lastNavSoundAt = 0;
      function playRemoteSound(kind) {{
        try {{
          if (kind === "nav") {{
            const now = Date.now();
            if (now - lastNavSoundAt < 90) return;
            lastNavSoundAt = now;
          }}
          if (window.HTAndroidBridge && typeof window.HTAndroidBridge.playClickSound === "function") {{
            window.HTAndroidBridge.playClickSound(kind === "nav" ? "nav" : "click");
          }}
        }} catch (_) {{ /* sound is best-effort */ }}
      }}

      /* 350ms double-tap guard on OTT launches: holding OK or a chattering
       * remote must never double-launch Netflix/Prime (launch intent races). */
      let lastLaunchAt = 0;
      function launchGuardOk() {{
        const now = Date.now();
        if (now - lastLaunchAt < 350) return false;
        lastLaunchAt = now;
        return true;
      }}

      /* Native shell forwarding: WebView may consume Media/Search/Channel keys
       * before they reach JS, so MainActivity forwards their keyCodes here and
       * we re-dispatch a synthetic event through the same keydown engine.
       * Throttle held D-pad repeat events (~55ms) to prevent layout storms. */
      const DPAD_REPEAT_THROTTLE_MS = 55;
      const DPAD_PULSE_THROTTLE_MS = 45;
      let lastDpadRepeatAt = 0;
      let lastDpadPulseAt = 0;
      let lastDpadPulseKey = "";
      let lastRemoteKeyAt = 0;
      let lastRemoteKeyCode = 0;
      window.htHandleRemoteKey = function (keyCode) {{
        const now = Date.now();
        if (keyCode === lastRemoteKeyCode && (now - lastRemoteKeyAt) < DPAD_REPEAT_THROTTLE_MS) return;
        lastRemoteKeyCode = keyCode;
        lastRemoteKeyAt = now;
        const codeMap = {{
          37: "ArrowLeft", 38: "ArrowUp", 39: "ArrowRight", 40: "ArrowDown",
          84: "Search", 85: "MediaPlayPause", 126: "MediaPlay",
          127: "MediaPause", 166: "ChannelUp", 167: "ChannelDown"
        }};
        const key = codeMap[keyCode];
        if (!key) return;
        document.dispatchEvent(new KeyboardEvent("keydown", {{
          key: key, bubbles: true, cancelable: true
        }}));
      }};

      document.addEventListener("keydown", (e) => {{
        window.__htLastKeyEvent = e;
        // Physical keyboards collide with Android remote keyCodes: B=66 (OK),
        // T=84 (Search), U=85 (Play), and digits 1-9 fire mood hotkeys. While a
        // text field is focused a printable key is a character, not a command.
        // Older TV WebViews report letters as key:"Unidentified" + keyCode 84/66,
        // so judge by the focused field and the printable code range, not just
        // by e.key.length (that was why "t" and space still vanished on TVs).
        const typedTarget = e.target;
        const isTextField = Boolean(typedTarget && (
          typedTarget.isContentEditable
          || typedTarget.tagName === "INPUT"
          || typedTarget.tagName === "TEXTAREA"
        ));
        const keyCodeNum = Number(e.keyCode) || 0;
        const printableCode = keyCodeNum === 32
          || (keyCodeNum >= 48 && keyCodeNum <= 57)
          || (keyCodeNum >= 65 && keyCodeNum <= 90);
        const printableKey = typeof e.key === "string" && e.key.length === 1;
        const isTyping = isTextField && (printableKey || printableCode)
          && !e.ctrlKey && !e.metaKey && !e.altKey;
        if (isTyping) return;
        const key = normalizeRemoteKey(e);
        // Held/repeated OK must not fire launches twice (Nine/9Now key-repeat guard)
        const isRepeat = Boolean(e.repeat);
        if (["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "ChannelUp", "ChannelDown"].includes(key)) {{
          const now = Date.now();
          if (isRepeat) {{
            if (now - lastDpadRepeatAt < DPAD_REPEAT_THROTTLE_MS) {{
              e.preventDefault();
              return;
            }}
            lastDpadRepeatAt = now;
          }} else if (["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(key)) {{
            if (key === lastDpadPulseKey && (now - lastDpadPulseAt) < DPAD_PULSE_THROTTLE_MS) {{
              e.preventDefault();
              return;
            }}
            lastDpadPulseKey = key;
            lastDpadPulseAt = now;
          }}
        }}
        if (key === "Enter" && !isRepeat) playRemoteSound("click");

        if (pairOverlayOpen && (!backdrop || backdrop.hidden)) {{
          if (key === "Escape" || key === "GoBack" || key === "Backspace") {{
            e.preventDefault();
            closePairOverlayUi();
            return;
          }}
        }}

        if (typeof viewAllOpen !== "undefined" && viewAllOpen && (!backdrop || backdrop.hidden)) {{
          if (key === "Escape" || key === "GoBack" || key === "Backspace") {{
            e.preventDefault();
            closeViewAll();
            return;
          }}
        }}
        // Search overlay trap: Escape / Back (or Backspace on an empty field) closes;
        // arrow keys fall through to the row navigator, which only sees overlay rows.
        if (searchOpen && (!backdrop || backdrop.hidden)) {{
          if (
            key === "Escape"
            || key === "GoBack"
            || (key === "Backspace" && (!searchField || !searchField.value))
          ) {{
            e.preventDefault();
            closeSearch();
            return;
          }}
          if (key === "Enter" && searchField && document.activeElement === searchField) {{
            e.preventDefault();
            const firstHit = searchResults && searchResults.querySelector(".ht-search-hit");
            if (firstHit) firstHit.focus({{ preventScroll: true }});
            return;
          }}
        }}

        // Modal trap
        if (backdrop && !backdrop.hidden) {{
          if (key === "Escape" || key === "Backspace" || key === "GoBack") {{
            e.preventDefault();
            closeMovieModal();
            return;
          }}
          if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(key)) {{
            if ((key === "ArrowLeft" || key === "ArrowRight")
                && document.activeElement && document.activeElement.id === "ht-rate-control") {{
              e.preventDefault();
              const nextRating = key === "ArrowRight"
                ? Math.min(5, currentRatingValue + 1)
                : Math.max(0, currentRatingValue - 1);
              setRating(nextRating);
              return;
            }}
            const items = Array.from(
              document.querySelectorAll("#ht-rate-control, #ht-modal-genres button, #ht-modal-primary a, #ht-modal-primary button, #ht-modal-actions a, #ht-modal-actions button")
            ).filter(isVisible);
            if (!items.length) return;
            e.preventDefault();
            const modalPanel = document.getElementById("ht-modal");
            // v3.3 2D visual-row navigation (BBC GEL: focus order must match the
            // 2D layout). Group the genre chips, primary row, and "More like this"
            // grid into visual rows by their measured top offset, then:
            //   Left/Right = step within the current visual row
            //   Up/Down    = move between visual rows (never teleports)
            //   Left at leftmost of Row 0 / primary row = glide back to top
            const rowGroups = [];
            items.forEach((el) => {{
              const top = Math.round(el.getBoundingClientRect().top);
              const last = rowGroups[rowGroups.length - 1];
              if (last && Math.abs(last.top - top) < 24) last.items.push(el);
              else rowGroups.push({{ top: top, items: [el] }});
            }});
            let rowIdx = rowGroups.findIndex((g) => g.items.indexOf(document.activeElement) !== -1);
            let itemIdx = rowIdx === -1 ? -1 : rowGroups[rowIdx].items.indexOf(document.activeElement);
            if (rowIdx === -1) {{ rowIdx = 0; itemIdx = 0; }}
            const focusInModal = (el) => {{
              el.focus({{ preventScroll: true }});
              if (!modalPanel) return;
              const mRect = modalPanel.getBoundingClientRect();
              const eRect = el.getBoundingClientRect();
              const z = (modalPanel.clientHeight && mRect.height) ? (mRect.height / modalPanel.clientHeight) : (parseFloat(getComputedStyle(document.documentElement).zoom) || 1);
              const padZ = 24 * z;
              const relTop = eRect.top - mRect.top;
              const relBottom = eRect.bottom - mRect.top;
              if (relTop < padZ) {{
                glideScroll(modalPanel, "y", Math.max(0, modalPanel.scrollTop + (relTop - padZ) / z));
              }} else if (relBottom > mRect.height - padZ) {{
                const maxTop = Math.max(0, modalPanel.scrollHeight - modalPanel.clientHeight);
                glideScroll(modalPanel, "y", Math.min(maxTop, modalPanel.scrollTop + (relBottom - (mRect.height - padZ)) / z));
              }}
            }};
            if (key === "ArrowLeft") {{
              if (itemIdx > 0) {{
                focusInModal(rowGroups[rowIdx].items[itemIdx - 1]);
              }} else if (rowIdx === 0 || (rowGroups[rowIdx].items[0] && rowGroups[rowIdx].items[0].closest("#ht-modal-primary"))) {{
                // TV affordance: Left at the leftmost item of the top/primary row
                // returns a scrolled-down panel to the title, poster and overview.
                if (modalPanel) glideScroll(modalPanel, "y", 0);
              }}
              return;
            }}
            if (key === "ArrowRight") {{
              focusInModal(rowGroups[rowIdx].items[Math.min(rowGroups[rowIdx].items.length - 1, itemIdx + 1)]);
              return;
            }}
            const nextRowIdx = Math.max(0, Math.min(rowGroups.length - 1, rowIdx + (key === "ArrowDown" ? 1 : -1)));
            if (nextRowIdx === rowIdx) {{
              // Clamped at the top: roll the panel back to the title so the
              // user can always get home without pressing Back.
              if (key === "ArrowUp" && modalPanel) glideScroll(modalPanel, "y", 0);
              return;
            }}
            const targetItems = rowGroups[nextRowIdx].items;
            focusInModal(targetItems[Math.min(itemIdx, targetItems.length - 1)]);
            return;
          }}
          return;
        }}

        // ---- v3.3 trick keys (Ofcom: trick keys + number keys are the highest
        // success-rate remote patterns for older/novice viewers) ----
        // Search key opens the search overlay.
        if (key === "Search") {{
          e.preventDefault();
          openSearch();
          return;
        }}
        // Media Play/Pause = instant 1-tap launch of the best OTT action for the
        // focused card (or the Hero title when no card is focused).
        if (key === "MediaPlayPause" || key === "MediaPlay") {{
          e.preventDefault();
          if (isRepeat || !launchGuardOk()) return;
          let playData = null;
          if (document.activeElement && document.activeElement.classList.contains("ht-card")) {{
            playData = CATALOG[String(document.activeElement.getAttribute("data-movie-id"))];
          }} else if (currentHeroId && CATALOG[currentHeroId]) {{
            playData = CATALOG[currentHeroId];
          }} else {{
            const heroBtn = document.getElementById("ht-hero-play-btn");
            if (heroBtn) {{ heroBtn.click(); return; }}
          }}
          if (playData && (playData.actions || []).length) {{
            const act = resolvePreferredAction(String(playData.id)) || playData.actions[0];
            recordInProgress(Number(playData.id), (act && act.platform) || "");
            launchMovieAction(act, playData.trailer_url);
          }}
          return;
        }}
        // Channel +/− jumps between content rails (fast rail skipping).
        if (key === "ChannelUp" || key === "ChannelDown") {{
          e.preventDefault();
          if ((backdrop && !backdrop.hidden) || searchOpen) return;
          if (typeof viewAllOpen !== "undefined" && viewAllOpen && viewAllOverlay) {{
            const vaPanel = viewAllOverlay.querySelector(".ht-viewall-panel");
            const items = viewAllGrid ? getFocusableInRow(viewAllGrid) : [];
            if (vaPanel && items.length) {{
              const firstTop = items[0].offsetTop;
              let cols = 1;
              while (cols < items.length && Math.abs(items[cols].offsetTop - firstTop) < 12) cols++;
              const curIdx = Math.max(0, items.indexOf(document.activeElement));
              const step = (key === "ChannelUp" ? 2 : -2) * cols;
              const nextIdx = Math.max(0, Math.min(items.length - 1, curIdx + step));
              focusTarget(items[nextIdx], viewAllGrid);
            }}
            return;
          }}
          const rails = Array.from(document.querySelectorAll('[data-tv-row="rail"]')).filter((r) => isVisible(r));
          if (!rails.length) return;
          const activeRail = document.activeElement && document.activeElement.closest('[data-tv-row="rail"]');
          let railIdx = rails.indexOf(activeRail);
          if (railIdx === -1) railIdx = 0;
          else railIdx = Math.max(0, Math.min(rails.length - 1, railIdx + (key === "ChannelUp" ? 1 : -1)));
          scrollToSection(rails[railIdx].closest(".ht-rail-section") || rails[railIdx]);
          const remembered = rowFocusMemory.get(rails[railIdx]);
          const targetCard = (remembered && isVisible(remembered) && rails[railIdx].contains(remembered))
            ? remembered
            : rails[railIdx].querySelector(".ht-card:not([hidden])");
          if (targetCard) focusTarget(targetCard, rails[railIdx]);
          return;
        }}
        // Number keys 1-9 focus-and-activate mood pills; 0 = jump to top.
        if (/^[0-9]$/.test(key)) {{
          e.preventDefault();
          if (key === "0") {{
            sectionPinToken += 1;
            glideScroll(window, "y", 0);
            const topRow = document.querySelector("#ht-mood-bar");
            const topPill = topRow && topRow.querySelector(".ht-mood-pill");
            if (topPill) focusTarget(topPill, topRow);
            return;
          }}
          const pill = document.querySelector('.ht-mood-pill[data-mood-hotkey="' + key + '"]');
          if (pill) {{
            pill.focus({{ preventScroll: true }});
            pill.click();
          }}
          return;
        }}
        // Activate focused card: Enter / OK opens the detail modal (Easy Mode:
        // simplified modal; standard: full modal) with ▶ Play on [OTT] focused.
        // Info / I opens detail modal.
        if (document.activeElement && document.activeElement.classList.contains("ht-card")) {{
          const mid = document.activeElement.getAttribute("data-movie-id");
          if (key === "Enter") {{
            e.preventDefault();
            if (isRepeat) return; // held OK never double-fires the modal
            openMovieModal(mid);
            return;
          }}
          if (key === "i" || key === "I" || key === "ContextMenu" || key === "Info") {{
            e.preventDefault();
            openMovieModal(mid);
            return;
          }}
        }}

        if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(key)) return;
        // D-pad press: switch back to remote modality + audible feedback.
        const isDesktopPointerInit = !IS_LOW_RAM_TV
        && window.matchMedia
        && window.matchMedia("(hover: hover) and (pointer: fine)").matches;
      setPointerModality(Boolean(isDesktopPointerInit));
        if (!isRepeat) playRemoteSound("nav");
        sectionPinToken += 1; // D-pad movement always wins over a pending section re-pin
        if (document.activeElement && document.activeElement.tagName === "INPUT" && (key === "ArrowLeft" || key === "ArrowRight")) {{
          return;
        }}

        const rows = getVisibleRows();
        if (!rows.length) return;

        // Vertical left-rail D-pad routing (TV & Laptop sidebar mode)
        const sidebarEl = document.querySelector(".ht-header");
        if (sidebarEl && isSidebarHeader() && document.activeElement && sidebarEl.contains(document.activeElement)) {{
          const sItems = Array.from(sidebarEl.querySelectorAll("button:not([disabled]), select:not([disabled])")).filter((el) => isVisible(el));
          const sIdx = sItems.indexOf(document.activeElement);
          if (key === "ArrowDown" || key === "ArrowUp") {{
            e.preventDefault();
            const nextS = Math.max(0, Math.min(sItems.length - 1, sIdx + (key === "ArrowDown" ? 1 : -1)));
            if (sItems[nextS]) {{
              sItems[nextS].focus({{ preventScroll: true }});
              sItems[nextS].scrollIntoView({{ block: "nearest", behavior: "auto" }});
              updateHelperDock(sItems[nextS]);
            }}
            return;
          }}
          if (key === "ArrowRight") {{
            e.preventDefault();
            const heroPlay = document.getElementById("ht-hero-play-btn");
            const fallbackRow = rows[0];
            const returnEl = (lastFocusTargetEl && !sidebarEl.contains(lastFocusTargetEl) && isVisible(lastFocusTargetEl))
              ? lastFocusTargetEl
              : ((heroPlay && isVisible(heroPlay)) ? heroPlay : (fallbackRow ? getFocusableInRow(fallbackRow)[0] : null));
            if (returnEl) focusTarget(returnEl, returnEl.closest("[data-tv-row]"));
            return;
          }}
          if (key === "ArrowLeft") {{
            e.preventDefault();
            return;
          }}
        }}

        const currentRow = document.activeElement ? document.activeElement.closest("[data-tv-row]") : null;
        if (!currentRow || !rows.includes(currentRow)) {{
          e.preventDefault();
          const comfortTop = stickyHeaderHeight();
          const visRow = rows.find((r) => {{
            const rRect = r.getBoundingClientRect();
            return rRect.bottom > comfortTop && rRect.top < window.innerHeight;
          }}) || rows[0];
          const firstItems = getFocusableInRow(visRow);
          if (firstItems[0]) focusTarget(firstItems[0], visRow);
          return;
        }}

        const items = getFocusableInRow(currentRow);
        const curIdx = items.indexOf(document.activeElement);
        const rowType = currentRow.getAttribute("data-tv-row");

        if (key === "ArrowRight" || key === "ArrowLeft") {{
          e.preventDefault();
          if (key === "ArrowLeft" && curIdx === 0 && isSidebarHeader() && sidebarEl && !searchOpen && !(typeof viewAllOpen !== "undefined" && viewAllOpen) && !pairOverlayOpen) {{
            const activePill = sidebarEl.querySelector(".ht-mood-pill.is-active");
            const firstCtrl = (activePill && isVisible(activePill)) ? activePill : sidebarEl.querySelector("button:not([disabled]), select:not([disabled])");
            if (firstCtrl && isVisible(firstCtrl)) {{
              firstCtrl.focus({{ preventScroll: true }});
              firstCtrl.scrollIntoView({{ block: "nearest", behavior: "auto" }});
              updateHelperDock(firstCtrl);
              return;
            }}
          }}
          const nextIdx = Math.max(0, Math.min(items.length - 1, curIdx + (key === "ArrowRight" ? 1 : -1)));
          focusTarget(items[nextIdx], currentRow);
          updateVerticalAnchorX(items[nextIdx]);
          return;
        }}

        // Multi-row grid (View All & Monthly releases) internal vertical navigation
        if (rowType === "grid" && curIdx !== -1 && items.length > 1) {{
          const firstTop = items[0].offsetTop;
          let cols = 1;
          while (cols < items.length && Math.abs(items[cols].offsetTop - firstTop) < 12) cols++;
          if (key === "ArrowDown") {{
            const curRow = Math.floor(curIdx / cols);
            const lastRow = Math.floor((items.length - 1) / cols);
            if (curRow < lastRow) {{
              e.preventDefault();
              focusTarget(items[Math.min(items.length - 1, curIdx + cols)], currentRow);
              return;
            }}
          }} else {{
            const targetGridIdx = curIdx - cols;
            if (targetGridIdx >= 0) {{
              e.preventDefault();
              focusTarget(items[targetGridIdx], currentRow);
              return;
            }}
          }}
        }}

        // Move cleanly between vertical TV rows
        e.preventDefault();
        const rowIdx = rows.indexOf(currentRow);
        const nextRowIdx = Math.max(0, Math.min(rows.length - 1, rowIdx + (key === "ArrowDown" ? 1 : -1)));
        if (nextRowIdx === rowIdx) {{
          if (key === "ArrowUp" && (window.scrollY > 2 || getGlideTarget(window, "y") > 2)) {{
            glideScroll(window, "y", 0);
          }}
          return;
        }}

        const nextRow = rows[nextRowIdx];
        const nextItems = getFocusableInRow(nextRow);
        const activeEl = document.activeElement;
        if (verticalAnchorX === null && activeEl) {{
          updateVerticalAnchorX(activeEl);
        }}
        const targetX = verticalAnchorX !== null ? verticalAnchorX : window.innerWidth / 2;
        const nrRect = nextRow.getBoundingClientRect();
        const vpLeft = Math.max(0, nrRect.left);
        const vpRight = Math.min(window.innerWidth, nrRect.right);
        const inView = nextItems.filter((item) => {{
          const r = item.getBoundingClientRect();
          return r.right > vpLeft + 4 && r.left < vpRight - 4;
        }});
        const remembered = rowFocusMemory.get(nextRow);
        let useRemembered = false;
        if (nextRow.getAttribute("data-tv-row") === "rail" && remembered && nextItems.includes(remembered) && inView.includes(remembered)) {{
          const remRect = remembered.getBoundingClientRect();
          const remX = (remRect.left + remRect.right) / 2;
          if (Math.abs(remX - targetX) <= 120) {{
            useRemembered = true;
          }}
        }}
        if (useRemembered) {{
          focusTarget(remembered, nextRow, true);
        }} else {{
          const pool = inView.length ? inView : nextItems;
          let bestItem = pool[0] || nextItems[0];
          let bestDist = Infinity;
          for (const item of pool) {{
            const r = item.getBoundingClientRect();
            const cx = (r.left + r.right) / 2;
            const d = Math.abs(cx - targetX);
            if (d < bestDist) {{
              bestDist = d;
              bestItem = item;
            }}
          }}
          focusTarget(bestItem, nextRow, true);
        }}
      }});

      /* ---------------------------------------------------------------
       * 5. Click, Paddle, Wheel & Filter Bindings
       * --------------------------------------------------------------- */
      document.addEventListener("click", (e) => {{
        const anchorTarget = e.target.closest && e.target.closest(".ht-card, button");
        if (anchorTarget) updateVerticalAnchorX(anchorTarget);
        const inViewAllGrid = e.target.closest && e.target.closest("#ht-viewall-grid");
        if (inViewAllGrid) {{
          const vaTarget = e.target.closest(".ht-card, .ht-quick-play:not(.ht-ott-launch), .ht-ott-chip");
          if (vaTarget) {{
            const vaCard = vaTarget.classList.contains("ht-card") ? vaTarget : vaTarget.closest(".ht-card");
            const mid = vaTarget.getAttribute("data-movie-id") || (vaCard && vaCard.getAttribute("data-movie-id"));
            if (mid) {{
              e.preventDefault();
              e.stopPropagation();
              openMovieModal(mid);
              return;
            }}
          }}
        }}

        const ottLaunch = e.target.closest(".ht-ott-launch");
        if (ottLaunch) {{
          e.preventDefault();
          e.stopPropagation();
          const mid = ottLaunch.getAttribute("data-movie-id");
          const plat = ottLaunch.getAttribute("data-platform");
          if (mid) recordInProgress(Number(mid), plat || "");
          const resolved = mid ? resolvePreferredAction(mid, plat) : null;
          const act = resolved || {{
            platform: plat || "",
            package: ottLaunch.getAttribute("data-pkg") || "",
            tv_url: ottLaunch.getAttribute("data-tv-url") || ottLaunch.getAttribute("data-web") || ottLaunch.getAttribute("href"),
            web_url: ottLaunch.getAttribute("data-web") || ottLaunch.getAttribute("href"),
            launch_url: ottLaunch.getAttribute("data-web") || ottLaunch.getAttribute("href"),
          }};
          launchMovieAction(act);
          return;
        }}

        const quickTrailer = e.target.closest(".ht-quick-play:not(.ht-ott-launch)");
        if (quickTrailer) {{
          e.preventDefault();
          e.stopPropagation();
          const ownerCard = quickTrailer.closest(".ht-card");
          const mid = quickTrailer.getAttribute("data-movie-id") || (ownerCard && ownerCard.getAttribute("data-movie-id"));
          if (mid) openMovieModal(mid, true, ownerCard || quickTrailer);
          return;
        }}

        const openTrigger = e.target.closest("[data-open-movie]");
        if (openTrigger) {{
          e.preventDefault();
          e.stopPropagation();
          const ownerCard = openTrigger.closest(".ht-card");
          openMovieModal(openTrigger.getAttribute("data-open-movie"), true, ownerCard || openTrigger);
          return;
        }}

        const jumpBtn = e.target.closest("[data-jump-section]");
        if (jumpBtn) {{
          scrollToSection(document.getElementById(jumpBtn.getAttribute("data-jump-section")));
          return;
        }}

        const paddle = e.target.closest("[data-rail-scroll]");
        if (paddle) {{
          const dir = Number(paddle.getAttribute("data-rail-scroll"));
          const rail = document.getElementById(paddle.getAttribute("data-target-rail"));
          if (rail) {{
            const baseLeft = getGlideTarget(rail, "x");
            glideScroll(rail, "x", baseLeft + dir * Math.max(480, rail.clientWidth * 0.78));
          }}
          return;
        }}

        const card = e.target.closest(".ht-card");
        if (card) {{
          // A card click always inspects the title: the modal carries the detail
          // panel (trailer, genre chips, classifier) and the classifier-picked
          // "▶ Play on X" action. Silent OTT-launch failures (app missing / scheme
          // blocked) made cards feel unclickable — direct launch stays on the
          // quick-play chip and the modal action row.
          openMovieModal(card.getAttribute("data-movie-id"), true, card);
        }}
      }});

      // Sync Hero preview + Play button when focusing or hovering a card
      let heroTimer = 0;
      let pendingHeroMovie = null;
      function flushPendingHero() {{
        if (!pendingHeroMovie) return;
        const heroEl = document.getElementById("ht-hero-banner") || document.querySelector(".ht-hero");
        if (heroEl && heroEl.getBoundingClientRect().bottom <= 0) return;
        const next = pendingHeroMovie;
        pendingHeroMovie = null;
        syncHeroToMovie(next);
      }}
      function scheduleHeroSync(card, immediate = false) {{
        if (!card) return;
        const mid = card.getAttribute("data-movie-id");
        const data = CATALOG[mid];
        if (!data) return;
        clearTimeout(heroTimer);
        if (immediate) {{
          pendingHeroMovie = null;
          syncHeroToMovie(data);
          return;
        }}
        const heroEl = document.getElementById("ht-hero-banner") || document.querySelector(".ht-hero");
        if (heroEl && heroEl.getBoundingClientRect().bottom <= 0) {{
          pendingHeroMovie = data;
          return;
        }}
        heroTimer = setTimeout(() => {{
          const hEl = document.getElementById("ht-hero-banner") || document.querySelector(".ht-hero");
          if (hEl && hEl.getBoundingClientRect().bottom <= 0) {{
            pendingHeroMovie = data;
            return;
          }}
          pendingHeroMovie = null;
          syncHeroToMovie(data);
        }}, IS_LOW_RAM_TV ? 260 : 140);
      }}

      document.addEventListener("focusin", (e) => {{
        // TV: keep one persistent focus ring class on whatever the D-pad lands on
        // (cold launch, header pills, cards, modal actions) so focus is always visible.
        if (document.documentElement.classList.contains("ht-tv") && e.target && e.target.classList) {{
          if (currentTvFocusedEl && currentTvFocusedEl !== e.target) currentTvFocusedEl.classList.remove("is-tv-focused");
          if (e.target.classList.contains("ht-card")
            || e.target.id === "ht-rate-control"
            || e.target.tagName === "BUTTON"
            || e.target.tagName === "A"
            || e.target.tagName === "INPUT"
            || e.target.tagName === "SELECT") {{
            e.target.classList.add("is-tv-focused");
            currentTvFocusedEl = e.target;
          }} else {{
            currentTvFocusedEl = null;
          }}
        }}
        // v3.3: live "what will OK do" helper dock + D-pad card prompt refresh
        if (typeof updateHelperDock === "function") updateHelperDock(e.target);
        const card = e.target.closest && e.target.closest(".ht-card");
        if (!card) return;
        const parentRow = card.closest && card.closest("[data-tv-row]");
        if (parentRow) rowFocusMemory.set(parentRow, card);
        if (card !== lastFocusTargetEl && !preserveHorizontalFocus) centerElementInRow(card);
        scheduleHeroSync(card, false);
      }});

      document.addEventListener("pointerenter", (e) => {{
        if (Date.now() - lastWindowScrollAt < 250) return;
        const card = e.target.closest && e.target.closest(".ht-card");
        if (card) scheduleHeroSync(card, false);
      }}, true);

      document.querySelectorAll("[data-genre-filter]").forEach((btn) => {{
        btn.addEventListener("click", () => {{
          activeGenre = btn.getAttribute("data-genre-filter") || "ALL";
          if (activeMood === "monthly_only" || activeMood === "library") {{
            activeMood = "ALL";
            document.querySelectorAll("[data-mood-filter]").forEach((b) => {{
              const isAll = b.getAttribute("data-mood-filter") === "ALL";
              b.classList.toggle("is-active", isAll);
              b.setAttribute("aria-selected", isAll ? "true" : "false");
            }});
          }}
          applyFilters();
          const showcase = document.getElementById("ht-genre-showcase");
          if (activeGenre !== "ALL" && showcase && !showcase.hidden) {{
            scrollToSection(showcase);
            setTimeout(() => {{
              const firstCard = showcase.querySelector(".ht-card:not([hidden])");
              if (firstCard) focusTarget(firstCard, firstCard.closest("[data-tv-row]") || null);
            }}, 420);
          }}
        }});
      }});

      const showcaseResetBtn = document.getElementById("ht-showcase-reset");
      if (showcaseResetBtn) {{
        showcaseResetBtn.addEventListener("click", () => {{
          activeGenre = "ALL";
          activeMood = "ALL";
          document.querySelectorAll("[data-mood-filter]").forEach((b) => {{
            const isAll = b.getAttribute("data-mood-filter") === "ALL";
            b.classList.toggle("is-active", isAll);
            b.setAttribute("aria-selected", isAll ? "true" : "false");
          }});
          applyFilters();
          scrollToSection(document.getElementById("section-fresh_ott"));
          setTimeout(() => {{
            const firstCard = document.querySelector("#section-fresh_ott .ht-card:not([hidden])");
            if (firstCard) focusTarget(firstCard, firstCard.closest("[data-tv-row]") || null);
          }}, 420);
        }});
      }}

      document.addEventListener("click", (e) => {{
        const genreBtn = e.target.closest && e.target.closest("[data-showcase-genre]");
        if (genreBtn) {{
          e.preventDefault();
          e.stopPropagation();
          const gVal = genreBtn.getAttribute("data-showcase-genre") || "ALL";
          if (backdrop && !backdrop.hidden) closeMovieModal(false);
          activeGenre = gVal;
          if (activeMood === "monthly_only" || activeMood === "library") {{
            activeMood = "ALL";
            document.querySelectorAll("[data-mood-filter]").forEach((b) => {{
              const isAll = b.getAttribute("data-mood-filter") === "ALL";
              b.classList.toggle("is-active", isAll);
              b.setAttribute("aria-selected", isAll ? "true" : "false");
            }});
          }}
          applyFilters();
          const showcase = document.getElementById("ht-genre-showcase");
          if (showcase && !showcase.hidden) {{
            scrollToSection(showcase);
            setTimeout(() => {{
              const firstCard = showcase.querySelector(".ht-card:not([hidden])");
              if (firstCard) focusTarget(firstCard, firstCard.closest("[data-tv-row]") || null);
            }}, 420);
          }}
        }}
      }});

      document.querySelectorAll("[data-mood-filter]").forEach((btn) => {{
        btn.addEventListener("focus", () => {{
          MENU_SCENE.focus = Number(btn.getAttribute("data-mood-index") || 0);
        }});
        btn.addEventListener("mouseenter", () => {{
          MENU_SCENE.focus = Number(btn.getAttribute("data-mood-index") || 0);
        }});
        btn.addEventListener("click", () => {{
          activeMood = btn.getAttribute("data-mood-filter");
          if (activeMood === "monthly_only" || activeMood === "library") {{
            activeGenre = "ALL";
          }}
          document.querySelectorAll("[data-mood-filter]").forEach((b) => {{
            const on = b === btn;
            b.classList.toggle("is-active", on);
            b.setAttribute("aria-selected", on ? "true" : "false");
          }});
          applyFilters();
          announceMoodSwap(
            activeMood,
            Number(btn.getAttribute("data-mood-index") || 0),
            btn.getAttribute("data-mood-color") || ""
          );
          // v3.3 approved UX: OK on a mood pill lands focus straight on the
          // first movie card of that rail (saves 2 D-pad presses); Back/Up
          // returns to the mood pill via row memory.
          const landFocus = (moodKey) => {{
            const showcase = document.getElementById("ht-genre-showcase");
            const section =
              moodKey === "monthly_only"
                ? document.getElementById("ht-monthly-explorer")
                : moodKey === "library"
                  ? document.getElementById("section-my_library")
                  : (showcase && !showcase.hidden ? showcase : document.querySelector('[data-mood-section="' + moodKey + '"]'));
            const scope = section || document;
            const firstCard = Array.from(scope.querySelectorAll(".ht-card")).find((c) => !c.hidden);
            if (firstCard) {{
              const rail = firstCard.closest('[data-tv-row]');
              focusTarget(firstCard, rail || null);
            }}
          }};
          if (activeMood === "monthly_only") {{
            scrollToSection(document.getElementById("ht-monthly-explorer"));
            setTimeout(() => landFocus(activeMood), 420);
          }} else if (activeMood === "library") {{
            renderLibrary();
            scrollToSection(document.getElementById("section-my_library"));
            setTimeout(() => landFocus(activeMood), 420);
          }} else if (activeMood !== "ALL") {{
            const showcase = document.getElementById("ht-genre-showcase");
            scrollToSection(showcase && !showcase.hidden ? showcase : document.querySelector('[data-mood-section="' + activeMood + '"]'));
            setTimeout(() => landFocus(activeMood), 420);
          }} else {{
            scrollToSection(document.getElementById("section-fresh_ott"));
            setTimeout(() => landFocus("fresh_ott"), 420);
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

      const movieLangSelect = document.getElementById("ht-movie-lang");
      if (movieLangSelect) {{
        movieLangSelect.value = activeMovieLang;
        movieLangSelect.addEventListener("change", () => {{
          activeMovieLang = movieLangSelect.value || "ALL";
          try {{ localStorage.setItem("ht_movie_lang", activeMovieLang); }} catch (e) {{}}
          applyFilters();
        }});
      }}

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
        // Same 140ms debounce as the global overlay: each keystroke otherwise
        // re-filters the 50-card monthly grid, a repaint storm while typing.
        let monthlySearchDebounce = 0;
        searchInput.addEventListener("input", () => {{
          clearTimeout(monthlySearchDebounce);
          monthlySearchDebounce = setTimeout(() => {{
            searchQuery = searchInput.value.trim().toLowerCase();
            applyFilters();
          }}, 140);
        }});
      }}

      const restoreBtn = document.getElementById("restore-watched");
      if (restoreBtn) {{
        restoreBtn.addEventListener("click", () => {{
          saveHidden(new Set());
          applyFilters();
          renderLibrary();
        }});
      }}

      const resetIgnoredBtn = document.getElementById("reset-ignored");
      if (resetIgnoredBtn) {{
        resetIgnoredBtn.addEventListener("click", () => {{
          saveIgnored(new Set());
          applyFilters();
          renderLibrary();
          showToast("Hidden picks restored");
        }});
      }}

      // One-press way back to the top (TV remote: focus the chip, press OK)
      const scrollTopBtn = document.getElementById("ht-scroll-top");
      if (scrollTopBtn) {{
        scrollTopBtn.addEventListener("click", () => {{
          sectionPinToken += 1; // cancel any active section re-pin so it can't yank back
          glideScroll(window, "y", 0);
          // Exact snap after the glide settles so the chip always ends at y=0 —
          // focus first (no scroll), then pin to top twice: once immediately and
          // once after the header fold settles (it shifts content on expansion).
          setTimeout(() => {{
            const firstCard = document.querySelector('.ht-card:not([hidden])');
            if (firstCard) firstCard.focus({{ preventScroll: true }});
            window.scrollTo(0, 0);
            requestAnimationFrame(() => window.scrollTo(0, 0));
          }}, 750);
        }});
      }}

      // TV remote Back — v3.3 3-tier Smart Back (DTG U-Book: pressing Back 6 rails
      // deep must return to the menu, not exit the app):
      //   Tier 1: close the search overlay
      //   Tier 2: close the movie modal & recover focus
      //   Tier 3: scrolled deep → jump to the top mood bar + "Back again to exit"
      //   else: return false → the shell backgrounds the app (go home, not kill).
      window.htHandleBack = function () {{
        if (document.documentElement.classList.contains("ht-nav-open")) {{
          if (typeof window.htCloseNavDrawer === "function") window.htCloseNavDrawer();
          else document.documentElement.classList.remove("ht-nav-open");
          return true;
        }}
        if (pairOverlayOpen) {{ closePairOverlayUi(); return true; }}
        const likesOpenEl = document.getElementById("ht-likes-overlay");
        if (likesOpenEl && !likesOpenEl.hidden) {{ closeLikesPicker(); return true; }}
        if (typeof viewAllOpen !== "undefined" && viewAllOpen) {{ closeViewAll(); return true; }}
        if (typeof searchOpen !== "undefined" && searchOpen) {{ closeSearch(); return true; }}
        if (backdrop && !backdrop.hidden) {{ closeMovieModal(true); return true; }}
        // Zoom-safe: CSS zoom on <html> scales scrollY, so "scrolled deep" is
        // measured relative to the viewport, not a fixed pixel threshold.
        const scrollPos = window.scrollY || document.documentElement.scrollTop || 0;
        const scrolledDeep = scrollPos > window.innerHeight * 0.5;
        if (scrolledDeep) {{
          sectionPinToken += 1;
          glideScroll(window, "y", 0);
          const topRow = document.getElementById("ht-mood-bar");
          const topPill = topRow && topRow.querySelector(".ht-mood-pill");
          if (topPill) focusTarget(topPill, topRow);
          showToast("Back again to exit");
          return true;
        }}
        return false;
      }};

      /* ---------------------------------------------------------------
       * 6. Free classifier on the TV: mood re-rank, query understanding,
       *    animated genre menu (CSS spring layer) + react-three-fiber row
       * --------------------------------------------------------------- */
      const MENU_SCENE = {{ active: 0, focus: 0 }};
      let moodQueryCache = null;
      const MOOD_FALLBACK = {{ comedy: "comedy", funny: "comedy", laugh: "comedy", humor: "comedy",
        thriller: "thriller", suspense: "thriller", tense: "thriller", mystery: "thriller", crime: "thriller",
        edge: "edge_of_seat", "edge of seat": "edge_of_seat", adrenaline: "edge_of_seat", intense: "edge_of_seat",
        action: "adventure", adventure: "adventure", epic: "adventure", mass: "adventure",
        romance: "romance", love: "romance", romantic: "romance", "feel good": "romance", feelgood: "romance",
        family: "family", kids: "family", children: "family", drama: "family", clean: "family",
        horror: "horror", scary: "horror", ghost: "horror", haunt: "horror",
        classic: "classics_2000s", classics: "classics_2000s", nostalgia: "classics_2000s" }};

      function moodForQuery(rawQuery) {{
        const q = (rawQuery || "").toLowerCase().trim();
        if (q.length < 3) return null;
        if (moodQueryCache && moodQueryCache.q === q) return moodQueryCache.mood;
        let mood = null;

        // 1. weighted student model (the exported TF-IDF + Naive Bayes weights)
        const model = CLIENT_MODEL;
        if (model && model.vocab && model.vocab.length && model.weights) {{
          if (!model._index) {{
            model._index = Object.create(null);
            for (let i = 0; i < model.vocab.length; i++) model._index[model.vocab[i]] = i;
          }}
          const counts = Object.create(null);
          // Fold before counting: a raw "Bāhubali" regex-splits into "b"+"hubali",
          // and the stray "b" alone used to classify the title as comedy (p=.88).
          // Single-letter tokens carry no mood signal and are ignored.
          (foldText(q).match(/[a-z0-9]+/g) || []).forEach((t) => {{
            if (t.length < 2) return;
            counts[t] = (counts[t] || 0) + 1;
          }});
          const vec = [];
          Object.keys(counts).forEach((t) => {{
            const i = model._index[t];
            if (i !== undefined) vec.push([i, Math.min(counts[t], 4) * (model.idf[i] || 1)]);
          }});
          let best = null;
          (model.moods || []).forEach((m) => {{
            const w = model.weights[m];
            if (!w) return;
            let logit = (model.intercept && model.intercept[m]) || 0;
            for (let k = 0; k < vec.length; k++) {{
              const wi = w[vec[k][0]];
              if (wi) logit += wi * Math.min(vec[k][1], 4);
            }}
            const p = 1 / (1 + Math.exp(-logit));
            if (!best || p > best.p) best = {{ mood: m, p: p }};
          }});
          // Only words the model actually knows can vote: with zero known
          // tokens the sigmoid just returns the class prior, labelling any
          // diacritic/typo string as the most common mood (usually comedy).
          if (vec.length && best && best.p >= 0.55) mood = best.mood;
        }}

        // 2. keyword / label fallback for short TV-remote queries
        if (!mood) mood = keywordMoodForQuery(q);
        moodQueryCache = {{ q: q, mood: mood }};
        return mood;
      }}

      // Explicit mood words only ("funny", "edge of seat", a bar label). Kept
      // separate from the statistical classifier so a typo that the model
      // confidently labels as a mood can never masquerade as a real search.
      function keywordMoodForQuery(rawQuery) {{
        const q = (rawQuery || "").toLowerCase().trim();
        if (!q) return null;
        let mood = null;
        Object.keys(MOOD_FALLBACK).forEach((word) => {{
          if (!mood && q.indexOf(word) !== -1) mood = MOOD_FALLBACK[word];
        }});
        if (!mood) {{
          (MENU || []).forEach((entry) => {{
            if (!mood && entry.label && q.indexOf(entry.label.toLowerCase()) !== -1) mood = entry.key;
          }});
        }}
        return mood;
      }}

      function renderClassifierPanel(data) {{
        const cls = data.classifier || {{}};
        const engineEl = document.getElementById("ht-ai-engine");
        if (engineEl) engineEl.textContent = "AI Genre & Mood Classifier · " + (cls.engine || "rules") + " tier";
        const edge = Number(cls.edge_score || 0);
        const tel = Number(cls.telugu_conf || 0);
        const dLang = String(data.lang_code || "te").toLowerCase();
        const dLangName = LANG_LABELS[dLang] || data.language || "Telugu";
        const origConf = dLang === "te" ? tel : (data.is_dub ? Math.max(15, 100 - tel) : 95);
        const langLblEl = document.getElementById("ht-ai-lang-label");
        if (langLblEl) langLblEl.textContent = dLangName + "-original confidence";
        const badge = document.getElementById("ht-ai-edge-badge");
        if (badge) {{
          badge.textContent = edge ? edge + " / 100 edge-of-seat" : "";
          badge.style.color = edge >= 80 ? "#ff7aa8" : "";
        }}
        const moodBox = document.getElementById("ht-ai-moods");
        if (moodBox) {{
          moodBox.textContent = "";
          (cls.top_moods || []).forEach((m) => {{
            const chip = document.createElement("div");
            chip.className = "ht-mood-chip";
            chip.style.setProperty("--chip-color", "var(--mood-" + m.key + ")");
            const name = document.createElement("b");
            name.textContent = MOOD_COLORS[m.key + "_label"] || m.key;
            const track = document.createElement("div");
            track.className = "ht-bar-track";
            const fill = document.createElement("div");
            fill.className = "ht-bar-fill";
            fill.style.width = "100%";
            fill.style.transform = "scaleX(" + (m.pct / 100) + ")";
            const pct = document.createElement("span");
            pct.textContent = m.pct + "% match";
            track.appendChild(fill);
            chip.appendChild(name);
            chip.appendChild(track);
            chip.appendChild(pct);
            moodBox.appendChild(chip);
          }});
        }}
        const telBar = document.getElementById("ht-ai-telugu-bar");
        if (telBar) {{ telBar.style.width = "100%"; telBar.style.transform = "scaleX(" + (origConf / 100) + ")"; }}
        const telVal = document.getElementById("ht-ai-telugu-val");
        if (telVal) telVal.textContent = origConf + "%";
        const edgeBar = document.getElementById("ht-ai-edge-bar");
        if (edgeBar) {{ edgeBar.style.width = "100%"; edgeBar.style.transform = "scaleX(" + (edge / 100) + ")"; }}
        const edgeVal = document.getElementById("ht-ai-edge-val");
        if (edgeVal) edgeVal.textContent = String(edge);

        const ott = cls.ott_pick || {{}};
        const ottBox = document.getElementById("ht-ai-ott");
        if (ottBox) {{
          ottBox.textContent = "";
          const label = document.createElement("strong");
          label.textContent = ott.platform ? "▶ Best OTT: " + ott.platform : "▶ No OTT home yet";
          const why = document.createElement("span");
          why.textContent = ott.reason || "";
          ottBox.appendChild(label);
          if (why.textContent) ottBox.appendChild(why);
        }}
        const verdict = document.getElementById("ht-ai-verdict");
        if (verdict) {{
          verdict.textContent = [cls.telugu_verdict || "", cls.engine ? "engine: " + cls.engine : ""]
            .filter(Boolean).join("  ·  ");
        }}
      }}

      // Diacritic-tolerant search key: TMDB writes "Bāhubali" and "Śiva" while a
      // TV keyboard types "baahubali"/"siva". Strip combining marks and collapse
      // doubled vowels so both spellings meet. Mirrors _fold_search_text().
      function foldText(text) {{
        let s = String(text || "");
        if (typeof s.normalize === "function") {{
          s = s.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "");
        }}
        return s.toLowerCase().replace(/([aeiou])\\1+/g, "$1");
      }}
      function tokenizeText(text) {{
        return (foldText(text).match(/[a-z0-9]+/g) || []);
      }}

      const SIMILAR_STOPWORDS = new Set([
        "the", "and", "for", "with", "that", "this", "from", "his", "her", "their",
        "into", "who", "when", "where", "after", "before", "while", "about", "are",
        "was", "were", "has", "have", "had", "not", "but", "you", "she", "him", "its"
      ]);
      function findSimilar(movieId, maxResults, crossLanguage, onlyLang) {{
        const data = CATALOG[String(movieId)];
        if (!data) return [];
        const max = maxResults || 6;
        const seedLang = String(data.lang_code || "te").toLowerCase();
        const seedIsDub = Boolean(data.is_dub);
        const hiddenIds = allHidden();
        const ratings = getRatings();
        const hasNegRatings = Object.keys(ratings).some((id) => {{
          const v = Number(ratings[id] || 0);
          return v >= 1 && v <= 2;
        }});
        const ignoredIds = Array.from(getIgnored());
        const negProf = (hasNegRatings || ignoredIds.length)
          ? tasteProfile([], [], ratings, getRatingTimestamps(), ignoredIds)
          : null;
        const seedGenres = new Set(
          (data.genre_ids && data.genre_ids.length ? data.genre_ids : (data.genres || []))
            .map((g) => String(g).toLowerCase())
        );
        const seedDirector = String(data.director || "").trim().toLowerCase();
        const seedCast = new Set(
          String(data.cast || "").split(",").map((c) => c.trim().toLowerCase()).filter(Boolean)
        );
        const seedYear = Number(data.year || String(data.release_date || "").slice(0, 4) || 0);
        const moodWeights = {{}};
        (data.moods || []).forEach((m, i) => {{
          moodWeights[m] = (moodWeights[m] || 0) + (i === 0 ? 0.4 : 0.2);
        }});
        const seedToks = new Set(
          tokenizeText((data.title || "") + " " + (data.overview || ""))
            .filter((t) => t.length >= 3 && !SIMILAR_STOPWORDS.has(t))
        );

        const rows = [];
        CATALOG_LIST.forEach((cand) => {{
          if (String(cand.id) === String(data.id)) return;
          if (!cand || hiddenIds.has(Number(cand.id))) return;
          if (!isRecommendableMovie(cand)) return;
          if (Number(ratings[cand.id] || 0) > 0) return;
          const candLang = String(cand.lang_code || "te").toLowerCase();
          if (onlyLang) {{
            if (candLang !== onlyLang) return;
          }} else if (candLang !== seedLang && !crossLanguage) return;
          if (!CATALOG_LANGS.has(candLang)) return;
          if (cand.is_dub && !seedIsDub) return;

          let score = candLang === seedLang ? 0.9 : 0.2;
          const candGenres = (cand.genre_ids && cand.genre_ids.length ? cand.genre_ids : (cand.genres || []));
          let genreOverlap = 0;
          candGenres.forEach((g) => {{
            if (seedGenres.has(String(g).toLowerCase())) genreOverlap += 1;
          }});
          if (genreOverlap) {{
            score += (genreOverlap * 1.6) / Math.sqrt(Math.max(1, seedGenres.size));
          }}

          const seedDirs = splitNormalizedNames(seedDirector, 2);
          const candDirs = splitNormalizedNames(cand.director, 2);
          if (seedDirs.length && candDirs.some((d) => seedDirs.indexOf(d) !== -1)) score += 2.0;

          if (seedCast.size && cand.cast) {{
            let castHits = 0;
            String(cand.cast).split(",").forEach((c) => {{
              const nm = c.trim().toLowerCase();
              if (nm && seedCast.has(nm)) castHits += 1;
            }});
            score += Math.min(castHits, 3) * 0.8;
          }}

          let moodScore = 0;
          (cand.moods || []).forEach((m) => {{
            if (moodWeights[m]) moodScore += moodWeights[m];
          }});
          score += Math.min(0.6, moodScore);

          let tokHits = 0;
          tokenizeText((cand.title || "") + " " + (cand.overview || "")).forEach((t) => {{
            if (t.length >= 3 && !SIMILAR_STOPWORDS.has(t) && seedToks.has(t)) tokHits += 1;
          }});
          score += Math.min(tokHits, 5) * 0.3;

          const candYear = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
          if (seedYear && candYear && Math.abs(seedYear - candYear) <= 5) score += 0.6;

          const watchable = Boolean(cand.actions && cand.actions.length);
          if (genreOverlap && watchable) score += 0.25;
          score += ((cand.social && cand.social.match_pct) || 70) / 500;
          // Reddit word-of-mouth and fan rewatch are the "people like it" axis.
          const social = cand.social || {{}};
          score += Number(social.reddit_wom || 0) / 100 * 1.2;
          score += Number(social.ig_buzz || 0) / 100 * 0.5;
          score += Number(social.bayesian || 0) / 10 * 0.6;
          score += Number(cand.freshness || 0) * 0.3;
          if (negProf) {{
            const mScores = (cand.classifier && cand.classifier.mood_scores) || {{}};
            score -= cosine(negProf.negMoodW || {{}}, mScores) * 1.8;
            score -= cosine(negProf.negGenreW || {{}}, genresVector(cand.genres)) * 1.2;
            if (negProf.negDirectorTotal) {{
              let negDir = 0;
              splitNormalizedNames(cand.director, 2).forEach((d) => {{
                negDir += (negProf.negDirectorW[d] || 0) / negProf.negDirectorTotal;
              }});
              score -= Math.min(1, negDir) * 2.2;
            }}
            if (negProf.negCastTotal) {{
              let negCast = 0;
              splitNormalizedNames(cand.cast, 6).forEach((c, idx) => {{
                const bill = idx === 0 ? 1.0 : (idx === 1 ? 0.8 : 0.55);
                negCast += ((negProf.negCastW[c] || 0) / negProf.negCastTotal) * bill;
              }});
              score -= Math.min(1, negCast) * 1.2;
            }}
          }}
          if (score > 0.3) rows.push({{ id: cand.id, score: score, cand: cand }});
        }});
        rows.sort((a, b) => b.score - a.score);

        // One entry per article-stripped franchise lead-word so HIT 1/2/3 do not crowd the row
        const picked = [];
        const seenLead = new Set();
        for (const row of rows) {{
          const lead = leadWord(row.cand.title);
          if (lead && seenLead.has(lead)) continue;
          if (lead) seenLead.add(lead);
          picked.push(row.cand);
          if (picked.length >= max) break;
        }}
        return picked;
      }}

      // Shared "More like this" strip renderer. The modal open flow uses the
      // generic header; the rating control re-renders it anchored to the title
      // the viewer just rated, so a 4-5 star rating pays off instantly.
      function renderModalAlike(modalActions, data, headerText, count) {{
        const similar = findSimilar(data.id, count || 6);
        // Replace, never append: the modal open flow renders the generic strip,
        // and a rating re-renders it anchored to the rated title.
        Array.from(modalActions.querySelectorAll(".ht-similar-head, .ht-similar-btn"))
          .forEach((el) => el.remove());
        if (similar.length < 3) return false;
        const head = document.createElement("div");
        head.className = "ht-similar-head";
        head.textContent = headerText || "More like this · classifier match";
        modalActions.appendChild(head);
        similar.forEach((cand) => {{
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ht-similar-btn";
          btn.setAttribute("data-open-movie", String(cand.id));
          const img = document.createElement("img");
          img.src = cand.poster_url || cand.backdrop_url || "";
          img.alt = "";
          img.loading = "lazy";
          img.decoding = "async";
          img.hidden = !(cand.poster_url || cand.backdrop_url);
          const meta = document.createElement("span");
          meta.className = "ht-similar-meta";
          const name = document.createElement("b");
          name.textContent = cand.title || "Untitled";
          const plat = document.createElement("span");
          plat.className = "ht-similar-plat";
          const picks = (cand.actions || []).map((a) => a.platform);
          plat.textContent = [
            picks.length ? "▶ " + picks[0] : "Theatrical / OTT soon",
            cand.score || "",
            cand.genres && cand.genres.length ? cand.genres.slice(0, 2).join(", ") : "",
          ].filter(Boolean).join("  ·  ");
          meta.appendChild(name);
          meta.appendChild(plat);
          btn.appendChild(img);
          btn.appendChild(meta);
          modalActions.appendChild(btn);
        }});
        return true;
      }}

      function setMoodAccent(key) {{
        const entry = (MENU || []).find((m) => m.key === key) || {{ color: "#9aa4ff" }};
        document.documentElement.style.setProperty("--mood-accent", entry.color);
        return entry;
      }}

      function announceMoodSwap(key, index, color) {{
        setMoodAccent(key);
        MENU_SCENE.active = Math.max(0, index | 0);
        if (swapPillTimer) {{ clearTimeout(swapPillTimer); swapPillTimer = 0; }}
        if (swapRailsTimer) {{ clearTimeout(swapRailsTimer); swapRailsTimer = 0; }}
        if (revealCardTimers.length) {{
          revealCardTimers.forEach((t) => clearTimeout(t));
          revealCardTimers = [];
        }}
        if (IS_LOW_RAM_TV) {{
          if (color) document.documentElement.style.setProperty("--mood-accent", color);
          return;
        }}
        const pill = document.querySelector('[data-mood-filter="' + key + '"]');
        if (pill) {{
          pill.classList.remove("is-swapping");
          void pill.offsetWidth;
          pill.classList.add("is-swapping");
          swapPillTimer = setTimeout(() => {{ pill.classList.remove("is-swapping"); swapPillTimer = 0; }}, 520);
        }}
        const rails = document.getElementById("ht-rails-container");
        if (rails) {{
          rails.classList.remove("is-swapping");
          void rails.offsetWidth;
          rails.classList.add("is-swapping");
          swapRailsTimer = setTimeout(() => {{ rails.classList.remove("is-swapping"); swapRailsTimer = 0; }}, 760);
        }}
        document.querySelectorAll(".ht-card.is-revealing").forEach((c) => {{
          c.classList.remove("is-revealing");
        }});
        document.querySelectorAll("[data-mood-section]:not([hidden]) .ht-card").forEach((c, i) => {{
          if (i > 14) return;
          const delay = Math.min(i * 26, 320);
          c.style.animationDelay = delay + "ms";
          c.classList.add("is-revealing");
          revealCardTimers.push(setTimeout(() => c.classList.remove("is-revealing"), 700 + delay));
        }});
        if (color) document.documentElement.style.setProperty("--mood-accent", color);
      }}

      /* react-three-fiber crystal row behind the menu. Opt-out when the TV's WebView
       * is too old for import maps / WebGL, when offline, or with reduced motion —
       * the CSS spring menu above is fully animated on its own. */
      async function bootMenu3D() {{
        const canvas = document.getElementById("ht-menu-canvas");
        if (!canvas) return;
        const hideCanvas = () => {{ canvas.style.display = "none"; }};
        if (IS_LOW_RAM_TV || (typeof navigator.deviceMemory === "number" && navigator.deviceMemory <= 2)) {{
          hideCanvas();
          return;
        }}
        if (!MENU.length) {{ hideCanvas(); return; }}
        if ((typeof navigator !== "undefined" && navigator.onLine === false)
            || (typeof location !== "undefined" && location.protocol === "file:")) {{
          hideCanvas();
          return;
        }}
        const importMapOk = typeof HTMLScriptElement !== "undefined"
          && typeof HTMLScriptElement.supports === "function"
          && HTMLScriptElement.supports("importmap");
        const webglOk = (() => {{
          try {{
            const probe = document.createElement("canvas");
            return Boolean(window.WebGLRenderingContext && (probe.getContext("webgl2") || probe.getContext("webgl")));
          }} catch (err) {{ return false; }}
        }})();
        const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const optOut = (() => {{ try {{ return localStorage.getItem("ht_reduce3d") === "1"; }} catch (_) {{ return false; }} }})();
        if (!importMapOk || !webglOk || reduced || optOut) {{ hideCanvas(); return; }}

        try {{
          const ReactMod = await import("react");
          const R3F = await import("@react-three/fiber");
          const h = ReactMod.createElement;
          const useRef = ReactMod.useRef;
          const useEffect = ReactMod.useEffect;
          const {{ useFrame, useThree, extend }} = R3F;
          const THREE_NS = await import("three");
          // esm.sh ships R3F without its auto-extend side effect: register the THREE
          // namespace explicitly so <ambientLight>, <mesh…Geometry> etc. resolve.
          extend(THREE_NS);

          const GEOMS = ["icosahedronGeometry", "octahedronGeometry", "dodecahedronGeometry", "tetrahedronGeometry",
            "boxGeometry", "coneGeometry", "cylinderGeometry", "sphereGeometry", "torusGeometry", "torusKnotGeometry"];
          const GEOM_ARGS = {{
            icosahedronGeometry: [1, 0], octahedronGeometry: [1, 0], dodecahedronGeometry: [1, 0],
            tetrahedronGeometry: [1.25, 0], boxGeometry: [1.5, 1.5, 1.5], coneGeometry: [1.05, 1.9, 7],
            cylinderGeometry: [0.9, 0.9, 1.7, 9], sphereGeometry: [1, 18, 12],
            torusGeometry: [0.85, 0.34, 12, 30], torusKnotGeometry: [0.75, 0.26, 64, 10]
          }};

          function Crystal(props) {{
            const ref = useRef(null);
            const viewport = useThree((s) => s.viewport);
            const idx = props.index;
            const total = props.total;
            useFrame((s, dt) => {{
              const mesh = ref.current;
              if (!mesh) return;
              const spacing = viewport.width / (total + 1);
              const unit = Math.max(0.001, viewport.height) / 1.2;
              const active = MENU_SCENE.active === idx;
              const focused = MENU_SCENE.focus === idx;
              const base = Math.min(spacing * 0.34, 0.6 * unit);
              const target = base * (active ? 1.32 : focused ? 1.14 : 0.78);
              const step = Math.min(1, dt * 5.5);
              mesh.scale.x += (target - mesh.scale.x) * step;
              mesh.scale.y += (target - mesh.scale.y) * step;
              mesh.scale.z += (target - mesh.scale.z) * step;
              const targetX = (idx - (total - 1) / 2) * spacing;
              const targetY = Math.sin(s.clock.elapsedTime * 0.9 + idx * 0.8) * 0.16 * unit + (active ? 0.08 * unit : 0);
              const targetZ = active ? 0.7 : focused ? 0.25 : -0.4;
              mesh.position.x += (targetX - mesh.position.x) * step;
              mesh.position.y += (targetY - mesh.position.y) * step;
              mesh.position.z += (targetZ - mesh.position.z) * step;
              mesh.rotation.y += dt * (active ? 0.85 : 0.32);
              mesh.rotation.x += dt * (active ? 0.42 : 0.14);
              if (mesh.material && mesh.material.emissiveIntensity !== undefined) {{
                const want = active ? 1.15 : focused ? 0.8 : 0.34;
                mesh.material.emissiveIntensity += (want - mesh.material.emissiveIntensity) * step;
              }}
            }});
            const g = GEOMS[idx % GEOMS.length];
            return h("mesh", {{ ref: ref, position: [idx * 0.06, 0, -0.4] }},
              h(g, {{ args: GEOM_ARGS[g] || [1, 0] }}),
              h("meshStandardMaterial", {{
                color: props.color,
                emissive: props.color,
                emissiveIntensity: 0.4,
                roughness: 0.4,
                metalness: 0.1,
                flatShading: true,
                transparent: true,
                opacity: 0.7
              }})
            );
          }}

          function Crystals() {{
            const n = MENU.length;
            return h("group", null,
              h("ambientLight", {{ intensity: 0.7 }}),
              h("pointLight", {{ position: [0, 4, 6], intensity: 1.2 }}),
              MENU.map((entry, i) => h(Crystal, {{ key: entry.key, index: i, total: n, color: entry.color }}))
            );
          }}

          // createRoot() owns this <canvas> directly: <Canvas> is the DOM-level wrapper
          // that creates a canvas of its own, so it must never be rendered inside one.
          // Zoom is fixed at configure time so R3F's viewport and the camera agree
          // (changing camera.zoom later leaves the viewport stale and the row off-screen).
          const barH = Math.max(24, Math.round(canvas.getBoundingClientRect().height || 68));
          const root3d = R3F.createRoot(canvas);
          root3d.configure({{
            orthographic: true,
            camera: {{ position: [0, 0, 12], zoom: barH / 1.2 }},
            dpr: [1, 1.5],
            gl: {{ antialias: true, alpha: true, powerPreference: "low-power" }}
          }});
          root3d.render(h(Crystals));
          canvas.classList.add("is-live");
        }} catch (_err) {{
          hideCanvas();
        }}
      }}

      setMoodAccent("ALL");
      if (!IS_LOW_RAM_TV && !(typeof navigator.deviceMemory === "number" && navigator.deviceMemory <= 2)) {{
        bootMenu3D();
      }}

      // Fixed sticky header: constant height at every scroll offset; flush pending hero on scroll.
      const headerEl = document.querySelector(".ht-header");
      window.addEventListener("scroll", () => {{
        lastWindowScrollAt = Date.now();
        if (pendingHeroMovie) flushPendingHero();
      }}, {{ passive: true }});

      /* ---------------------------------------------------------------
       * 7. My Library (watch list) + classifier taste recommendations
       * --------------------------------------------------------------- */
      function cardFromCatalog(cand, sectionKey, reason, opts) {{
        opts = opts || {{}};
        const card = document.createElement("article");
        card.className = "ht-card";
        card.tabIndex = 0;
        card.setAttribute("role", "button");
        const year = String(cand.release_date || "").slice(0, 4) || "2026";
        card.setAttribute(
          "aria-label",
          (cand.title || "Untitled") + " (" + year + "), press OK for details and OTT options"
        );
        card.setAttribute("data-movie-id", String(cand.id));
        card.setAttribute("data-section", sectionKey || "my_library");
        const plats = (cand.actions || []).map((a) => a.platform);
        card.setAttribute("data-platforms", plats.join(",") || "THEATRICAL");
        card.setAttribute("data-moods", (cand.moods || []).join(","));
        card.setAttribute("data-lang", String(cand.lang_code || "te").toLowerCase());
        card.setAttribute("data-edge", String((cand.classifier && cand.classifier.edge_score) || 0));
        card.setAttribute("data-telugu", String((cand.classifier && cand.classifier.telugu_conf) || 90));
        const pickPlat = (cand.classifier && cand.classifier.ott_pick && cand.classifier.ott_pick.platform) || "";
        card.setAttribute("data-ott", pickPlat);
        card.setAttribute(
          "data-family-safe",
          cand.is_family_safe !== false && (cand.genres || []).indexOf("Horror") === -1 ? "1" : "0"
        );
        card.setAttribute("data-title-search", foldText(cand.title || ""));
        card.setAttribute("data-is-new", cand.is_new ? "1" : "0");

        const poster = document.createElement("div");
        const posterUrl = cand.poster_url || cand.backdrop_url || "";
        poster.className = posterUrl ? "ht-poster-frame" : "ht-poster-fallback";
        if (posterUrl) {{
          const img = document.createElement("img");
          img.src = posterUrl;
          img.alt = (cand.title || "Untitled") + " poster";
          img.loading = "lazy";
          img.decoding = "async";
          poster.appendChild(img);
        }} else {{
          poster.style.setProperty(
            "--fb-accent", (cand.moods && cand.moods[0]) ? ("var(--mood-" + cand.moods[0] + ")") : "var(--mood-fallback)"
          );
          const glyph = document.createElement("span");
          glyph.className = "ht-poster-fallback-glyph";
          glyph.textContent = (String(cand.title || "T")[0] || "T").toUpperCase();
          poster.appendChild(glyph);
          const t = document.createElement("div");
          t.className = "ht-poster-fallback-title";
          t.textContent = cand.title || "Untitled";
          const mt = document.createElement("div");
          mt.className = "ht-poster-fallback-meta";
          mt.textContent = cand.release_date || year;
          poster.appendChild(t);
          poster.appendChild(mt);
        }}
        const match = document.createElement("span");
        const baseMatch = (cand.social && cand.social.match_pct) || 80;
        const shownMatch = opts.matchPct ? Math.max(1, Math.min(99, Math.round(Number(opts.matchPct)))) : baseMatch;
        match.className = "ht-match-pill" + (opts.matchPct ? " ht-match-pill--taste" : "");
        match.textContent = shownMatch + "% Match";
        if (opts.matchPct) {{
          card.setAttribute("data-taste-match", String(shownMatch));
          match.setAttribute("aria-label", shownMatch + "% match to your taste");
        }}
        if (cand.is_new) {{
          const newBadge = document.createElement("span");
          newBadge.className = "ht-new-badge";
          newBadge.textContent = "New";
          poster.appendChild(newBadge);
        }}
        poster.appendChild(match);
        card.appendChild(poster);

        const body = document.createElement("div");
        body.className = "ht-card-body";
        const h3 = document.createElement("h3");
        h3.className = "ht-movie-title";
        h3.textContent = cand.title || "Untitled";
        const meta = document.createElement("div");
        meta.className = "ht-meta-row";
        const badge = document.createElement("span");
        badge.className = "ht-social-tag";
        badge.textContent = (cand.social && cand.social.badge) || ((cand.language || LANG_LABELS[cand.lang_code] || "Cinema") + " Pick");
        const score = document.createElement("span");
        score.className = "ht-meta-score";
        score.textContent =
          cand.score && String(cand.score).indexOf("/") !== -1
            ? "★ " + String(cand.score).split("/")[0].trim()
            : "NEW";
        const dateSpan = document.createElement("span");
        dateSpan.textContent = cand.release_date || year;
        meta.appendChild(badge);
        meta.appendChild(score);
        meta.appendChild(dateSpan);
        body.appendChild(h3);
        body.appendChild(meta);
        const whyText = reason || cand.why;
        if (whyText) {{
          const why = document.createElement("p");
          why.className = "ht-why-line";
          why.textContent = whyText;
          body.appendChild(why);
        }}
        const ottRow = document.createElement("div");
        ottRow.className = "ht-ott-row";
        plats.slice(0, 3).forEach((plat, i) => {{
          const chip = document.createElement("span");
          chip.className = "ht-ott-chip" + (i === 0 && plat === pickPlat ? " ht-ott-chip--best" : "");
          chip.setAttribute("data-platform", plat);
          chip.textContent = (i === 0 && plat === pickPlat ? "▶ " : "") + plat;
          injectOttIcon(chip);
          ottRow.appendChild(chip);
        }});
        body.appendChild(ottRow);
        const ctaRow = document.createElement("div");
        ctaRow.className = "ht-card-cta-row";
        const act = resolvePreferredAction(String(cand.id));
        if (act) {{
          const play = document.createElement("a");
          play.className = "ht-quick-play ht-ott-launch";
          play.tabIndex = -1;
          applyLaunchAttrs(play, cand.id, act);
          play.textContent = "Play on " + act.platform;
          injectOttIcon(play);
          ctaRow.appendChild(play);
        }} else if (cand.trailer_url) {{
          const tr = document.createElement("a");
          tr.className = "ht-quick-play";
          tr.href = cand.trailer_url;
          tr.rel = "noopener noreferrer";
          tr.tabIndex = -1;
          tr.textContent = "Watch Trailer";
          ctaRow.appendChild(tr);
        }}
        const infoBtn = document.createElement("button");
        infoBtn.type = "button";
        infoBtn.className = "ht-info-btn";
        infoBtn.setAttribute("data-open-movie", String(cand.id));
        infoBtn.tabIndex = -1;
        infoBtn.textContent = "Details";
        ctaRow.appendChild(infoBtn);
        body.appendChild(ctaRow);
        card.appendChild(body);
        return card;
      }}

      function tasteProfile(watchedIds, likedIds, ratings, ratingTimestamps, ignoredIds) {{
        const ratingMap = ratings || {{}};
        const tsMap = ratingTimestamps || getRatingTimestamps();
        const ignoredList = ignoredIds !== undefined ? (ignoredIds || []) : Array.from(getIgnored());
        const now = Date.now();
        const moodW = {{}};
        const genreW = {{}};
        const decW = {{}};
        const langW = {{}};
        const directorW = {{}};
        const castW = {{}};
        const negMoodW = {{}};
        const negGenreW = {{}};
        const negDecW = {{}};
        const negLangW = {{}};
        const negDirectorW = {{}};
        const negCastW = {{}};
        const add = (id, weight) => {{
          const cand = CATALOG[String(id)];
          if (!cand) return;
          (cand.moods || []).forEach((m, i) => {{
            moodW[m] = (moodW[m] || 0) + (1.6 - i * 0.3) * weight;
          }});
          (cand.genres || []).forEach((g) => {{
            genreW[g] = (genreW[g] || 0) + weight;
          }});
          const lang = String(cand.lang_code || "te").toLowerCase();
          langW[lang] = (langW[lang] || 0) + weight;
          const year = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
          if (year) {{
            const decade = Math.floor(year / 10) * 10;
            decW[decade] = (decW[decade] || 0) + weight;
          }}
          splitNormalizedNames(cand.director, 2).forEach((d) => {{
            directorW[d] = (directorW[d] || 0) + weight;
          }});
          splitNormalizedNames(cand.cast, 6).forEach((c, idx) => {{
            const bill = idx === 0 ? 1.0 : (idx === 1 ? 0.8 : 0.55);
            castW[c] = (castW[c] || 0) + weight * bill;
          }});
        }};
        const addNeg = (id, weight) => {{
          const cand = CATALOG[String(id)];
          if (!cand) return;
          (cand.moods || []).forEach((m, i) => {{
            negMoodW[m] = (negMoodW[m] || 0) + (1.6 - i * 0.3) * weight;
          }});
          (cand.genres || []).forEach((g) => {{
            negGenreW[g] = (negGenreW[g] || 0) + weight;
          }});
          const lang = String(cand.lang_code || "te").toLowerCase();
          negLangW[lang] = (negLangW[lang] || 0) + weight;
          const year = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
          if (year) {{
            const decade = Math.floor(year / 10) * 10;
            negDecW[decade] = (negDecW[decade] || 0) + weight;
          }}
          splitNormalizedNames(cand.director, 2).forEach((d) => {{
            negDirectorW[d] = (negDirectorW[d] || 0) + weight;
          }});
          splitNormalizedNames(cand.cast, 6).forEach((c, idx) => {{
            const bill = idx === 0 ? 1.0 : (idx === 1 ? 0.8 : 0.55);
            negCastW[c] = (negCastW[c] || 0) + weight * bill;
          }});
        }};
        const posById = new Map();
        const negById = new Map();
        const addPosSignal = (id, weight) => {{
          const nid = Number(id);
          if (!nid || !CATALOG[String(nid)] || weight <= 0) return;
          const prev = posById.get(nid);
          if (!prev) posById.set(nid, {{ maxW: weight, count: 1 }});
          else posById.set(nid, {{ maxW: Math.max(prev.maxW, weight), count: prev.count + 1 }});
        }};
        const addNegSignal = (id, weight) => {{
          const nid = Number(id);
          if (!nid || !CATALOG[String(nid)] || weight <= 0) return;
          const prev = negById.get(nid) || 0;
          if (weight > prev) negById.set(nid, weight);
        }};
        // An explicit low rating overrides the implied interest of a like or watch.
        (likedIds || []).forEach((id) => {{
          if (Number(ratingMap[id] || 0) >= 1 && Number(ratingMap[id] || 0) <= 2) return;
          addPosSignal(id, 1.35);
        }});
        // Set order is oldest-first; the newest watch must dominate.
        watchedIds.slice().reverse().forEach((id, idx) => {{
          if (Number(ratingMap[id] || 0) >= 1 && Number(ratingMap[id] || 0) <= 2) return;
          const cand = CATALOG[String(id)];
          const fresh = cand ? Number(cand.freshness || 0) : 0;
          addPosSignal(id, 1 + fresh * 0.6 + Math.max(0, 4 - idx) * 0.05);
        }});
        Object.keys(ratingMap).forEach((id) => {{
          const value = Number(ratingMap[id]);
          const recency = ratingRecencyWeight(tsMap[id], now);
          if (value >= 4) addPosSignal(id, (value === 5 ? 1.5 : 1.1) * recency);
          else if (value === 3) addPosSignal(id, 0.35 * recency);
          else if (value > 0) addNegSignal(id, (value === 1 ? 1.4 : 1.0) * recency);
        }});
        ignoredList.forEach((id) => {{
          const nid = Number(id);
          if (!nid || Number(ratingMap[nid] || 0) >= 3) return;
          addNegSignal(nid, 0.55);
        }});
        posById.forEach((entry, id) => {{
          const synergy = entry.count > 1 ? Math.min(0.35, (entry.count - 1) * 0.18) : 0;
          add(id, Math.min(2.2, entry.maxW + synergy));
        }});
        negById.forEach((weight, id) => addNeg(id, weight));
        const sumMap = (map) => Object.keys(map).reduce((sum, k) => sum + map[k], 0);
        const topMood = Object.keys(moodW).sort((a, b) => moodW[b] - moodW[a])[0] || "family";
        const moodTotal = sumMap(moodW);
        const decTotal = sumMap(decW);
        const langTotal = sumMap(langW);
        const directorTotal = sumMap(directorW);
        const castTotal = sumMap(castW);
        const negMoodTotal = sumMap(negMoodW);
        const negDecTotal = sumMap(negDecW);
        const negLangTotal = sumMap(negLangW);
        const negDirectorTotal = sumMap(negDirectorW);
        const negCastTotal = sumMap(negCastW);
        return {{
          moodW: moodW,
          genreW: genreW,
          decW: decW,
          langW: langW,
          directorW: directorW,
          castW: castW,
          topMood: topMood,
          moodTotal: moodTotal,
          decTotal: decTotal,
          langTotal: langTotal,
          directorTotal: directorTotal,
          castTotal: castTotal,
          negMoodW: negMoodW,
          negGenreW: negGenreW,
          negDecW: negDecW,
          negLangW: negLangW,
          negDirectorW: negDirectorW,
          negCastW: negCastW,
          negMoodTotal: negMoodTotal,
          negDecTotal: negDecTotal,
          negLangTotal: negLangTotal,
          negDirectorTotal: negDirectorTotal,
          negCastTotal: negCastTotal
        }};
      }}

      function cosine(a, b) {{
        let dot = 0;
        let na = 0;
        let nb = 0;
        Object.keys(a).forEach((k) => {{
          dot += Number(a[k] || 0) * Number(b[k] || 0);
          na += Number(a[k] || 0) ** 2;
        }});
        Object.keys(b).forEach((k) => {{ nb += Number(b[k] || 0) ** 2; }});
        return na && nb ? dot / Math.sqrt(na * nb) : 0;
      }}

      function genresVector(genres) {{
        const vec = {{}};
        (genres || []).forEach((g) => {{ vec[g] = 1; }});
        return vec;
      }}

      // Positive taste signals with weights + human titles, used as per-card
      // evidence anchors (IMDb Top Picks / Netflix "Because you watched" rule).
      function tasteSignalList(watchedIds, likedIds, ratings, ratingTimestamps) {{
        const byId = new Map();
        const tsMap = ratingTimestamps || getRatingTimestamps();
        const now = Date.now();
        const put = (id, kind, value, weight) => {{
          const cand = CATALOG[String(id)];
          if (!cand) return;
          const key = Number(id);
          const prev = byId.get(key);
          if (!prev || weight > prev.weight) {{
            byId.set(key, {{
              id: key, kind: kind, value: value,
              title: cand.title || "Untitled", weight: weight
            }});
          }}
        }};
        const ratingMap = ratings || {{}};
        (likedIds || []).forEach((id) => {{
          const rv = Number(ratingMap[id] || 0);
          if (rv >= 1 && rv <= 2) return;
          put(id, "liked", 0, 1.35);
        }});
        (watchedIds || []).slice().reverse().forEach((id, idx) => {{
          const rv = Number(ratingMap[id] || 0);
          if (rv >= 1 && rv <= 2) return;
          const cand = CATALOG[String(id)];
          const fresh = cand ? Number(cand.freshness || 0) : 0;
          put(id, "watched", 0, 1 + fresh * 0.3 + Math.max(0, 4 - idx) * 0.05);
        }});
        Object.keys(ratingMap).forEach((id) => {{
          const value = Number(ratingMap[id]);
          const recency = ratingRecencyWeight(tsMap[id], now);
          if (value >= 4) put(Number(id), "rated", value, (value === 5 ? 1.5 : 1.1) * recency);
        }});
        return Array.from(byId.values());
      }}

      function bestTasteAnchor(cand, signals) {{
        if (!cand || !signals || !signals.length) return null;
        const candMs = (cand.classifier && cand.classifier.mood_scores) || {{}};
        const candGenres = new Set((cand.genres || []).map((g) => String(g).toLowerCase()));
        const candDirs = new Set(splitNormalizedNames(cand.director, 2));
        const candCast = new Set(splitNormalizedNames(cand.cast, 6));
        let best = null;
        let bestScore = 0;
        signals.forEach((sig) => {{
          if (Number(sig.id) === Number(cand.id)) return;
          const anchor = CATALOG[String(sig.id)];
          if (!anchor) return;
          const anchorMs = (anchor.classifier && anchor.classifier.mood_scores) || {{}};
          const moodCos = cosine(anchorMs, candMs);
          const anchorGenres = new Set((anchor.genres || []).map((g) => String(g).toLowerCase()));
          let shared = 0;
          anchorGenres.forEach((g) => {{ if (candGenres.has(g)) shared += 1; }});
          const union = new Set([...anchorGenres, ...candGenres]).size || 1;
          const genreOverlap = shared / union;
          let sharedDir = 0;
          splitNormalizedNames(anchor.director, 2).forEach((d) => {{
            if (candDirs.has(d)) sharedDir += 1;
          }});
          let sharedCast = 0;
          splitNormalizedNames(anchor.cast, 6).forEach((c) => {{
            if (candCast.has(c)) sharedCast += 1;
          }});
          if (moodCos < 0.35 && genreOverlap < 0.25 && !sharedDir && !sharedCast) return;
          const score = (
            moodCos * 2.0
            + genreOverlap * 1.2
            + (sharedDir ? 1.4 : 0)
            + Math.min(sharedCast, 2) * 0.65
          ) * (0.6 + Math.min(2, Number(sig.weight) || 1) * 0.25);
          if (score > bestScore) {{
            bestScore = score;
            best = {{
              id: sig.id,
              title: sig.title,
              kind: sig.kind,
              value: sig.value,
              sharedDir: sharedDir > 0,
              sharedCast: sharedCast > 0
            }};
          }}
        }});
        return best;
      }}

      function tasteSharedSignalsScore(cand, prof, weights) {{
        if (!cand || !prof) return 0;
        const w = weights || {{}};
        let delta = 0;
        const dirs = splitNormalizedNames(cand.director, 2);
        if (dirs.length) {{
          if (prof.directorTotal) {{
            let posDir = 0;
            dirs.forEach((d) => {{ posDir += (prof.directorW[d] || 0) / prof.directorTotal; }});
            delta += Math.min(1, posDir) * (w.dirPos != null ? w.dirPos : 0.8);
          }}
          if (prof.negDirectorTotal) {{
            let negDir = 0;
            dirs.forEach((d) => {{ negDir += (prof.negDirectorW[d] || 0) / prof.negDirectorTotal; }});
            delta -= Math.min(1, negDir) * (w.dirNeg != null ? w.dirNeg : 0.65);
          }}
        }}
        const cast = splitNormalizedNames(cand.cast, 6);
        if (cast.length) {{
          if (prof.castTotal) {{
            let posCast = 0;
            cast.forEach((c, idx) => {{
              const bill = idx === 0 ? 1.0 : (idx === 1 ? 0.8 : 0.55);
              posCast += ((prof.castW[c] || 0) / prof.castTotal) * bill;
            }});
            delta += Math.min(1, posCast) * (w.castPos != null ? w.castPos : 0.55);
          }}
          if (prof.negCastTotal) {{
            let negCast = 0;
            cast.forEach((c, idx) => {{
              const bill = idx === 0 ? 1.0 : (idx === 1 ? 0.8 : 0.55);
              negCast += ((prof.negCastW[c] || 0) / prof.negCastTotal) * bill;
            }});
            delta -= Math.min(1, negCast) * (w.castNeg != null ? w.castNeg : 0.45);
          }}
        }}
        const year = tasteYear(cand);
        if (year) {{
          const decade = Math.floor(year / 10) * 10;
          if (prof.decTotal) delta += ((prof.decW[decade] || 0) / prof.decTotal) * (w.decPos != null ? w.decPos : 0.35);
          if (prof.negDecTotal) delta -= ((prof.negDecW[decade] || 0) / prof.negDecTotal) * (w.decNeg != null ? w.decNeg : 0.35);
        }}
        const lang = String(cand.lang_code || "te").toLowerCase();
        if (prof.langTotal) delta += ((prof.langW[lang] || 0) / prof.langTotal) * (w.langPos != null ? w.langPos : 0.25);
        if (prof.negLangTotal) delta -= ((prof.negLangW[lang] || 0) / prof.negLangTotal) * (w.langNeg != null ? w.langNeg : 0.22);
        const social = cand.social || {{}};
        const bayesianNorm = Math.max(0, Math.min(1, ((Number(social.bayesian) || 6.5) - 5.5) / 3.5));
        delta += bayesianNorm * (w.bayesian != null ? w.bayesian : 0.45);
        return delta;
      }}

      function forYouScore(cand, prof, topPlatform) {{
        const mScores = (cand.classifier && cand.classifier.mood_scores) || {{}};
        let score = cosine(prof.moodW, mScores) * 3.0;
        score += cosine(prof.genreW, genresVector(cand.genres)) * 1.6;
        score += tasteSharedSignalsScore(cand, prof, {{
          dirPos: 1.45,
          dirNeg: 1.0,
          castPos: 0.80,
          castNeg: 0.55,
          decPos: 0.40,
          decNeg: 0.35,
          langPos: 0.30,
          langNeg: 0.22,
          bayesian: 0.25
        }});
        (cand.moods || []).slice(0, 2).forEach((m, i) => {{
          if (prof.moodTotal) score += ((prof.moodW[m] || 0) / prof.moodTotal) * (0.20 - i * 0.04);
        }});
        if ((cand.actions || []).length) score += 0.14;
        score += ((cand.social && cand.social.match_pct) || 70) / 1200;
        if (Number(cand.freshness || 0) > 0) score += Number(cand.freshness || 0) * 0.10;
        if (cand.is_new) score += 0.05;
        if (topPlatform && (cand.actions || []).some((a) => a.platform === topPlatform)) score += 0.35;
        const moods = cand.moods || [];
        if (DEVICE_CLASS === "tv" && (moods.includes("family") || moods.includes("comedy"))) score += 0.25;
        if (DEVICE_CLASS === "mobile" && (moods.includes("comedy") || moods.includes("thriller"))) score += 0.2;
        if (DEVICE_CLASS === "mobile") score += Number(cand.freshness || 0) * 0.15;
        score -= cosine(prof.negMoodW || {{}}, mScores) * 1.8;
        score -= cosine(prof.negGenreW || {{}}, genresVector(cand.genres)) * 0.8;
        return score;
      }}

      function forYouReason(cand, prof, topPlatform, leadPrefix, anchor) {{
        const bits = [];
        if (leadPrefix) {{
          bits.push(leadPrefix);
        }} else if (anchor && anchor.title) {{
          const shortTitle = anchor.title.length > 24
            ? anchor.title.slice(0, 23).trim() + "…"
            : anchor.title;
          bits.push((anchor.kind === "liked" ? "More like " : "Like ") + shortTitle);
        }}
        const ms = (cand.classifier && cand.classifier.mood_scores) || {{}};
        if (cosine(prof.moodW, ms) >= 0.55) bits.push("same mood");
        const year = Number(cand.year || String(cand.release_date || "").slice(0, 4) || 0);
        if (year && (prof.decW[Math.floor(year / 10) * 10] || 0) > 0) bits.push("matches your era");
        if (topPlatform && (cand.actions || []).some((a) => a.platform === topPlatform)) bits.push("on " + topPlatform);
        if (cand.is_new) bits.push("new this week");
        if (!bits.length) bits.push("matches your taste");
        return bits.slice(0, 2).join(", ");
      }}

      /* ---------------------------------------------------------------
       * 7a. Home taste section: "Movies for your taste"
       * Ratings, likes, watched titles and where playback actually
       * happens rank unseen titles. The top pick gets a spotlight; the
       * rest fill a rail. Every number shown is derived from the
       * viewer's own signals, and every pick explains itself.
       * --------------------------------------------------------------- */
      function tasteMoodLabel(key) {{
        return MOOD_COLORS[String(key || "") + "_label"] || String(key || "").replace(/_/g, " ");
      }}

      function tasteYear(cand) {{
        return Number((cand && cand.year) || String((cand && cand.release_date) || "").slice(0, 4) || 0);
      }}

      function tasteMoodVector(cand) {{
        const ms = cand && cand.classifier && cand.classifier.mood_scores;
        if (ms && Object.keys(ms).length) return ms;
        const vec = {{}};
        ((cand && cand.moods) || []).forEach((m) => {{ vec[m] = 0.8; }});
        return vec;
      }}

      function tasteDominantMood(cand) {{
        const ms = tasteMoodVector(cand);
        let best = "";
        let bestValue = 0;
        Object.keys(ms).forEach((m) => {{
          const v = Number(ms[m] || 0);
          if (v > bestValue) {{ bestValue = v; best = m; }}
        }});
        return bestValue >= 0.45 ? best : "";
      }}

      function tasteShortText(text, max) {{
        const s = String(text || "").trim();
        const n = max || 28;
        return s.length > n ? s.slice(0, n - 1).trim() + "…" : s;
      }}

      function tastePlural(n, one, many) {{
        return n + " " + (n === 1 ? one : many);
      }}

      function tasteJoinAnd(parts) {{
        if (parts.length <= 1) return parts.join("");
        if (parts.length === 2) return parts[0] + " and " + parts[1];
        return parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1];
      }}

      function tastePlatformShort(name) {{
        return name === "Amazon Prime Video" ? "Prime Video" : String(name || "");
      }}

      function tasteRankMap(pos, neg, negScale) {{
        const out = [];
        const scale = negScale == null ? 0.85 : negScale;
        Object.keys(pos || {{}}).forEach((key) => {{
          const value = Number(pos[key] || 0) - Number((neg || {{}})[key] || 0) * scale;
          if (value > 0.001) out.push({{ key: key, score: value }});
        }});
        out.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
        return out;
      }}

      function buildTasteModel(watchedIds, likedIds, ratings, progress, ratingTimestamps, ignoredIds) {{
        const ratingMap = ratings || {{}};
        const tsMap = ratingTimestamps || getRatingTimestamps();
        const ignoredList = ignoredIds !== undefined ? (ignoredIds || []) : Array.from(getIgnored());
        const now = Date.now();
        const watched = (watchedIds || []).filter((id) => CATALOG[String(id)]);
        const liked = (likedIds || []).filter((id) => CATALOG[String(id)]);
        const ratingIds = Object.keys(ratingMap).filter((id) => CATALOG[String(id)]);
        const ratingValues = ratingIds.map((id) => Number(ratingMap[id]) || 0).filter((v) => v >= 1);
        const prof = tasteProfile(watched, liked, ratingMap, tsMap, ignoredList);
        const moodRanked = tasteRankMap(prof.moodW, prof.negMoodW, 0.85);
        const genreRanked = tasteRankMap(prof.genreW, prof.negGenreW, 0.85);
        const decRanked = tasteRankMap(prof.decW, prof.negDecW, 0.8);
        const langRanked = tasteRankMap(prof.langW, prof.negLangW, 0.8);
        const directorRanked = tasteRankMap(prof.directorW, prof.negDirectorW, 0.85);
        const castRanked = tasteRankMap(prof.castW, prof.negCastW, 0.85);
        const negMoodRanked = tasteRankMap(prof.negMoodW, null, 0);
        const negDirectorRanked = tasteRankMap(prof.negDirectorW, null, 0);
        const negCastRanked = tasteRankMap(prof.negCastW, null, 0);

        // OTT affinity: launches first, then in-progress titles, then the
        // platforms carrying the viewer's favourite rated/liked/watched films.
        const platformW = {{}};
        const addPlat = (p, w) => {{
          if (!p || !w) return;
          platformW[p] = (platformW[p] || 0) + w;
        }};
        const launches = getLaunches();
        Object.keys(launches).forEach((p) => {{
          addPlat(p, Math.min(6, Number(launches[p]) || 0) * 0.8);
        }});
        (progress || []).forEach((rec, i) => {{
          addPlat(rec.platform, Math.max(0.15, 0.7 - i * 0.05));
        }});
        liked.forEach((id) => {{
          const rv = Number(ratingMap[id] || 0);
          if (rv >= 1 && rv <= 2) return;
          const cand = CATALOG[String(id)];
          ((cand && cand.platforms) || []).forEach((p) => addPlat(p, 0.28));
        }});
        watched.forEach((id) => {{
          const rv = Number(ratingMap[id] || 0);
          if (rv >= 1 && rv <= 2) return;
          const cand = CATALOG[String(id)];
          ((cand && cand.platforms) || []).forEach((p) => addPlat(p, 0.16));
        }});
        ratingIds.forEach((id) => {{
          const rv = Number(ratingMap[id]) || 0;
          const recency = ratingRecencyWeight(tsMap[id], now);
          const cand = CATALOG[String(id)];
          ((cand && cand.platforms) || []).forEach((p) => {{
            addPlat(p, (rv === 5 ? 0.32 : (rv === 4 ? 0.22 : (rv === 3 ? 0.06 : -0.18 * rv))) * recency);
          }});
        }});
        const platRanked = Object.keys(platformW)
          .sort((a, b) => platformW[b] - platformW[a] || a.localeCompare(b))
          .map((p) => ({{ key: p, score: platformW[p] }}));

        const sumScores = (list) => list.reduce((s, x) => s + x.score, 0);
        const moodSum = sumScores(moodRanked);
        const genreSum = sumScores(genreRanked);
        const decSum = sumScores(decRanked);
        const negMoodSum = sumScores(negMoodRanked);
        return {{
          prof: prof,
          signals: tasteSignalList(watched, liked, ratingMap, tsMap),
          counts: {{
            ratings: ratingIds.length,
            liked: liked.length,
            watched: watched.length,
            average: ratingValues.length ? ratingValues.reduce((s, v) => s + v, 0) / ratingValues.length : 0,
            low: ratingValues.filter((v) => v <= 2).length
          }},
          moodRanked: moodRanked,
          genreRanked: genreRanked,
          decRanked: decRanked,
          langRanked: langRanked,
          directorRanked: directorRanked,
          castRanked: castRanked,
          negMoodRanked: negMoodRanked,
          negDirectorRanked: negDirectorRanked,
          negCastRanked: negCastRanked,
          topMood: moodRanked.length ? moodRanked[0].key : "",
          topMoodShare: moodSum ? moodRanked[0].score / moodSum : 0,
          topGenre: genreRanked.length ? genreRanked[0].key : "",
          topGenreShare: genreSum ? genreRanked[0].score / genreSum : 0,
          topDec: decRanked.length ? decRanked[0].key : 0,
          decShare: decSum ? decRanked[0].score / decSum : 0,
          topLang: langRanked.length ? langRanked[0].key : "",
          topDirector: directorRanked.length ? directorRanked[0].key : "",
          topCast: castRanked.length ? castRanked[0].key : "",
          directorW: prof.directorW,
          negDirectorW: prof.negDirectorW,
          castW: prof.castW,
          negCastW: prof.negCastW,
          topPlatform: (platRanked[0] && platRanked[0].score > 0) ? platRanked[0].key : "",
          platformW: platformW,
          platformTotal: platRanked.reduce((s, x) => s + Math.max(0, x.score), 0),
          negMoodTotal: negMoodSum
        }};
      }}

      function tasteHomeScore(cand, model) {{
        const prof = model.prof;
        const hasPersonalAnchors = Boolean(model.signals && model.signals.length > 0);
        const ms = tasteMoodVector(cand);
        const gv = genresVector(cand.genres);
        let score = cosine(prof.moodW, ms) * (hasPersonalAnchors ? 3.2 : 2.8);
        score += cosine(prof.genreW, gv) * (hasPersonalAnchors ? 1.85 : 1.5);
        (cand.moods || []).slice(0, 2).forEach((m, i) => {{
          const net = Number(prof.moodW[m] || 0) - Number(prof.negMoodW[m] || 0) * 0.9;
          const share = prof.moodTotal ? net / prof.moodTotal : 0;
          score += Math.max(-0.5, Math.min(0.8, share)) * (0.26 - i * 0.05);
        }});
        score += tasteSharedSignalsScore(cand, prof, {{
          dirPos: hasPersonalAnchors ? 1.25 : 0.85,
          dirNeg: 0.8,
          castPos: hasPersonalAnchors ? 0.85 : 0.6,
          castNeg: 0.55,
          decPos: 0.55,
          decNeg: 0.35,
          langPos: 0.32,
          langNeg: 0.22,
          bayesian: hasPersonalAnchors ? 0.25 : 0.45
        }});
        const plats = cand.platforms && cand.platforms.length
          ? cand.platforms
          : (cand.actions || []).map((a) => a.platform);
        if (model.topPlatform && plats.indexOf(model.topPlatform) !== -1) {{
          const share = model.platformTotal
            ? Math.max(0, model.platformW[model.topPlatform] || 0) / model.platformTotal
            : 0;
          score += 0.14 + share * 0.42;
        }}
        const social = cand.social || {{}};
        const realBuzz = Number(cand.real_buzz_mentions || social.real_buzz_mentions || 0);
        if (realBuzz > 0) score += Math.min(0.18, realBuzz * 0.03);
        if ((cand.actions || []).length) score += hasPersonalAnchors ? 0.06 : 0.12;
        score += Number(cand.freshness || 0) * (hasPersonalAnchors ? 0.10 : 0.22);
        if (cand.is_new) score += hasPersonalAnchors ? 0.04 : 0.10;
        if (DEVICE_CLASS === "tv"
          && ((cand.moods || []).indexOf("family") !== -1 || (cand.moods || []).indexOf("comedy") !== -1)) {{
          score += 0.06;
        }}
        if (DEVICE_CLASS === "mobile") score += Number(cand.freshness || 0) * 0.04;
        // Mild anti-popularity penalty keeps high-pop blockbusters from dominating.
        const popVal = Math.max(0, Number(cand.popularity || 0));
        if (popVal > 0) score -= Math.min(0.18, Math.log1p(popVal) / 6 * 0.18);
        score -= cosine(prof.negMoodW || {{}}, ms) * 2.35;
        score -= cosine(prof.negGenreW || {{}}, gv) * 1.05;
        return score;
      }}

      function tasteMatchPct(score, topScore) {{
        const s = Number(score);
        if (!Number.isFinite(s) || s <= 0) return Math.max(0, Math.min(45, Math.round(35 + s * 10)));
        const abs = Math.max(0, Math.min(1, s / 4.8));
        const rel = topScore > 0 ? Math.max(0, Math.min(1, s / topScore)) : abs;
        return Math.max(46, Math.min(99, Math.round(48 + abs * 31 + rel * 20)));
      }}

      function tasteLeadSignal(model) {{
        const sig = getLastSignal();
        if (sig && CATALOG[String(sig.id)]) {{
          const cand = CATALOG[String(sig.id)];
          const title = tasteShortText(cand.title, 26);
          if (sig.type === "rated") {{
            const value = Number(sig.value) || 0;
            if (value >= 4) return {{ phrase: "Because you rated " + title + " " + value + "★", kind: "rated" }};
            if (value >= 1 && value <= 2) return {{ phrase: "Less like " + title + ", more of what you love", kind: "rated", negative: true }};
          }}
          if (sig.type === "watched") return {{ phrase: "Because you watched " + title, kind: "watched" }};
        }}
        const top = (model.signals || []).slice().sort((a, b) => Number(b.weight) - Number(a.weight))[0];
        if (!top) {{
          const neg = (model.negMoodRanked || [])[0];
          if (neg) return {{ phrase: "Steering clear of " + tasteMoodLabel(neg.key), kind: "steer", negative: true }};
          return null;
        }}
        const title = tasteShortText(top.title, 26);
        if (top.kind === "liked") return {{ phrase: "Because you liked " + title, kind: "liked" }};
        if (top.kind === "rated") return {{ phrase: "Because you rated " + title + " " + Number(top.value) + "★", kind: "rated" }};
        return {{ phrase: "Because you watched " + title, kind: "watched" }};
      }}

      function tasteHomeReason(item, index, model) {{
        const cand = item.cand;
        const bits = [];
        if (index === 0) {{
          const lead = tasteLeadSignal(model);
          if (lead && lead.phrase) bits.push(lead.phrase);
        }}
        let anchor = null;
        if (!bits.length) {{
          anchor = bestTasteAnchor(cand, model.signals);
          if (anchor) {{
            bits.push((anchor.kind === "liked" ? "More like " : "Like ") + tasteShortText(anchor.title, 26));
          }}
        }}
        if (bits.length < 2) {{
          if (anchor && anchor.sharedDir) {{
            bits.push("same director");
          }} else if (anchor && anchor.sharedCast) {{
            bits.push("same cast");
          }} else {{
            const topMood = model.topMood;
            const moodScores = tasteMoodVector(cand);
            const candMoods = (cand.moods || []).map((m) => String(m).toLowerCase());
            const genresLower = (cand.genres || []).map((g) => String(g).toLowerCase());
            const domMood = tasteDominantMood(cand);
            if (domMood && Number(model.prof.moodW[domMood] || 0) > 0) {{
              bits.push(tasteMoodLabel(domMood) + " mood");
            }} else if (topMood && (candMoods.indexOf(topMood) !== -1 || Number(moodScores[topMood] || 0) >= 0.6)) {{
              bits.push(tasteMoodLabel(topMood) + " mood");
            }} else if (model.topDec && tasteYear(cand) && Math.floor(tasteYear(cand) / 10) * 10 === model.topDec) {{
              bits.push("matches your era");
            }} else if (model.topPlatform && (cand.platforms || []).indexOf(model.topPlatform) !== -1) {{
              bits.push("on " + tastePlatformShort(model.topPlatform));
            }} else if (model.topGenre && genresLower.indexOf(String(model.topGenre).toLowerCase()) !== -1) {{
              bits.push(model.topGenre + " fan");
            }}
          }}
        }}
        const neg = (model.negMoodRanked || [])[0];
        if (!bits.length && neg) bits.push("Steers clear of " + tasteMoodLabel(neg.key));
        if (!bits.length) bits.push("matches your taste");
        return bits.slice(0, 2).join(" · ");
      }}

      function tasteHomeSummary(model) {{
        const c = model.counts || {{}};
        const parts = [];
        if (c.ratings) parts.push(tastePlural(c.ratings, "rating", "ratings"));
        if (c.liked) parts.push(tastePlural(c.liked, "like", "likes"));
        if (c.watched) parts.push(tastePlural(c.watched, "watched title", "watched titles"));
        if (!parts.length) return "Rate, like or finish a title to tune this shelf.";
        return "Tailored from your " + tasteJoinAnd(parts) + ". Updates the moment you rate.";
      }}

      /* Daily edit: the shelf re-ranks at IST midnight (the same moment the
       * catalog refresh runs) even when the viewer has not rated anything
       * new. The rotation is a deterministic hash of the IST date and the
       * title, bounded so it only shuffles titles inside a relevance band:
       * a 5-star affinity still beats a weak match every day. */
      function tasteDailyKey() {{
        const override = window.__HT_TASTE_DAILY_KEY__;
        if (typeof override === "string" && /^\\d{{4}}-\\d{{2}}-\\d{{2}}$/.test(override)) return override;
        try {{
          return new Intl.DateTimeFormat("en-CA", {{
            timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit"
          }}).format(new Date());
        }} catch (_) {{
          const ist = new Date(Date.now() + (5 * 60 + 30) * 60000);
          const pad = (n) => String(n).padStart(2, "0");
          return ist.getUTCFullYear() + "-" + pad(ist.getUTCMonth() + 1) + "-" + pad(ist.getUTCDate());
        }}
      }}

      function tasteDailyHash(text) {{
        let h = 2166136261;
        const s = String(text || "");
        for (let i = 0; i < s.length; i += 1) {{
          h ^= s.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }}
        return ((h >>> 0) % 10000) / 10000;
      }}

      function tasteDailyLabel(key) {{
        const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const m = String(key || "").match(/^(\\d{{4}})-(\\d{{2}})-(\\d{{2}})$/);
        if (!m) return String(key || "");
        return Number(m[3]) + " " + (months[Number(m[2]) - 1] || "");
      }}

      let tasteDailyRenderedKey = "";
      function syncTasteDailyRollover() {{
        const key = tasteDailyKey();
        if (tasteDailyRenderedKey && tasteDailyRenderedKey !== key) renderTasteHome();
        tasteDailyRenderedKey = key;
      }}
      if (typeof setInterval === "function") setInterval(syncTasteDailyRollover, 60000);

      function tastePairSimilarity(a, b) {{
        if (!a || !b) return 0;
        let sim = 0;
        const gA = new Set((a.genres || []).map((g) => String(g).toLowerCase()));
        const gB = new Set((b.genres || []).map((g) => String(g).toLowerCase()));
        if (gA.size && gB.size) {{
          let shared = 0;
          gA.forEach((g) => {{ if (gB.has(g)) shared += 1; }});
          const union = new Set([...gA, ...gB]).size || 1;
          sim += (shared / union) * 0.45;
        }}
        sim += cosine(tasteMoodVector(a), tasteMoodVector(b)) * 0.35;
        const dirsA = splitNormalizedNames(a.director, 2);
        const dirsB = splitNormalizedNames(b.director, 2);
        if (dirsA.length && dirsB.some((d) => dirsA.indexOf(d) !== -1)) sim += 0.25;
        const leadA = leadWord(a.title);
        const leadB = leadWord(b.title);
        if (leadA && leadB && leadA.length >= 2 && leadA === leadB) sim += 0.35;
        return Math.min(1, sim);
      }}

      function pickTasteHome(model, skip) {{
        const dailyKey = tasteDailyKey();
        const rows = [];
        const prof = (model && model.prof) || {{}};
        CATALOG_LIST.forEach((cand) => {{
          const id = Number(cand.id);
          if (!id || skip.has(id)) return;
          if (!isRecommendableMovie(cand)) return;
          if (!matchesActiveFilters(cand, skip, false)) return;
          const score = tasteHomeScore(cand, model);
          if (score > 0.2) {{
            // Bounded daily rotation (+-0.05) rotates near-tied picks inside the top relevance band.
            const dailyBoost = (tasteDailyHash(dailyKey + "|" + id + "|" + (cand.title || "")) - 0.5) * 0.10;
            rows.push({{ cand: cand, score: score, dailyKey: dailyKey, dailyBoost: dailyBoost, band: 0, rankScore: score, isExplore: false }});
          }}
        }});
        const seenRowIds = new Set(rows.map((r) => Number(r.cand.id)));
        if (rows.length < 13) {{
          const cleanFallback = [];
          CATALOG_LIST.forEach((cand) => {{
            const id = Number(cand.id);
            if (!id || skip.has(id) || seenRowIds.has(id)) return;
            if (!isRecommendableMovie(cand)) return;
            if (!matchesActiveFilters(cand, skip, false)) return;
            const ms = tasteMoodVector(cand);
            const gv = genresVector(cand.genres);
            const negCos = cosine(prof.negMoodW || {{}}, ms) * 2.35 + cosine(prof.negGenreW || {{}}, gv) * 1.05;
            const hasNegMood = (cand.moods || []).some((m) => Number((prof.negMoodW || {{}})[m] || 0) >= 0.8);
            if (negCos >= 0.35 || hasNegMood) return;
            const social = cand.social || {{}};
            const bayesian = Math.max(0, Math.min(1, ((Number(social.bayesian) || Number(cand.vote_average) || 6.6) - 5.5) / 3.5));
            const fresh = Number(cand.freshness || 0);
            const fbScore = bayesian * 1.2 + fresh * 0.55 + ((cand.actions || []).length ? 0.2 : 0) - negCos;
            if (fbScore <= 0.2) return;
            const dailyBoost = (tasteDailyHash(dailyKey + "|" + id + "|" + (cand.title || "")) - 0.5) * 0.10;
            cleanFallback.push({{ cand: cand, score: fbScore, dailyKey: dailyKey, dailyBoost: dailyBoost, band: 0, rankScore: fbScore, isExplore: true }});
          }});
          cleanFallback.sort((a, b) => b.score - a.score || b.dailyBoost - a.dailyBoost);
          cleanFallback.slice(0, Math.max(24, 13 - rows.length)).forEach((r) => {{
            seenRowIds.add(Number(r.cand.id));
            rows.push(r);
          }});
        }}
        if (!rows.length) return [];
        const topRawScore = Math.max.apply(null, rows.map((row) => row.score));
        const minRawScore = Math.min.apply(null, rows.map((row) => row.score));
        const relSpan = Math.max(0.001, topRawScore - minRawScore);
        const bandWidth = 0.16;
        rows.forEach((row) => {{
          row.band = Math.floor(Math.max(0, topRawScore - row.score) / bandWidth);
          row.rankScore = (topRawScore - row.band * bandWidth) + row.dailyBoost;
          row.normRel = (row.score - minRawScore) / relSpan;
        }});
        rows.sort((a, b) => a.band - b.band
          || b.rankScore - a.rankScore
          || b.score - a.score
          || b.dailyBoost - a.dailyBoost);
        const exploitCap = Math.max(1, 13 - STAGE0_EXPLORE_SLOTS);
        const picked = [];
        const backup = [];
        const seenLead = new Set();
        const dirCounts = {{}};
        const runMoods = [];
        const byBand = new Map();
        rows.forEach((row) => {{
          if (!byBand.has(row.band)) byBand.set(row.band, []);
          byBand.get(row.band).push(row);
        }});
        const bandKeys = Array.from(byBand.keys()).sort((a, b) => a - b);
        for (const bk of bandKeys) {{
          if (picked.length >= exploitCap) break;
          const bPool = byBand.get(bk);
          const bUsed = new Set();
          while (picked.length < exploitCap && bUsed.size < bPool.length) {{
            let bestIdx = -1;
            let bestMmr = -1e9;
            for (let i = 0; i < bPool.length; i += 1) {{
              if (bUsed.has(i)) continue;
              const row = bPool[i];
              const lw = leadWord(row.cand.title);
              if (lw && seenLead.has(lw)) {{ backup.push(row); bUsed.add(i); continue; }}
              const dir = String(row.cand.director || "").trim().toLowerCase();
              const moodKey = (row.cand.moods && row.cand.moods[0]) || ((row.cand.genres && row.cand.genres[0]) || "x");
              let maxSim = 0;
              for (let j = 0; j < picked.length; j += 1) {{
                const s = tastePairSimilarity(row.cand, picked[j].cand);
                if (s > maxSim) maxSim = s;
              }}
              const dirPen = (dir && dirCounts[dir]) ? Math.min(0.28, dirCounts[dir] * 0.14) : 0;
              const runPen = (runMoods.length >= 2 && runMoods[runMoods.length - 1] === moodKey && runMoods[runMoods.length - 2] === moodKey) ? 0.22 : 0;
              const mmr = picked.length === 0
                ? row.dailyBoost
                : (row.dailyBoost + row.normRel * 0.45 - maxSim * 0.25 - dirPen - runPen);
              if (mmr > bestMmr) {{ bestMmr = mmr; bestIdx = i; }}
            }}
            if (bestIdx < 0) break;
            bUsed.add(bestIdx);
            const chosenRow = bPool[bestIdx];
            picked.push(chosenRow);
            const cLead = leadWord(chosenRow.cand.title);
            if (cLead) seenLead.add(cLead);
            const cDir = String(chosenRow.cand.director || "").trim().toLowerCase();
            if (cDir) dirCounts[cDir] = (dirCounts[cDir] || 0) + 1;
            runMoods.push((chosenRow.cand.moods && chosenRow.cand.moods[0]) || ((chosenRow.cand.genres && chosenRow.cand.genres[0]) || "x"));
          }}
        }}
        // Reserve STAGE0_EXPLORE_SLOTS for cold/under-exposed non-disliked candidates.
        const pickedIds = new Set(picked.map((r) => Number(r.cand.id)));
        const explorePool = rows
          .filter((r) => !pickedIds.has(Number(r.cand.id)))
          .sort((a, b) => Number(a.cand.vote_count || 0) - Number(b.cand.vote_count || 0) || b.score - a.score);
        for (let i = 0; i < explorePool.length && picked.length < 13; i += 1) {{
          explorePool[i].isExplore = true;
          picked.push(explorePool[i]);
          pickedIds.add(Number(explorePool[i].cand.id));
        }}
        if (picked.length < 13) {{
          backup.sort((a, b) => a.band - b.band || b.score - a.score);
          for (let i = 0; i < backup.length && picked.length < 13; i += 1) {{
            if (!pickedIds.has(Number(backup[i].cand.id))) picked.push(backup[i]);
          }}
        }}
        if (!picked.length) return [];
        const topScore = Math.max.apply(null, picked.map((row) => row.score));
        return picked.map((row, index) => {{
          const item = {{
            cand: row.cand, score: row.score, rankScore: row.rankScore,
            dailyKey: row.dailyKey, dailyBoost: row.dailyBoost,
            isExplore: Boolean(row.isExplore),
            matchPct: tasteMatchPct(row.score, topScore)
          }};
          item.reason = (row.isExplore && index > 0) ? "Try something new" : tasteHomeReason(item, index, model);
          return item;
        }});
      }}

      function tasteHomeDnaCell(dna, label, value, opts) {{
        opts = opts || {{}};
        const cell = document.createElement("div");
        cell.className = "ht-taste-dna-cell" + (opts.avoid ? " is-avoid" : "");
        const lab = document.createElement("span");
        lab.className = "ht-taste-dna-label";
        lab.textContent = label;
        const val = document.createElement("span");
        val.className = "ht-taste-dna-value";
        if (opts.dotColor) {{
          const dot = document.createElement("i");
          dot.className = "ht-taste-dna-dot";
          dot.setAttribute("aria-hidden", "true");
          dot.style.background = opts.dotColor;
          val.appendChild(dot);
        }}
        if (opts.platform) {{
          const ico = ottIconSpan(opts.platform);
          if (ico) val.appendChild(ico);
        }}
        const txt = document.createElement("span");
        txt.className = "ht-taste-dna-text";
        txt.textContent = value;
        val.appendChild(txt);
        if (opts.pct != null) {{
          const pct = document.createElement("span");
          pct.className = "ht-taste-dna-pct";
          pct.textContent = opts.pct + "%";
          val.appendChild(pct);
        }}
        cell.append(lab, val);
        if (typeof opts.fill === "number") {{
          const track = document.createElement("span");
          track.className = "ht-taste-dna-track";
          track.setAttribute("aria-hidden", "true");
          const bar = document.createElement("i");
          bar.style.setProperty("--dna-color", opts.barColor || "var(--accent-cinema)");
          bar.style.transform = "scaleX(" + Math.max(0.04, Math.min(1, opts.fill)).toFixed(2) + ")";
          track.appendChild(bar);
          cell.appendChild(track);
        }}
        dna.appendChild(cell);
      }}

      function renderTasteHomeDna(dna, model) {{
        dna.textContent = "";
        if (model.topMood) {{
          const moodColor = MOOD_COLORS[model.topMood] || "var(--accent-cinema)";
          tasteHomeDnaCell(dna, "Top mood", tasteMoodLabel(model.topMood), {{
            fill: model.topMoodShare,
            pct: Math.round(model.topMoodShare * 100),
            dotColor: moodColor,
            barColor: moodColor
          }});
        }}
        if (model.topGenre) {{
          tasteHomeDnaCell(dna, "Top genre", model.topGenre, {{
            fill: model.topGenreShare,
            pct: Math.round(model.topGenreShare * 100)
          }});
        }}
        if (model.topDec) {{
          tasteHomeDnaCell(dna, "Era", model.topDec + "s", {{
            fill: model.decShare,
            pct: Math.round(model.decShare * 100)
          }});
        }}
        if (model.topPlatform) {{
          tasteHomeDnaCell(dna, "Home OTT", tastePlatformShort(model.topPlatform), {{ platform: model.topPlatform }});
        }} else if (model.topLang) {{
          tasteHomeDnaCell(dna, "Language", LANG_LABELS[model.topLang] || String(model.topLang).toUpperCase(), {{}});
        }}
        const neg = (model.negMoodRanked || [])[0];
        const negShare = neg && model.negMoodTotal ? neg.score / model.negMoodTotal : 0;
        if (neg && neg.score >= 0.35 && negShare >= 0.15) {{
          tasteHomeDnaCell(dna, "Less of", tasteMoodLabel(neg.key), {{
            fill: negShare,
            pct: Math.round(negShare * 100),
            avoid: true,
            dotColor: "var(--ink-muted)"
          }});
        }}
        dna.hidden = !dna.children.length;
      }}

      function renderTasteSpotlight(spot, item, model) {{
        spot.textContent = "";
        const cand = item.cand;
        spot.setAttribute("data-movie-id", String(cand.id));
        const media = document.createElement("div");
        media.className = "ht-taste-spot-media";
        const art = cand.backdrop_url || cand.poster_url || "";
        if (art) {{
          const img = document.createElement("img");
          img.src = art;
          img.alt = "";
          img.loading = "lazy";
          img.decoding = "async";
          media.appendChild(img);
        }}
        const kicker = document.createElement("span");
        kicker.className = "ht-taste-spot-kicker";
        kicker.textContent = "Tonight's top pick";
        const match = document.createElement("div");
        match.className = "ht-taste-spot-match";
        match.id = "ht-taste-spot-match";
        match.setAttribute("aria-label", item.matchPct + "% match to your taste");
        const mNum = document.createElement("strong");
        mNum.textContent = item.matchPct + "%";
        const mLbl = document.createElement("span");
        mLbl.textContent = "match";
        match.append(mNum, mLbl);
        media.append(kicker, match);
        const body = document.createElement("div");
        body.className = "ht-taste-spot-body";
        const meta = document.createElement("div");
        meta.className = "ht-taste-spot-meta";
        const genres = (cand.genres || []).slice(0, 2);
        if (genres.length) {{
          const gs = document.createElement("span");
          gs.textContent = genres.join(" · ");
          meta.appendChild(gs);
        }}
        const year = tasteYear(cand);
        if (year) {{
          const ys = document.createElement("span");
          ys.textContent = String(year);
          meta.appendChild(ys);
        }}
        if (cand.score && String(cand.score).indexOf("/") !== -1) {{
          const sc = document.createElement("span");
          sc.className = "ht-meta-score";
          sc.textContent = "★ " + String(cand.score).split("/")[0].trim();
          meta.appendChild(sc);
        }}
        const title = document.createElement("h3");
        title.className = "ht-taste-spot-title";
        title.id = "ht-taste-spot-title";
        title.textContent = cand.title || "Untitled";
        const reason = document.createElement("p");
        reason.className = "ht-taste-spot-reason";
        reason.id = "ht-taste-spot-reason";
        reason.textContent = item.reason;
        const actions = document.createElement("div");
        actions.className = "ht-taste-spot-actions";
        actions.setAttribute("data-tv-row", "controls");
        const act = resolvePreferredAction(String(cand.id));
        if (act) {{
          const play = document.createElement("a");
          play.className = "ht-btn ht-btn--primary ht-ott-launch ht-taste-spot-play";
          play.rel = "noopener noreferrer";
          applyLaunchAttrs(play, cand.id, act);
          setLaunchText(play, "Play on " + tastePlatformShort(act.platform));
          actions.appendChild(play);
        }} else if (cand.trailer_url) {{
          const trailer = document.createElement("a");
          trailer.className = "ht-btn ht-btn--primary ht-taste-spot-play";
          trailer.href = cand.trailer_url;
          trailer.rel = "noopener noreferrer";
          trailer.textContent = "Watch Trailer";
          actions.appendChild(trailer);
        }}
        const details = document.createElement("button");
        details.type = "button";
        details.className = "ht-btn ht-btn--secondary ht-taste-spot-details";
        details.setAttribute("data-open-movie", String(cand.id));
        details.textContent = "Details";
        actions.appendChild(details);
        const dismiss = document.createElement("button");
        dismiss.type = "button";
        dismiss.className = "ht-btn ht-btn--ghost ht-taste-spot-dismiss";
        dismiss.textContent = "Not for me";
        dismiss.addEventListener("click", () => {{
          const set = getIgnored();
          set.add(Number(cand.id));
          saveIgnored(set);
          clearInProgress(Number(cand.id));
          applyFilters();
          renderLibrary();
          showToast("Hidden from recommendations — picks updated");
        }});
        actions.appendChild(dismiss);
        body.append(meta, title, reason, actions);
        spot.append(media, body);
      }}

      function renderTasteHome() {{
        const sec = document.getElementById("section-taste-home");
        const sub = document.getElementById("ht-taste-home-sub");
        const dna = document.getElementById("ht-taste-home-dna");
        const bodyEl = sec ? sec.querySelector(".ht-taste-home-body") : null;
        const spot = document.getElementById("ht-taste-home-spotlight");
        const rail = document.getElementById("rail-taste_home");
        const count = document.getElementById("ht-taste-home-count");
        const paddlesEl = document.getElementById("ht-taste-home-paddles");
        const emptyEl = document.getElementById("ht-taste-home-empty");
        if (!sec || !spot || !rail) return;
        const liked = getLikes();
        const ratings = getRatings();
        const likedIds = Array.from(liked).filter((id) => CATALOG[String(id)]);
        const ratedIds = Array.from(new Set(Object.keys(ratings).map(Number))).filter((id) => CATALOG[String(id)]);
        const watchedIds = Array.from(getHidden()).filter((id) => CATALOG[String(id)]);
        const totalSignals = watchedIds.length + likedIds.length + ratedIds.length;
        const onHome = activeMood === "ALL" && activeGenre === "ALL";
        const progress = getInProgress();
        const ignoredList = Array.from(getIgnored());
        const lastSig = getLastSignal();
        const ratedSig = Object.keys(ratings).sort().map((k) => k + ":" + ratings[k]).join(",");
        const tsMapNow = getRatingTimestamps();
        const tsSig = Object.keys(tsMapNow).sort().map((k) => k + ":" + Math.floor(Number(tsMapNow[k] || 0) / 86400000)).join(",");
        const progSig = progress.map((p) => p.id + ":" + (p.platform || "")).join(",");
        const tasteSig = [
          tasteDailyKey(),
          activeMood,
          activeGenre,
          activeMovieLang,
          activePlatform,
          activeProfile,
          watchedIds.join(","),
          likedIds.join(","),
          ratedSig,
          tsSig,
          ignoredList.sort().join(","),
          progSig,
          lastSig ? (lastSig.type + ":" + lastSig.id + ":" + lastSig.value) : ""
        ].join("|");
        if (tasteSig === lastTasteHomeSig) return;
        lastTasteHomeSig = tasteSig;
        const hideSection = () => {{
          sec.hidden = true;
          if (bodyEl) bodyEl.hidden = false;
          if (emptyEl) emptyEl.hidden = true;
          spot.textContent = "";
          spot.hidden = false;
          spot.removeAttribute("data-movie-id");
          rail.textContent = "";
          rail.hidden = true;
          if (paddlesEl) paddlesEl.hidden = true;
          if (dna) {{ dna.textContent = ""; dna.hidden = true; }}
          if (sub) sub.textContent = "";
          if (count) count.textContent = "";
          invalidateTvNavCache();
        }};
        if (!totalSignals || !onHome) {{ hideSection(); return; }}

        const model = buildTasteModel(
          watchedIds, likedIds, ratings, progress, tsMapNow, ignoredList
        );
        const skip = allHidden();
        likedIds.forEach((id) => skip.add(Number(id)));
        ratedIds.forEach((id) => skip.add(Number(id)));
        progress.forEach((rec) => skip.add(Number(rec.id)));
        const picked = pickTasteHome(model, skip);
        if (!picked.length) {{
          sec.hidden = false;
          sec.removeAttribute("data-taste-daily");
          if (sub) sub.textContent = tasteHomeSummary(model);
          if (dna) renderTasteHomeDna(dna, model);
          if (bodyEl) bodyEl.hidden = true;
          spot.textContent = "";
          spot.hidden = true;
          spot.removeAttribute("data-movie-id");
          rail.textContent = "";
          rail.hidden = true;
          if (paddlesEl) paddlesEl.hidden = true;
          if (count) count.textContent = "";
          if (emptyEl) emptyEl.hidden = false;
          invalidateTvNavCache();
          return;
        }}

        if (bodyEl) bodyEl.hidden = false;
        if (emptyEl) emptyEl.hidden = true;
        spot.hidden = false;
        sec.hidden = false;
        tasteDailyRenderedKey = picked[0].dailyKey || tasteDailyKey();
        sec.setAttribute("data-taste-daily", tasteDailyRenderedKey);
        if (sub) sub.textContent = tasteHomeSummary(model);
        if (dna) renderTasteHomeDna(dna, model);
        renderTasteSpotlight(spot, picked[0], model);
        rail.textContent = "";
        const rest = picked.slice(1);
        rest.forEach((item) => {{
          rail.appendChild(cardFromCatalog(item.cand, "taste_home", item.reason, {{ matchPct: item.matchPct }}));
        }});
        rail.hidden = rest.length === 0;
        if (paddlesEl) paddlesEl.hidden = rest.length === 0;
        if (count) {{
          const dailyPrefix = "Daily edit · " + tasteDailyLabel(tasteDailyRenderedKey) + " · ";
          count.textContent = rest.length
            ? dailyPrefix + picked.length + " picks · ranked from your ratings"
            : dailyPrefix + "Top pick only · rate more titles for more matches";
        }}
        syncRailPaddles(rail);
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => syncRailPaddles(rail));
        invalidateTvNavCache();
      }}

      window.htGetRecommendationsForProfile = function (limit) {{
        const maxItems = Math.max(1, Number(limit) || 10);
        try {{
          const liked = getLikes();
          const ratings = getRatings();
          const watchedIds = Array.from(getHidden()).filter((id) => CATALOG[String(id)]);
          const likedIds = Array.from(liked).filter((id) => CATALOG[String(id)]);
          const progress = getInProgress();
          const ignoredSet = getIgnored();
          const tsMapNow = getRatingTimestamps();
          const model = buildTasteModel(watchedIds, likedIds, ratings, progress, tsMapNow, Array.from(ignoredSet));
          const blocked = new Set([...watchedIds, ...likedIds, ...Object.keys(ratings).map(Number), ...Array.from(ignoredSet)]);
          const scored = [];
          CATALOG_LIST.forEach((cand) => {{
            const cid = Number(cand.id);
            if (!cid || blocked.has(cid)) return;
            const res = tasteHomeScore(cand, model);
            if (!res || !Number.isFinite(res.score)) return;
            scored.push({{
              id: cid,
              title: cand.title || "Untitled",
              year: cand.year || (cand.release_date || "").slice(0, 4),
              score: res.score,
              matchPct: Math.max(0, Math.min(99, Math.round(res.matchPct || 0))),
              reason: res.reason || "Recommended for your taste",
            }});
          }});
          scored.sort((a, b) => b.score - a.score);
          return scored.slice(0, maxItems);
        }} catch (_) {{
          return [];
        }}
      }};

      window.htOnProfileSwitch = function () {{
        lastTasteHomeSig = "";
        try {{ renderTasteHome(); }} catch (_) {{}}
        try {{ applyFilters(); }} catch (_) {{}}
        try {{
          const titleEl = document.getElementById("ht-taste-home-title");
          if (titleEl && window.ProfileStore) {{
            const p = window.ProfileStore.getActiveProfile();
            titleEl.textContent = p && p.name ? ("Movies for " + p.name) : "Movies for your taste";
          }}
        }} catch (_) {{}}
      }};

      function isTasteOnboardDismissed() {{
        try {{ return localStorage.getItem(TASTE_DISMISS_KEY) === "1"; }} catch (_) {{ return false; }}
      }}

      function syncTasteOnboard(hasSignals) {{
        const el = document.getElementById("ht-taste-onboard");
        if (!el) return;
        el.hidden = Boolean(hasSignals) || isTasteOnboardDismissed() || activeMood !== "ALL";
      }}

      // Continue Watching shelf: launched titles still unseen in the library,
      // filtered by the active language / OTT / profile, newest launch first.
      function renderContinueWatching() {{
        const sec = document.getElementById("section-continue_watching");
        const rail = document.getElementById("rail-continue_watching");
        const sub = document.getElementById("ht-continue-sub");
        if (!sec || !rail) return;
        const hiddenIds = allHidden();
        const progress = getInProgress();
        const seen = new Set();
        const items = [];
        for (let i = 0; i < progress.length && items.length < 12; i++) {{
          const rec = progress[i];
          if (seen.has(rec.id)) continue;
          seen.add(rec.id);
          const cand = CATALOG[String(rec.id)];
          if (!cand || hiddenIds.has(rec.id)) continue;
          if (!matchesActiveFilters(cand, hiddenIds, false)) continue;
          items.push({{ cand: cand, rec: rec }});
        }}
        rail.textContent = "";
        // Keep the empty shelf out of `.ht-rail` queries until it has cards, so
        // the first rail in the DOM is always the live Just Added rail.
        rail.classList.toggle("ht-rail", items.length > 0);
        items.forEach((row) => {{
          const plat = row.rec.platform || ((row.cand.actions || [])[0] || {{}}).platform || "";
          const reason = plat
            ? ("Continue on " + plat + " · not marked watched")
            : "Opened on this TV · not marked watched";
          rail.appendChild(cardFromCatalog(row.cand, "continue_watching", reason));
        }});
        sec.hidden = activeMood !== "ALL" || items.length === 0;
        if (sub) {{
          if (!items.length) {{
            sub.textContent = "Titles you opened in an OTT app, not yet marked watched";
          }} else {{
            const topPlat = items[0].rec.platform || "";
            sub.textContent = items.length + (items.length === 1 ? " title" : " titles")
              + " opened on this TV, not yet marked watched"
              + (topPlat ? " · latest on " + topPlat : "");
          }}
        }}
        invalidateTvNavCache();
      }}

      // Taste-ordered discovery rails: the first editorial rows stay pinned;
      // mood/genre rails plus Hidden Gems and 2000s Classics sort by affinity.
      const TASTE_PINNED_RAILS = new Set([
        "continue_watching", "new_arrivals", "fresh_ott", "nov_spotlight", "social_trending"
      ]);
      const RAIL_SECTION_IDS = (sec) => String(sec && sec.id || "").replace(/^section-/, "");

      function railSectionChildren() {{
        const wrap = document.getElementById("ht-rails-container");
        if (!wrap) return [];
        return Array.from(wrap.children).filter(
          (el) => el && el.classList && el.classList.contains("ht-rail-section")
        );
      }}

      function railTasteAffinity(sec, prof) {{
        if (!sec || !prof) return 0;
        const cards = Array.from(sec.querySelectorAll(".ht-card")).slice(0, 12);
        let total = 0;
        let count = 0;
        cards.forEach((card) => {{
          const cand = CATALOG[card.getAttribute("data-movie-id") || ""];
          if (!cand) return;
          const ms = (cand.classifier && cand.classifier.mood_scores) || {{}};
          total += cosine(prof.moodW, ms) * 2.2
            + cosine(prof.genreW, genresVector(cand.genres)) * 1.0
            - cosine(prof.negMoodW || {{}}, ms) * 1.2;
          count += 1;
        }});
        return count ? total / count : 0;
      }}

      function orderRailsForTaste(prof, hasSignals) {{
        const wrap = document.getElementById("ht-rails-container");
        if (!wrap) return;
        const sections = railSectionChildren();
        if (!sections.length) return;
        sections.forEach((sec, idx) => {{
          if (!sec.hasAttribute("data-base-order")) {{
            sec.setAttribute("data-base-order", String(idx));
          }}
        }});
        const libSection = sections.find((sec) => sec.id === "section-my_library") || null;
        const others = sections.filter((sec) => sec !== libSection);
        const baseOrder = (sec) => Number(sec.getAttribute("data-base-order") || 0);
        const affinity = new Map();
        if (hasSignals && prof) {{
          others.forEach((sec) => {{
            const id = RAIL_SECTION_IDS(sec);
            if (!TASTE_PINNED_RAILS.has(id)) affinity.set(sec, railTasteAffinity(sec, prof));
          }});
        }}
        others.sort((a, b) => {{
          const ra = RAIL_SECTION_IDS(a);
          const rb = RAIL_SECTION_IDS(b);
          const pa = TASTE_PINNED_RAILS.has(ra);
          const pb = TASTE_PINNED_RAILS.has(rb);
          if (pa !== pb) return pa ? -1 : 1;
          if (!hasSignals) return baseOrder(a) - baseOrder(b);
          if (pa && pb) return baseOrder(a) - baseOrder(b);
          const diff = (affinity.get(b) || 0) - (affinity.get(a) || 0);
          if (Math.abs(diff) > 1e-6) return diff;
          return baseOrder(a) - baseOrder(b);
        }});
        const ordered = libSection ? [...others, libSection] : others;
        const current = railSectionChildren();
        if (current.length === ordered.length && current.every((sec, i) => sec === ordered[i])) return;
        ordered.forEach((sec) => wrap.appendChild(sec));
        invalidateTvNavCache();
      }}

      function renderLibrary(opts) {{
        opts = opts || {{}};
        const libRail = document.getElementById("rail-my_library");
        const youRail = document.getElementById("rail-for_you");
        const foryouHead = document.getElementById("ht-foryou-head");
        const foryouSub = document.getElementById("ht-foryou-sub");
        if (!libRail || !youRail) return;
        renderContinueWatching();

        const hid = getHidden();
        const liked = getLikes();
        const likedIds = Array.from(liked).filter((id) => CATALOG[String(id)]);
        const ratings = getRatings();
        const ratedIds = Object.keys(ratings).map(Number).filter((id) => CATALOG[String(id)]);
        const skip = allHidden();
        liked.forEach((id) => skip.add(id));
        ratedIds.forEach((id) => skip.add(id));
        const allWatched = Array.from(hid).filter((id) => CATALOG[String(id)]);
        const langWatched = allWatched.filter((id) => matchesActiveFilters(CATALOG[String(id)], hid, true));
        const libWatched = activePlatform === "ALL"
          ? (langWatched.length ? langWatched : allWatched)
          : langWatched;
        libRail.textContent = "";
        libWatched.forEach((id) => libRail.appendChild(cardFromCatalog(CATALOG[String(id)], "my_library")));

        // Set order is oldest-first; the subhead names the most recent watch.
        const lead = libWatched.length ? CATALOG[String(libWatched[libWatched.length - 1])] : null;
        const leadLiked = likedIds.length ? CATALOG[String(likedIds[0])] : null;
        const ratedLeadId = ratedIds.slice().sort((a, b) => ratings[b] - ratings[a])[0];
        const leadRated = ratedLeadId
          ? {{ cand: CATALOG[String(ratedLeadId)], value: ratings[ratedLeadId] }}
          : null;
        const totalSignals = allWatched.length + likedIds.length + ratedIds.length;
        syncTasteOnboard(totalSignals > 0 || getInProgress().length > 0);
        if (foryouHead) foryouHead.hidden = totalSignals === 0;
        const sig = getLastSignal();
        const sigCand = sig && sig.type === "rated" && CATALOG[String(sig.id)] ? CATALOG[String(sig.id)] : null;
        if (foryouSub) {{
          if (sigCand && sig.value >= 4) {{
            foryouSub.textContent = "Because you rated " + sigCand.title + " " + sig.value + " stars. New picks, no repeats.";
          }} else if (sigCand && sig.value <= 2) {{
            foryouSub.textContent = "Because you rated " + sigCand.title + " low. Steering away from it.";
          }} else if (lead) {{
            foryouSub.textContent = "Because you watched " + lead.title + ". New picks, no repeats.";
          }} else if (leadLiked) {{
            foryouSub.textContent = "Because you liked " + leadLiked.title + ". New picks, no repeats.";
          }} else if (leadRated && leadRated.value >= 3) {{
            foryouSub.textContent = "Because you rated " + leadRated.cand.title + " "
              + leadRated.value + " stars. New picks, no repeats.";
          }} else if (leadRated) {{
            foryouSub.textContent = "Because of your ratings. New picks, no repeats.";
          }} else {{
            foryouSub.textContent = "";
          }}
        }}
        youRail.textContent = "";
        invalidateTvNavCache();
        if (!totalSignals) {{
          if (!opts.deferRailReorder) orderRailsForTaste(null, false);
          renderTasteHome();
          return;
        }}

        const watchedForTaste = langWatched.length ? langWatched : allWatched;
        const tsMap = getRatingTimestamps();
        const ignoredIds = Array.from(getIgnored());
        const prof = tasteProfile(watchedForTaste, likedIds, ratings, tsMap, ignoredIds);
        if (!opts.deferRailReorder) orderRailsForTaste(prof, true);
        const tasteSignals = tasteSignalList(watchedForTaste, likedIds, ratings, tsMap);
        const topPlatform = topLaunchPlatform();
        const rows = [];
        CATALOG_LIST.forEach((cand) => {{
          if (!isRecommendableMovie(cand)) return;
          if (!matchesActiveFilters(cand, skip, false)) return;
          const score = forYouScore(cand, prof, topPlatform);
          if (score > 0) rows.push({{ score: score, cand: cand }});
        }});
        rows.sort((a, b) => b.score - a.score);
        // MMR-style diversity picker: balances relevance against genre/mood/director/franchise overlap.
        const pool = rows.slice(0, Math.min(rows.length, 64));
        const maxScore = pool.length ? pool[0].score : 1;
        const minScore = pool.length ? pool[pool.length - 1].score : 0;
        const span = Math.max(0.001, maxScore - minScore);
        const used = new Set();
        const seenLead = new Set();
        const dirCounts = {{}};
        const picked = [];
        while (picked.length < 14 && used.size < pool.length) {{
          let bestIdx = -1;
          let bestMmr = -1e9;
          for (let i = 0; i < pool.length; i += 1) {{
            if (used.has(i)) continue;
            const row = pool[i];
            const normRel = (row.score - minScore) / span;
            let maxSim = 0;
            for (let j = 0; j < picked.length; j += 1) {{
              const s = tastePairSimilarity(row.cand, picked[j]);
              if (s > maxSim) maxSim = s;
            }}
            const leadWord = (row.cand.title || "").toLowerCase().split(/[\\s:]+/)[0];
            const leadPen = (leadWord && seenLead.has(leadWord)) ? 0.55 : 0;
            const dir = String(row.cand.director || "").trim().toLowerCase();
            const dc = (dir && dirCounts[dir]) ? dirCounts[dir] : 0;
            const dirPen = dc >= 2 ? Math.min(0.32, dc * 0.14) : (dc === 1 ? 0.05 : 0);
            const mmr = normRel * 0.80 - maxSim * 0.20 - leadPen - dirPen;
            if (mmr > bestMmr) {{ bestMmr = mmr; bestIdx = i; }}
          }}
          if (bestIdx < 0) break;
          used.add(bestIdx);
          const chosen = pool[bestIdx].cand;
          picked.push(chosen);
          const lw = (chosen.title || "").toLowerCase().split(/[\\s:]+/)[0];
          if (lw) seenLead.add(lw);
          const d = String(chosen.director || "").trim().toLowerCase();
          if (d) dirCounts[d] = (dirCounts[d] || 0) + 1;
        }}
        picked.forEach((cand, idx) => {{
          const sigPrefix = sigCand && sig.value >= 4
            ? "Because you rated " + sigCand.title + " " + sig.value + " stars"
            : "";
          const leadPrefix = idx === 0
            ? (sigPrefix
              || (lead ? "Because you watched " + lead.title
                : (leadLiked ? "Because you liked " + leadLiked.title
                  : (leadRated ? "Because you rated " + leadRated.cand.title + " "
                    + leadRated.value + " stars" : ""))))
            : "";
          const anchor = bestTasteAnchor(cand, tasteSignals);
          const reason = forYouReason(cand, prof, topPlatform, leadPrefix, anchor);
          youRail.appendChild(cardFromCatalog(cand, "for_you", reason));
        }});
        renderTasteHome();
      }}

      /* ---------------------------------------------------------------
       * 7b. Pick Likes: explicit taste list, compact per-device storage
       * --------------------------------------------------------------- */
      const likesOverlay = document.getElementById("ht-likes-overlay");
      const likesList = document.getElementById("ht-likes-list");
      const likesCount = document.getElementById("ht-likes-count");
      let likeSelection = new Set();
      let likesOnboardingMode = false;
      let likesReturnFocus = null;

      function likesCandidates() {{
        const current = Array.from(likeSelection)
          .map((id) => CATALOG[String(id)])
          .filter(Boolean);
        const skip = allHidden();
        const eligible = CATALOG_LIST
          .filter((cand) => !likeSelection.has(Number(cand.id))
            && CATALOG_LANGS.has(String(cand.lang_code || "te").toLowerCase())
            && matchesActiveFilters(cand, skip, false))
          .sort((a, b) => (Number(b.is_new || 0) - Number(a.is_new || 0))
            || (Number(b.freshness || 0) - Number(a.freshness || 0))
            || (Number((b.social || {{}}).match_pct || 0) - Number((a.social || {{}}).match_pct || 0)));
        if (likeSelection.size > 0 && !likesOnboardingMode) {{
          return [...current, ...eligible.slice(0, 30)];
        }}
        const primaryMoods = ["comedy", "thriller", "family", "romance", "adventure", "horror", "classics_2000s"];
        const buckets = {{}};
        primaryMoods.forEach((m) => {{ buckets[m] = []; }});
        const leftover = [];
        eligible.forEach((cand) => {{
          const moods = cand.moods || [];
          const primary = primaryMoods.find((m) => moods[0] === m)
            || primaryMoods.find((m) => moods.indexOf(m) !== -1);
          if (primary) buckets[primary].push(cand);
          else leftover.push(cand);
        }});
        const pool = [];
        let cursor = 0;
        while (pool.length < 30) {{
          let addedAny = false;
          for (let i = 0; i < primaryMoods.length && pool.length < 30; i += 1) {{
            const b = buckets[primaryMoods[i]];
            if (cursor < b.length) {{
              pool.push(b[cursor]);
              addedAny = true;
            }}
          }}
          if (!addedAny) break;
          cursor += 1;
        }}
        for (let i = 0; i < leftover.length && pool.length < 30; i += 1) {{
          pool.push(leftover[i]);
        }}
        return [...current, ...pool];
      }}

      function updateLikesCount() {{
        likesCount.textContent = likeSelection.size + " selected";
      }}

      function renderLikesList() {{
        likesList.textContent = "";
        likesCandidates().forEach((cand) => {{
          const id = Number(cand.id);
          const row = document.createElement("button");
          row.type = "button";
          row.className = "ht-like-row";
          row.setAttribute("data-like-id", String(id));
          row.setAttribute("aria-pressed", likeSelection.has(id) ? "true" : "false");
          const box = document.createElement("span");
          box.className = "ht-like-box";
          box.setAttribute("aria-hidden", "true");
          const title = document.createElement("span");
          title.className = "ht-like-title";
          title.textContent = cand.title || "Untitled";
          const meta = document.createElement("span");
          meta.className = "ht-like-meta";
          meta.textContent = [String(cand.release_date || "").slice(0, 4), cand.language || "Telugu"]
            .filter(Boolean).join(", ");
          row.append(box, title, meta);
          row.addEventListener("click", () => {{
            if (likeSelection.has(id)) likeSelection.delete(id);
            else likeSelection.add(id);
            row.setAttribute("aria-pressed", likeSelection.has(id) ? "true" : "false");
            updateLikesCount();
          }});
          likesList.appendChild(row);
        }});
        updateLikesCount();
      }}

      function openLikesPicker(mode) {{
        const likesTitle = document.getElementById("ht-likes-title");
        const likesSub = document.getElementById("ht-likes-sub");
        const onboarding = mode === "onboarding";
        likesOnboardingMode = onboarding;
        likesReturnFocus = document.activeElement;
        if (likesTitle) likesTitle.textContent = onboarding ? "Pick 3 you like" : "Pick a few you like";
        if (likesSub) {{
          likesSub.textContent = onboarding
            ? "Tap three favourites. You can change these any time. Stored on this device only."
            : "Saved on this device. No account, no upload.";
        }}
        likeSelection = getLikes();
        renderLikesList();
        likesOverlay.hidden = false;
        invalidateTvNavCache();
        const first = likesList.querySelector(".ht-like-row") || document.getElementById("ht-likes-close");
        if (first) first.focus({{ preventScroll: true }});
      }}

      function closeLikesPicker() {{
        if (!likesOverlay || likesOverlay.hidden) return;
        likesOverlay.hidden = true;
        likesOnboardingMode = false;
        invalidateTvNavCache();
        const prev = likesReturnFocus;
        likesReturnFocus = null;
        if (prev && prev.isConnected && prev.offsetParent !== null && typeof prev.focus === "function") {{
          prev.focus({{ preventScroll: true }});
          if (document.documentElement.classList.contains("ht-tv") && prev.classList) {{
            if (currentTvFocusedEl && currentTvFocusedEl !== prev) currentTvFocusedEl.classList.remove("is-tv-focused");
            prev.classList.add("is-tv-focused");
            currentTvFocusedEl = prev;
          }}
        }} else {{
          recoverFocus();
        }}
      }}

      function saveLikesPicker() {{
        saveLikes(likeSelection);
        closeLikesPicker();
        renderLibrary();
        applyFilters();
        showToast("Likes saved for this " + DEVICE_CLASS + " device");
      }}

      function resetOttAndLangFilters(includeAllDiscovery) {{
        activePlatform = "ALL";
        document.querySelectorAll("[data-filter-plat]").forEach((b) => {{
          b.classList.toggle("is-active", b.getAttribute("data-filter-plat") === "ALL");
        }});
        if (includeAllDiscovery) {{
          activeProfile = "all_telugu";
          document.querySelectorAll("[data-profile-mode]").forEach((b) => {{
            b.classList.toggle("is-active", b.getAttribute("data-profile-mode") === "all_telugu");
          }});
          activeGenre = "ALL";
          activeMood = "ALL";
          document.querySelectorAll("[data-mood-filter]").forEach((b) => {{
            const isAll = b.getAttribute("data-mood-filter") === "ALL";
            b.classList.toggle("is-active", isAll);
            b.setAttribute("aria-selected", isAll ? "true" : "false");
          }});
        }}
        const skip = allHidden();
        let useTe = false;
        activeMovieLang = "te";
        if (includeAllDiscovery) {{
          useTe = CATALOG_LIST.some((c) => matchesActiveFilters(c, skip, false));
        }} else {{
          const liked = getLikes();
          const ratings = getRatings();
          const likedIds = Array.from(liked).filter((id) => CATALOG[String(id)]);
          const ratedIds = Array.from(new Set(Object.keys(ratings).map(Number))).filter((id) => CATALOG[String(id)]);
          const watchedIds = Array.from(getHidden()).filter((id) => CATALOG[String(id)]);
          const progress = getInProgress();
          const teSkip = new Set(skip);
          likedIds.forEach((id) => teSkip.add(Number(id)));
          ratedIds.forEach((id) => teSkip.add(Number(id)));
          progress.forEach((rec) => teSkip.add(Number(rec.id)));
          const model = buildTasteModel(
            watchedIds, likedIds, ratings, progress, getRatingTimestamps(), Array.from(getIgnored())
          );
          useTe = pickTasteHome(model, teSkip).length > 0;
        }}
        activeMovieLang = useTe ? "te" : "ALL";
        const langSel = document.getElementById("ht-movie-lang");
        if (langSel) langSel.value = activeMovieLang;
        try {{ localStorage.setItem("ht_movie_lang", activeMovieLang); }} catch (_) {{}}
        applyFilters();
        showToast("Filters reset");
      }}
      const tasteHomeResetBtn = document.getElementById("ht-taste-home-reset-filters");
      if (tasteHomeResetBtn) {{
        tasteHomeResetBtn.addEventListener("click", () => resetOttAndLangFilters(false));
      }}
      const globalResetBtn = document.getElementById("ht-global-reset-filters");
      if (globalResetBtn) {{
        globalResetBtn.addEventListener("click", () => resetOttAndLangFilters(true));
      }}

      const pickLikesBtn = document.getElementById("ht-pick-likes");
      if (pickLikesBtn) pickLikesBtn.addEventListener("click", () => openLikesPicker("default"));
      const tasteTuneBtn = document.getElementById("ht-taste-home-tune");
      if (tasteTuneBtn) tasteTuneBtn.addEventListener("click", () => openLikesPicker("default"));
      const tasteStartBtn = document.getElementById("ht-taste-start");
      if (tasteStartBtn) tasteStartBtn.addEventListener("click", () => openLikesPicker("onboarding"));
      const tasteSkipBtn = document.getElementById("ht-taste-skip");
      if (tasteSkipBtn) tasteSkipBtn.addEventListener("click", () => {{
        try {{ localStorage.setItem(TASTE_DISMISS_KEY, "1"); }} catch (_) {{}}
        syncTasteOnboard(false);
        showToast("Pick likes any time from the header");
      }});
      const likesCloseBtn = document.getElementById("ht-likes-close");
      if (likesCloseBtn) likesCloseBtn.addEventListener("click", closeLikesPicker);
      const likesCancelBtn = document.getElementById("ht-likes-cancel");
      if (likesCancelBtn) likesCancelBtn.addEventListener("click", closeLikesPicker);
      const likesSaveBtn = document.getElementById("ht-likes-save");
      if (likesSaveBtn) likesSaveBtn.addEventListener("click", saveLikesPicker);
      if (likesOverlay) {{
        likesOverlay.addEventListener("click", (event) => {{
          if (event.target === likesOverlay) closeLikesPicker();
        }});
      }}
      document.addEventListener("keydown", (event) => {{
        const key = normalizeRemoteKey(event);
        if ((key === "Escape" || key === "Backspace" || key === "GoBack") && likesOverlay && !likesOverlay.hidden) {{
          event.preventDefault();
          event.stopPropagation();
          closeLikesPicker();
        }}
      }}, true);

      /* ---------------------------------------------------------------
       * 7c. 1–5 rating: one focus stop, Left/Right, Netflix-style pop
       * --------------------------------------------------------------- */
      const RATE_WORDS = ["Not rated", "Not for me", "Didn't like", "Okay", "Liked", "Loved"];
      const RATE_STAR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true">'
        + '<path class="ht-star-outline" d="M12 2.7l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.5l6.5-.9L12 2.7z"/>'
        + '<path class="ht-star-fill" d="M12 2.7l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.5l6.5-.9L12 2.7z"/>'
        + "</svg>";
      const rateControl = document.getElementById("ht-rate-control");
      const rateStars = document.getElementById("ht-rate-stars");
      const rateValue = document.getElementById("ht-rate-value");
      let currentRatingId = 0;
      let currentRatingValue = 0;

      function buildRatingStars() {{
        if (!rateStars) return;
        rateStars.textContent = "";
        for (let value = 1; value <= 5; value += 1) {{
          const star = document.createElement("span");
          star.className = "ht-rate-star";
          star.setAttribute("data-value", String(value));
          star.innerHTML = RATE_STAR_SVG;
          star.addEventListener("click", (event) => {{
            event.preventDefault();
            event.stopPropagation();
            setRating(value);
            if (rateControl) rateControl.focus({{ preventScroll: true }});
          }});
          rateStars.appendChild(star);
        }}
      }}

      function paintRating(movieId, animate) {{
        currentRatingId = Number(movieId) || 0;
        currentRatingValue = Number(getRatings()[currentRatingId] || 0);
        if (!rateStars || !rateControl || !rateValue) return;
        const stars = Array.from(rateStars.children);
        stars.forEach((star, index) => {{
          star.classList.toggle("is-on", index < currentRatingValue);
          star.classList.remove("is-pop");
        }});
        if (animate && currentRatingValue > 0) {{
          const current = stars[currentRatingValue - 1];
          if (current) {{
            void current.offsetWidth;
            current.classList.add("is-pop");
          }}
        }}
        const word = RATE_WORDS[currentRatingValue] || "Not rated";
        rateControl.setAttribute("aria-valuenow", String(currentRatingValue));
        rateControl.setAttribute("aria-valuetext", currentRatingValue
          ? currentRatingValue + " of 5 stars, " + word
          : "Not rated");
        rateValue.textContent = currentRatingValue
          ? currentRatingValue + "/5, " + word
          : "Not rated";
      }}

      function setRating(value) {{
        if (!currentRatingId) return;
        const next = Math.max(0, Math.min(5, Number(value) || 0));
        const map = getRatings();
        if (next > 0) map[currentRatingId] = next;
        else delete map[currentRatingId];
        saveRatings(map);
        const tsMap = getRatingTimestamps();
        if (next > 0) tsMap[currentRatingId] = Date.now();
        else delete tsMap[currentRatingId];
        saveRatingTimestamps(tsMap);
        const modalEl = document.getElementById("ht-modal");
        const prevModalScroll = modalEl ? modalEl.scrollTop : 0;
        const modalIsOpen = Boolean(backdrop && !backdrop.hidden);
        saveLastSignal({{ type: "rated", id: currentRatingId, value: next }});
        paintRating(currentRatingId, true);
        // Defer disruptive rail reordering while the modal is open so the user's
        // browsing rail, card focus, and window.scrollY stay anchored on close.
        if (modalIsOpen) {{
          pendingTasteHomeSync = true;
          renderLibrary({{ deferRailReorder: true }});
        }} else {{
          renderLibrary({{ deferRailReorder: false }});
          applyFilters({{ deferRailReorder: false }});
        }}
        if (next >= 4) {{
          const data = CATALOG[String(currentRatingId)];
          const shown = renderModalAlike(
            document.getElementById("ht-modal-actions"), data,
            "Because you rated " + (data.title || "this") + " " + next + "/5 · more like this", 8);
          showToast(shown
            ? "Saved — more like " + (data.title || "this") + " below"
            : "Saved " + next + "/5");
        }} else if (next >= 1) {{
          const data = CATALOG[String(currentRatingId)];
          const title = (data && data.title) || "this";
          if (next <= 2 && modalIsOpen) {{
            // Never suggest "More like this" for a movie the user just disliked.
            const host = document.getElementById("ht-modal-actions");
            const oldStrip = host && host.querySelector(".ht-alike");
            if (oldStrip) oldStrip.remove();
          }} else if (data && modalIsOpen) {{
            renderModalAlike(
              document.getElementById("ht-modal-actions"), data,
              "More like this · classifier match", 6);
          }}
          showToast(next <= 2 ? "Noted — fewer like " + title : "Saved " + next + "/5");
        }} else {{
          showToast("Rating cleared");
        }}
        if (modalEl && modalIsOpen) modalEl.scrollTop = prevModalScroll;
        if (rateControl && modalIsOpen) rateControl.focus({{ preventScroll: true }});
        if (window.renderMuseStrip) window.renderMuseStrip();
      }}

      if (rateControl) {{
        buildRatingStars();
        rateControl.addEventListener("keydown", (event) => {{
          let next = currentRatingValue;
          if (event.key === "ArrowRight") next = Math.min(5, next + 1);
          else if (event.key === "ArrowLeft") next = Math.max(0, next - 1);
          else if (event.key === "Home") next = 0;
          else if (event.key === "End") next = 5;
          else return;
          event.preventDefault();
          event.stopPropagation();
          setRating(next);
        }});
      }}

      /* ---------------------------------------------------------------
       * 7d. Roll for tonight: one quality unseen pick, no decision spiral
       * --------------------------------------------------------------- */
      window.getViewAllMovies = getViewAllMovies;
      window.ratingRecencyWeight = ratingRecencyWeight;
      window.tasteMatchPct = tasteMatchPct;
      window.HT_MUSE_DATA = function () {{
        return {{
          list: typeof CATALOG_LIST !== "undefined" ? CATALOG_LIST : [],
          catalog: typeof CATALOG !== "undefined" ? CATALOG : {{}},
          ratings: getRatings(),
          likes: getLikes(),
          hidden: allHidden(),
          open: typeof openMovieModal === "function" ? openMovieModal : null,
        }};
      }};
      function rollForTonight() {{
        const skip = allHidden();
        const likedSet = getLikes();
        const ratingsMap = getRatings();
        likedSet.forEach((id) => skip.add(id));
        Object.keys(ratingsMap).forEach((id) => skip.add(Number(id)));
        getInProgress().forEach((r) => skip.add(Number(r.id)));
        const watchedIds = Array.from(getHidden()).filter((id) => CATALOG[String(id)]);
        const likedIds = Array.from(likedSet).filter((id) => CATALOG[String(id)]);
        const ratedIds = Object.keys(ratingsMap).map(Number).filter((id) => CATALOG[String(id)]);
        const ignoredIds = Array.from(getIgnored());
        const hasSignals = (watchedIds.length + likedIds.length + ratedIds.length + ignoredIds.length) > 0;
        const candidates = CATALOG_LIST.filter((cand) => isRecommendableMovie(cand) && matchesActiveFilters(cand, skip, false));
        let pool;
        if (hasSignals) {{
          const model = buildTasteModel(
            watchedIds, likedIds, ratingsMap, getInProgress(), getRatingTimestamps(), ignoredIds
          );
          pool = candidates
            .map((cand) => ({{ cand: cand, score: tasteHomeScore(cand, model) }}))
            .sort((a, b) => (b.score - a.score)
              || (Number(b.cand.freshness || 0) - Number(a.cand.freshness || 0)))
            .slice(0, 12)
            .map((r) => r.cand);
        }} else {{
          pool = candidates
            .sort((a, b) => (Number(b.is_new || 0) - Number(a.is_new || 0))
              || (Number(b.freshness || 0) - Number(a.freshness || 0))
              || (Number((b.social || {{}}).match_pct || 0) - Number((a.social || {{}}).match_pct || 0)))
            .slice(0, 30);
        }}
        if (!pool.length) {{
          showToast("Nothing left to roll — restore watched titles first");
          return;
        }}
        const pick = pool[Math.floor(Math.random() * pool.length)];
        showToast("Tonight's pick: " + (pick.title || "Untitled"));
        openMovieModal(String(pick.id));
      }}
      const diceBtn = document.getElementById("ht-dice-btn");
      if (diceBtn) diceBtn.addEventListener("click", rollForTonight);

      /* ---------------------------------------------------------------
       * 8. Search: icon trigger -> full-catalog overlay
       * --------------------------------------------------------------- */
      const searchOverlay = document.getElementById("ht-search-overlay");
      const searchField = document.getElementById("ht-global-search");
      const searchResults = document.getElementById("ht-search-results");
      const searchSimilarWrap = document.getElementById("ht-search-similar-wrap");
      const searchSimilar = document.getElementById("ht-search-similar");
      const searchSimilarTitle = document.getElementById("ht-search-similar-title");
      const searchHint = document.getElementById("ht-search-hint");
      let searchOpen = false;
      let viewAllOpen = false;
      let viewAllReturnFocus = null;
      const viewAllOverlay = document.getElementById("ht-viewall-overlay");
      const viewAllGrid = document.getElementById("ht-viewall-grid");
      const viewAllTitle = document.getElementById("ht-viewall-title");
      const viewAllMeta = document.getElementById("ht-viewall-meta");
      const viewAllCloseBtn = document.getElementById("ht-viewall-close");
      let viewAllRenderToken = 0;
      function openViewAll(railId, title, triggerEl) {{
        if (!viewAllOverlay || !viewAllGrid) return;
        const token = ++viewAllRenderToken;
        viewAllReturnFocus = triggerEl || document.activeElement;
        viewAllGrid.innerHTML = "";
        const hiddenIds = allHidden();
        let movies = getViewAllMovies(railId, hiddenIds);
        if (!movies.length) {{
          const rail = document.getElementById("rail-" + railId);
          if (rail) {{
            Array.from(rail.querySelectorAll(".ht-card:not([hidden])")).forEach((c) => {{
              const mid = c.getAttribute("data-movie-id");
              if (mid && CATALOG[mid]) movies.push(CATALOG[mid]);
            }});
          }}
        }}
        const INITIAL_BATCH = 36;
        const CHUNK_SIZE = 32;
        const firstSlice = movies.slice(0, INITIAL_BATCH);
        const frag = document.createDocumentFragment();
        firstSlice.forEach((cand) => {{
          frag.appendChild(cardFromCatalog(cand, railId || "viewall"));
        }});
        viewAllGrid.appendChild(frag);
        const langLbl = LANG_LABELS[activeMovieLang] || "";
        const fullTitle = (title || "All Titles") + (activeMovieLang !== "ALL" && langLbl ? " · " + langLbl : "");
        if (viewAllTitle) viewAllTitle.textContent = fullTitle;
        if (viewAllMeta) viewAllMeta.textContent = movies.length + " titles";
        viewAllOpen = true;
        viewAllOverlay.classList.remove("is-closing");
        viewAllOverlay.hidden = false;
        const vaPanel = viewAllOverlay.querySelector(".ht-viewall-panel");
        if (vaPanel) vaPanel.scrollTop = 0;
        invalidateTvNavCache();
        const first = viewAllGrid.querySelector(".ht-card") || viewAllCloseBtn;
        if (first) focusTarget(first, viewAllGrid);

        if (movies.length > INITIAL_BATCH) {{
          let offset = INITIAL_BATCH;
          const appendChunk = () => {{
            if (token !== viewAllRenderToken || !viewAllOpen) return;
            const end = Math.min(movies.length, offset + CHUNK_SIZE);
            const batchFrag = document.createDocumentFragment();
            for (let i = offset; i < end; i++) {{
              batchFrag.appendChild(cardFromCatalog(movies[i], railId || "viewall"));
            }}
            viewAllGrid.appendChild(batchFrag);
            offset = end;
            invalidateTvNavCache();
            if (offset < movies.length) {{
              if (typeof requestAnimationFrame === "function") requestAnimationFrame(appendChunk);
              else setTimeout(appendChunk, 16);
            }}
          }};
          if (typeof requestAnimationFrame === "function") requestAnimationFrame(appendChunk);
          else setTimeout(appendChunk, 16);
        }}
      }}
      function closeViewAll() {{
        if (!viewAllOverlay || !viewAllOpen) return;
        viewAllRenderToken += 1;
        viewAllOpen = false;
        invalidateTvNavCache();
        viewAllOverlay.classList.add("is-closing");
        let done = false;
        const finish = () => {{
          if (done) return; done = true;
          viewAllOverlay.hidden = true;
          viewAllOverlay.classList.remove("is-closing");
          if (viewAllGrid) viewAllGrid.innerHTML = "";
          if (viewAllReturnFocus && viewAllReturnFocus.isConnected) {{
            focusTarget(viewAllReturnFocus, viewAllReturnFocus.closest("[data-tv-row]") || null);
          }}
        }};
        viewAllOverlay.addEventListener("animationend", finish, {{ once: true }});
        setTimeout(finish, 220);
      }}
      if (viewAllCloseBtn) viewAllCloseBtn.addEventListener("click", closeViewAll);
      if (viewAllOverlay) viewAllOverlay.addEventListener("click", (e) => {{ if (e.target === viewAllOverlay) closeViewAll(); }});
      document.addEventListener("click", (e) => {{
        const vaBtn = e.target.closest && e.target.closest("[data-viewall-rail]");
        if (vaBtn) {{
          if (vaBtn.hasAttribute("data-showcase-genre")) return;
          e.preventDefault();
          e.stopPropagation();
          if (backdrop && !backdrop.hidden) closeMovieModal(false);
          openViewAll(vaBtn.getAttribute("data-viewall-rail"), vaBtn.getAttribute("data-viewall-title"), vaBtn);
        }}
      }});
      let searchDebounce = 0;

      function globalSearch(rawQuery, limit) {{
        const q = (rawQuery || "").trim();
        const mood = moodForQuery(q);
        const keywordMood = keywordMoodForQuery(q);
        const toks = tokenizeText(q).filter((t) => t.length >= 2);
        if (!toks.length && !mood) return [];
        const rows = [];
        let tokenHitAny = false;
        // Whole-word hit: "hi" finds "Hi Nanna" but never "HIT: The First Case".
        // Substring matching on a 2-letter token is what made old searches noisy.
        const wordHit = (text, t) => {{
          if (!text) return false;
          let from = 0;
          while (from <= text.length) {{
            const at = text.indexOf(t, from);
            if (at === -1) return false;
            const before = at === 0 ? " " : text.charAt(at - 1);
            const after = at + t.length >= text.length ? " " : text.charAt(at + t.length);
            if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
            from = at + 1;
          }}
          return false;
        }};
        const LANG_WORDS = new Set(["telugu", "hindi", "english"]);
        CATALOG_LIST.forEach((cand) => {{
          const candLang = String(cand.lang_code || "te").toLowerCase();
          if (!CATALOG_LANGS.has(candLang)) return;
          // Search spans the whole hub (Telugu + Hindi + English) instead of
          // hiding two-thirds of the catalog behind the active language pill.
          // The active language still wins ties below, so a Telugu search stays
          // Telugu-first while a Hindi/English title remains findable.
          const langPreferred = activeMovieLang !== "ALL" && candLang === activeMovieLang;
          const title = foldText(cand.title);
          const langName = foldText(cand.language || LANG_LABELS[candLang] || "");
          const genres = (cand.genres || []).map((g) => foldText(g));
          // A platform chip ("Netflix", "Prime Video", "ZEE5") is a search too:
          // match the OTT names the card can actually launch.
          const platforms = (cand.actions || []).map((a) => foldText((a && a.platform) || ""))
            .concat((cand.platforms || []).map((p) => foldText(p)))
            .concat(Object.keys(cand.deeplinks || {{}}).map((p) => foldText(p)));
          const primaryPlatform = platforms.length ? platforms[0] : "";
          const castBlob = foldText(String(cand.director || "") + " " + String(cand.cast || "")
            + " " + String(cand.language || ""));
          let score = 0;
          let tokenHit = false;
          let hitCount = 0;
          toks.forEach((t) => {{
            let hit = false;
            const isLangWord = LANG_WORDS.has(t);
            if (isLangWord) {{
              // "hindi" names a language, not the substring inside "lechindi".
              if (wordHit(langName, t)) {{ score += 7; hit = true; }}
              const langTitleStart = title.indexOf(t) === 0
                && !/[a-z0-9]/.test(title.charAt(t.length) || " ");
              if (langTitleStart) {{ score += 6; hit = true; }}
              else if (wordHit(title, t)) {{ score += 5; hit = true; }}
            }} else {{
              const titleStartsWord = title.indexOf(t) === 0
                && !/[a-z0-9]/.test(title.charAt(t.length) || " ");
              if (titleStartsWord) {{ score += 6; hit = true; }}
              else if (wordHit(title, t)) {{ score += 5; hit = true; }}
              else if (t.length >= 4 && title.indexOf(t) !== -1) {{ score += 3; hit = true; }}
              else if (genres.some((g) => wordHit(g, t))) {{ score += 2.5; hit = true; }}
              else if (wordHit(primaryPlatform, t)) {{ score += 3.5; hit = true; }}
              else if (platforms.some((p) => wordHit(p, t))) {{ score += 3; hit = true; }}
              else if (wordHit(castBlob, t)) {{ score += 2; hit = true; }}
            }}
            if (hit) {{ tokenHit = true; hitCount += 1; }}
          }});
          if (tokenHit) tokenHitAny = true;
          // Every typed word hitting beats a single loose word: "mahesh babu"
          // ranks full cast matches above unrelated "... Babu" credits.
          if (hitCount > 1) score += (hitCount - 1) * 1.5;
          if (mood && (cand.moods || []).indexOf(mood) !== -1) score += 5;
          if (score <= 0) return;
          if (langPreferred) score += 2;
          if ((cand.actions || []).length) score += 0.5;
          score += ((cand.social && cand.social.match_pct) || 70) / 200;
          rows.push({{ score: score, cand: cand }});
        }});
        // The statistical classifier labels almost any string as a mood. With no
        // literal title/genre/OTT match and no explicit mood word, that turns a
        // typo into 18 unrelated titles — show an honest empty state instead.
        if (!tokenHitAny && mood && !keywordMood) return [];
        rows.sort((a, b) => b.score - a.score);
        return rows.slice(0, limit || 18).map((r) => r.cand);
      }}

      function renderResults(rawQuery) {{
        if (!searchResults) return;
        searchResults.textContent = "";
        const typed = rawQuery.trim();
        const allHits = typed.length >= 2 ? globalSearch(rawQuery, 400) : [];
        const hits = allHits.slice(0, 18);
        searchResults.hidden = hits.length === 0;
        if (searchHint) {{
          const catDesc = "full Telugu, Hindi & English catalog";
          if (hits.length) {{
            searchHint.textContent = allHits.length + " match" + (allHits.length === 1 ? "" : "es")
              + (allHits.length > hits.length ? " (showing " + hits.length + ")" : "")
              + " — OK opens details · Play chip launches the OTT";
          }} else if (typed.length >= 2) {{
            searchHint.textContent = "No matches for “" + typed + "” in the " + catDesc
              + ". Try a title, a genre (thriller) or a mood (funny).";
          }} else {{
            searchHint.textContent = "Type to search the " + catDesc + ": try “thriller”, “family comedy” or a title.";
          }}
        }}
        hits.forEach((cand, i) => {{
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ht-search-hit";
          btn.setAttribute("data-open-movie", String(cand.id));
          // 30ms cascade slot, capped at 8 so the longest wait is 240ms.
          btn.style.setProperty("--hit-i", String(Math.min(i, 8)));
          const img = document.createElement("img");
          img.src = cand.poster_url || cand.backdrop_url || "";
          img.alt = "";
          img.loading = "lazy";
          img.decoding = "async";
          img.hidden = !(cand.poster_url || cand.backdrop_url);
          const meta = document.createElement("span");
          meta.className = "ht-hit-meta";
          const name = document.createElement("b");
          name.textContent = cand.title || "Untitled";
          const plat = document.createElement("span");
          plat.className = "ht-hit-plat";
          const acts = (cand.actions || []).map((a) => a.platform);
          const hitLang = LANG_LABELS[String(cand.lang_code || "te").toLowerCase()] || cand.language || "";
          plat.textContent = [
            acts.length ? "▶ " + acts[0] : "Theatrical / OTT soon",
            hitLang,
            cand.release_date || "",
            (cand.genres || []).slice(0, 2).join(", "),
          ].filter(Boolean).join("  ·  ");
          meta.appendChild(name);
          meta.appendChild(plat);
          btn.appendChild(img);
          btn.appendChild(meta);
          searchResults.appendChild(btn);
        }});

        const qNorm = comparableTitle(rawQuery);
        let seed = null;
        if (qNorm.length >= 3 && hits.length) {{
          seed = hits.find((c) => comparableTitle(c.title) === qNorm)
            || (comparableTitle(hits[0].title).startsWith(qNorm) ? hits[0] : null);
        }}
        renderSearchSimilar(seed);
      }}

      function comparableTitle(text) {{
        return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      }}

      function similarReason(cand, seed) {{
        const seedGenres = new Set((seed.genres || []).map((g) => String(g).toLowerCase()));
        const shared = (cand.genres || []).find((g) => seedGenres.has(String(g).toLowerCase()));
        const sameMood = (cand.moods || []).find((m) => (seed.moods || []).includes(m));
        const social = cand.social || {{}};
        const bits = [];
        if (shared) bits.push(shared);
        else if (sameMood) bits.push(String(sameMood).replace(/_/g, " "));
        if (Number(social.reddit_wom || 0) >= 80) bits.push("Reddit word-of-mouth");
        else if (Number(social.ig_buzz || 0) >= 85) bits.push("fan rewatch");
        else if (Number(social.bayesian || 0) >= 7.5) bits.push("audience favourite");
        return bits.slice(0, 2).join(", ") || "fans also like";
      }}

      function similarAcrossLanguages(seed) {{
        const seedLang = String(seed.lang_code || "te").toLowerCase();
        const order = [seedLang, ...["te", "hi", "en"].filter((l) => l !== seedLang)];
        const queues = order.map((lang) => findSimilar(seed.id, lang === seedLang ? 4 : 2, true, lang));
        const out = [];
        for (let slot = 0; slot < 4 && out.length < 8; slot += 1) {{
          queues.forEach((queue) => {{
            if (queue[slot] && out.length < 8) out.push(queue[slot]);
          }});
        }}
        queues.forEach((queue) => {{
          queue.forEach((cand) => {{
            if (out.length < 8 && out.indexOf(cand) === -1) out.push(cand);
          }});
        }});
        return out.slice(0, 8);
      }}

      function renderSearchSimilar(seed) {{
        if (!searchSimilarWrap || !searchSimilar) return;
        searchSimilar.textContent = "";
        if (!seed) {{
          searchSimilarWrap.hidden = true;
          return;
        }}
        const cross = activeMovieLang === "ALL";
        const similar = cross ? similarAcrossLanguages(seed) : findSimilar(seed.id, 8);
        searchSimilarTitle.textContent = "More like " + seed.title;
        similar.forEach((cand) => {{
          searchSimilar.appendChild(cardFromCatalog(cand, "search_similar", similarReason(cand, seed)));
        }});
        searchSimilarWrap.hidden = similar.length === 0;
      }}

      function openSearch() {{
        if (!searchOverlay || searchOpen) return;
        searchOpen = true;
        searchOverlay.hidden = false;
        invalidateTvNavCache();
        // A Back during the 175ms exit must not leave is-closing stuck on;
        // clearing it here lets the entrance play instead.
        searchOverlay.classList.remove("is-closing");
        const panel = searchOverlay.querySelector(".ht-search-panel");
        if (panel) panel.scrollTop = 0;
        const trigger = document.getElementById("ht-search-trigger");
        if (trigger) trigger.setAttribute("aria-expanded", "true");
        renderResults(searchField ? searchField.value : "");
        setTimeout(() => {{
          if (searchField) searchField.focus({{ preventScroll: true }});
        }}, 60);
      }}

      function closeSearch() {{
        if (!searchOverlay || !searchOpen) return;
        searchOpen = false;
        invalidateTvNavCache();
        // Exit motion mirrors closeMovieModal: play the closing animation once,
        // then hide. animationend + a timer fallback guarantee it always ends
        // up hidden (reduced motion fires animationend immediately).
        searchOverlay.classList.add("is-closing");
        let finished = false;
        const finish = () => {{
          if (finished) return;
          finished = true;
          searchOverlay.hidden = true;
          searchOverlay.classList.remove("is-closing");
        }};
        const onEnd = (e) => {{
          if (!finished && e.target === searchOverlay) {{
            searchOverlay.removeEventListener("animationend", onEnd);
            finish();
          }}
        }};
        searchOverlay.addEventListener("animationend", onEnd);
        setTimeout(finish, 300);
        if (searchField) searchField.value = "";
        renderResults("");
        const trigger = document.getElementById("ht-search-trigger");
        if (trigger) {{
          trigger.setAttribute("aria-expanded", "false");
          trigger.focus({{ preventScroll: true }});
        }}
      }}

      const searchTriggerEl = document.getElementById("ht-search-trigger");
      if (searchTriggerEl) searchTriggerEl.addEventListener("click", openSearch);
      const searchCloseEl = document.getElementById("ht-search-close");
      if (searchCloseEl) searchCloseEl.addEventListener("click", closeSearch);
      if (searchOverlay) {{
        searchOverlay.addEventListener("click", (e) => {{
          if (e.target === searchOverlay) closeSearch();
        }});
      }}
      function syncRailPaddles(rail) {{
        if (!rail || !rail.id) return;
        const leftBtn = document.querySelector('[data-target-rail="' + rail.id + '"][data-rail-scroll="-1"]');
        const rightBtn = document.querySelector('[data-target-rail="' + rail.id + '"][data-rail-scroll="1"]');
        if (!leftBtn && !rightBtn) return;
        const atStart = rail.scrollLeft <= 2;
        const atEnd = rail.scrollLeft >= Math.max(0, rail.scrollWidth - rail.clientWidth) - 2;
        if (leftBtn) {{
          leftBtn.disabled = atStart;
          leftBtn.setAttribute("aria-disabled", atStart ? "true" : "false");
        }}
        if (rightBtn) {{
          rightBtn.disabled = atEnd;
          rightBtn.setAttribute("aria-disabled", atEnd ? "true" : "false");
        }}
      }}
      function syncAllRailPaddles() {{
        document.querySelectorAll(".ht-rail").forEach(syncRailPaddles);
      }}
      document.querySelectorAll(".ht-rail").forEach((rail) => {{
        let rafPending = false;
        rail.addEventListener("scroll", () => {{
          if (rafPending) return;
          rafPending = true;
          requestAnimationFrame(() => {{
            rafPending = false;
            syncRailPaddles(rail);
          }});
        }}, {{ passive: true }});
        syncRailPaddles(rail);
      }});

      if (searchField) {{
        searchField.addEventListener("input", () => {{
          clearTimeout(searchDebounce);
          searchDebounce = setTimeout(() => renderResults(searchField.value), 140);
        }});
        searchField.addEventListener("keydown", (e) => {{
          if (normalizeRemoteKey(e) === "ArrowRight" && searchField.selectionStart === searchField.value.length) {{
            const nextCtrl = ["#ht-voice-btn-overlay", "#ht-phone-btn-overlay", "#ht-search-close"]
              .map((sel) => document.querySelector(sel))
              .find((el) => el && !el.hidden && !el.disabled && getComputedStyle(el).display !== "none");
            if (nextCtrl) {{
              e.preventDefault();
              nextCtrl.focus({{ preventScroll: true }});
            }}
          }}
        }});
      }}

      /* ---------------------------------------------------------------
       * v3.3 Every-Age One-Press: Easy Mode, Voice, Quick chips, Helper dock
       * --------------------------------------------------------------- */
      // A+ Easy Mode: large print + giant buttons + simplified modal (no AI /
      // social charts). Persisted so the household keeps it after reload.
      const easyToggleBtn = document.getElementById("ht-easy-toggle");
      function setEasyMode(on) {{
        document.documentElement.classList.toggle("ht-easy", Boolean(on));
        if (easyToggleBtn) easyToggleBtn.setAttribute("aria-pressed", on ? "true" : "false");
        try {{ localStorage.setItem("ht_easy_mode", on ? "1" : "0"); }} catch (_) {{}}
        invalidateTvNavCache();
      }}
      try {{
        if (localStorage.getItem("ht_easy_mode") === "1") setEasyMode(true);
      }} catch (_) {{}}
      if (easyToggleBtn) {{
        easyToggleBtn.addEventListener("click", () => {{
          setEasyMode(!document.documentElement.classList.contains("ht-easy"));
          showToast(document.documentElement.classList.contains("ht-easy") ? "A+ Easy Mode ON" : "A+ Easy Mode OFF");
        }});
      }}

      // Voice search: bridge-registered mic button (RecognizerIntent via the
      // shell; the transcript returns through window.htOnVoiceResult).
      const HAS_VOICE = Boolean(
        window.HTAndroidBridge && typeof window.HTAndroidBridge.startVoiceSearch === "function"
        && (typeof window.HTAndroidBridge.hasVoiceSearch !== "function" || window.HTAndroidBridge.hasVoiceSearch())
      );
      document.querySelectorAll(".ht-voice-btn").forEach((btn) => {{
        if (HAS_VOICE) btn.hidden = false;
        btn.addEventListener("click", () => {{
          try {{ window.HTAndroidBridge.startVoiceSearch(); }} catch (_) {{}}
        }});
      }});
      window.htOnVoiceResult = function (rawQuery) {{
        const q = String(rawQuery || "").trim();
        if (!q) return;
        openSearch();
        if (searchField) {{
          searchField.value = q;
          renderResults(q);
        }}
      }};

      /* ---------------------------------------------------------------
       * v3.3.2 Phone-as-mic pairing (Supabase Realtime broadcast relay).
       * Root cause fix for TVs whose microphone hardware is dead: the
       * phone near the user becomes the mic + keyboard; its transcript
       * arrives over an ephemeral channel and flows through the same
       * window.htOnVoiceResult() path as the remote mic. Push-to-talk
       * only on the phone; nothing is stored; the 4-digit code rotates
       * per session and stale messages are dropped.
       * Config lives in voice-config.js (Supabase URL + anon key).
       * --------------------------------------------------------------- */
      const VOICE_CFG = (window.HT_VOICE_CONFIG && window.HT_VOICE_CONFIG.supabaseUrl && window.HT_VOICE_CONFIG.supabaseKey)
        ? window.HT_VOICE_CONFIG : null;
      const pairClientId = "tv-" + Math.random().toString(36).slice(2, 10);
      const HT_PAIR_REMOTE_URL = (VOICE_CFG && VOICE_CFG.remoteUrl) ||
        (location.origin + location.pathname.replace(/[^/]*$/, "") + "remote.html");
      let pairCode = "";
      let pairClient = null;
      let pairChannel = null;

      function loadScriptOnce(id, src, cb) {{
        const old = document.getElementById(id);
        if (old) {{
          const state = old.getAttribute("data-ok");
          if (state === "1") {{ cb(true); return; }}
          if (state === "0") {{
            if (old.parentNode) old.parentNode.removeChild(old);
          }} else {{
            old.addEventListener("load", function () {{ cb(true); }}, {{ once: true }});
            old.addEventListener("error", function () {{ cb(false); }}, {{ once: true }});
            return;
          }}
        }}
        const s = document.createElement("script");
        s.id = id; s.src = src; s.async = true;
        s.onload = function () {{ s.setAttribute("data-ok", "1"); cb(true); }};
        s.onerror = function () {{
          s.setAttribute("data-ok", "0");
          if (s.parentNode) s.parentNode.removeChild(s);
          cb(false);
        }};
        document.head.appendChild(s);
      }}
      function pairSetStatus(text, connected) {{
        const el = document.getElementById("ht-pair-status");
        if (!el) return;
        el.textContent = text;
        el.classList.toggle("is-connected", !!connected);
      }}
      function newPairCode() {{
        let s = "";
        if (window.crypto && typeof window.crypto.getRandomValues === "function") {{
          const b = new Uint8Array(1);
          while (s.length < 4) {{
            window.crypto.getRandomValues(b);
            if (b[0] < 250) s += String(b[0] % 10);
          }}
          return s;
        }}
        // Fallback only for legacy TV WebViews without Web Crypto.
        for (let i = 0; i < 4; i++) s += String(Math.floor(Math.random() * 10));
        return s;
      }}
      function teardownPairChannel() {{
        if (pairChannel && pairClient) {{
          try {{ pairClient.removeChannel(pairChannel); }} catch (_) {{}}
        }}
        pairChannel = null;
      }}
      function pairRender() {{
        const codeEl = document.getElementById("ht-pair-code");
        const urlEl = document.getElementById("ht-pair-url");
        if (codeEl) codeEl.textContent = pairCode;
        const link = HT_PAIR_REMOTE_URL + "#code=" + pairCode;
        if (urlEl) {{
          urlEl.textContent = link;
          urlEl.setAttribute("title", link);
        }}
        const qrWrap = document.getElementById("ht-pair-qr");
        if (qrWrap) {{
          qrWrap.innerHTML = "";
          loadScriptOnce("ht-qr-js", "https://cdn.jsdelivr.net/npm/qrcode@1.5.4/build/qrcode.min.js", function (ok) {{
            if (!ok || !window.QRCode || !window.QRCode.toCanvas || !pairCode) return;
            try {{
              const canvas = document.createElement("canvas");
              window.QRCode.toCanvas(canvas, link, {{ width: 220, margin: 1 }}, function () {{}});
              qrWrap.appendChild(canvas);
            }} catch (_) {{}}
          }});
        }}
      }}
      function pairSubscribe(code) {{
        if (!VOICE_CFG || !window.supabase || !window.supabase.createClient) return;
        if (!pairClient) {{
          pairClient = window.supabase.createClient(VOICE_CFG.supabaseUrl, VOICE_CFG.supabaseKey,
            {{ realtime: {{ params: {{ eventsPerSecond: 8 }} }} }});
        }}
        teardownPairChannel();
        const ch = pairClient.channel("ht-voice-" + code, {{ config: {{ presence: {{ key: pairClientId }} }} }});
        ch.on("broadcast", {{ event: "msg" }}, function (m) {{
          const p = (m && m.payload) || {{}};
          // Freshness + sanity gate: stale codes (>15 min) and oversized
          // payloads are dropped — the channel is public-by-code.
          if (!p.ts || (Date.now() - Number(p.ts)) > 15 * 60 * 1000) return;
          const text = String(p.text || "").trim();
          if (!text || text.length > 120) return;
          if (p.type === "transcript" || p.type === "text") {{
            pairOverlayOpen = false;
            closePairOverlayUi();
            window.htOnVoiceResult(text);
            showToast("Phone → search: " + text);
          }}
        }});
        ch.on("presence", {{ event: "sync" }}, function () {{
          const n = Object.keys(ch.presenceState() || {{}}).filter(function (k) {{ return k !== pairClientId; }}).length;
          pairSetStatus(n > 0 ? "Phone connected — speak or type on the phone" : "Waiting for a phone…", n > 0);
        }});
        ch.subscribe(function (status) {{
          if (status === "SUBSCRIBED") pairSetStatus("Waiting for a phone…", false);
          else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") pairSetStatus("Relay unreachable — check internet", false);
        }});
        pairChannel = ch;
        try {{ ch.track({{ role: "tv" }}); }} catch (_) {{}}
      }}
      function openPairOverlay() {{
        if (!VOICE_CFG) return;
        const overlay = document.getElementById("ht-pair-overlay");
        if (!overlay) return;
        pairReturnFocus = document.activeElement;
        pairOverlayOpen = true;
        overlay.hidden = false;
        overlay.classList.remove("is-closing");
        invalidateTvNavCache();
        if (!pairCode) {{
          pairCode = newPairCode();
          pairRender();
        }}
        loadScriptOnce("ht-supabase-js", "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2", function (ok) {{
          if (ok) pairSubscribe(pairCode);
          else pairSetStatus("Relay library failed to load — open the typed link instead", false);
        }});
        const closeBtn = document.getElementById("ht-pair-close");
        if (closeBtn) closeBtn.focus({{ preventScroll: true }});
      }}
      function closePairOverlayUi() {{
        const overlay = document.getElementById("ht-pair-overlay");
        if (!overlay || overlay.hidden) return;
        pairOverlayOpen = false;
        invalidateTvNavCache();
        let finished = false;
        const finish = function () {{
          if (finished) return;
          finished = true;
          overlay.hidden = true;
          overlay.classList.remove("is-closing");
          // Keep the channel subscribed so later phone messages still land;
          // only the overlay hides. Focus returns to the opener or Phone button.
          const btn = (pairReturnFocus && pairReturnFocus.isConnected && pairReturnFocus.offsetParent !== null)
            ? pairReturnFocus
            : document.getElementById("ht-phone-btn");
          pairReturnFocus = null;
          if (btn && !btn.hidden) btn.focus({{ preventScroll: true }});
        }};
        overlay.classList.add("is-closing");
        setTimeout(finish, 300);
      }}
      const pairOverlayEl = document.getElementById("ht-pair-overlay");
      if (pairOverlayEl) {{
        pairOverlayEl.addEventListener("click", function (e) {{
          if (e.target === pairOverlayEl) closePairOverlayUi();
        }});
      }}
      document.querySelectorAll(".ht-phone-btn").forEach(function (btn) {{
        if (VOICE_CFG) btn.hidden = false;
        btn.addEventListener("click", function () {{
          openPairOverlay();
        }});
      }});
      const pairCloseEl = document.getElementById("ht-pair-close");
      if (pairCloseEl) pairCloseEl.addEventListener("click", closePairOverlayUi);
      const pairShuffleEl = document.getElementById("ht-pair-shuffle");
      if (pairShuffleEl) {{
        // With a fixed hotline code, shuffling would break the edge function's
        // HT_PAIRING_CODE secret — hide Shuffle in that mode.
        if (VOICE_CFG && /^\\d{{4}}$/.test(String(VOICE_CFG.fixedCode || ""))) {{
          pairShuffleEl.hidden = true;
        }}
        pairShuffleEl.addEventListener("click", function () {{
          pairCode = newPairCode();
          pairRender();
          teardownPairChannel();
          pairSubscribe(pairCode);
          showToast("New pairing code: " + pairCode);
        }});
      }}
      // Hotline (AgentPhone): show the call number in the pairing dialog.
      const hotlineEl = document.getElementById("ht-pair-hotline");
      const hotlineNumEl = document.getElementById("ht-pair-hotline-number");
      if (hotlineEl && hotlineNumEl && VOICE_CFG && VOICE_CFG.hotlineNumber) {{
        hotlineNumEl.textContent = VOICE_CFG.hotlineNumber;
        hotlineEl.hidden = false;
      }}
      // Fixed hotline code: subscribe at page load so the call-the-TV relay
      // lands in search even when the pairing overlay was never opened.
      if (VOICE_CFG && /^\\d{{4}}$/.test(String(VOICE_CFG.fixedCode || ""))) {{
        pairCode = String(VOICE_CFG.fixedCode);
        loadScriptOnce("ht-supabase-js", "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2", function (ok) {{
          if (ok) pairSubscribe(pairCode);
        }});
      }}
      // Shell hook (v3.3.2): the APK calls this when the RecognizerIntent
      // cannot run at all (dead TV mic, no recognizer service) so the page
      // can offer the phone pairing instead of dead-ending in a toast.
      window.htVoiceUnavailable = function () {{
        showToast("TV mic unavailable — pair your phone");
        if (VOICE_CFG) openPairOverlay();
      }};

      // One-tap quick-search chips: monthly search + global overlay search.
      document.querySelectorAll(".ht-quick-search").forEach((chip) => {{
        chip.addEventListener("click", () => {{
          const q = chip.getAttribute("data-quick-search") || "";
          const isOverlay = Boolean(chip.closest("#ht-search-overlay"));
          if (isOverlay) {{
            if (searchField) {{
              searchField.value = q;
              renderResults(q);
              const firstHit = searchResults && searchResults.querySelector(".ht-search-hit");
              if (firstHit) firstHit.focus({{ preventScroll: true }});
            }}
          }} else {{
            const monthlyInput = document.getElementById("ht-title-search");
            if (monthlyInput) {{
              monthlyInput.value = q;
              searchQuery = q.toLowerCase();
              applyFilters();
              scrollToSection(document.getElementById("ht-monthly-explorer"));
              const firstMatch = Array.from(
                document.querySelectorAll('[data-month-panel="' + activeMonth + '"] .ht-card')
              ).find((c) => !c.hidden);
              if (firstMatch) {{
                const rail = firstMatch.closest('[data-tv-row]');
                focusTarget(firstMatch, rail || null);
              }}
            }}
          }}
        }});
      }});
      const monthSearchClear = document.getElementById("ht-month-search-clear");
      if (monthSearchClear) {{
        monthSearchClear.addEventListener("click", () => {{
          const monthlyInput = document.getElementById("ht-title-search");
          if (monthlyInput) {{
            monthlyInput.value = "";
            searchQuery = "";
            applyFilters();
            monthlyInput.focus({{ preventScroll: true }});
          }}
        }});
      }}
      // Monthly search + Clear must be reachable by the D-pad (wrap row exists;
      // ArrowRight at the field end moves to Clear instead of leaving the row).
      const monthlySearchInput = document.getElementById("ht-title-search");
      if (monthlySearchInput) {{
        monthlySearchInput.addEventListener("keydown", (e) => {{
          const k = normalizeRemoteKey(e);
          if (k === "ArrowRight" && monthlySearchInput.selectionStart === monthlySearchInput.value.length) {{
            const nextCtrl = [monthSearchClear, document.getElementById("ht-month-viewall-btn")]
              .find((el) => el && !el.hidden && !el.disabled && getComputedStyle(el).display !== "none");
            if (nextCtrl) {{
              e.preventDefault();
              nextCtrl.focus({{ preventScroll: true }});
            }}
          }}
        }});
      }}

      // Live contextual helper dock: what will OK do, always visible on TV.
      const dockEl = document.getElementById("ht-helper-dock");
      const dockText = document.getElementById("ht-dock-text");
      const dockKey = document.getElementById("ht-dock-key");
      function updateHelperDock(target) {{
        if (!dockEl || !dockText) return;
        let label = "";
        let okKey = "OK";
        if (!target) label = "Home Theatre AI";
        else if (target.classList && target.classList.contains("ht-card")) {{
          const data = CATALOG[String(target.getAttribute("data-movie-id"))];
          const plat = data && (data.actions || []).length ? data.actions[0].platform : "";
          label = (data ? data.title + " — " : "") + (plat ? "Open & Play on " + plat : "View details");
        }}
        else if (target.id === "ht-scroll-top") {{ okKey = "OK"; label = "Jump back to the top"; }}
        else if (target.id === "ht-rate-control") {{ okKey = "◀ ▶"; label = "Left / Right to rate 1–5 stars"; }}
        else if (target.classList && target.classList.contains("ht-mood-pill")) {{
          label = "Show " + (target.textContent || "").replace(/\\s+/g, " ").trim() + " rail";
        }}
        else if (target.classList && (target.classList.contains("ht-profile-btn") || target.classList.contains("ht-chip"))) {{
          label = "Filter: " + (target.textContent || "").replace(/\\s+/g, " ").trim();
        }}
        else if (target.id === "ht-voice-btn" || target.id === "ht-voice-btn-overlay") {{ label = "Search by voice"; }}
        else if (target.id === "ht-phone-btn" || target.id === "ht-phone-btn-overlay") {{ label = "Pair phone: use it as mic & keyboard"; }}
        else if (target.classList && target.classList.contains("ht-ott-launch")) {{
          label = "Launch " + (target.getAttribute("data-platform") || "OTT app");
        }}
        else if (target.classList && target.classList.contains("ht-quick-play")) {{ label = "Play on " + (target.getAttribute("data-platform") || "OTT"); }}
        else if (target.classList && target.classList.contains("ht-info-btn")) {{ label = "Open details"; }}
        else if (target.tagName === "INPUT") {{ okKey = "Type"; label = "Search title or mood"; }}
        else if (target.classList && target.classList.contains("ht-paddle")) {{ label = "Scroll this rail"; }}
        else {{ label = (target.textContent || "Select").replace(/\\s+/g, " ").trim().slice(0, 60); }}
        dockKey.textContent = okKey;
        dockText.textContent = label;
      }}

      // Header spill-off cue: fade the row edge only when it actually overflows.
      const overflowRows = document.querySelectorAll(".ht-mood-pills, .ht-filter-bar");
      function refreshOverflow() {{
        overflowRows.forEach((row) => {{
          row.classList.toggle(
            "is-overflowing",
            row.scrollWidth > row.clientWidth + 8
          );
        }});
      }}
      window.addEventListener("resize", () => {{ invalidateTvNavCache(); refreshOverflow(); }}, {{ passive: true }});
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(refreshOverflow);
      else refreshOverflow();

      // Responsive nav drawer (tablet icon rail + mobile bottom sheet) & bottom tab bar
      (function initResponsiveShell() {{
        const navToggle = document.getElementById("ht-nav-toggle");
        const navClose = document.getElementById("ht-nav-close");
        const navBackdrop = document.getElementById("ht-nav-backdrop");
        const navDrawer = document.getElementById("ht-nav-drawer");
        function setDrawer(open, focusTargetEl) {{
          document.documentElement.classList.toggle("ht-nav-open", open);
          if (navToggle) navToggle.setAttribute("aria-expanded", open ? "true" : "false");
          if (navBackdrop) navBackdrop.hidden = !open;
          if (open && focusTargetEl) {{
            setTimeout(() => {{
              try {{ focusTargetEl.scrollIntoView({{ block: "start", behavior: "auto" }}); }} catch (_) {{}}
            }}, 40);
          }}
        }}
        window.htCloseNavDrawer = () => setDrawer(false);
        if (navToggle) navToggle.addEventListener("click", () => setDrawer(!document.documentElement.classList.contains("ht-nav-open")));
        if (navClose) navClose.addEventListener("click", () => setDrawer(false));
        if (navBackdrop) navBackdrop.addEventListener("click", () => setDrawer(false));
        document.addEventListener("keydown", (e) => {{
          if (e.key === "Escape" && document.documentElement.classList.contains("ht-nav-open")) {{
            e.preventDefault();
            setDrawer(false);
            if (navToggle) navToggle.focus({{ preventScroll: true }});
          }}
        }});
        if (navDrawer) {{
          navDrawer.addEventListener("click", (e) => {{
            const hit = e.target.closest && e.target.closest(".ht-mood-pill, .ht-profile-btn, #ht-search-trigger, #ht-pick-likes, #ht-phone-btn, #ht-dice-btn");
            if (hit && window.innerWidth <= 1024 && !IS_LOW_RAM_TV) setDrawer(false);
          }});
        }}
        // Mobile bottom tabs
        const tabs = document.querySelectorAll(".ht-bottom-tab");
        function markTab(id) {{
          tabs.forEach((t) => t.classList.toggle("is-active", t.id === id));
        }}
        const tHome = document.getElementById("ht-tab-home");
        const tMoods = document.getElementById("ht-tab-moods");
        const tFilters = document.getElementById("ht-tab-filters");
        const tLib = document.getElementById("ht-tab-library");
        const tRemote = document.getElementById("ht-tab-remote");
        if (tHome) tHome.addEventListener("click", () => {{ setDrawer(false); markTab("ht-tab-home"); glideScroll(window, "y", 0); }});
        if (tMoods) tMoods.addEventListener("click", () => {{ markTab("ht-tab-moods"); setDrawer(true, document.getElementById("ht-mood-bar")); }});
        if (tFilters) tFilters.addEventListener("click", () => {{ markTab("ht-tab-filters"); setDrawer(true, document.querySelector(".ht-filter-bar")); }});
        if (tLib) tLib.addEventListener("click", () => {{
          setDrawer(false);
          markTab("ht-tab-library");
          const lib = document.getElementById("section-my_library");
          if (lib) {{
            lib.hidden = false;
            lib.scrollIntoView({{ behavior: "smooth", block: "start" }});
          }}
        }});
        if (tRemote) tRemote.addEventListener("click", () => {{
          setDrawer(false);
          const phoneBtn = document.getElementById("ht-phone-btn");
          if (phoneBtn && !phoneBtn.hidden) phoneBtn.click();
          else location.href = "remote.html";
        }});
        // Device-aware labels (touch vs remote vs desktop)
        const rateHint = document.getElementById("ht-rate-hint");
        const onboardSub = document.getElementById("ht-taste-onboard-sub");
        const isTouchPrimary = !IS_LOW_RAM_TV && window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches;
        if (rateHint) {{
          if (IS_LOW_RAM_TV) rateHint.textContent = "Left / Right to rate";
          else if (isTouchPrimary) rateHint.textContent = "Tap a star to rate";
          else rateHint.textContent = "Click or use Left / Right to rate";
        }}
        if (onboardSub && IS_LOW_RAM_TV) {{
          onboardSub.textContent = "Pick three you love and this TV tunes its rails to your taste. Stored on this device only.";
        }}
      }})();

      applyFilters();
      renderLibrary();

      // 10-foot TV: land initial focus where playback starts — the Hero Play
      // button (zero D-pad presses to launch), else the first card. Detected via
      // the ht-tv class (shell bridge + TV UA + low-RAM), which also covers AI
      // PONT-class panels the old narrow UA regex missed.
      if (document.documentElement.classList.contains("ht-tv")) {{
        const heroPlay = document.getElementById("ht-hero-play-btn");
        const initialTarget = (heroPlay && heroPlay.offsetParent !== null) ? heroPlay : document.querySelector(".ht-card");
        if (initialTarget) {{
          initialTarget.focus({{ preventScroll: true }});
          initialTarget.classList.add("is-tv-focused");
          currentTvFocusedEl = initialTarget;
          window.scrollTo(0, 0);
        }}
      }}
    }})();
  </script>
  <button type="button" id="ht-plus-fab" class="ht-plus-fab" aria-label="Add profile, rating, watchlist, or import data" title="Profiles, Add or Rate">+</button>
  <div id="ht-plus-backdrop" class="ht-plus-backdrop" hidden>
    <div id="ht-plus-modal" class="ht-plus-modal" role="dialog" aria-modal="true" aria-labelledby="ht-plus-title">
      <div class="ht-plus-head">
        <h2 id="ht-plus-title" class="ht-plus-title">Profiles &amp; Add / Rate</h2>
        <button type="button" id="ht-plus-close" class="ht-plus-chip" aria-label="Close">Close</button>
      </div>
      <div class="ht-plus-tabs" role="tablist">
        <button type="button" class="ht-plus-tab is-active" data-plus-tab="add" role="tab">Add / Rate</button>
        <button type="button" class="ht-plus-tab" data-plus-tab="import" role="tab">Import</button>
        <button type="button" class="ht-plus-tab" data-plus-tab="profile" role="tab">Profiles</button>
      </div>
      <div id="ht-plus-add-panel">
        <input id="ht-plus-search" class="ht-plus-input" type="search" placeholder="Search movies or directors" aria-label="Search movies" />
        <div id="ht-plus-results" class="ht-plus-results"></div>
      </div>
      <div id="ht-plus-import-panel" hidden>
        <p class="ht-plus-meta ht-plus-import-copy">Paste IMDb or Letterboxd CSV rows, or back up and restore JSON for the active profile</p>
        <select id="ht-plus-csv-source" class="ht-plus-input ht-plus-select" aria-label="CSV format">
          <option value="imdb">IMDb CSV (Title, Year, Your Rating)</option>
          <option value="letterboxd">Letterboxd CSV (Name, Year, Rating)</option>
        </select>
        <textarea id="ht-plus-csv" class="ht-plus-textarea" rows="5" placeholder="Const,Your Rating,Date Rated,Title,Year"></textarea>
        <div class="ht-plus-import-actions">
          <button type="button" id="ht-plus-import-csv-btn" class="ht-plus-tab is-active">Import CSV</button>
          <button type="button" id="ht-plus-export-btn" class="ht-plus-tab">Export JSON</button>
          <button type="button" id="ht-plus-migrate-btn" class="ht-plus-tab">Sync legacy</button>
        </div>
        <p id="ht-plus-import-status" class="ht-plus-meta" aria-live="polite"></p>
      </div>
      <div id="ht-plus-profile-panel" hidden></div>
    </div>
  </div>
  <script>
    (function () {{
      const fab = document.getElementById("ht-plus-fab");
      const backdrop = document.getElementById("ht-plus-backdrop");
      const closeBtn = document.getElementById("ht-plus-close");
      const searchEl = document.getElementById("ht-plus-search");
      const resultsEl = document.getElementById("ht-plus-results");
      const statusEl = document.getElementById("ht-plus-import-status");
      const profEl = document.getElementById("ht-plus-profile-panel");
      if (!fab || !backdrop) return;

      let catalogRows = [];
      try {{
        const raw = JSON.parse(document.getElementById("ht-catalog-data").textContent || "{{}}");
        catalogRows = Object.values(raw || {{}});
      }} catch (_) {{ catalogRows = []; }}

      function switchTab(name) {{
        document.querySelectorAll("[data-plus-tab]").forEach((btn) => {{
          btn.classList.toggle("is-active", btn.getAttribute("data-plus-tab") === name);
        }});
        document.getElementById("ht-plus-add-panel").hidden = name !== "add";
        document.getElementById("ht-plus-import-panel").hidden = name !== "import";
        document.getElementById("ht-plus-profile-panel").hidden = name !== "profile";
        if (name === "profile") renderProfile();
      }}

      function renderResults() {{
        if (!resultsEl || !window.ProfileStore) return;
        const q = String((searchEl && searchEl.value) || "").trim().toLowerCase();
        const st = window.ProfileStore.getState();
        const list = catalogRows
          .filter((m) => !q || String(m.title || "").toLowerCase().includes(q) || String(m.director || "").toLowerCase().includes(q))
          .slice(0, 12);
        resultsEl.textContent = "";
        if (!list.length) {{
          const empty = document.createElement("p");
          empty.className = "ht-plus-meta";
          empty.textContent = "No matching title in catalog";
          resultsEl.appendChild(empty);
          return;
        }}
        list.forEach((m) => {{
          const id = Number(m.id) || 0;
          const row = document.createElement("div");
          row.className = "ht-plus-row";
          const left = document.createElement("div");
          const title = document.createElement("div");
          title.className = "ht-plus-row-title";
          title.textContent = String(m.title || "Untitled");
          const meta = document.createElement("div");
          meta.className = "ht-plus-meta";
          meta.textContent = String(m.year || "") + " · " + String(m.language || "") + " · " + (m.genres || []).slice(0, 2).join(", ");
          left.appendChild(title);
          left.appendChild(meta);
          const actions = document.createElement("div");
          actions.className = "ht-plus-row-actions";
          const curStars = st.ratings.get(id) ? st.ratings.get(id).stars : 0;
          [1, 2, 3, 4, 5].forEach((star) => {{
            const b = document.createElement("button");
            b.type = "button";
            b.className = "ht-plus-chip" + (curStars === star ? " is-on" : "");
            b.setAttribute("data-plus-rate", id + "-" + star);
            b.setAttribute("aria-label", "Rate " + m.title + " " + star + " stars");
            b.textContent = star + "★";
            b.addEventListener("click", () => {{
              window.ProfileStore.recordEvent("rate", id, star, {{ source: "plus_modal" }});
              renderResults();
            }});
            actions.appendChild(b);
          }});
          const wlOn = st.watchlist.has(id);
          const wlBtn = document.createElement("button");
          wlBtn.type = "button";
          wlBtn.className = "ht-plus-chip" + (wlOn ? " is-on" : "");
          wlBtn.textContent = wlOn ? "Saved" : "Save";
          wlBtn.addEventListener("click", () => {{
            window.ProfileStore.recordEvent(wlOn ? "watchlist_remove" : "watchlist_add", id, 1, {{ source: "plus_modal" }});
            renderResults();
          }});
          actions.appendChild(wlBtn);
          row.appendChild(left);
          row.appendChild(actions);
          resultsEl.appendChild(row);
        }});
      }}

      let showAddProfileForm = false;
      let catalogById = {{}};
      catalogRows.forEach((m) => {{ if (m && m.id) catalogById[String(m.id)] = m; }});

      function movieLabel(id) {{
        const m = catalogById[String(id)];
        if (!m) return "Movie #" + id;
        const yr = m.year || (m.release_date || "").slice(0, 4);
        return String(m.title || ("Movie #" + id)) + (yr ? (" (" + yr + ")") : "");
      }}

      function renderAccountBar() {{
        const bar = document.getElementById("ht-account-bar");
        if (!bar || !window.ProfileStore) return;
        const profiles = window.ProfileStore.listProfiles();
        const activeId = window.ProfileStore.getActiveProfileId();
        bar.textContent = "";
        profiles.forEach((p) => {{
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ht-account-pill" + (p.id === activeId ? " is-active" : "");
          btn.setAttribute("data-account-switch", p.id);
          btn.setAttribute("aria-pressed", p.id === activeId ? "true" : "false");
          const av = document.createElement("span");
          av.className = "ht-account-avatar";
          av.style.background = p.avatarColor || "#e66c49";
          av.textContent = p.avatarInitials || "U";
          const nm = document.createElement("span");
          nm.textContent = p.name;
          btn.appendChild(av);
          btn.appendChild(nm);
          btn.addEventListener("click", () => {{
            window.ProfileStore.switchProfile(p.id);
            renderAccountBar();
            if (!backdrop.hidden) renderProfile();
          }});
          bar.appendChild(btn);
        }});
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.id = "ht-add-account-btn";
        addBtn.className = "ht-account-add";
        addBtn.setAttribute("aria-label", "Add profile");
        addBtn.title = "Add profile";
        addBtn.textContent = "+ Add Profile";
        addBtn.addEventListener("click", () => {{
          showAddProfileForm = true;
          backdrop.hidden = false;
          switchTab("profile");
        }});
        bar.appendChild(addBtn);
      }}

      function _buildMovieSection(titleText, items, emptyText, badgeKind, extraClass) {{
        const sec = document.createElement("div");
        sec.className = "ht-prof-section" + (extraClass ? (" " + extraClass) : "");
        const h = document.createElement("h3");
        h.className = "ht-prof-section-title";
        const tSpan = document.createElement("span");
        tSpan.textContent = titleText;
        const cSpan = document.createElement("span");
        cSpan.className = "ht-prof-badge";
        cSpan.textContent = String(items.length);
        h.appendChild(tSpan);
        h.appendChild(cSpan);
        sec.appendChild(h);
        if (!items.length) {{
          const p = document.createElement("p");
          p.className = "ht-plus-meta";
          p.style.margin = "0";
          p.textContent = emptyText;
          sec.appendChild(p);
          return sec;
        }}
        const list = document.createElement("div");
        list.className = "ht-prof-list";
        items.slice(0, 25).forEach((it) => {{
          const row = document.createElement("div");
          row.className = "ht-prof-item";
          const left = document.createElement("span");
          left.className = "ht-prof-item-title";
          left.textContent = it.title;
          left.title = it.title;
          const right = document.createElement("span");
          if (badgeKind) {{
            right.className = "ht-prof-badge " + badgeKind;
          }} else {{
            right.className = "ht-prof-item-meta";
          }}
          right.textContent = it.meta || "";
          row.appendChild(left);
          row.appendChild(right);
          list.appendChild(row);
        }});
        sec.appendChild(list);
        return sec;
      }}

      function renderProfile() {{
        if (!profEl || !window.ProfileStore) return;
        const profiles = window.ProfileStore.listProfiles();
        const activeId = window.ProfileStore.getActiveProfileId();
        const st = window.ProfileStore.getState(activeId);
        const prof = st.profile || window.ProfileStore.getActiveProfile();
        const imps = window.ImpressionLogger ? window.ImpressionLogger.getAll() : [];
        const labeled = st.ratings.size + st.likes.size + st.ignored.size;
        const lowRated = Array.from(st.ratings.entries()).filter((pair) => pair[1].stars <= 2).map((pair) => pair[0]);
        const dislikeIds = Array.from(new Set([...Array.from(st.ignored), ...lowRated]));
        const recs = (typeof window.htGetRecommendationsForProfile === "function") ? window.htGetRecommendationsForProfile(10) : [];
        const impTotal = imps.length;
        const pct = Math.min(100, Math.round((impTotal / 500) * 100));
        const syncMode = (window.SyncAdapter && window.SyncAdapter.isConfigured()) ? "Neon API connected" : "Local storage";
        profEl.textContent = "";

        // 1. Netflix-style Switcher row (Anjani always first + Add Profile button)
        const switchRow = document.createElement("div");
        switchRow.className = "ht-account-bar";
        profiles.forEach((p) => {{
          const b = document.createElement("button");
          b.type = "button";
          b.className = "ht-account-pill" + (p.id === activeId ? " is-active" : "");
          b.setAttribute("data-modal-switch-profile", p.id);
          const av = document.createElement("span");
          av.className = "ht-account-avatar";
          av.style.background = p.avatarColor || "#e66c49";
          av.textContent = p.avatarInitials || "U";
          const nm = document.createElement("span");
          nm.textContent = p.name;
          b.appendChild(av);
          b.appendChild(nm);
          b.addEventListener("click", () => {{
            showAddProfileForm = false;
            window.ProfileStore.switchProfile(p.id);
            renderAccountBar();
            renderProfile();
          }});
          switchRow.appendChild(b);
        }});
        const plusBtn = document.createElement("button");
        plusBtn.type = "button";
        plusBtn.id = "ht-modal-add-profile-btn";
        plusBtn.className = "ht-account-add";
        plusBtn.textContent = "+ Add Profile";
        plusBtn.addEventListener("click", () => {{
          showAddProfileForm = !showAddProfileForm;
          renderProfile();
        }});
        switchRow.appendChild(plusBtn);
        profEl.appendChild(switchRow);

        // 2. Add Profile form (when "+" clicked)
        if (showAddProfileForm) {{
          const fWrap = document.createElement("div");
          fWrap.className = "ht-prof-section";
          fWrap.id = "ht-add-profile-form";
          const ft = document.createElement("h3");
          ft.className = "ht-prof-section-title";
          ft.textContent = "Create New Profile";
          const form = document.createElement("div");
          form.className = "ht-prof-form";
          const nameIn = document.createElement("input");
          nameIn.id = "ht-new-profile-name";
          nameIn.className = "ht-plus-input";
          nameIn.placeholder = "Profile name (e.g. Ravi, Priya)";
          const bioIn = document.createElement("input");
          bioIn.id = "ht-new-profile-bio";
          bioIn.className = "ht-plus-input";
          bioIn.placeholder = "Bio or movie vibe (optional)";
          const row2 = document.createElement("div");
          row2.className = "ht-prof-row-2";
          const genreIn = document.createElement("input");
          genreIn.id = "ht-new-profile-genres";
          genreIn.className = "ht-plus-input";
          genreIn.placeholder = "Favorite genres (comma-separated)";
          const langIn = document.createElement("input");
          langIn.id = "ht-new-profile-langs";
          langIn.className = "ht-plus-input";
          langIn.value = "te, hi, en";
          langIn.placeholder = "Languages (te, hi, en)";
          row2.appendChild(genreIn);
          row2.appendChild(langIn);
          const saveNewBtn = document.createElement("button");
          saveNewBtn.type = "button";
          saveNewBtn.id = "ht-save-new-profile-btn";
          saveNewBtn.className = "ht-plus-tab is-active";
          saveNewBtn.textContent = "Create & Switch Profile";
          saveNewBtn.addEventListener("click", () => {{
            const nm = nameIn.value.trim();
            if (!nm) return;
            const created = window.ProfileStore.createProfile({{
              name: nm,
              bio: bioIn.value.trim(),
              favoriteGenres: genreIn.value.split(",").map((s) => s.trim()).filter(Boolean),
              preferredLanguages: langIn.value.split(",").map((s) => s.trim()).filter(Boolean),
            }});
            if (created) {{
              showAddProfileForm = false;
              window.ProfileStore.switchProfile(created.id);
              renderAccountBar();
              renderProfile();
            }}
          }});
          form.appendChild(nameIn);
          form.appendChild(bioIn);
          form.appendChild(row2);
          form.appendChild(saveNewBtn);
          fWrap.appendChild(ft);
          fWrap.appendChild(form);
          profEl.appendChild(fWrap);
        }}

        // 3. Editorial Profile Hero Banner & 6-up KPI Strip
        const hero = document.createElement("div");
        hero.className = "ht-prof-hero";
        const heroMain = document.createElement("div");
        heroMain.className = "ht-prof-hero-main";
        const heroAv = document.createElement("div");
        heroAv.className = "ht-prof-hero-avatar";
        heroAv.style.background = prof.avatarColor || "#e66c49";
        heroAv.textContent = prof.avatarInitials || "U";
        const heroCopy = document.createElement("div");
        heroCopy.style.minWidth = "0";
        const nameRow = document.createElement("div");
        nameRow.className = "ht-prof-hero-name-row";
        const h = document.createElement("h3");
        h.className = "ht-prof-hero-name";
        h.textContent = prof.name;
        nameRow.appendChild(h);
        if (prof.isPrimary) {{
          const pBadge = document.createElement("span");
          pBadge.className = "ht-prof-badge is-primary";
          pBadge.textContent = "Primary";
          nameRow.appendChild(pBadge);
        }}
        const sBadge = document.createElement("span");
        sBadge.className = "ht-prof-badge" + ((window.SyncAdapter && window.SyncAdapter.isConfigured()) ? " is-match" : "");
        sBadge.textContent = syncMode;
        nameRow.appendChild(sBadge);
        heroCopy.appendChild(nameRow);
        if (prof.bio) {{
          const bioP = document.createElement("p");
          bioP.className = "ht-plus-meta";
          bioP.style.margin = "4px 0 0";
          bioP.textContent = prof.bio;
          heroCopy.appendChild(bioP);
        }}
        if (prof.favoriteGenres && prof.favoriteGenres.length) {{
          const gRow = document.createElement("div");
          gRow.className = "ht-prof-genres";
          prof.favoriteGenres.slice(0, 6).forEach((g) => {{
            const gc = document.createElement("span");
            gc.className = "ht-prof-badge";
            gc.textContent = g;
            gRow.appendChild(gc);
          }});
          heroCopy.appendChild(gRow);
        }}
        heroMain.appendChild(heroAv);
        heroMain.appendChild(heroCopy);
        hero.appendChild(heroMain);
        if (!prof.isPrimary) {{
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "ht-plus-chip";
          delBtn.textContent = "Delete profile";
          delBtn.addEventListener("click", () => {{
            window.ProfileStore.deleteProfile(prof.id);
            renderAccountBar();
            renderProfile();
          }});
          hero.appendChild(delBtn);
        }}
        profEl.appendChild(hero);

        const grid = document.createElement("div");
        grid.className = "ht-prof-grid";
        [
          ["Ratings", st.ratings.size],
          ["Likes", st.likes.size],
          ["Dislikes", dislikeIds.length],
          ["For You", recs.length],
          ["Watchlist", st.watchlist.size],
          ["Watched", st.watched.size],
        ].forEach((pair) => {{
          const box = document.createElement("div");
          box.className = "ht-prof-stat";
          const v = document.createElement("div");
          v.className = "ht-prof-stat-val";
          v.textContent = String(pair[1]);
          const l = document.createElement("div");
          l.className = "ht-prof-stat-lbl";
          l.textContent = pair[0];
          box.appendChild(v);
          box.appendChild(l);
          grid.appendChild(box);
        }});
        profEl.appendChild(grid);

        const stageLabel = document.createElement("p");
        stageLabel.className = "ht-plus-stage";
        stageLabel.textContent = "Personalization progress: " + impTotal + " / 500 views logged (" + labeled + " rated or saved, " + dislikeIds.length + " / 50 disliked or low-rated)";
        const bar = document.createElement("div");
        bar.className = "ht-plus-bar";
        const fill = document.createElement("div");
        fill.style.width = pct + "%";
        bar.appendChild(fill);
        profEl.appendChild(stageLabel);
        profEl.appendChild(bar);

        // 4. Two-column Editorial Boards (Likes, Ratings, Recommendations, Dislikes, Watchlist)
        const likedItems = Array.from(st.likes).map((id) => ({{ title: movieLabel(id), meta: "Liked" }}));
        const ratingItems = Array.from(st.ratings.entries())
          .sort((a, b) => b[1].stars - a[1].stars || b[1].ts - a[1].ts)
          .map((pair) => ({{ title: movieLabel(pair[0]), meta: pair[1].stars + "★" }}));
        const recItems = recs.map((r) => ({{ title: r.title + (r.year ? (" (" + r.year + ")") : ""), meta: r.matchPct + "% · " + r.reason }}));
        const dislikeItems = dislikeIds.map((id) => {{
          const r = st.ratings.get(id);
          return {{ title: movieLabel(id), meta: r ? (r.stars + "★") : "Skipped" }};
        }});
        const watchlistItems = Array.from(st.watchlist).map((id) => ({{ title: movieLabel(id), meta: "Saved" }}));

        const boards = document.createElement("div");
        boards.className = "ht-prof-boards";
        boards.appendChild(_buildMovieSection("Movies Liked", likedItems, "No liked movies yet. Tap Like on any title.", "is-match"));
        boards.appendChild(_buildMovieSection("All Ratings", ratingItems, "No ratings yet. Use Add / Rate to score movies.", "is-rating"));
        boards.appendChild(_buildMovieSection("Recommendations", recItems, "Rate or like a few movies to see personal picks", "is-match", "ht-prof-section-wide"));
        boards.appendChild(_buildMovieSection("Movies Disliked", dislikeItems, "No disliked or low-rated movies.", "is-dislike"));
        boards.appendChild(_buildMovieSection("Watchlist", watchlistItems, "Nothing saved to watchlist yet.", ""));
        profEl.appendChild(boards);

        // 5. Add-on Option: Store Custom Profile Information
        const infoSec = document.createElement("div");
        infoSec.className = "ht-prof-section";
        const infoTitle = document.createElement("h3");
        infoTitle.className = "ht-prof-section-title";
        infoTitle.textContent = "Add-on: Store Your Information";
        infoSec.appendChild(infoTitle);

        const infoForm = document.createElement("div");
        infoForm.className = "ht-prof-form";
        const editBio = document.createElement("input");
        editBio.id = "ht-profile-bio-input";
        editBio.className = "ht-plus-input";
        editBio.placeholder = "Bio (e.g. Loves Telugu thrillers & sci-fi)";
        editBio.value = prof.bio || "";
        const editGenres = document.createElement("input");
        editGenres.id = "ht-profile-genres-input";
        editGenres.className = "ht-plus-input";
        editGenres.placeholder = "Favorite genres (comma-separated)";
        editGenres.value = (prof.favoriteGenres || []).join(", ");
        const editNotes = document.createElement("textarea");
        editNotes.id = "ht-profile-notes-input";
        editNotes.className = "ht-plus-textarea";
        editNotes.rows = 2;
        editNotes.placeholder = "Personal notes, favorite actors/directors, watch reminders...";
        editNotes.value = prof.notes || "";
        const saveInfoBtn = document.createElement("button");
        saveInfoBtn.type = "button";
        saveInfoBtn.id = "ht-profile-save-info-btn";
        saveInfoBtn.className = "ht-plus-tab is-active";
        saveInfoBtn.textContent = "Save Profile Info";
        saveInfoBtn.addEventListener("click", () => {{
          window.ProfileStore.updateProfileInfo(prof.id, {{
            bio: editBio.value.trim(),
            favoriteGenres: editGenres.value.split(",").map((s) => s.trim()).filter(Boolean),
            notes: editNotes.value.trim(),
          }});
          renderProfile();
        }});
        infoForm.appendChild(editBio);
        infoForm.appendChild(editGenres);
        infoForm.appendChild(editNotes);
        infoForm.appendChild(saveInfoBtn);
        infoSec.appendChild(infoForm);

        // Custom key-value add-on entries
        const addonList = prof.customInfo || [];
        if (addonList.length) {{
          const al = document.createElement("div");
          al.className = "ht-prof-list";
          al.style.marginTop = "8px";
          addonList.forEach((item) => {{
            const row = document.createElement("div");
            row.className = "ht-prof-item";
            const txt = document.createElement("span");
            txt.textContent = item.label + ": " + item.value;
            const rm = document.createElement("button");
            rm.type = "button";
            rm.className = "ht-plus-chip";
            rm.textContent = "Remove";
            rm.addEventListener("click", () => {{
              window.ProfileStore.removeProfileAddon(prof.id, item.key);
              renderProfile();
            }});
            row.appendChild(txt);
            row.appendChild(rm);
            al.appendChild(row);
          }});
          infoSec.appendChild(al);
        }}
        const addonRow = document.createElement("div");
        addonRow.className = "ht-prof-row-2";
        addonRow.style.marginTop = "8px";
        const addonKeyIn = document.createElement("input");
        addonKeyIn.id = "ht-addon-label-input";
        addonKeyIn.className = "ht-plus-input";
        addonKeyIn.placeholder = "Add-on label (e.g. Fav Director)";
        const addonValIn = document.createElement("input");
        addonValIn.id = "ht-addon-value-input";
        addonValIn.className = "ht-plus-input";
        addonValIn.placeholder = "Value (e.g. Rajamouli)";
        addonRow.appendChild(addonKeyIn);
        addonRow.appendChild(addonValIn);
        const addAddonBtn = document.createElement("button");
        addAddonBtn.type = "button";
        addAddonBtn.id = "ht-addon-save-btn";
        addAddonBtn.className = "ht-plus-tab";
        addAddonBtn.style.marginTop = "6px";
        addAddonBtn.textContent = "+ Save Custom Info";
        addAddonBtn.addEventListener("click", () => {{
          if (!addonKeyIn.value.trim()) return;
          window.ProfileStore.addProfileAddon(prof.id, addonKeyIn.value.trim(), addonValIn.value.trim());
          renderProfile();
        }});
        infoSec.appendChild(addonRow);
        infoSec.appendChild(addAddonBtn);
        profEl.appendChild(infoSec);
      }}

      renderAccountBar();

      function openModal() {{
        backdrop.hidden = false;
        switchTab("add");
        renderResults();
        if (searchEl) searchEl.focus({{ preventScroll: true }});
      }}
      function closeModal() {{
        backdrop.hidden = true;
        fab.focus({{ preventScroll: true }});
      }}

      fab.addEventListener("click", openModal);
      closeBtn.addEventListener("click", closeModal);
      backdrop.addEventListener("click", (e) => {{ if (e.target === backdrop) closeModal(); }});
      document.addEventListener("keydown", (e) => {{ if (e.key === "Escape" && !backdrop.hidden) closeModal(); }});
      document.querySelectorAll("[data-plus-tab]").forEach((btn) => {{
        btn.addEventListener("click", () => switchTab(btn.getAttribute("data-plus-tab")));
      }});
      if (searchEl) searchEl.addEventListener("input", renderResults);

      const csvBtn = document.getElementById("ht-plus-import-csv-btn");
      if (csvBtn) csvBtn.addEventListener("click", () => {{
        const src = document.getElementById("ht-plus-csv-source").value;
        const txt = document.getElementById("ht-plus-csv").value;
        const res = window.ProfileStore.importCsv(txt, src);
        statusEl.textContent = "Imported " + res.matched + " ratings (" + res.unmatched + " unmatched)";
      }});
      const expBtn = document.getElementById("ht-plus-export-btn");
      if (expBtn) expBtn.addEventListener("click", () => {{
        const blob = new Blob([window.ProfileStore.exportJson()], {{ type: "application/json" }});
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = "home-theatre-ai-primary-profile.json";
        a.click();
        statusEl.textContent = "Backup JSON downloaded";
      }});
      const migBtn = document.getElementById("ht-plus-migrate-btn");
      if (migBtn) migBtn.addEventListener("click", () => {{
        const st = window.ProfileStore.migrateLegacy();
        statusEl.textContent = "Synced legacy data: " + st.ratings.size + " ratings, " + st.likes.size + " likes";
      }});
    }})();
  </script>
  <style>
  .ht-pg-backdrop {{
    position: fixed;
    inset: 0;
    z-index: 2000;
    background: var(--bg-deep);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px max(16px, var(--tv-safe-x)) 24px;
    overflow-y: auto;
  }}
  .ht-pg-backdrop[hidden] {{ display: none !important; }}
  .ht-pg-card {{
    width: min(640px, 100%);
    background: var(--bg-elevated);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-lg);
    padding: 28px 24px;
    display: flex;
    flex-direction: column;
    gap: 20px;
  }}
  .ht-pg-title {{ margin: 0; font-size: 1.75rem; font-weight: 600; text-align: center; letter-spacing: -0.02em; }}
  .ht-pg-sub {{ margin: 4px 0 0; font-size: 0.9rem; color: var(--ink-secondary); text-align: center; }}
  .ht-pg-grid {{
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(128px, 1fr));
    gap: 12px;
  }}
  .ht-pg-prof {{
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    min-height: 120px;
    padding: 16px 12px;
    border-radius: var(--radius-lg);
    border: 1px solid var(--line-subtle);
    background: var(--bg-card);
    color: var(--ink-primary);
    cursor: pointer;
    font: inherit;
    touch-action: manipulation;
  }}
  .ht-pg-prof:hover {{ background: var(--bg-card-hover); border-color: var(--line-strong); }}
  .ht-pg-prof:focus-visible {{ outline: 3px solid var(--focus-ring); outline-offset: 2px; }}
  .ht-pg-avatar {{
    width: 56px;
    height: 56px;
    border-radius: var(--radius-md);
    display: grid;
    place-items: center;
    font-size: 1.35rem;
    font-weight: 600;
    color: var(--ink-on-accent);
  }}
  .ht-pg-name {{ font-size: 0.95rem; font-weight: 600; }}
  .ht-pg-lock {{ font-size: 0.72rem; font-family: var(--font-mono); color: var(--ink-muted); }}
  .ht-pg-add {{ border-style: dashed; color: var(--ink-secondary); }}
  .ht-pg-form {{ display: flex; flex-direction: column; gap: 12px; padding-top: 8px; border-top: 1px solid var(--line-subtle); }}
  .ht-pg-input {{
    width: 100%;
    min-height: 44px;
    padding: 10px 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--line-strong);
    background: var(--bg-canvas);
    color: var(--ink-primary);
    font: inherit;
    font-size: 0.95rem;
  }}
  .ht-pg-input:focus-visible {{ outline: 2px solid var(--focus-ring); outline-offset: 2px; }}
  .ht-pg-err {{ margin: 0; font-size: 0.85rem; color: #f08a71; }}
  .ht-pg-actions {{ display: flex; gap: 8px; flex-wrap: wrap; }}
  .ht-pg-actions .ht-btn {{ min-height: 44px; flex: 1 1 120px; }}
  .ht-muse-section {{ margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--line-subtle); }}
  .ht-muse-head {{ display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 10px; }}
  .ht-muse-head h3 {{ margin: 0; font-size: 1rem; font-weight: 600; }}
  .ht-muse-sub {{ margin: 0; font-size: 0.78rem; color: var(--ink-muted); }}
  .ht-muse-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; }}
  .ht-muse-card {{
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    border-radius: var(--radius-md);
    border: 1px solid var(--line-subtle);
    background: var(--bg-card);
    color: var(--ink-primary);
    font: inherit;
    cursor: pointer;
    min-height: 44px;
  }}
  .ht-muse-card:hover {{ background: var(--bg-card-hover); border-color: var(--line-strong); }}
  .ht-muse-card:focus-visible {{ outline: 2px solid var(--focus-ring); outline-offset: 2px; }}
  .ht-muse-title {{ font-size: 0.9rem; font-weight: 600; }}
  .ht-muse-meta {{ font-size: 0.74rem; font-family: var(--font-mono); color: var(--ink-muted); }}
  .ht-muse-why {{ font-size: 0.76rem; color: var(--accent-match); line-height: 1.35; }}
  @media (max-width: 680px) {{
    .ht-muse-grid {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }}
  }}
  </style>
  <div class="ht-pg-backdrop" id="ht-profile-gate" role="dialog" aria-modal="true" aria-labelledby="ht-pg-heading" hidden>
    <div class="ht-pg-card">
      <div>
        <h2 class="ht-pg-title" id="ht-pg-heading">Who's watching?</h2>
        <p class="ht-pg-sub" id="ht-pg-sub">Select your profile to continue</p>
      </div>
      <div class="ht-pg-grid" id="ht-pg-grid"></div>
      <form class="ht-pg-form" id="ht-pg-pw-form" hidden>
        <label for="ht-pg-pw-input" id="ht-pg-pw-label">Enter password</label>
        <input class="ht-pg-input" id="ht-pg-pw-input" type="password" autocomplete="current-password" placeholder="Password" />
        <p class="ht-pg-err" id="ht-pg-pw-err" role="alert" hidden></p>
        <div class="ht-pg-actions">
          <button type="submit" class="ht-btn ht-btn--primary" id="ht-pg-pw-submit">Unlock</button>
          <button type="button" class="ht-btn ht-btn--ghost" id="ht-pg-pw-cancel">Back</button>
        </div>
      </form>
      <form class="ht-pg-form" id="ht-pg-add-form" hidden>
        <label for="ht-pg-add-name">New profile name</label>
        <input class="ht-pg-input" id="ht-pg-add-name" type="text" maxlength="40" placeholder="Name" required />
        <label for="ht-pg-add-pw">Password (optional, any characters)</label>
        <input class="ht-pg-input" id="ht-pg-add-pw" type="password" maxlength="128" autocomplete="new-password" placeholder="Leave blank for no lock" />
        <p class="ht-pg-err" id="ht-pg-add-err" role="alert" hidden></p>
        <div class="ht-pg-actions">
          <button type="submit" class="ht-btn ht-btn--primary">Create profile</button>
          <button type="button" class="ht-btn ht-btn--ghost" id="ht-pg-add-cancel">Cancel</button>
        </div>
      </form>
    </div>
  </div>
  <script>
    (function () {{
      const UNLOCK_KEY = "ht_unlocked_profile_v1";
      const PW_HASHES_KEY = "ht_profile_pw_hashes_v1";

      const gate = document.getElementById("ht-profile-gate");
      const grid = document.getElementById("ht-pg-grid");
      const pwForm = document.getElementById("ht-pg-pw-form");
      const pwLabel = document.getElementById("ht-pg-pw-label");
      const pwInput = document.getElementById("ht-pg-pw-input");
      const pwErr = document.getElementById("ht-pg-pw-err");
      const pwCancel = document.getElementById("ht-pg-pw-cancel");
      const addForm = document.getElementById("ht-pg-add-form");
      const addName = document.getElementById("ht-pg-add-name");
      const addPw = document.getElementById("ht-pg-add-pw");
      const addErr = document.getElementById("ht-pg-add-err");
      const addCancel = document.getElementById("ht-pg-add-cancel");
      let pendingProfile = null;

      function readHashes() {{
        try {{ return JSON.parse(localStorage.getItem(PW_HASHES_KEY) || "{{}}") || {{}}; }} catch (_) {{ return {{}}; }}
      }}
      function writeHashes(map) {{
        try {{ localStorage.setItem(PW_HASHES_KEY, JSON.stringify(map)); }} catch (_) {{}}
      }}
      function getStoredHash(profileId) {{
        const map = readHashes();
        if (Object.prototype.hasOwnProperty.call(map, profileId)) return map[profileId];
        return "";
      }}
      function bytesToHex(bytes) {{
        return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
      }}
      function hexToBytes(hex) {{
        const out = new Uint8Array(hex.length / 2);
        for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        return out;
      }}
      async function hashPassword(password) {{
        const enc = new TextEncoder();
        const salt = new Uint8Array(16);
        window.crypto.getRandomValues(salt);
        const key = await window.crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
        const bits = await window.crypto.subtle.deriveBits({{ name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" }}, key, 256);
        return "pbkdf2_sha256$100000$" + bytesToHex(salt) + "$" + bytesToHex(new Uint8Array(bits));
      }}
      async function verifyPassword(password, stored) {{
        if (!stored || typeof stored !== "string") return true;
        const parts = stored.split("$");
        if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
        const iters = parseInt(parts[1], 10);
        const salt = hexToBytes(parts[2]);
        const expected = hexToBytes(parts[3]);
        if (!iters || !salt.length || !expected.length || !window.crypto || !window.crypto.subtle) return false;
        const enc = new TextEncoder();
        const key = await window.crypto.subtle.importKey("raw", enc.encode(String(password || "")), "PBKDF2", false, ["deriveBits"]);
        const bits = await window.crypto.subtle.deriveBits({{ name: "PBKDF2", salt, iterations: iters, hash: "SHA-256" }}, key, expected.length * 8);
        const actual = new Uint8Array(bits);
        if (actual.length !== expected.length) return false;
        let diff = 0;
        for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
        return diff === 0;
      }}

      function unlockProfile(profileId) {{
        try {{ sessionStorage.setItem(UNLOCK_KEY, profileId); }} catch (_) {{}}
        if (window.ProfileStore && typeof window.ProfileStore.switchProfile === "function") {{
          window.ProfileStore.switchProfile(profileId);
        }}
        if (gate) gate.hidden = true;
        if (pwForm) pwForm.hidden = true;
        if (addForm) addForm.hidden = true;
        renderMuseStrip();
      }}

      function renderGateProfiles() {{
        if (!grid || !window.ProfileStore) return;
        grid.hidden = false;
        pwForm.hidden = true;
        addForm.hidden = true;
        grid.textContent = "";
        const profiles = window.ProfileStore.listProfiles();
        profiles.forEach((p) => {{
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ht-pg-prof";
          btn.setAttribute("data-gate-profile", p.id);
          const av = document.createElement("span");
          av.className = "ht-pg-avatar";
          av.style.background = p.avatarColor || "#e66c49";
          av.textContent = p.avatarInitials || (p.name || "U").slice(0, 1).toUpperCase();
          const nm = document.createElement("span");
          nm.className = "ht-pg-name";
          nm.textContent = p.name;
          btn.appendChild(av);
          btn.appendChild(nm);
          if (getStoredHash(p.id)) {{
            const lk = document.createElement("span");
            lk.className = "ht-pg-lock";
            lk.textContent = "Password protected";
            btn.appendChild(lk);
          }}
          btn.addEventListener("click", () => {{
            if (getStoredHash(p.id)) {{
              pendingProfile = p;
              grid.hidden = true;
              pwForm.hidden = false;
              pwErr.hidden = true;
              pwInput.value = "";
              pwLabel.textContent = "Password for " + p.name;
              pwInput.focus();
            }} else {{
              unlockProfile(p.id);
            }}
          }});
          grid.appendChild(btn);
        }});
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "ht-pg-prof ht-pg-add";
        addBtn.id = "ht-pg-add-btn";
        addBtn.innerHTML = '<span class="ht-pg-avatar" style="background: var(--bg-elevated); color: var(--ink-primary); border: 1px dashed var(--line-strong);">+</span><span class="ht-pg-name">Add Profile</span>';
        addBtn.addEventListener("click", () => {{
          grid.hidden = true;
          addForm.hidden = false;
          addErr.hidden = true;
          addName.value = "";
          addPw.value = "";
          addName.focus();
        }});
        grid.appendChild(addBtn);
      }}

      function openGate() {{
        if (!gate) return;
        gate.hidden = false;
        renderGateProfiles();
      }}

      window.htProfileGate = {{
        open: openGate,
        lock: function () {{
          try {{ sessionStorage.removeItem(UNLOCK_KEY); }} catch (_) {{}}
          openGate();
        }},
        setPassword: async function (profileId, newPassword) {{
          const map = readHashes();
          if (!newPassword) {{
            map[profileId] = "";
          }} else {{
            map[profileId] = await hashPassword(String(newPassword));
          }}
          writeHashes(map);
          return true;
        }},
        hasPassword: function (profileId) {{
          return Boolean(getStoredHash(profileId));
        }},
      }};

      if (pwCancel) pwCancel.addEventListener("click", renderGateProfiles);
      if (addCancel) addCancel.addEventListener("click", renderGateProfiles);

      if (pwForm) pwForm.addEventListener("submit", async (e) => {{
        e.preventDefault();
        if (!pendingProfile) return;
        const ok = await verifyPassword(pwInput.value, getStoredHash(pendingProfile.id));
        if (!ok) {{
          pwErr.textContent = "Wrong password";
          pwErr.hidden = false;
          pwInput.select();
          return;
        }}
        unlockProfile(pendingProfile.id);
      }});

      if (addForm) addForm.addEventListener("submit", async (e) => {{
        e.preventDefault();
        const name = (addName.value || "").trim();
        if (!name) {{
          addErr.textContent = "Enter a profile name";
          addErr.hidden = false;
          return;
        }}
        const created = window.ProfileStore.createProfile({{ name }});
        const rawPw = addPw.value || "";
        if (rawPw) {{
          const map = readHashes();
          map[created.id] = await hashPassword(rawPw);
          writeHashes(map);
        }}
        unlockProfile(created.id);
      }});

      function ensureLockButton() {{
        const bar = document.getElementById("ht-account-bar");
        if (!bar || document.getElementById("ht-lock-profile-btn")) return;
        const lockBtn = document.createElement("button");
        lockBtn.type = "button";
        lockBtn.id = "ht-lock-profile-btn";
        lockBtn.className = "ht-chip";
        lockBtn.textContent = "Lock / Switch";
        lockBtn.style.marginTop = "4px";
        lockBtn.addEventListener("click", () => window.htProfileGate.lock());
        bar.parentNode.insertBefore(lockBtn, bar.nextSibling);
      }}

      function renderMuseStrip() {{
        const host = document.getElementById("section-taste-home");
        const muse = (typeof window.HT_MUSE_DATA === "function") ? window.HT_MUSE_DATA() : null;
        if (!host || !muse || !muse.list.length) return;
        let strip = document.getElementById("ht-muse-discoveries");
        if (!strip) {{
          strip = document.createElement("div");
          strip.id = "ht-muse-discoveries";
          strip.className = "ht-muse-section";
          strip.hidden = true;
          const shell = host.querySelector(".ht-taste-home-shell") || host;
          shell.appendChild(strip);
        }}
        const ratings = muse.ratings || {{}};
        const likes = muse.likes || new Set();
        const hidden = muse.hidden || new Set();
        const catMap = muse.catalog || {{}};
        const likedMovies = [];
        const domLang = {{}};
        const domGenre = {{}};
        const excluded = new Set(hidden);
        Object.keys(ratings).forEach((id) => {{
          const nid = Number(id);
          excluded.add(nid);
          const v = Number(ratings[id] || 0);
          if (v >= 4 && catMap[String(nid)]) {{
            likedMovies.push(catMap[String(nid)]);
          }}
        }});
        likes.forEach((id) => {{
          const nid = Number(id);
          excluded.add(nid);
          if (catMap[String(nid)]) likedMovies.push(catMap[String(nid)]);
        }});
        if (!likedMovies.length) {{ strip.hidden = true; return; }}
        likedMovies.forEach((m) => {{
          const lc = String(m.lang_code || m.original_language || "").toLowerCase();
          if (lc) domLang[lc] = (domLang[lc] || 0) + 1;
          (m.genres || []).forEach((g) => {{ domGenre[g] = (domGenre[g] || 0) + 1; }});
        }});
        const topLang = Object.keys(domLang).sort((a, b) => domLang[b] - domLang[a])[0] || "";
        const topGenre = Object.keys(domGenre).sort((a, b) => domGenre[b] - domGenre[a])[0] || "";
        const anchor = likedMovies[likedMovies.length - 1];
        const anchorMoods = new Set(anchor.moods || []);
        const candidates = muse.list.filter((m) => !excluded.has(Number(m.id)))
          .map((m) => {{
            const lc = String(m.lang_code || m.original_language || "").toLowerCase();
            const genres = m.genres || [];
            const moods = m.moods || [];
            const crossLang = topLang && lc && lc !== topLang ? 1 : 0;
            const crossGenre = topGenre && genres.length && !genres.includes(topGenre) ? 1 : 0;
            const moodBridge = moods.some((md) => anchorMoods.has(md)) ? 1 : 0;
            const quality = Number(m.vote_average || 0) / 10;
            const score = quality * 0.55 + crossLang * 0.35 + crossGenre * 0.35 + moodBridge * 0.45;
            const why = crossLang
              ? "Beyond your usual " + topLang.toUpperCase() + " picks — shares vibe with " + (anchor.title || "your favorites")
              : crossGenre
                ? "Outside your usual " + topGenre + " lane — matched to your taste"
                : "Hidden gem aligned with " + (anchor.title || "your favorites");
            return {{ m, score, why, lc }};
          }})
          .sort((a, b) => b.score - a.score);
        const picks = [];
        const seenLang = {{}};
        for (const c of candidates) {{
          if ((seenLang[c.lc] || 0) >= 2) continue;
          picks.push(c);
          seenLang[c.lc] = (seenLang[c.lc] || 0) + 1;
          if (picks.length >= 4) break;
        }}
        if (!picks.length) {{ strip.hidden = true; return; }}
        strip.hidden = false;
        strip.textContent = "";
        const head = document.createElement("div");
        head.className = "ht-muse-head";
        const h3 = document.createElement("h3");
        h3.textContent = "Muse Discoveries";
        const sub = document.createElement("p");
        sub.className = "ht-muse-sub";
        sub.textContent = "Unexpected picks beyond your usual taste";
        head.appendChild(h3);
        head.appendChild(sub);
        const gridEl = document.createElement("div");
        gridEl.className = "ht-muse-grid";
        picks.forEach((p) => {{
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ht-muse-card";
          const t = document.createElement("span");
          t.className = "ht-muse-title";
          t.textContent = p.m.title || "Untitled";
          const meta = document.createElement("span");
          meta.className = "ht-muse-meta";
          meta.textContent = (p.m.year || "") + " · " + p.lc.toUpperCase() + " · " + Number(p.m.vote_average || 0).toFixed(1);
          const why = document.createElement("span");
          why.className = "ht-muse-why";
          why.textContent = p.why;
          btn.appendChild(t);
          btn.appendChild(meta);
          btn.appendChild(why);
          btn.addEventListener("click", () => {{
            if (muse.open) muse.open(p.m);
          }});
          gridEl.appendChild(btn);
        }});
        strip.appendChild(head);
        strip.appendChild(gridEl);
      }}
      window.renderMuseStrip = renderMuseStrip;

      // Boot gate cleanly on fresh session
      let unlocked = "";
      try {{ unlocked = sessionStorage.getItem(UNLOCK_KEY) || ""; }} catch (_) {{}}
      ensureLockButton();
      if (!unlocked) openGate();
      setTimeout(renderMuseStrip, 450);
    }})();

    // Special rails: Telugu-Dubbed (Malayalam & Tamil) + Underrated Gems (te/ml/ta)
    (function initSpecialRails() {{
      window.__htSubfilterLang = window.__htSubfilterLang || {{}};
      function rankSpecialRail(railId) {{
        const rail = document.getElementById(railId);
        if (!rail) return;
        const viewAll = rail.querySelector(".ht-viewall-card");
        const cards = Array.from(rail.querySelectorAll(".ht-card"));
        if (!cards.length) return;
        let model = null;
        try {{
          if (typeof buildTasteModel === "function") model = buildTasteModel();
        }} catch (_) {{ model = null; }}
        const hasSignals = Boolean(model && model.totalSignals > 0);
        if (!hasSignals) return;
        cards.sort((a, b) => {{
          const idA = Number(a.getAttribute("data-movie-id") || 0);
          const idB = Number(b.getAttribute("data-movie-id") || 0);
          let sA = 0, sB = 0;
          try {{
            if (typeof tasteHomeScore === "function" && typeof CATALOG !== "undefined") {{
              const cA = CATALOG[idA];
              const cB = CATALOG[idB];
              if (cA) sA = tasteHomeScore(cA, model).score || 0;
              if (cB) sB = tasteHomeScore(cB, model).score || 0;
            }}
          }} catch (_) {{}}
          return sB - sA;
        }});
        cards.forEach((c) => rail.insertBefore(c, viewAll || null));
      }}
      function applySpecialSubfilters() {{
        document.querySelectorAll(".ht-subfilter-chip[data-subfilter-rail]").forEach((btn) => {{
          const railId = btn.getAttribute("data-subfilter-rail") || "";
          const key = railId.replace(/^rail-/, "");
          const active = (window.__htSubfilterLang[key] || "ALL") === btn.getAttribute("data-subfilter-lang");
          btn.classList.toggle("is-active", active);
        }});
        ["telugu_dubbed", "underrated_gems"].forEach((key) => {{
          const rail = document.getElementById("rail-" + key);
          if (!rail) return;
          const subLang = window.__htSubfilterLang[key] || "ALL";
          rail.querySelectorAll(".ht-card").forEach((card) => {{
            const cl = (card.getAttribute("data-lang") || "").toLowerCase();
            if (subLang !== "ALL" && cl !== subLang) {{
              card.hidden = true;
            }} else if (typeof applyFilters === "function") {{
              // Let applyFilters enforce family/platform/hidden filters consistently
            }}
          }});
          rankSpecialRail("rail-" + key);
        }});
      }}
      document.addEventListener("click", (e) => {{
        const chip = e.target && e.target.closest ? e.target.closest(".ht-subfilter-chip[data-subfilter-rail]") : null;
        if (!chip) return;
        const railId = chip.getAttribute("data-subfilter-rail") || "";
        const key = railId.replace(/^rail-/, "");
        const lang = chip.getAttribute("data-subfilter-lang") || "ALL";
        window.__htSubfilterLang[key] = lang;
        if (typeof applyFilters === "function") applyFilters();
        applySpecialSubfilters();
        const rail = document.getElementById(railId);
        if (rail) rail.scrollLeft = 0;
      }});
      setTimeout(() => {{
        rankSpecialRail("rail-telugu_dubbed");
        rankSpecialRail("rail-underrated_gems");
      }}, 500);
      window.applySpecialSubfilters = applySpecialSubfilters;
    }})();
  </script>
</body>
</html>
"""


def main() -> None:
    cache_path = Path(__file__).resolve().parent / ".catalog_cache.json"
    render_only = os.getenv("HT_RENDER_ONLY", "").strip() != "" and cache_path.exists()
    if render_only:
        catalog = json.loads(cache_path.read_text(encoding="utf-8"))
        # Global year >= 2000 hygiene when loading .catalog_cache.json
        for _bk in ("fresh_ott", "social_trending", "classics_2000s", "edge_of_seat", "new_arrivals", "genre_expansion", "nov_spotlight"):
            if isinstance(catalog.get(_bk), list):
                catalog[_bk] = filter_modern_releases(catalog[_bk], min_year=MIN_RELEASE_YEAR)
        for _mk, _mv in list((catalog.get("mood_rails") or {}).items()):
            if isinstance(_mv, list):
                catalog["mood_rails"][_mk] = filter_modern_releases(_mv, min_year=MIN_RELEASE_YEAR)
        for _mk, _mv in list((catalog.get("monthly") or {}).items()):
            if isinstance(_mv, list):
                catalog["monthly"][_mk] = filter_modern_releases(_mv, min_year=MIN_RELEASE_YEAR)
        # Re-use the NLI teacher scores already stored on each cached movie so the
        # rails can be re-ranked (spotlight ordering, edge ranking) without a
        # second multi-minute model pass.
        os.environ.setdefault("HT_NLI_MAX", "0")
        finalize_catalog(catalog, ott_seen_state=load_ott_seen_dates())
        print(
            f"render-only: reused {cache_path.name} ({cache_path.stat().st_size // 1024} KB), "
            "rails re-ranked from cached classifier scores"
        )
    else:
        api_key = load_tmdb_key()
        session = _make_session(api_key)
        catalog = build_telugu_catalog(session, api_key)
        catalog, gemini_status = apply_gemini_enrichment(catalog)
        print(gemini_status)
        if os.getenv("HT_VERIFY_LINKS", "1").strip() != "0":
            checked_cnt, pruned_items = verify_and_prune_live_links(catalog, session)
            print(f"live-links: checked={checked_cnt} pruned={len(pruned_items)} {pruned_items[:10]}")
        metrics = finalize_catalog(catalog, persist_ott_seen=True)
        engine = metrics.get("_engine", "rules")
        print(
            f"classifier: engine={engine} telugu_verified={metrics['nov_stats']['telugu_verified']} "
            f"edge_titles={metrics['edge_titles']} spotlight={metrics['spotlight_titles']} "
            f"nli_teacher={metrics.get('teacher', 0)}"
        )
    try:
        cache_path.write_text(json.dumps(catalog, ensure_ascii=False), encoding="utf-8")
        print(f"catalog cache written: {cache_path.name} ({cache_path.stat().st_size // 1024} KB)")
    except (OSError, ValueError) as exc:  # pragma: no cover - cache is best effort
        print(f"catalog cache skipped: {exc}")
    out_env = os.getenv("HT_OUTPUT_PATH", "").strip()
    out_path = Path(out_env) if out_env else (Path(__file__).resolve().parent / "index.html")
    out_path.write_text(render_html(catalog), encoding="utf-8")
    cur_m = catalog["current_month"]
    print(
        f"Generated {out_path} | fresh: {len(catalog['fresh_ott'])} | "
        f"2000s classics: {len(catalog['classics_2000s'])} | "
        f"mood rails: {sum(len(v) for v in catalog['mood_rails'].values())} | "
        f"genre expansion: {len(catalog.get('genre_expansion') or [])} | "
        f"month {cur_m} titles: {len(catalog['monthly'].get(str(cur_m), []))}"
    )
    _gc = catalog.get("genre_counts") or {}
    if _gc:
        _thin = [
            f"{g}:{v.get('total')}(te{v.get('te')}/hi{v.get('hi')}/en{v.get('en')})"
            for g, v in sorted(_gc.items(), key=lambda kv: int(kv[1].get("total") or 0))
        ]
        print("genre counts (total[te/hi/en]): " + ", ".join(_thin))


if __name__ == "__main__":
    main()


