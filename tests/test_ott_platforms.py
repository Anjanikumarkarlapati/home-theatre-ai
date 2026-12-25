"""Build-level assertions for the platform-pill and brand-logo contract."""

from __future__ import annotations

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from generate_feed import render_html  # noqa: E402

# Deep-link schemes the deployed client accepts (mirrors isSafeTvUrl in generate_feed.py).
CLIENT_TV_SCHEMES = ("hotstar", "sonyliv", "aha", "zee5", "sunnxt", "etvwin")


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
    """The pill row is exactly the ALL anchor + the curated OTT_PLATFORMS order
    restricted to platforms the catalog carries — nothing missing, nothing
    extra, anchor always present."""
    out = render_html(
        _feeds({"Movie A": ["ZEE5", "Netflix"], "Movie B": ["JioHotstar"]}),
        updated_utc="2026-12-13 12:00 UTC",
    )
    assert re.findall(r'<button[^>]*data-filter-plat="([^"]+)"', out) == ["ALL", "Netflix", "JioHotstar", "ZEE5"]


def test_built_catalog_launch_urls_are_allowlisted() -> None:
    """Every launch action in the committed build must point at its platform's
    allowlisted web host; non-http TV deep links must use the platform's exact
    pinned scheme (hotstar for JioHotstar, sunnxt for Sun NXT) or, for any
    other platform, a scheme the deployed client can launch
    (CLIENT_TV_SCHEMES). Locks the redirect contract on every rebuilt catalog."""
    import json
    from urllib.parse import urlparse

    import generate_feed

    text = (REPO_ROOT / "index.html").read_text(encoding="utf-8")
    m = re.search(r'<script id="ht-catalog-data" type="application/json">(.*?)</script>', text, re.S)
    assert m, "catalog data script missing from index.html"
    data = json.loads(m.group(1))
    allowed = generate_feed.PLATFORM_ALLOWED_HOSTS
    tv_schemes = {"JioHotstar": "hotstar", "Sun NXT": "sunnxt"}
    checked_web = 0
    for key, movie in data.items():
        for act in movie.get("actions") or []:
            plat = act.get("platform")
            web = (act.get("web_url") or "").strip()
            if web:
                host = urlparse(web).hostname
                assert host in allowed.get(plat, frozenset()), (
                    f"movie {key}: {plat} web host {host} not allowed"
                )
                checked_web += 1
            tv = (act.get("tv_url") or "").strip()
            if tv and not tv.startswith("http"):
                scheme = tv.split(":")[0]
                if plat in tv_schemes:
                    assert scheme == tv_schemes[plat], (
                        f"movie {key}: {plat} tv scheme {scheme}, expected {tv_schemes[plat]}"
                    )
                else:
                    assert scheme in CLIENT_TV_SCHEMES, (
                        f"movie {key}: {plat} tv scheme {scheme} not client-launchable"
                    )
    # Liveness tripwire against a silently action-hollow catalog, not a count lock — daily drift is legitimate.
    assert checked_web >= 300, "built catalog lost its platform launch links"


def test_ott_logo_marks_ship() -> None:
    out = render_html(_feeds({"Hi Nanna": ["Netflix"]}), updated_utc="2026-12-13 12:00 UTC")
    # New brand marks present.
    assert 'stroke="#00A8E1" stroke-width="2.4"' in out        # Prime smile, no text
    assert 'fill="#E11D48"' in out                             # aha tile
    assert 'fill="#1A237E"' in out                             # SonyLIV tile
    assert '<tspan fill="#E879F9">5</tspan>' in out            # ZEE5 two-tone 5
    assert 'fill="#B91C1C"' in out                             # ETV Win tile
    # Stale stand-in gone: the old "prime" text wordmark.
    assert ">prime<" not in out
