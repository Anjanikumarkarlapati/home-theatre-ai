"""Build-level assertions for the platform-pill and brand-logo contract."""

from __future__ import annotations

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


def test_present_platform_pills_keep_curated_order() -> None:
    """Pills keep the curated OTT_PLATFORMS order (Netflix, Prime, JioHotstar,
    aha, SonyLIV, ZEE5, Sun NXT), not an alphabetical or catalog-scrambled one."""
    out = render_html(
        _feeds({"Movie A": ["ZEE5", "Netflix"], "Movie B": ["JioHotstar"]}),
        updated_utc="2026-12-13 12:00 UTC",
    )
    order = [
        out.index('data-filter-plat="Netflix"'),
        out.index('data-filter-plat="JioHotstar"'),
        out.index('data-filter-plat="ZEE5"'),
    ]
    assert order == sorted(order)
