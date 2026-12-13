"""Build-level assertions for the platform-pill and brand-logo contract."""

from __future__ import annotations

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from generate_feed import render_html  # noqa: E402


def _feeds(platforms_by_movie: dict[str, list[str]]) -> dict:
    fresh = []
    for title, plats in platforms_by_movie.items():
        fresh.append(
            {
                "id": len(fresh) + 1,
                "title": title,
                "original_language": "te",
                "release_date": "2026-11-01",
                "vote_average": 7.2,
                "genre_ids": [35],
                "overview": "Family drama.",
                "platforms": plats,
                "poster_url": "",
            }
        )
    return {"family_telugu": {"fresh": fresh, "picks": []}, "my_taste": {"fresh": [], "picks": []}}


def test_absent_platform_pill_is_not_rendered() -> None:
    """A configured platform with zero catalog titles must not offer a pill
    that filters the grid to a dead, empty result (ETV Win in live builds)."""
    out = render_html(_feeds({"Hi Nanna": ["Netflix"]}), updated_utc="2026-12-13 12:00 UTC")
    assert 'data-filter-plat="Netflix"' in out
    assert 'data-filter-plat="ETV Win"' not in out


def test_platform_pill_row_is_exactly_the_catalog_carried_set() -> None:
    """The pill row is exactly ["All OTTs"] + the curated OTT_PLATFORMS order
    restricted to platforms the catalog carries — nothing missing, nothing
    extra, anchor always present."""
    out = render_html(
        _feeds({"Movie A": ["ZEE5", "Netflix"], "Movie B": ["JioHotstar"]}),
        updated_utc="2026-12-13 12:00 UTC",
    )
    assert re.findall(r'data-filter-plat="([^"]+)"', out) == ["ALL", "Netflix", "JioHotstar", "ZEE5"]


def test_built_catalog_launch_urls_are_allowlisted() -> None:
    """Every launch action in the committed build must point at its platform's
    allowlisted web host, and non-http TV deep links must use the platform's
    own scheme (hotstar://, sunnxt://). Locks the redirect contract on every
    rebuilt catalog."""
    import json
    import re
    from urllib.parse import urlparse

    import generate_feed

    text = (REPO_ROOT / "index.html").read_text(encoding="utf-8")
    m = re.search(r'<script id="ht-catalog-data" type="application/json">(.*?)</script>', text, re.S)
    assert m, "catalog data script missing from index.html"
    data = json.loads(m.group(1))
    allowed = generate_feed.PLATFORM_ALLOWED_HOSTS
    tv_schemes = {"JioHotstar": "hotstar", "Sun NXT": "sunnxt"}
    checked_web = 0
    for movie in data.values():
        for act in movie.get("actions") or []:
            plat = act.get("platform")
            web = (act.get("web_url") or "").strip()
            if web:
                host = urlparse(web).hostname
                assert host in allowed.get(plat, frozenset()), f"{plat} web host {host} not allowed"
                checked_web += 1
            tv = (act.get("tv_url") or "").strip()
            if tv and not tv.startswith("http"):
                assert tv.split(":")[0] == tv_schemes.get(plat, tv.split(":")[0]), (
                    f"{plat} tv scheme {tv.split(':')[0]}"
                )
    assert checked_web >= 300, "built catalog lost its platform launch links"
