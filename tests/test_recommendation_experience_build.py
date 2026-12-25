"""Build-level contract for the 2026-12-15 recommendation experience upgrade.

Pins the four client-side features that make the hub feel personal:
Continue Watching, Pick 3 onboarding prompt, taste-ordered discovery rails,
and per-card evidence anchors on the For You rail.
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


def test_continue_watching_shelf_ships() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-15 12:00 UTC")
    assert 'id="section-continue_watching"' in out
    assert 'id="rail-continue_watching"' in out
    assert 'id="ht-continue-sub"' in out
    assert "ht_in_progress_v1" in out
    for fn in (
        "function getInProgress",
        "function saveInProgress",
        "function recordInProgress",
        "function clearInProgress",
        "function renderContinueWatching",
    ):
        assert fn in out, fn
    # Continue Watching is placed before Just Added so it leads the page once populated.
    assert out.index('id="section-continue_watching"') < out.index('id="section-new_arrivals"')
    # Default markup ships hidden (empty shelf until the viewer launches something).
    cw_id = out.index('id="section-continue_watching"')
    tag_start = out.rindex("<section", 0, cw_id)
    tag = out[tag_start : out.index(">", cw_id) + 1]
    assert "hidden" in tag


def test_pick_three_onboarding_prompt_ships() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-15 12:00 UTC")
    assert 'id="ht-taste-onboard"' in out
    assert 'id="ht-taste-start"' in out
    assert 'id="ht-taste-skip"' in out
    assert "ht_taste_onboard_v1" in out
    assert "function syncTasteOnboard" in out
    assert "Pick three you love" in out
    assert "Pick 3" in out
    assert "Not now" in out
    # Onboarding sits before the Continue Watching shelf and Just Added.
    assert out.index('id="ht-taste-onboard"') < out.index('id="section-continue_watching"')


def test_taste_ordered_rails_ship() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-15 12:00 UTC")
    for token in (
        "TASTE_PINNED_RAILS",
        "function railTasteAffinity",
        "function orderRailsForTaste",
        "data-base-order",
    ):
        assert token in out, token


def test_per_card_evidence_anchors_ship() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-15 12:00 UTC")
    for token in (
        "function tasteSignalList",
        "function bestTasteAnchor",
        "matches your taste",
        "More like ",
    ):
        assert token in out, token
