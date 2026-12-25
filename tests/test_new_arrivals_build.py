"""Build-time contract for the daily 'Just Added' rail."""

from __future__ import annotations

from datetime import date

from generate_feed import finalize_catalog


def _movie(mid: int, title: str, *, date: str, lang: str, genres: list[int]) -> dict:
    return {
        "id": mid,
        "title": title,
        "release_date": date,
        "original_language": lang,
        "genre_ids": genres,
        "overview": f"{title} is a {lang} feature film.",
        "vote_average": 7.5,
        "vote_count": 500,
        "popularity": 25.0,
        "is_dub": False,
        "platforms": ["Netflix"],
        "deeplinks": {
            "Netflix": {
                "platform": "Netflix",
                "package": "com.netflix.ninja",
                "launch_url": "https://www.netflix.com/title/x",
                "web_url": "https://www.netflix.com/title/x",
            }
        },
        "moods": [],
    }


def test_new_arrivals_interleaves_languages_and_marks_new_cards(monkeypatch) -> None:
    # Keep the contract test offline and fast: the NLI tier is irrelevant here.
    monkeypatch.setenv("HT_CLASSIFIER", "rules")
    monkeypatch.setenv("HT_NLI_MAX", "0")

    te = _movie(101, "Srimathi", date="2026-12-08", lang="te", genres=[18, 10749])
    hi = _movie(102, "Yeh Prem", date="2026-12-07", lang="hi", genres=[35, 10749])
    en = _movie(103, "Steps", date="2026-12-06", lang="en", genres=[18])
    old = _movie(104, "Athadu", date="2005-08-10", lang="te", genres=[28, 53])

    catalog = {
        "year": 2026,
        "current_month": 12,
        "hero": te,
        "fresh_ott": [te, hi, en],
        "social_trending": [te],
        "classics_2000s": [old],
        "mood_rails": {"comedy": [hi], "thriller": [old], "family": [te], "romance": [en]},
        "monthly": {"12": [te, hi, en]},
    }
    finalize_catalog(catalog, today=date(2026, 12, 10))

    arrivals = catalog["new_arrivals"]
    assert arrivals, "daily rail must not be empty"
    assert arrivals[0]["original_language"] == "te", "Telugu leads the default-language rail"
    assert {m["original_language"] for m in arrivals[:3]} == {"te", "hi", "en"}
    assert all(m["is_new"] for m in arrivals), "only in-window titles belong in Just Added"
    assert old["is_new"] is False
    assert all(m["why"] for m in arrivals), "every recommended card needs a reason"
    assert catalog["new_arrivals_day"]
