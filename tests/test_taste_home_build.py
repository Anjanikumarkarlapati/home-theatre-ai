"""Build-level contract for the home "Movies for your taste" section.

The section is rating-driven: it must ship hidden on a cold start, sit
between the hero and the rail stack, and expose the client-side engine that
turns ratings, likes, watches and launch history into ranked picks.
"""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from generate_feed import render_html  # noqa: E402


def _feeds() -> dict:
    return {
        "family_telugu": {
            "fresh": [
                {
                    "id": 1,
                    "title": "Hi Nanna",
                    "original_language": "te",
                    "release_date": "2023-12-07",
                    "vote_average": 8.0,
                    "genre_ids": [18],
                    "overview": "Family drama.",
                    "platforms": ["Netflix"],
                    "poster_url": "",
                    "moods": ["family"],
                }
            ],
            "picks": [],
        },
        "my_taste": {"fresh": [], "picks": []},
    }


def test_taste_home_section_ships_hidden_between_hero_and_rails() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-16 12:00 UTC")
    for token in (
        'id="section-taste-home"',
        'id="ht-taste-home-title"',
        'id="ht-taste-home-sub"',
        'id="ht-taste-home-dna"',
        'id="ht-taste-home-spotlight"',
        'id="rail-taste_home"',
        'id="ht-taste-home-count"',
        'id="ht-taste-home-tune"',
        "Movies for your taste",
        "Tune taste",
    ):
        assert token in out, token

    section_at = out.index('id="section-taste-home"')
    tag_start = out.rindex("<section", 0, section_at)
    tag = out[tag_start : out.index(">", section_at) + 1]
    assert "hidden" in tag, "section must start hidden until the viewer has taste signals"
    assert out.index('id="ht-hero-banner"') < section_at < out.index('id="ht-rails-container"')
    # Existing rail-order contract is untouched: onboarding still precedes Just Added.
    assert out.index('id="ht-taste-onboard"') < out.index('id="section-new_arrivals"')


def test_taste_home_engine_and_evidence_tokens_ship() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-16 12:00 UTC")
    for token in (
        "function buildTasteModel(",
        "function tasteHomeScore(",
        "function tasteMatchPct(",
        "function pickTasteHome(",
        "function tasteHomeReason(",
        "function tasteHomeSummary(",
        "function renderTasteHomeDna(",
        "function renderTasteSpotlight(",
        "function renderTasteHome(",
        "function tasteLeadSignal(",
        "data-taste-match",
        "ht-match-pill--taste",
        "Tailored from your ",
        "Less like ",
        "Steers clear of ",
        "Less of",
        "Tonight's top pick",
        "Updates the moment you rate.",
        "function tasteDailyKey(",
        "function tasteDailyHash(",
        "function tasteDailyLabel(",
        "Daily edit · ",
        "data-taste-daily",
        "syncTasteDailyRollover",
        "Asia/Kolkata",
    ):
        assert token in out, token
    assert ".ht-taste-home {" in out
    assert ".ht-taste-rail .ht-why-line" in out


def test_explicit_low_ratings_override_watched_likes_in_profile() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-16 12:00 UTC")
    # A 1-2 star rating must not count as positive interest just because the
    # title was liked or watched earlier.
    assert "An explicit low rating overrides the implied interest of a like or watch." in out
    assert "negLangW" in out
    assert "negDecW" in out


def test_built_index_english_catalog_is_2000_plus_and_has_feel_good_romance() -> None:
    import json
    import re

    index_path = REPO_ROOT / "index.html"
    if not index_path.exists():
        return
    html_text = index_path.read_text(encoding="utf-8")
    m = re.search(r'<script id="ht-catalog-data" type="application/json">(.*?)</script>', html_text, re.S)
    assert m, "embedded catalog JSON missing from index.html"
    catalog = json.loads(m.group(1))
    en_movies = [v for v in catalog.values() if v.get("lang_code") == "en"]
    assert en_movies, "expected English movies in catalog"
    pre_2000 = [
        (v.get("title"), v.get("release_date"))
        for v in en_movies
        if not str(v.get("release_date") or "")[:4].isdigit()
        or int(str(v.get("release_date"))[:4]) < 2000
    ]
    assert not pre_2000, f"pre-2000 English titles leaked into index.html: {pre_2000[:10]}"
    titles = {v.get("title") for v in en_movies}
    assert "Definitely, Maybe" in titles
    assert "The Girl Next Door" in titles
