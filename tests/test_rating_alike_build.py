"""Build-level contract for rating-driven alike recommendations."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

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


def test_rating_alike_feature_ships() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-13 12:00 UTC")
    # Shared strip renderer exists and is used by the modal open flow.
    assert "function renderModalAlike" in out
    assert 'renderModalAlike(modalActions, data, "More like this' in out
    # Rating >= 4 re-renders the strip anchored to the rated title.
    assert "Because you rated" in out
    assert "more like this" in out
    # Most-recent-signal storage so the for-you rail names the just-rated title.
    assert "ht_last_signal_v1" in out
    assert "function saveLastSignal" in out
    assert "function getLastSignal" in out
    # Low rating steers away.
    assert "fewer like" in out


def test_hidden_gems_rail_renders_or_absents() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-13 12:00 UTC")
    # Thin fixture: fewer than 8 qualifying gems, so the rail must NOT render.
    assert 'id="section-hidden_gems"' not in out


def test_dice_button_ships() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-13 12:00 UTC")
    assert 'id="ht-dice-btn"' in out
    assert "function rollForTonight" in out
    assert "Tonight's pick" in out


def test_taste_profile_director_cast_and_recency_ship() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-16 12:00 UTC")
    for token in (
        "ht_rating_ts_v1",
        "function getRatingTimestamps",
        "function saveRatingTimestamps",
        "function ratingRecencyWeight",
        "directorW:",
        "negDirectorW:",
        "castW:",
        "negCastW:",
        "directorRanked:",
        "castRanked:",
    ):
        assert token in out, token


def test_shared_scoring_helper_and_upgrades_ship() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-16 12:00 UTC")
    assert "function tasteSharedSignalsScore" in out
    assert out.count("tasteSharedSignalsScore(cand, prof, {") == 2
    for token in (
        "prof.directorTotal",
        "prof.negDirectorTotal",
        "prof.castTotal",
        "prof.negCastTotal",
        "prof.negDecTotal",
        "prof.negLangTotal",
        "bayesianNorm",
    ):
        assert token in out, token


def test_find_similar_rating_aware_and_anchor_director_cast_ship() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-16 12:00 UTC")
    for token in (
        "if (Number(ratings[cand.id] || 0) > 0) return;",
        "negProf.negMoodW",
        "negProf.negGenreW",
        "negProf.negDirectorTotal",
        "negProf.negCastTotal",
        "candDirs",
        "candCast",
        "sharedDir:",
        "sharedCast:",
    ):
        assert token in out, token
