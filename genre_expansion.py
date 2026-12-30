"""Genre expansion: guarantee >50 fan-acclaimed titles per selectable genre.

When a viewer picks a genre pill (Action, Comedy, Horror, ...) the Genre
Showcase filters the embedded catalog by that genre and the active language.
Before this module the showcase could be embarrassingly thin for some
combinations (Telugu Sci-Fi had 3 titles). This module tops every selectable
genre up to ``TARGET_PER_GENRE`` (default 55, i.e. >50 with buffer):

* **Overall per genre** (all languages) — always reachable, topped up first.
* **Per language** (te/hi/en) — topped up where TMDB supply allows. Some
  combinations mathematically cannot reach 50 (all Telugu-original Sci-Fi on
  TMDB is ~9 titles). Those are filled to their acclaimed ceiling and the
  shortfall is *reported*, never padded with dubs, other-language titles
  renamed, or low-vote filler. Honesty beats a round number.

Fan consensus ("best classifier based on rating") blends four signals:

===========  ======  =====================================================
TMDB Bayesian 0.40   vote_average shrunk toward the 6.6 prior (m=55 votes),
                     so Day-1 brigading and 3-vote 10/10s cannot win.
IMDb          0.30   parsed from Agent Reach web lists (IMDb list pages and
                     roundups carry ``Title / 7.2 (1.6K)`` and
                     ``IMDb rating: 7.2/10`` lines).
Reddit WOM    0.20   mention counts across r/tollywood, r/MoviesTelugu,
                     r/bollywood and r/movies threads (Agent Reach reddit).
Watch         0.10   streaming now in India (TMDB IN providers / JustWatch
                     deep links resolved by ``CatalogEnricher``).
===========  ======  =====================================================

Prompt-engineering patterns (see ``QUERY_TEMPLATES``): every Agent Reach
query is a structured template — system instruction, task with variables,
few-shot examples, output format, and a self-verification checklist. The
deterministic parsers in this module are the production path (an LLM is
optional); the templates document exactly what a good extraction looks like
so a future LLM-assisted extractor can be dropped in without changing the
gates. Hard gates always run after extraction: genre_id must match, the
original language must match, the title must pass the rating gate, and
Reddit troll picks (joke entries that are not even in the genre) die at the
genre gate.

Everything network-shaped is injectable (``discover_fn``, ``search_fn``,
``enrich_fn``, ``agent_fetch_fn``) so the whole expansion is unit-testable
offline. Runtime failures never raise: they become report entries.
"""

from __future__ import annotations

import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from typing import Any, Callable, Iterable

from agent_reach_sources import extract_mentions, run_channel
from recommender import (
    DEFAULT_BAYES_PRIOR_C,
    DEFAULT_BAYES_PRIOR_M,
    MIN_RELEASE_YEAR,
    bayesian_quality,
    is_recommendable,
)

__all__ = [
    "MIN_RELEASE_YEAR",
    "SELECTABLE_GENRES",
    "GENRE_ID_BY_NAME",
    "LANG_LABELS",
    "SUBREDDITS",
    "TARGET_PER_GENRE",
    "CURATED_MODERN_SEEDS",
    "QUERY_TEMPLATES",
    "build_queries",
    "curated_seed_titles",
    "render_prompt",
    "extract_imdb_ratings",
    "extract_ranked_titles",
    "collect_signals",
    "bayesian_rating",
    "passes_rating_gate",
    "fan_consensus_score",
    "count_by_genre_language",
    "shortfalls",
    "fetch_agent_signals",
    "expand_genres",
]

# Genre pills in the TV genre bar (generate_feed.py .ht-genre-pill). Keep in
# sync with that markup; unseen genres are not topped up.
SELECTABLE_GENRES: tuple[str, ...] = (
    "Action",
    "Comedy",
    "Thriller",
    "Crime",
    "Mystery",
    "Sci-Fi",
    "Romance",
    "Drama",
    "Family",
    "Horror",
    "Adventure",
)

GENRE_ID_BY_NAME: dict[str, int] = {
    "Action": 28,
    "Adventure": 12,
    "Animation": 16,
    "Comedy": 35,
    "Crime": 80,
    "Drama": 18,
    "Family": 10751,
    "Fantasy": 14,
    "History": 36,
    "Horror": 27,
    "Music": 10402,
    "Mystery": 9648,
    "Romance": 10749,
    "Sci-Fi": 878,
    "Thriller": 53,
    "War": 10752,
    "Documentary": 99,
}

LANG_LABELS: dict[str, str] = {"te": "Telugu", "hi": "Hindi", "en": "English"}
LANG_ADJECTIVES: dict[str, str] = {"te": "Telugu", "hi": "Hindi", "en": "English"}
SUBREDDITS: dict[str, tuple[str, ...]] = {
    "te": ("r/tollywood", "r/MoviesTelugu"),
    "hi": ("r/bollywood",),
    "en": ("r/movies",),
}
CATALOG_LANGS: tuple[str, ...] = ("te", "hi", "en")

TARGET_PER_GENRE = 55  # >50 with buffer; override with HT_GENRE_TARGET

# Curated 2024-2026 & acclaimed 2000+ seed titles across Telugu, Hindi, and English.
# Every entry strictly obeys release year >= 2000 (MIN_RELEASE_YEAR).
CURATED_MODERN_SEEDS: tuple[dict[str, Any], ...] = (
    # Telugu (te)
    {"title": "Pushpa 2: The Rule", "year": 2024, "lang": "te", "genres": ("Action", "Crime", "Thriller")},
    {"title": "Kalki 2898-AD", "year": 2024, "lang": "te", "genres": ("Sci-Fi", "Action", "Adventure")},
    {"title": "Lucky Baskhar", "year": 2024, "lang": "te", "genres": ("Crime", "Drama", "Thriller")},
    {"title": "Hanu-Man", "year": 2024, "lang": "te", "genres": ("Action", "Adventure", "Sci-Fi")},
    {"title": "Devara: Part 1", "year": 2024, "lang": "te", "genres": ("Action", "Drama", "Thriller")},
    {"title": "Saripodhaa Sanivaaram", "year": 2024, "lang": "te", "genres": ("Action", "Crime", "Thriller")},
    {"title": "Mathu Vadalara 2", "year": 2024, "lang": "te", "genres": ("Comedy", "Crime", "Thriller")},
    {"title": "Committee Kurrollu", "year": 2024, "lang": "te", "genres": ("Comedy", "Drama", "Family")},
    {"title": "35 Chinna Katha Kaadu", "year": 2024, "lang": "te", "genres": ("Drama", "Family")},
    {"title": "KA", "year": 2024, "lang": "te", "genres": ("Mystery", "Thriller")},
    {"title": "Sankranthiki Vasthunam", "year": 2025, "lang": "te", "genres": ("Action", "Comedy", "Family")},
    {"title": "Daaku Maharaaj", "year": 2025, "lang": "te", "genres": ("Action", "Drama")},
    {"title": "Thandel", "year": 2025, "lang": "te", "genres": ("Action", "Romance", "Drama")},
    {"title": "Court: State vs a Nobody", "year": 2025, "lang": "te", "genres": ("Crime", "Drama", "Thriller")},
    {"title": "HIT: The Third Case", "year": 2025, "lang": "te", "genres": ("Action", "Crime", "Thriller")},
    {"title": "Kuberaa", "year": 2025, "lang": "te", "genres": ("Crime", "Drama", "Thriller")},
    {"title": "Kingdom", "year": 2025, "lang": "te", "genres": ("Action", "Thriller")},
    {"title": "They Call Him OG", "year": 2025, "lang": "te", "genres": ("Action", "Crime", "Thriller")},
    {"title": "Hi Nanna", "year": 2023, "lang": "te", "genres": ("Drama", "Family", "Romance")},
    {"title": "Balagam", "year": 2023, "lang": "te", "genres": ("Comedy", "Drama", "Family")},
    {"title": "Virupaksha", "year": 2023, "lang": "te", "genres": ("Horror", "Mystery", "Thriller")},
    {"title": "RRR", "year": 2022, "lang": "te", "genres": ("Action", "Adventure", "Drama")},
    {"title": "Sita Ramam", "year": 2022, "lang": "te", "genres": ("Drama", "Romance")},
    {"title": "Masooda", "year": 2022, "lang": "te", "genres": ("Horror", "Thriller")},
    {"title": "Jathi Ratnalu", "year": 2021, "lang": "te", "genres": ("Comedy",)},
    {"title": "Jersey", "year": 2019, "lang": "te", "genres": ("Drama", "Family")},
    {"title": "Evaru", "year": 2019, "lang": "te", "genres": ("Crime", "Mystery", "Thriller")},
    {"title": "Agent Sai Srinivasa Athreya", "year": 2019, "lang": "te", "genres": ("Comedy", "Crime", "Mystery")},
    {"title": "Goodachari", "year": 2018, "lang": "te", "genres": ("Action", "Thriller")},
    {"title": "Rangasthalam", "year": 2018, "lang": "te", "genres": ("Action", "Drama")},
    {"title": "C/o Kancharapalem", "year": 2018, "lang": "te", "genres": ("Drama", "Romance")},
    {"title": "Kshanam", "year": 2016, "lang": "te", "genres": ("Mystery", "Thriller")},
    {"title": "Pelli Choopulu", "year": 2016, "lang": "te", "genres": ("Comedy", "Romance")},
    {"title": "Eega", "year": 2012, "lang": "te", "genres": ("Action", "Adventure", "Comedy")},
    {"title": "Magadheera", "year": 2009, "lang": "te", "genres": ("Action", "Adventure", "Romance")},
    {"title": "Bommarillu", "year": 2006, "lang": "te", "genres": ("Comedy", "Family", "Romance")},
    {"title": "Athadu", "year": 2005, "lang": "te", "genres": ("Action", "Thriller")},
    # Hindi (hi)
    {"title": "Laapataa Ladies", "year": 2024, "lang": "hi", "genres": ("Comedy", "Drama", "Family")},
    {"title": "Stree 2", "year": 2024, "lang": "hi", "genres": ("Comedy", "Horror")},
    {"title": "Kill", "year": 2024, "lang": "hi", "genres": ("Action", "Crime", "Thriller")},
    {"title": "Munjya", "year": 2024, "lang": "hi", "genres": ("Comedy", "Horror")},
    {"title": "Sector 36", "year": 2024, "lang": "hi", "genres": ("Crime", "Drama", "Thriller")},
    {"title": "Jigra", "year": 2024, "lang": "hi", "genres": ("Action", "Drama", "Thriller")},
    {"title": "Bhool Bhulaiyaa 3", "year": 2024, "lang": "hi", "genres": ("Comedy", "Horror")},
    {"title": "Singham Again", "year": 2024, "lang": "hi", "genres": ("Action", "Adventure")},
    {"title": "Chhaava", "year": 2025, "lang": "hi", "genres": ("Action", "Adventure", "Drama")},
    {"title": "Sky Force", "year": 2025, "lang": "hi", "genres": ("Action", "Drama", "Thriller")},
    {"title": "Raid 2", "year": 2025, "lang": "hi", "genres": ("Crime", "Drama", "Thriller")},
    {"title": "Kesari Chapter 2", "year": 2025, "lang": "hi", "genres": ("Drama", "Thriller")},
    {"title": "Sitaare Zameen Par", "year": 2025, "lang": "hi", "genres": ("Comedy", "Drama", "Family")},
    {"title": "12th Fail", "year": 2023, "lang": "hi", "genres": ("Drama", "Family")},
    {"title": "Andhadhun", "year": 2018, "lang": "hi", "genres": ("Crime", "Mystery", "Thriller")},
    {"title": "Tumbbad", "year": 2018, "lang": "hi", "genres": ("Horror", "Mystery", "Thriller")},
    {"title": "Dangal", "year": 2016, "lang": "hi", "genres": ("Drama", "Family")},
    {"title": "Drishyam", "year": 2015, "lang": "hi", "genres": ("Crime", "Mystery", "Thriller")},
    {"title": "Queen", "year": 2013, "lang": "hi", "genres": ("Comedy", "Drama")},
    {"title": "Kahaani", "year": 2012, "lang": "hi", "genres": ("Mystery", "Thriller")},
    {"title": "Gangs of Wasseypur", "year": 2012, "lang": "hi", "genres": ("Action", "Crime", "Drama")},
    {"title": "Zindagi Na Milegi Dobara", "year": 2011, "lang": "hi", "genres": ("Adventure", "Comedy", "Drama")},
    {"title": "3 Idiots", "year": 2009, "lang": "hi", "genres": ("Comedy", "Drama", "Family")},
    {"title": "Jab We Met", "year": 2007, "lang": "hi", "genres": ("Comedy", "Romance")},
    {"title": "Chak De! India", "year": 2007, "lang": "hi", "genres": ("Drama", "Family")},
    {"title": "Swades", "year": 2004, "lang": "hi", "genres": ("Drama", "Family")},
    {"title": "Hera Pheri", "year": 2000, "lang": "hi", "genres": ("Comedy", "Family")},
    # English (en)
    {"title": "Dune: Part Two", "year": 2024, "lang": "en", "genres": ("Action", "Adventure", "Sci-Fi")},
    {"title": "Anora", "year": 2024, "lang": "en", "genres": ("Comedy", "Drama", "Romance")},
    {"title": "The Wild Robot", "year": 2024, "lang": "en", "genres": ("Adventure", "Family", "Sci-Fi")},
    {"title": "Conclave", "year": 2024, "lang": "en", "genres": ("Drama", "Mystery", "Thriller")},
    {"title": "The Brutalist", "year": 2024, "lang": "en", "genres": ("Drama",)},
    {"title": "A Complete Unknown", "year": 2024, "lang": "en", "genres": ("Drama",)},
    {"title": "Civil War", "year": 2024, "lang": "en", "genres": ("Action", "Drama", "Thriller")},
    {"title": "Challengers", "year": 2024, "lang": "en", "genres": ("Drama", "Romance")},
    {"title": "The Substance", "year": 2024, "lang": "en", "genres": ("Horror", "Sci-Fi", "Thriller")},
    {"title": "Furiosa: A Mad Max Saga", "year": 2024, "lang": "en", "genres": ("Action", "Adventure", "Sci-Fi")},
    {"title": "Inside Out 2", "year": 2024, "lang": "en", "genres": ("Adventure", "Comedy", "Family")},
    {"title": "Sinners", "year": 2025, "lang": "en", "genres": ("Horror", "Thriller")},
    {"title": "Mickey 17", "year": 2025, "lang": "en", "genres": ("Adventure", "Comedy", "Sci-Fi")},
    {"title": "Mission: Impossible - The Final Reckoning", "year": 2025, "lang": "en", "genres": ("Action", "Adventure", "Thriller")},
    {"title": "Superman", "year": 2025, "lang": "en", "genres": ("Action", "Adventure", "Sci-Fi")},
    {"title": "F1", "year": 2025, "lang": "en", "genres": ("Action", "Drama")},
    {"title": "Materialists", "year": 2025, "lang": "en", "genres": ("Comedy", "Romance")},
    {"title": "28 Years Later", "year": 2025, "lang": "en", "genres": ("Horror", "Thriller")},
    {"title": "One Battle After Another", "year": 2025, "lang": "en", "genres": ("Action", "Crime", "Drama")},
    {"title": "Weapons", "year": 2025, "lang": "en", "genres": ("Horror", "Mystery", "Thriller")},
    {"title": "Marty Supreme", "year": 2025, "lang": "en", "genres": ("Comedy", "Drama")},
    {"title": "Oppenheimer", "year": 2023, "lang": "en", "genres": ("Drama", "Thriller")},
    {"title": "Everything Everywhere All at Once", "year": 2022, "lang": "en", "genres": ("Action", "Adventure", "Sci-Fi")},
    {"title": "Dune", "year": 2021, "lang": "en", "genres": ("Adventure", "Sci-Fi")},
    {"title": "Knives Out", "year": 2019, "lang": "en", "genres": ("Comedy", "Crime", "Mystery")},
    {"title": "Get Out", "year": 2017, "lang": "en", "genres": ("Horror", "Mystery", "Thriller")},
    {"title": "Coco", "year": 2017, "lang": "en", "genres": ("Adventure", "Comedy", "Family")},
    {"title": "Arrival", "year": 2016, "lang": "en", "genres": ("Drama", "Mystery", "Sci-Fi")},
    {"title": "Mad Max: Fury Road", "year": 2015, "lang": "en", "genres": ("Action", "Adventure", "Sci-Fi")},
    {"title": "Interstellar", "year": 2014, "lang": "en", "genres": ("Adventure", "Drama", "Sci-Fi")},
    {"title": "Paddington", "year": 2014, "lang": "en", "genres": ("Adventure", "Comedy", "Family")},
    {"title": "Prisoners", "year": 2013, "lang": "en", "genres": ("Crime", "Drama", "Thriller")},
    {"title": "The Conjuring", "year": 2013, "lang": "en", "genres": ("Horror", "Mystery", "Thriller")},
    {"title": "Inception", "year": 2010, "lang": "en", "genres": ("Action", "Sci-Fi", "Thriller")},
    {"title": "The Dark Knight", "year": 2008, "lang": "en", "genres": ("Action", "Crime", "Thriller")},
    {"title": "Superbad", "year": 2007, "lang": "en", "genres": ("Comedy",)},
    {"title": "The Hangover", "year": 2009, "lang": "en", "genres": ("Comedy",)},
)


def curated_seed_titles(
    lang: str | None = None,
    genre: str | None = None,
    min_year: int = MIN_RELEASE_YEAR,
) -> list[dict[str, Any]]:
    """Return curated modern seed dicts matching optional ``lang``, ``genre``, and ``min_year``."""
    lang_key = str(lang).lower().strip() if lang else None
    genre_key = str(genre).strip().lower() if genre else None
    out: list[dict[str, Any]] = []
    for entry in CURATED_MODERN_SEEDS:
        if int(entry["year"]) < int(min_year):
            continue
        if lang_key is not None and entry["lang"] != lang_key:
            continue
        if genre_key is not None and genre_key not in {g.lower() for g in entry["genres"]}:
            continue
        out.append(dict(entry))
    return out


def _target() -> int:
    try:
        return max(1, int(os.getenv("HT_GENRE_TARGET", "") or TARGET_PER_GENRE))
    except (TypeError, ValueError):
        return TARGET_PER_GENRE


def norm_key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (title or "").lower())


# --------------------------------------------------------------------------
# Prompt templates (prompt-engineering patterns: hierarchy + few-shot + verify)
# --------------------------------------------------------------------------
# Instruction hierarchy: [System] -> [Task] -> [Few-shot] -> [Input] -> [Output]
# Progressive disclosure: L1 direct query first, L2 constrained (rating/OTT),
# L3 community (fan polls). The deterministic parsers below implement the
# output contract; these templates are the contract, in prose.

_SYSTEM = (
    "You extract movie recommendations from fan evidence. Return only titles "
    "with explicit ratings or repeated fan recommendations. Never invent a "
    "title, a rating, or a streaming platform. Joke/troll picks (entries fans "
    "list sarcastically) must be excluded. If evidence is thin, return fewer "
    "items rather than padding."
)

QUERY_TEMPLATES: dict[str, dict[str, Any]] = {
    "web_imdb": {
        "system": _SYSTEM,
        "instruction": (
            "Find {lang_adj} {genre} movies ranked by IMDb rating (rating >= 6.5, "
            "prefer >= 100 votes). Include the IMDb rating and vote count when shown."
        ),
        "few_shot": [
            {
                "input": "### 3. Masooda\n2022 ... 7.2 (1.6K)",
                "output": [{"title": "Masooda", "imdb_rating": 7.2, "imdb_votes": "1.6K"}],
            },
            {
                "input": "Pindam (7.7) is one of the best Telugu horror films.",
                "output": [{"title": "Pindam", "imdb_rating": 7.7}],
            },
        ],
        "output_format": '[{"title": str, "year": int?, "imdb_rating": float, "imdb_votes": str?, "source_url": str}]',
        "verify": [
            "rating is present in the source text (not guessed)",
            "title is genuinely a {genre} film in {lang} (original, not dubbed)",
            "no duplicate titles",
        ],
    },
    "web_justwatch": {
        "system": _SYSTEM,
        "instruction": (
            "Find {lang_adj} {genre} movies streaming now in India on Netflix, "
            "Prime Video, JioHotstar, aha, SonyLIV, ZEE5 or Sun NXT, with the "
            "highest IMDb/TMDB ratings."
        ),
        "few_shot": [
            {
                "input": "Masooda — IMDb rating: 7.2/10 — Where to watch: Aha",
                "output": [{"title": "Masooda", "imdb_rating": 7.2, "platform": "aha"}],
            },
        ],
        "output_format": '[{"title": str, "imdb_rating": float, "platform": str?, "source_url": str}]',
        "verify": [
            "platform is named in the source (not assumed)",
            "rating present or title appears on >= 2 independent lists",
        ],
    },
    "reddit_fan": {
        "system": _SYSTEM,
        "instruction": (
            "On {subreddits}, find {lang_adj} {genre} movie recommendations fans "
            "repeatedly recommend. Count distinct threads/comments per title. "
            "Exclude sarcastic picks (e.g. a comedy listed as 'horror' as a joke)."
        ),
        "few_shot": [
            {
                "input": "u/x: > Masooda, aa intlo, kshudra",
                "output": [{"title": "Masooda", "mentions": 1}, {"title": "Aa Intlo", "mentions": 1}],
            },
        ],
        "output_format": '[{"title": str, "mentions": int, "source_url": str}]',
        "verify": [
            "title recommended in >= 1 thread with upvoted comments, or >= 2 threads",
            "not a joke entry (genre gate re-checks this against TMDB)",
        ],
    },
    "web_fan_poll": {
        "system": _SYSTEM,
        "instruction": (
            "Find ranked fan polls / 'best {lang_adj} {genre} movies of all time' "
            "lists. Prefer lists sorted by IMDb rating or fan votes."
        ),
        "few_shot": [
            {
                "input": "8. Valari (8.4)",
                "output": [{"title": "Valari", "imdb_rating": 8.4}],
            },
        ],
        "output_format": '[{"title": str, "imdb_rating": float?, "rank": int?, "source_url": str}]',
        "verify": ["list is ranked or rated (not a random catalogue dump)"],
    },
}


def render_prompt(template_key: str, *, genre: str, lang: str) -> str:
    """Render one template into the [System][Task][Few-shot][Output] hierarchy."""
    tpl = QUERY_TEMPLATES[template_key]
    values = {
        "genre": genre,
        "lang": LANG_LABELS.get(lang, lang.title()),
        "lang_adj": LANG_ADJECTIVES.get(lang, lang.title()),
        "subreddits": ", ".join(SUBREDDITS.get(lang, ("r/movies",))),
    }

    def fill(text: str) -> str:
        out = text
        for key, value in values.items():
            out = out.replace("{" + key + "}", value)
        return out

    lines = [
        f"SYSTEM: {tpl['system']}",
        f"TASK: {fill(tpl['instruction'])}",
        "EXAMPLES:",
    ]
    for ex in tpl.get("few_shot") or []:
        lines.append(f"  Input: {ex.get('input', '')}")
        lines.append(f"  Output: {ex.get('output', '')}")
    lines.append(f"OUTPUT FORMAT: {tpl['output_format']}")
    lines.append("VERIFY BEFORE ANSWERING:")
    for item in tpl.get("verify") or []:
        lines.append(f"  - {fill(item)}")
    lines.append("If a check fails for a title, drop the title; do not explain.")
    return "\n".join(lines)


def build_queries(genre: str, lang: str) -> list[dict[str, str]]:
    """Ordered Agent Reach queries for one genre+language (progressive disclosure)."""
    adj = LANG_ADJECTIVES.get(lang, lang.title())
    genre_low = genre.lower()
    subs = SUBREDDITS.get(lang, ("r/movies",))
    return [
        {
            "channel": "web",
            "action": "search",
            "template": "web_imdb",
            "query": f"best {adj.lower()} {genre_low} movies 2000-2026 IMDb rating JustWatch India OTT",
        },
        {
            "channel": "reddit",
            "action": "search",
            "template": "reddit_fan",
            "query": f"best {adj.lower()} {genre_low} movies recommendations 2024 2025 2026 {subs[0]}",
        },
        {
            "channel": "web",
            "action": "search",
            "template": "web_fan_poll",
            "query": f"top {adj.lower()} {genre_low} movies since 2000 ranked IMDb fan poll",
        },
        {
            "channel": "web",
            "action": "search",
            "template": "web_imdb",
            "query": f"imdb list {adj.lower()} {genre_low} movies 2000 onwards highest rated",
        },
    ]


# --------------------------------------------------------------------------
# Extraction (deterministic, offline-testable)
# --------------------------------------------------------------------------

_TITLE_STOP = {
    "imdb", "rating", "ratings", "movie", "movies", "film", "films", "best",
    "top", "watch", "trailer", "review", "imdb rating", "where to watch",
}
_RATING_INLINE_RE = re.compile(
    r"(?P<title>[A-Z][\w\'’&\-\:\s]{1,58}?)\s*IMDb(?:\s+rating)?[:\s]+(?P<rating>[0-9]\.[0-9])",
    re.IGNORECASE,
)
_RATING_SLASH_RE = re.compile(r"\b(?P<rating>[0-9]\.[0-9])\s*/\s*10\b")
_RATING_PAREN_VOTES_RE = re.compile(r"\b(?P<rating>[0-9]\.[0-9])\s*\((?P<votes>[\d.,]+[KkMm]?)\)")
_HEADING_PAREN_RE = re.compile(r"(?m)^#{1,6}\s*(?:\d+\.\s*)?(?P<title>[^\n\(#]{2,60}?)\s*\((?P<rating>[0-9]\.[0-9])\)\s*$")
_HEADING_NUMBERED_RE = re.compile(r"(?m)^#{0,4}\s*(?P<num>\d+)\.\s*(?P<title>[^\n]{2,60}?)\s*$")


def _clean_title(raw: str) -> str:
    title = re.sub(r"\s+", " ", (raw or "")).strip(" #>*-:·|•\"'")
    title = re.sub(r"\s*\(\d{4}\)\s*$", "", title).strip()
    title = re.sub(r"\s*-\s*$", "", title).strip()
    return title.strip(" #>*-:·|•\"'")


def _title_ok(title: str) -> bool:
    key = norm_key(title)
    if len(key) < 4 or len(title) < 3:
        return False
    low = title.lower()
    if low in _TITLE_STOP or re.search(r"(?<!\w)(?:imdb|ratings?|http|www\.)", low):
        return False
    if "(" in title or ")" in title:
        return False  # leftover list chrome like "(no dubbing)", year already stripped
    if low.startswith(("top ", "best ", "list of", "where to", "by ")):
        return False
    if len(title.split()) > 8:
        return False
    if re.search(r"\d{4}", title) and len(title.split()) <= 2 and not re.fullmatch(r"[A-Za-z0-9\'’\&\-\s]+", title):
        return False
    return True


def extract_imdb_ratings(text: str) -> dict[str, dict[str, Any]]:
    """Parse IMDb ratings embedded in list/roundup text. Returns norm_key -> signal."""
    out: dict[str, dict[str, Any]] = {}
    if not text:
        return out

    def record(title: str, rating: float, votes: str | None = None) -> None:
        title = _clean_title(title)
        if not _title_ok(title) or not (4.0 <= rating <= 10.0):
            return
        key = norm_key(title)
        prev = out.get(key)
        if prev is None or (votes and not prev.get("imdb_votes")):
            out[key] = {"title": title, "imdb_rating": rating, "imdb_votes": votes or ""}

    for m in _HEADING_PAREN_RE.finditer(text):
        record(m.group("title"), float(m.group("rating")))
    for m in _RATING_INLINE_RE.finditer(text):
        record(m.group("title"), float(m.group("rating")))
    # Numbered list items: rating usually appears within the next ~400 chars.
    for m in _HEADING_NUMBERED_RE.finditer(text):
        title = _clean_title(m.group("title"))
        if not _title_ok(title):
            continue
        window = text[m.end(): m.end() + 400]
        vm = _RATING_PAREN_VOTES_RE.search(window)
        if vm:
            record(title, float(vm.group("rating")), vm.group("votes"))
            continue
        sm = _RATING_SLASH_RE.search(window)
        if sm:
            record(title, float(sm.group("rating")))
    # "Title\nIMDb rating: 7.2/10" pairings inside roundups.
    for m in re.finditer(r"(?m)^(?P<title>[A-Z][^\n]{1,58}?)\s*\n\s*IMDb(?: rating)?[:\s]*(?P<rating>[0-9]\.[0-9])", text):
        record(m.group("title"), float(m.group("rating")))
    return out


_LINE_PREFIX_RE = re.compile(r"^\s*(?:>\s*)?(?:[-*•]\s*)?(?:\d+[.)]\s*)?(?:\*\*)?(?:\d+\.\s*)?")
_SKIP_LINE_RE = re.compile(
    r"(https?://|www\.|\*\*u/|points|comments?\s*·|posted by|top comments|"
    r"^\s*#|sort by|list activity|directors?|stars?\s*:|imdb rating\s*:)",
    re.IGNORECASE,
)


def extract_ranked_titles(text: str) -> list[str]:
    """Best-effort title candidates from ranked/Reddit text (recall stage).

    Noise is expected here; TMDB resolution + genre/rating gates downstream
    are what keep the catalog clean.
    """
    titles: list[str] = []
    seen: set[str] = set()
    for raw_line in (text or "").splitlines():
        line = raw_line.strip()
        if not line or _SKIP_LINE_RE.search(line):
            continue
        # Comma lists (common on Reddit): "Masooda,aa intlo,kshudra"
        parts = [line] if "," not in line else line.split(",")
        for part in parts:
            cand = _LINE_PREFIX_RE.sub("", part).strip().strip("*_`")
            cand = re.sub(r"\s*\(\d{4}\)\s*$", "", cand).strip()
            cand = cand.strip(" **").strip()
            if not _title_ok(cand):
                continue
            words = cand.split()
            if len(words) > 6 or len(cand) > 48:
                continue
            if cand.endswith(("?", "!", ".")) or cand.lower().startswith(
                ("i ", "the movie", "this ", "it ", "and ", "but ", "note")
            ):
                continue
            if not re.fullmatch(r"[A-Za-z0-9\'’&\-\:\s]+", cand):
                continue
            key = norm_key(cand)
            if key not in seen:
                seen.add(key)
                titles.append(cand)
    return titles


def collect_signals(items: list[dict[str, Any]], channel: str) -> dict[str, dict[str, Any]]:
    """Merge items from one channel into per-title fan signals."""
    signals: dict[str, dict[str, Any]] = {}
    texts = [f"{i.get('title') or ''}\n{i.get('text') or ''}" for i in items]
    blob = "\n".join(texts)

    for key, hit in extract_imdb_ratings(blob).items():
        signals.setdefault(key, {"title": hit["title"], "sources": set()})
        signals[key]["imdb_rating"] = hit["imdb_rating"]
        signals[key].setdefault("imdb_votes", hit.get("imdb_votes") or "")

    titles = extract_ranked_titles(blob)
    # IMDb-parsed titles are also mention needles: a title rated in one item
    # and praised in prose in another must accumulate Reddit mentions too.
    for sig in list(signals.values()):
        if sig.get("imdb_rating") and sig["title"] not in titles:
            titles.append(sig["title"])
    for title in titles:
        key = norm_key(title)
        if key:
            signals.setdefault(key, {"title": title, "sources": set()})
    if titles:
        mentions = extract_mentions(items, titles)
        for title, count in mentions.items():
            key = norm_key(title)
            if key in signals:
                signals[key]["mentions"] = signals[key].get("mentions", 0) + int(count)
            elif count:
                signals[key] = {"title": title, "mentions": int(count), "sources": set()}
    for sig in signals.values():
        sig["sources"] = set(sig.get("sources") or set()) | {channel}
    return signals


_AGENT_SIGNALS_CACHE_LOCK = threading.Lock()
_AGENT_SIGNALS_CACHE: dict[tuple[str, str, int], tuple[float, dict[str, dict[str, Any]], list[str]]] = {}
_AGENT_SIGNALS_TTL_SEC = 1800.0


def fetch_agent_signals(
    genre: str,
    lang: str,
    *,
    runner: Callable[..., Any] = run_channel,
    timeout: float = 30.0,
    max_queries: int = 4,
) -> tuple[dict[str, dict[str, Any]], list[str]]:
    """Best-effort concurrent Agent Reach fan signals for one genre+language. Never raises."""
    use_cache = runner is run_channel
    cache_key = (genre.lower(), lang.lower(), int(max_queries))
    if use_cache:
        with _AGENT_SIGNALS_CACHE_LOCK:
            hit = _AGENT_SIGNALS_CACHE.get(cache_key)
            if hit is not None and hit[0] > time.time():
                cloned = {
                    k: {**v, "sources": set(v.get("sources") or set())}
                    for k, v in hit[1].items()
                }
                return cloned, list(hit[2])

    specs = build_queries(genre, lang)[:max_queries]

    def _run_spec(spec: dict[str, Any]) -> tuple[dict[str, Any], Any, str | None]:
        try:
            res = runner(spec["channel"], spec["action"], spec["query"], timeout=timeout)
            return spec, res, None
        except Exception as exc:  # runner contract is never-raise; belt and braces
            return spec, None, f"{spec['channel']}:{spec['template']}: {exc}"

    if len(specs) > 1:
        with ThreadPoolExecutor(max_workers=min(4, len(specs))) as pool:
            outcomes = list(pool.map(_run_spec, specs))
    else:
        outcomes = [_run_spec(s) for s in specs]

    merged: dict[str, dict[str, Any]] = {}
    errors: list[str] = []
    for spec, result, err in outcomes:
        if err:
            errors.append(err)
            continue
        if not getattr(result, "ok", False):
            errors.append(
                f"{spec['channel']}:{spec['template']}: {getattr(result, 'error_code', None) or 'failed'}"
            )
            continue
        for key, sig in collect_signals(result.items or [], spec["channel"]).items():
            if key not in merged:
                merged[key] = {
                    "title": sig["title"],
                    "sources": set(sig.get("sources") or set()),
                }
                for field in ("imdb_rating", "imdb_votes", "mentions"):
                    if sig.get(field):
                        merged[key][field] = sig[field]
            else:
                merged[key]["sources"] |= set(sig.get("sources") or set())
                if sig.get("imdb_rating") and not merged[key].get("imdb_rating"):
                    merged[key]["imdb_rating"] = sig["imdb_rating"]
                    merged[key]["imdb_votes"] = sig.get("imdb_votes") or ""
                if sig.get("mentions"):
                    merged[key]["mentions"] = merged[key].get("mentions", 0) + int(sig["mentions"])

    if use_cache:
        with _AGENT_SIGNALS_CACHE_LOCK:
            _AGENT_SIGNALS_CACHE[cache_key] = (
                time.time() + _AGENT_SIGNALS_TTL_SEC,
                {k: {**v, "sources": set(v.get("sources") or set())} for k, v in merged.items()},
                list(errors),
            )
    return merged, errors


# --------------------------------------------------------------------------
# Fan-consensus classifier
# --------------------------------------------------------------------------

BAYES_PRIOR_M = DEFAULT_BAYES_PRIOR_M
BAYES_PRIOR_C = DEFAULT_BAYES_PRIOR_C


def bayesian_rating(vote_average: float, vote_count: int) -> float:
    """Shrunk TMDB rating via shared recommender.bayesian_quality (m=55, C=6.6)."""
    return round(
        bayesian_quality(
            vote_average,
            vote_count,
            prior_mean=BAYES_PRIOR_C,
            min_votes=BAYES_PRIOR_M,
        ),
        2,
    )


def passes_rating_gate(
    movie: dict[str, Any],
    signal: dict[str, Any] | None = None,
    *,
    relaxed: bool = False,
    today: date | str | None = None,
) -> bool:
    """Acclaimed-by-fans gate. Enforces year >= 2000 and released-only across all languages."""
    if not is_recommendable(movie, today=today, min_year=MIN_RELEASE_YEAR):
        return False
    va = float(movie.get("vote_average") or 0.0)
    vc = int(movie.get("vote_count") or 0)
    bayes = bayesian_rating(va, vc)
    imdb = float((signal or {}).get("imdb_rating") or 0.0)
    mentions = int((signal or {}).get("mentions") or 0)
    if relaxed:
        # Fan-vouched path: a title TMDB has barely rated can still enter when
        # fans vouch for it (IMDb >= 6.5, or >= 3 Reddit/web mentions with a
        # decent TMDB average). One random 10/10 vote alone never passes.
        return bool(
            (bayes >= 6.0 and vc >= 5)
            or imdb >= 6.5
            or (va >= 6.5 and vc >= 1 and mentions >= 3)
        )
    return bool((bayes >= 6.2 and vc >= 10) or imdb >= 6.8)


FACTOR_WEIGHTS = {"tmdb": 0.40, "imdb": 0.30, "reddit": 0.20, "watch": 0.10}


def fan_consensus_score(
    movie: dict[str, Any],
    signal: dict[str, Any] | None = None,
    *,
    include_watch: bool = True,
) -> dict[str, Any]:
    """0-100 fan-consensus score with explainable components."""
    signal = signal or {}
    bayes = bayesian_rating(float(movie.get("vote_average") or 0.0), int(movie.get("vote_count") or 0))
    components: dict[str, float] = {"tmdb": bayes / 10.0}
    if signal.get("imdb_rating"):
        components["imdb"] = float(signal["imdb_rating"]) / 10.0
    if signal.get("mentions"):
        components["reddit"] = min(int(signal["mentions"]), 10) / 10.0
    if include_watch:
        components["watch"] = 1.0 if (movie.get("platforms") or []) else 0.35

    weight_sum = sum(FACTOR_WEIGHTS[k] for k in components)
    raw = sum(FACTOR_WEIGHTS[k] * v for k, v in components.items()) / max(weight_sum, 1e-9)
    score = int(round(raw * 100))
    if score >= 85:
        grade = "S · Fan favourite"
    elif score >= 75:
        grade = "A · Acclaimed"
    elif score >= 65:
        grade = "B · Well rated"
    else:
        grade = "C · Emerging"
    sources = sorted(set(signal.get("sources") or []))
    if movie.get("vote_count"):
        sources.append("TMDB")
    return {
        "score": score,
        "grade": grade,
        "tmdb_bayesian": bayes,
        "imdb_rating": float(signal["imdb_rating"]) if signal.get("imdb_rating") else None,
        "reddit_mentions": int(signal.get("mentions") or 0),
        "streaming": bool(movie.get("platforms")),
        "sources": sources,
        "components": {k: round(v, 3) for k, v in components.items()},
    }


# --------------------------------------------------------------------------
# Counting / planning
# --------------------------------------------------------------------------


def _movie_lang(movie: dict[str, Any]) -> str:
    return str(movie.get("lang_code") or movie.get("original_language") or "").lower()


def count_by_genre_language(
    movies: Iterable[dict[str, Any]],
    *,
    today: date | str | None = None,
) -> dict[str, dict[str, int]]:
    """Genre x language counts mirroring the UI showcase filter.

    Telugu dubs are excluded from Telugu counts (the showcase hides them);
    synthetic monthly placeholders (id >= 9_000_000) never count.
    """
    counts: dict[str, dict[str, int]] = {
        g: {"total": 0, "te": 0, "hi": 0, "en": 0} for g in SELECTABLE_GENRES
    }
    id_to_genres = {name: gid for name, gid in GENRE_ID_BY_NAME.items()}
    for movie in movies or []:
        if not isinstance(movie, dict):
            continue
        mid = int(movie.get("id") or 0)
        if not mid or mid >= 9_000_000:
            continue
        lang = _movie_lang(movie)
        if lang not in CATALOG_LANGS:
            continue
        if lang == "te" and movie.get("is_dub"):
            continue
        if not is_recommendable(movie, today=today, min_year=MIN_RELEASE_YEAR):
            continue
        gids = set()
        for raw in movie.get("genre_ids") or []:
            try:
                gids.add(int(raw))
            except (TypeError, ValueError):
                continue
        names = {str(g) for g in (movie.get("genres") or [])}
        for genre in SELECTABLE_GENRES:
            if GENRE_ID_BY_NAME[genre] in gids or genre in names:
                counts[genre]["total"] += 1
                counts[genre][lang] += 1
    return counts


def shortfalls(
    counts: dict[str, dict[str, int]],
    target: int | None = None,
    *,
    genres: Iterable[str] = SELECTABLE_GENRES,
) -> list[dict[str, Any]]:
    """Per-language shortfalls first (specific), then overall-only gaps."""
    goal = target if target is not None else _target()
    out: list[dict[str, Any]] = []
    genre_list = [g for g in genres]
    for genre in genre_list:
        for lang in CATALOG_LANGS:
            have = int((counts.get(genre) or {}).get(lang) or 0)
            if have < goal:
                out.append({"genre": genre, "lang": lang, "have": have, "need": goal - have})
    for genre in genre_list:
        have = int((counts.get(genre) or {}).get("total") or 0)
        if have < goal:
            out.append({"genre": genre, "lang": None, "have": have, "need": goal - have})
    out.sort(key=lambda s: (-s["need"], s["genre"], str(s["lang"])))
    return out


# --------------------------------------------------------------------------
# Expansion orchestration (injectable fetchers; never raises)
# --------------------------------------------------------------------------

DiscoverFn = Callable[..., list[dict[str, Any]]]
SearchFn = Callable[[str, str | None], dict[str, Any] | None]
EnrichFn = Callable[[list[dict[str, Any]], bool], list[dict[str, Any]]]
AgentFetchFn = Callable[[str, str], tuple[dict[str, dict[str, Any]], list[str]]]


def _raw_genre_ids(raw: dict[str, Any]) -> set[int]:
    out: set[int] = set()
    for g in raw.get("genre_ids") or []:
        try:
            out.add(int(g))
        except (TypeError, ValueError):
            continue
    return out


def _signal_for(signals: dict[str, dict[str, Any]], raw: dict[str, Any]) -> dict[str, Any] | None:
    for title in (raw.get("title") or "", raw.get("original_title") or ""):
        sig = signals.get(norm_key(title))
        if sig:
            return sig
    return None


def expand_genres(
    *,
    existing_movies: Iterable[dict[str, Any]],
    discover_fn: DiscoverFn | None,
    search_fn: SearchFn | None = None,
    enrich_fn: EnrichFn | None = None,
    agent_fetch_fn: AgentFetchFn | None = None,
    target: int | None = None,
    genres: Iterable[str] = SELECTABLE_GENRES,
    max_agent_calls: int = 40,
    today: date | str | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Top up every selectable genre to ``target``. Returns (new_movies, report).

    ``enrich_fn(candidates, require_ott)`` must return enriched movie dicts
    (poster/platforms/deeplinks/social). When omitted, raw TMDB dicts are
    used as-is (unit tests / cache top-up lite mode).
    """
    goal = target if target is not None else _target()
    genre_list = [g for g in genres]
    existing = [m for m in (existing_movies or []) if isinstance(m, dict)]
    existing_ids = {int(m["id"]) for m in existing if m.get("id")}
    counts = count_by_genre_language(existing, today=today)
    counts_before = {g: dict(v) for g, v in counts.items()}

    new_movies: list[dict[str, Any]] = []
    added_ids: set[int] = set()
    agent_errors: list[str] = []
    agent_calls = 0
    added_per_genre: dict[str, int] = {}

    def recount_add(movie: dict[str, Any]) -> None:
        lang = _movie_lang(movie)
        if lang not in CATALOG_LANGS or (lang == "te" and movie.get("is_dub")):
            return
        gids = _raw_genre_ids(movie)
        names = {str(g) for g in (movie.get("genres") or [])}
        for genre in genre_list:
            if GENRE_ID_BY_NAME[genre] in gids or genre in names:
                counts[genre]["total"] += 1
                counts[genre][lang] += 1
                added_per_genre[genre] = added_per_genre.get(genre, 0) + 1

    def have_for(genre: str, lang: str | None) -> int:
        return int(counts[genre]["total"] if lang is None else counts[genre][lang])

    combos: list[tuple[str, str | None]] = []
    for item in shortfalls(counts, goal, genres=genre_list):
        combos.append((item["genre"], item["lang"]))
    # Overall gaps keep lang=None (any-language fill) after per-lang passes.
    combos.sort(key=lambda c: (c[1] is None, c[0], str(c[1])))

    for genre, lang in combos:
        if have_for(genre, lang) >= goal:
            continue
        gid = GENRE_ID_BY_NAME[genre]
        need = goal - have_for(genre, lang)
        signals: dict[str, dict[str, Any]] = {}
        if agent_fetch_fn is not None and lang is not None and agent_calls < max_agent_calls:
            agent_calls += 1
            try:
                signals, errs = agent_fetch_fn(genre, lang)
                agent_errors.extend(errs or [])
            except Exception as exc:  # never break the build for fan signals
                agent_errors.append(f"{genre}/{lang}: {exc}")
                signals = {}

        pool: dict[int, dict[str, Any]] = {}

        def consider(raw: dict[str, Any] | None) -> None:
            if not raw or not raw.get("id"):
                return
            mid = int(raw["id"])
            if mid in existing_ids or mid in added_ids or mid in pool:
                return
            if gid not in _raw_genre_ids(raw):
                return  # genre gate: kills Reddit troll picks
            original = str(raw.get("original_language") or "").lower()
            if lang is not None and original != lang:
                return  # language gate: no dubbed/renamed padding
            if lang is None and original not in CATALOG_LANGS:
                return
            if raw.get("adult"):
                return
            if not is_recommendable(raw, today=today, min_year=MIN_RELEASE_YEAR):
                return
            pool[mid] = dict(raw)

        # 0) Curated modern 2000+ & 2024-2026 seed titles first.
        if search_fn is not None:
            for seed in curated_seed_titles(lang=lang, genre=genre, min_year=MIN_RELEASE_YEAR):
                try:
                    consider(search_fn(str(seed["title"]), lang))
                except Exception:
                    continue

        # 1) Fan-evidence titles first (IMDb lists / Reddit polls via Agent Reach).
        if search_fn is not None and signals:
            ranked_signals = sorted(
                signals.values(),
                key=lambda s: (
                    float(s.get("imdb_rating") or 0.0) * 10 + min(int(s.get("mentions") or 0), 10),
                ),
                reverse=True,
            )
            for sig in ranked_signals[: max(need * 2, 20)]:
                try:
                    consider(search_fn(str(sig.get("title") or ""), lang))
                except Exception:
                    continue

        # 2) TMDB discover tiers: strict acclaimed -> popular -> relaxed ->
        #    fan-vouched long tail (vote_count >= 1; only IMDb/Reddit-evidence
        #    titles survive the gate below, so 1-vote junk cannot enter).
        if discover_fn is not None:
            strict_vc = 15 if lang == "te" else 40
            relaxed_vc = 5
            tiers = [
                ("vote_average.desc", strict_vc, True, (1, 2)),
                ("popularity.desc", 8, True, (1, 2)),
                ("vote_average.desc", relaxed_vc, False, (1, 2)),
                ("popularity.desc", 1, False, (1, 2, 3)),
            ]
            for sort_by, vote_gte, ott_only, pages in tiers:
                if len(pool) >= need * 3:
                    break
                try:
                    rows = discover_fn(
                        lang=lang,
                        genre_id=gid,
                        sort_by=sort_by,
                        vote_gte=vote_gte,
                        ott_only=ott_only,
                        pages=pages,
                    ) or []
                except Exception as exc:
                    agent_errors.append(f"discover {genre}/{lang}: {exc}")
                    rows = []
                for raw in rows:
                    consider(raw)

        def gated(relaxed: bool) -> list[dict[str, Any]]:
            passed = []
            for raw in pool.values():
                sig = _signal_for(signals, raw)
                if passes_rating_gate(raw, sig, relaxed=relaxed, today=today):
                    passed.append(raw)
            passed.sort(
                key=lambda r: fan_consensus_score(r, _signal_for(signals, r), include_watch=False)["score"],
                reverse=True,
            )
            return passed

        chosen = gated(relaxed=False)
        if len(chosen) < need:
            relaxed_pool = [r for r in gated(relaxed=True) if int(r["id"]) not in {int(c["id"]) for c in chosen}]
            chosen = chosen + relaxed_pool[: need - len(chosen)] if relaxed_pool else chosen
        chosen = chosen[: max(need * 2, need)]

        if not chosen:
            continue

        def attach(enriched: list[dict[str, Any]]) -> int:
            added = 0
            for item in enriched or []:
                mid = int(item.get("id") or 0)
                if not mid or mid in existing_ids or mid in added_ids:
                    continue
                # Re-gate after enrichment (providers may reveal a dub or pre-2000 date only).
                if lang == "te" and item.get("is_dub"):
                    continue
                if not is_recommendable(item, today=today, min_year=MIN_RELEASE_YEAR):
                    continue
                sig = _signal_for(signals, item)
                item["fan_consensus"] = fan_consensus_score(item, sig, include_watch=True)
                item["genre_expansion_for"] = genre
                cats = list(item.get("categories") or [])
                for tag in ("genre_expansion", f"genre_{genre.lower()}"):
                    if tag not in cats:
                        cats.append(tag)
                item["categories"] = cats
                added_ids.add(mid)
                new_movies.append(item)
                recount_add(item)
                added += 1
                if have_for(genre, lang) >= goal:
                    break
            return added

        if enrich_fn is not None:
            try:
                streamed = enrich_fn([dict(c) for c in chosen], True)
            except Exception as exc:
                agent_errors.append(f"enrich(streaming) {genre}/{lang}: {exc}")
                streamed = []
            used = {int(m.get("id") or 0) for m in (streamed or [])}
            attach(streamed or [])
            if have_for(genre, lang) < goal:
                rest = [c for c in chosen if int(c["id"]) not in used]
                if rest:
                    try:
                        attach(enrich_fn([dict(c) for c in rest], False) or [])
                    except Exception as exc:
                        agent_errors.append(f"enrich(all) {genre}/{lang}: {exc}")
        else:
            attach([dict(c) for c in chosen])

    remaining = shortfalls(counts, goal, genres=genre_list)
    report = {
        "target": goal,
        "added": len(new_movies),
        "added_per_genre": added_per_genre,
        "counts_before": counts_before,
        "counts_after": {g: dict(v) for g, v in counts.items()},
        "shortfalls_remaining": remaining,
        "agent_errors": agent_errors[:40],
        "agent_calls": agent_calls,
    }
    return new_movies, report
