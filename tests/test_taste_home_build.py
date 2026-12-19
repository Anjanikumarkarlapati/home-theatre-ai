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


def test_finalize_catalog_soft_penalizes_new_arrivals_and_dedupes_openers(monkeypatch) -> None:
    from datetime import date
    from generate_feed import finalize_catalog  # noqa: E402

    monkeypatch.setenv("HT_NLI_MAX", "0")

    def _m(mid: int, title: str, rdate: str, genres: list[int], mood: str, pop: float = 20.0, vote: float = 8.0) -> dict:
        return {
            "id": mid,
            "title": title,
            "original_language": "te",
            "lang_code": "te",
            "release_date": rdate,
            "vote_average": vote,
            "vote_count": 300,
            "popularity": pop,
            "genre_ids": genres,
            "overview": f"{title} {mood} story.",
            "platforms": ["Netflix"],
            "moods": [mood],
            "social": {"bayesian": vote, "social_score": 82.0, "match_pct": 90, "badge": "Trending"},
        }

    # First 6 are brand-new (within 21 days of 2026-12-10) so they land in new_arrivals[:6].
    new_ones = [
        _m(101 + i, f"Fresh {i}", f"2026-12-0{9 - i}", [53], "thriller", pop=35.0 - i, vote=8.6)
        for i in range(6)
    ]
    # Older streaming items + sequel pair should surface first on fresh_ott / social_trending / mood_rails.
    older_seq1 = _m(201, "Pushpa: The Rise", "2026-10-15", [28, 53], "thriller", pop=32.0, vote=8.4)
    older_seq2 = _m(202, "Pushpa 2: The Rule", "2026-10-10", [28, 53], "thriller", pop=31.0, vote=8.3)
    older_alt = _m(203, "Kshanam", "2026-10-01", [53, 9648], "thriller", pop=30.0, vote=8.2)
    comedy_alt = _m(204, "Jathi Ratnalu", "2026-09-12", [35], "comedy", pop=29.0, vote=8.1)
    family_alt = _m(205, "Hi Nanna", "2026-09-01", [18, 10751], "family", pop=28.0, vote=8.1)

    all_items = [*new_ones, older_seq1, older_seq2, older_alt, comedy_alt, family_alt]
    catalog = {
        "year": 2026,
        "current_month": 12,
        "hero": new_ones[0],
        "fresh_ott": [dict(m) for m in all_items],
        "social_trending": [dict(m) for m in all_items],
        "classics_2000s": [],
        "mood_rails": {
            "comedy": [dict(new_ones[0]), dict(comedy_alt), dict(older_seq1)],
            "thriller": [dict(new_ones[0]), dict(older_seq1), dict(older_seq2), dict(older_alt)],
            "family": [dict(new_ones[1]), dict(family_alt)],
        },
        "monthly": {"12": [dict(m) for m in new_ones] + [dict(older_alt)]},
    }

    finalize_catalog(catalog, today=date(2026, 12, 10))
    assert catalog["new_arrivals_day"] == "2026-12-10"
    new_top6 = {int(m["id"]) for m in catalog["new_arrivals"][:6]}
    assert int(catalog["fresh_ott"][0]["id"]) not in new_top6
    assert int(catalog["social_trending"][0]["id"]) not in new_top6
    assert int(catalog["nov_spotlight"][0]["id"]) not in new_top6

    thriller_titles = [m["title"] for m in catalog["mood_rails"]["thriller"]]
    # Sequel cluster Pushpa / Pushpa 2 must not occupy adjacent opening slots [0, 1].
    assert not (
        thriller_titles[0].startswith("Pushpa") and thriller_titles[1].startswith("Pushpa")
    ), thriller_titles
    for m in catalog["fresh_ott"]:
        assert "% match" not in str(m.get("why") or "").lower(), m.get("why")


def test_render_html_ships_css_fixes_paddles_and_empty_states() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-16 12:00 UTC")
    assert "html:not(.is-tv) :root" not in out
    assert ":root:not(.is-tv)" in out
    assert "html.ht-easy.is-tv, html.ht-easy.ht-tv" in out
    for token in (
        'id="ht-taste-home-paddles"',
        'data-target-rail="rail-taste_home"',
        'id="ht-taste-home-empty"',
        'id="ht-taste-home-reset-filters"',
        'id="ht-global-empty"',
        'id="ht-global-reset-filters"',
        '<div class="ht-likes-head" data-tv-row="controls">',
        '<div class="ht-likes-actions" data-tv-row="controls">',
        '<div class="ht-pair-code-row" data-tv-row="controls">',
        "#ht-rate-control",
    ):
        assert token in out, token


def test_hidden_gems_uses_new_arrivals_day() -> None:
    feeds = {
        "year": 2025,
        "current_month": 5,
        "new_arrivals_day": "2025-05-15",
        "hero": None,
        "fresh_ott": [
            {
                "id": 9001 + i,
                "title": f"Gem {i}",
                "original_language": "te",
                "lang_code": "te",
                "telugu_conf": 90,
                "release_date": "2021-04-01",
                "vote_average": 8.3,
                "popularity": 2.0 + i * 0.1,
                "genre_ids": [18],
                "platforms": ["Netflix"],
                "moods": ["family"],
                "social": {"bayesian": 8.1, "social_score": 80, "match_pct": 88, "badge": "Gem"},
            }
            for i in range(15)
        ] + [
            {
                "id": 9999,
                "title": "Brand New Gem Candidate",
                "original_language": "te",
                "lang_code": "te",
                "telugu_conf": 90,
                "release_date": "2025-05-10",
                "vote_average": 8.6,
                "popularity": 1.0,
                "genre_ids": [18],
                "platforms": ["Netflix"],
                "moods": ["family"],
                "social": {"bayesian": 8.5, "social_score": 85, "match_pct": 92, "badge": "New"},
            }
        ],
        "social_trending": [],
        "classics_2000s": [],
        "mood_rails": {},
        "monthly": {"5": []},
    }
    out = render_html(feeds, updated_utc="2025-05-15 12:00 UTC")
    sec_start = out.index('id="section-hidden_gems"')
    sec_end = out.index("</section>", sec_start)
    gem_section = out[sec_start:sec_end]
    assert 'data-movie-id="9999"' not in gem_section
