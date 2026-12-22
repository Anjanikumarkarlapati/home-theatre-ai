"""Tests for Telugu-dubbed Malayalam/Tamil section, 3-language underrated gems, and OTT host hardening."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate_feed as gf  # noqa: E402


def test_ensure_movie_deeplinks_blocks_justdial_and_wrong_hosts():
    movie = {
        "id": 999001,
        "title": "Kishkindha Kaandam",
        "platforms": ["JioHotstar", "Netflix"],
        "deeplinks": {
            "JioHotstar": {
                "platform": "JioHotstar",
                "web_url": "https://www.justdial.com/movies/kishkindha-kaandam",
                "launch_url": "https://www.justdial.com/movies/kishkindha-kaandam",
                "tv_url": "https://www.justdial.com/movies/kishkindha-kaandam",
                "is_direct": True,
            },
            "Netflix": {
                "platform": "Netflix",
                "web_url": "https://www.imdb.com/title/tt1234567/",
                "launch_url": "https://www.imdb.com/title/tt1234567/",
                "tv_url": "https://www.imdb.com/title/tt1234567/",
                "is_direct": True,
            },
        },
    }
    dls = gf.ensure_movie_deeplinks(movie)
    assert "justdial" not in dls["JioHotstar"]["web_url"].lower()
    assert "hotstar.com" in urlparse(dls["JioHotstar"]["web_url"]).hostname.lower()
    assert dls["JioHotstar"]["is_direct"] is False
    assert "imdb" not in dls["Netflix"]["web_url"].lower()
    assert "netflix.com" in urlparse(dls["Netflix"]["web_url"]).hostname.lower()
    assert dls["Netflix"]["is_direct"] is False


def test_score_justwatch_offer_prefers_telugu_dub_for_ml_and_ta():
    te_score = gf._score_justwatch_offer(
        "Maharaja",
        "Maharaja",
        "Netflix",
        "https://www.netflix.com/in/title/maharaja-telugu",
        "",
        lang="ta",
        dub_lang="te",
    )
    wrong_score = gf._score_justwatch_offer(
        "Maharaja",
        "Maharaja",
        "Netflix",
        "https://www.netflix.com/in/title/maharaja-hindi",
        "",
        lang="ta",
        dub_lang="te",
    )
    assert te_score > wrong_score
    assert te_score > 0


def test_index_html_special_sections_and_zero_bad_ott_hosts():
    index_path = ROOT / "index.html"
    if not index_path.exists():
        return
    html_text = index_path.read_text(encoding="utf-8")
    assert 'id="section-telugu_dubbed"' in html_text
    assert 'id="section-underrated_gems"' in html_text
    assert "Malayalam · Telugu Dub" in html_text
    assert "Tamil · Telugu Dub" in html_text

    bad_hosts = ("justdial.", "justwatch.", "imdb.", "bookmyshow.", "wikipedia.")
    ott_urls = re.findall(r'class="[^"]*ht-ott-launch[^"]*"[^>]*href="([^"]+)"', html_text)
    assert len(ott_urls) > 100
    for url in ott_urls:
        host = (urlparse(url).hostname or "").lower()
        assert not any(tok in host for tok in bad_hosts), f"Disallowed OTT redirect host: {url}"
