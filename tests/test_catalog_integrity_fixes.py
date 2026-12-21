"""TDD tests for Task 1: catalog serialization, quality math, social decoupling, and article stripping."""

from __future__ import annotations

from datetime import date
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import generate_feed as gf
import genre_expansion as ge
import recommender as rec
import social_pulse as sp


def test_documentary_genre_survives_serialization() -> None:
    doc = {
        "id": 99001,
        "title": "Wild Deccan",
        "release_date": "2024-05-01",
        "vote_average": 7.5,
        "vote_count": 120,
        "genre_ids": [99],
        "original_language": "en",
        "platforms": ["Netflix"],
    }
    serialized = gf._serialize_movie_for_modal(doc)
    assert "Documentary" in serialized["genres"]
    war = dict(doc, id=99002, title="Line of Fire", genre_ids=[10752])
    assert "War" in gf._serialize_movie_for_modal(war)["genres"]


def test_missing_ott_access_is_not_inflated_to_stream() -> None:
    movie = {
        "id": 99003,
        "title": "Mystery Access Film",
        "release_date": "2025-02-01",
        "vote_average": 7.0,
        "vote_count": 90,
        "genre_ids": [18],
        "original_language": "te",
        "platforms": ["Amazon Prime Video"],
    }
    serialized = gf._serialize_movie_for_modal(movie)
    assert serialized["ott_access"] == "Unknown"
    no_plat = dict(movie, id=99004, platforms=[])
    assert gf._serialize_movie_for_modal(no_plat)["ott_access"] == "Unknown"
    explicit = dict(movie, id=99005, ott_access="Rent")
    assert gf._serialize_movie_for_modal(explicit)["ott_access"] == "Rent"


def test_build_day_ignores_future_unreleased_titles() -> None:
    real_today = date(2026, 12, 19)
    catalog = {
        "fresh_ott": [
            {
                "id": 1,
                "title": "Unreleased Future Flick",
                "release_date": "2027-03-15",
                "vote_average": 0.0,
                "vote_count": 0,
                "genre_ids": [28],
                "original_language": "te",
                "platforms": ["Netflix"],
            },
            {
                "id": 2,
                "title": "Released Today",
                "release_date": "2026-12-19",
                "vote_average": 7.4,
                "vote_count": 80,
                "genre_ids": [53],
                "original_language": "te",
                "platforms": ["aha"],
            },
        ],
        "social_trending": [],
        "monthly": {},
        "mood_rails": {},
    }
    resolved_day = gf._resolve_build_day(catalog, today=None, now_day=real_today)
    assert resolved_day == real_today


def test_quality_score_does_not_double_count_synthetic_social() -> None:
    base = {
        "id": 10,
        "title": "Plain Film",
        "release_date": "2020-01-01",
        "vote_average": 7.0,
        "vote_count": 100,
        "popularity": 10.0,
        "social": {"bayesian": 6.86, "social_score": 0.0, "buzz_source": "none", "real_buzz_mentions": 0},
    }
    synthetic = {
        **base,
        "social": {"bayesian": 6.86, "social_score": 92.0, "buzz_source": "none", "real_buzz_mentions": 0},
    }
    real_buzz = {
        **base,
        "social": {"bayesian": 6.86, "social_score": 92.0, "buzz_source": "reddit", "real_buzz_mentions": 5},
    }
    assert rec.quality_score(base, "2026-12-19") == rec.quality_score(synthetic, "2026-12-19")
    assert rec.quality_score(real_buzz, "2026-12-19") > rec.quality_score(synthetic, "2026-12-19")


def test_short_titles_match_social_mentions_with_word_boundaries() -> None:
    titles = {1: "RRR", 2: "MAD", 3: "KA", 4: "Oye", 5: "V"}
    text = "Just rewatched RRR and MAD last night! Also saw KA. Not ARRRGH or MADE or OKAY or love."
    hits = sp.extract_social_mentions(text, titles)
    assert hits.get(1) == 1
    assert hits.get(2) == 1
    assert hits.get(3) == 1
    assert 4 not in hits
    assert 5 not in hits


def test_lead_word_strips_articles() -> None:
    assert rec.lead_word("The Dark Knight") == "dark"
    assert rec.lead_word("A Quiet Place") == "quiet"
    assert rec.lead_word("An Action Hero") == "action"
    assert rec.lead_word("RRR") == "rrr"
    assert rec.lead_word("K.G.F: Chapter 2") == "kgf"
    assert rec.lead_word("") == ""


def test_bayesian_quality_single_source_zero_votes() -> None:
    assert rec.bayesian_quality(0, 0) == 6.6
    assert ge.bayesian_rating(0, 0) == 6.6
    pulse = sp.compute_social_pulse({"title": "Unrated Film", "vote_average": 0, "vote_count": 0, "release_date": "2026-10-01"})
    assert pulse["bayesian"] == 6.6
    assert pulse["buzz_source"] == "unavailable"
    assert pulse["x_buzz"] is None
    assert pulse["social_score"] is None
    assert pulse["real_buzz_mentions"] == 0


def test_ta_ml_items_not_silently_labeled_telugu() -> None:
    ta_item = {
        "id": 99010,
        "title": "Vikram",
        "release_date": "2022-06-03",
        "vote_average": 7.9,
        "vote_count": 400,
        "genre_ids": [28, 53],
        "original_language": "ta",
        "lang_code": "ta",
        "platforms": ["JioHotstar"],
    }
    serialized = gf._serialize_movie_for_modal(ta_item)
    assert serialized["is_lang_verified"] is False
    assert serialized["language"] == "Tamil"
    te_item = dict(ta_item, id=99011, original_language="te", lang_code="te")
    assert gf._serialize_movie_for_modal(te_item)["is_lang_verified"] is True


def test_required_metadata_fields_serialized() -> None:
    item = {
        "id": 99012,
        "title": "Non Curated Sci Fi Test Film",
        "original_title": "Non-Curated Sci-Fi Test Film",
        "release_date": "2024-06-27",
        "vote_average": 7.0,
        "vote_count": 320,
        "runtime": 181,
        "keywords": ["dystopia", "mythology"],
        "genre_ids": [878, 28],
        "original_language": "te",
        "platforms": ["Netflix"],
    }
    s = gf._serialize_movie_for_modal(item)
    assert s["runtime"] == 181
    assert s["vote_count"] == 320
    assert s["keywords"] == ["dystopia", "mythology"]
    assert s["original_title"] == "Non-Curated Sci-Fi Test Film"
    assert s["media_type"] == "movie"
    assert s["real_buzz_mentions"] == 0
    assert s["buzz_source"] == "unavailable"
