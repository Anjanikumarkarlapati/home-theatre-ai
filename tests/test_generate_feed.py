"""Unit tests for Home Theatre AI static feed generator."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from generate_feed import _choose_launch_url, normalize_provider, render_html


def test_provider_normalization_and_hotstar_scheme() -> None:
    assert normalize_provider(8, "Netflix") == "Netflix"
    assert normalize_provider(2336, "JioHotstar") == "JioHotstar"
    assert normalize_provider(532, "aha") == "aha"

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
    assert "tvapp://com.netflix.ninja" in output
    assert "tvapp://com.tvlauncher" in output
    assert "tvapp://com.android.tv.settings" in output
    assert '<script>alert("xss")</script>' not in output
    assert "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;" in output
