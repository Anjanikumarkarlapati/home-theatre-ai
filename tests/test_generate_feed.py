"""Unit tests for Home Theatre AI Telugu Cinema TV feed generator & Social Pulse engine."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from generate_feed import _choose_launch_url, normalize_provider, render_html
from social_pulse import (
    classify_telugu_moods,
    compute_social_pulse,
    parse_wikipedia_monthly_html,
)


def test_provider_normalization_and_hotstar_scheme() -> None:
    assert normalize_provider(8, "Netflix") == "Netflix"
    assert normalize_provider(2336, "JioHotstar") == "JioHotstar"
    assert normalize_provider(532, "aha") == "aha"
    assert normalize_provider(232, "ZEE5") == "ZEE5"
    assert normalize_provider(309, "Sun NXT") == "Sun NXT"
    assert normalize_provider(614, "ETV Win") == "ETV Win"

    assert (
        _choose_launch_url(
            "JioHotstar",
            "https://www.hotstar.com/in/movies/manam/1100015074",
            "intent://content/1100015074#Intent;scheme=hotstar;end",
        )
        == "hotstar://content/1100015074"
    )
    assert (
        _choose_launch_url(
            "Netflix",
            "https://www.netflix.com/title/81753407",
            "",
        )
        == "https://www.netflix.com/title/81753407"
    )


def test_render_html_escapes_xss_and_includes_profiles() -> None:
    sample_feeds = {
        "family_telugu": {
            "fresh": [
                {
                    "id": 1,
                    "title": 'Hi Nanna <script>alert("xss")</script>',
                    "original_language": "te",
                    "release_date": "2023-12-07",
                    "vote_average": 8.0,
                    "genre_ids": [18, 10751],
                    "overview": "Family drama.",
                    "platforms": ["Netflix"],
                    "poster_url": "",
                    "deeplinks": {
                        "Netflix": {
                            "platform": "Netflix",
                            "package": "com.netflix.ninja",
                            "launch_url": "https://www.netflix.com/title/81753407",
                            "web_url": "https://www.netflix.com/title/81753407",
                        }
                    },
                }
            ],
            "picks": [],
        },
        "my_taste": {"fresh": [], "picks": []},
    }
    output = render_html(sample_feeds, updated_utc="2026-11-30 12:00 UTC")
    assert "Family (Telugu Focus)" in output
    assert "My Taste" in output
    assert "Play on Netflix" in output
    assert "com.netflix.ninja" in output
    assert "tvapp://" not in output
    assert '<script>alert("xss")</script>' not in output
    assert "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;" in output


def test_telugu_moods_monthly_explorer_2000s_and_tv_smooth_scroll() -> None:
    athadu = {
        "id": 37172,
        "title": "Athadu",
        "original_language": "te",
        "release_date": "2005-08-10",
        "vote_average": 7.8,
        "vote_count": 140,
        "popularity": 16.5,
        "genre_ids": [28, 53, 10751],
        "overview": "Classic 2005 Telugu action thriller.",
        "platforms": ["Amazon Prime Video"],
        "poster_url": "https://image.tmdb.org/t/p/w500/athadu.jpg",
        "backdrop_url": "https://image.tmdb.org/t/p/w1280/athadu_bg.jpg",
        "deeplinks": {
            "Amazon Prime Video": {
                "platform": "Amazon Prime Video",
                "package": "com.amazon.amazonvideo.livingroom",
                "launch_url": "https://app.primevideo.com/detail?gti=athadu",
                "web_url": "https://app.primevideo.com/detail?gti=athadu",
            }
        },
    }
    athadu["moods"] = classify_telugu_moods(athadu)
    athadu["social"] = compute_social_pulse(athadu)
    assert "classics_2000s" in athadu["moods"]
    assert "thriller" in athadu["moods"]
    assert "adventure" in athadu["moods"]
    assert athadu["social"]["ig_buzz"] >= 95

    nov_movie = {
        "id": 1496785,
        "title": "Aadarsha Kutumbam House No: 47 - AK47",
        "original_language": "te",
        "release_date": "2026-11-27",
        "vote_average": 6.8,
        "vote_count": 22,
        "popularity": 25.0,
        "genre_ids": [10751, 35, 28],
        "overview": "November 2026 Telugu release.",
        "platforms": ["Netflix"],
        "poster_url": "",
        "backdrop_url": "",
        "deeplinks": {},
    }
    nov_movie["moods"] = classify_telugu_moods(nov_movie)
    nov_movie["social"] = compute_social_pulse(nov_movie)

    catalog = {
        "year": 2026,
        "current_month": 11,
        "hero": nov_movie,
        "fresh_ott": [nov_movie],
        "social_trending": [athadu],
        "classics_2000s": [athadu],
        "mood_rails": {
            "comedy": [nov_movie],
            "thriller": [athadu],
            "adventure": [athadu],
            "romance": [],
            "family": [nov_movie],
            "horror": [],
        },
        "monthly": {str(m): ([nov_movie] if m == 11 else []) for m in range(1, 13)},
    }
    html_out = render_html(catalog, updated_utc="2026-11-30 07:30 UTC")
    # Verify Netflix-style Telugu moods, 2000s classics, monthly explorer & 60fps TV glide engine
    for expected in (
        "Comedy",
        "Thriller",
        "Adventure &amp; Action",
        "Feel-Good &amp; Romance",
        "Family &amp; Drama",
        "Horror &amp; Chills",
        "2000s Golden Telugu Classics",
        "Nov 2026 · This Month",
        "glideScroll",
        "ht-modal-backdrop",
        "Instagram Reels Rewatch",
        "X (#TeluguOTT) Buzz",
    ):
        assert expected in html_out


def test_scrapling_wikipedia_monthly_parser_and_bayesian_anti_hype() -> None:
    sample_wiki = """
    <table class="wikitable">
      <tr><th>Opening</th><th></th><th>Title</th><th>Director</th><th>Cast</th><th>Production company</th></tr>
      <tr><th>N O V E M B E R</th><td>20</td><td><i>Aakasamlo Oka Tara</i>[1]</td><td>Pavan Sadineni</td><td>Dulquer Salmaan</td><td>Geetha Arts</td></tr>
      <tr><td>27</td><td><i>Bhogi</i> [ α ]</td><td>Sampath Nandi</td><td>Sharwanand</td><td>Sri Sathya Sai Arts</td></tr>
    </table>
    """
    parsed = parse_wikipedia_monthly_html(sample_wiki, year=2026)
    assert len(parsed[11]) == 2
    assert parsed[11][0]["title"] == "Aakasamlo Oka Tara"
    assert parsed[11][0]["release_date"] == "2026-11-20"
    assert parsed[11][1]["title"] == "Bhogi"
    assert parsed[11][1]["release_date"] == "2026-11-27"

    # Low-vote 10.0 outlier should be dampened by Bayesian shrinkage vs high-confidence hit
    outlier = {"title": "PR Spike Film", "vote_average": 10.0, "vote_count": 2, "popularity": 200.0, "release_date": "2026-11-01", "genre_ids": [28]}
    proven = {"title": "Athadu", "vote_average": 7.8, "vote_count": 180, "popularity": 20.0, "release_date": "2005-08-10", "genre_ids": [28, 53]}
    p_outlier = compute_social_pulse(outlier)
    p_proven = compute_social_pulse(proven)
    assert p_outlier["bayesian"] < 7.0
    assert p_proven["bayesian"] > p_outlier["bayesian"]
    assert p_proven["match_pct"] > p_outlier["match_pct"]
