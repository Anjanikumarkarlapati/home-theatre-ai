"""Unit tests for the free Telugu classifier ensemble (moods, edge score, OTT routing)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

os.environ.setdefault("HT_CLASSIFIER", "rules")
os.environ.setdefault("HT_NLI_MAX", "0")

from telugu_classifier import (  # noqa: E402
    MOODS,
    OTTRouter,
    TeluguClassifier,
    classify_catalog,
    classify_movie,
)
from generate_feed import finalize_catalog  # noqa: E402


def _movie(
    mid: int,
    title: str,
    *,
    date: str = "2024-05-01",
    lang: str = "te",
    genres: list[int] | None = None,
    overview: str = "",
    platforms: list[str] | None = None,
    is_dub: bool = False,
) -> dict:
    platforms = ["Netflix"] if platforms is None else platforms
    return {
        "id": mid,
        "title": title,
        "release_date": date,
        "original_language": lang,
        "genre_ids": genres or [18],
        "overview": overview,
        "vote_average": 7.2,
        "vote_count": 400,
        "popularity": 30.0,
        "is_dub": is_dub,
        "platforms": platforms,
        "deeplinks": {
            p: {"platform": p, "package": "com.x", "launch_url": p.lower() + "://x", "web_url": "https://x"}
            for p in platforms
        },
        "moods": [],
    }


def test_comedy_and_thriller_baselines() -> None:
    clf = TeluguClassifier()
    comedy = clf.classify(_movie(1, "Jathi Ratnalu", genres=[35], overview="Three friends land in hilarious misunderstandings"))
    thriller = clf.classify(
        _movie(2, "Kshanam", genres=[53, 9648], overview="A man hunts a missing child through a tense mystery")
    )
    assert comedy["comedy"] > comedy["horror"]
    assert thriller["thriller"] > thriller["romance"]
    assert thriller["edge_of_seat"] > comedy["edge_of_seat"]


def test_seed_titles_hit_the_top_bucket() -> None:
    clf = TeluguClassifier()
    kshanam = clf.classify(_movie(3, "Kshanam", genres=[]))
    assert kshanam["edge_of_seat"] >= 0.9


def test_edge_score_is_high_for_verified_tension_picks() -> None:
    clf = TeluguClassifier()
    moods = clf.classify(_movie(4, "Evaru", genres=[53, 80], overview="A cop, a widow and a confession that never adds up"))
    score = clf.edge_score(_movie(4, "Evaru", genres=[53, 80], overview="A cop, a widow and a confession that never adds up"), moods)
    assert score >= 78
    comedy = clf.classify(_movie(5, "Venky", genres=[35], overview="A funny family comedy"))
    assert clf.edge_score(_movie(5, "Venky", genres=[35], overview="A funny family comedy"), comedy) < 78


def test_telugu_confidence_flags_dubs_and_non_telugu() -> None:
    telugu = TeluguClassifier.telugu_confidence(_movie(6, "RRR", lang="te"))
    tamil = TeluguClassifier.telugu_confidence(_movie(7, "Jailer 2", lang="ta"))
    dubbed = TeluguClassifier.telugu_confidence(_movie(8, "Haiku", lang="te", is_dub=True))
    assert telugu["conf"] >= 85
    assert tamil["conf"] <= 45
    assert dubbed["conf"] <= 30
    assert "dubbed" in dubbed["verdict"].lower()


def test_ott_router_prefers_available_platform_with_deep_link() -> None:
    movies = [
        _movie(10, "Kshanam", genres=[53], platforms=["Sun NXT"]),
        _movie(11, "Jathi Ratnalu", genres=[35], platforms=["Amazon Prime Video"]),
        _movie(12, "418", genres=[27, 53], platforms=["Netflix"]),
        _movie(13, "Random", genres=[35], platforms=[]),
    ]
    catalog = {
        "year": 2026,
        "current_month": 11,
        "fresh_ott": [],
        "social_trending": [],
        "classics_2000s": [],
        "mood_rails": {},
        "monthly": {"11": movies},
    }
    metrics = classify_catalog(catalog, {"Netflix": "com.netflix.ninja"})
    assert metrics["movies"] == 4
    by_id = {m["id"]: m for m in movies}
    assert by_id[10]["ott_pick"]["platform"] == "Sun NXT"
    assert by_id[13]["ott_pick"]["platform"] == ""
    assert "OTT" in by_id[13]["ott_pick"]["reason"] or "theatrical" in by_id[13]["ott_pick"]["reason"].lower()
    for m in movies:
        assert set(m["moods"]) <= set(MOODS)
        assert m["moods"]
        assert "telugu_conf" in m and "edge_score" in m


def test_client_model_export_is_small_and_shaped_for_the_tv() -> None:
    clf = TeluguClassifier()
    movies = [_movie(i, f"Title {i}", genres=[35 if i % 2 else 53], overview="plot words " * 12) for i in range(60)]
    clf.fit(movies)
    export = clf.export_client()
    assert export["moods"] == list(MOODS)
    assert export["vocab"] and export["idf"] and len(export["vocab"]) == len(export["idf"])
    assert all(len(export["weights"][m]) == len(export["vocab"]) for m in MOODS)
    assert export["stats"]["holdout"]


def test_rail_stamping_keeps_menu_coherent_and_propagates_to_copies() -> None:
    """A whodunit comedy in the Comedy rail must still advertise Comedy, even
    when the classifier's top moods are Thriller/Edge-of-seat — and every
    duplicate copy of the movie (monthly merge) must carry the same chips."""
    whodunit = _movie(
        30,
        "Agent Sai Srinivasa Athreya",
        genres=[80, 35, 9648],
        overview="A brilliant detective from Nellore investigates a murder case with a mystery suspect",
    )
    catalog = {
        "year": 2026,
        "current_month": 11,
        "fresh_ott": [],
        "social_trending": [],
        "classics_2000s": [],
        "mood_rails": {"comedy": [whodunit]},
        "monthly": {"11": [dict(whodunit)]},  # duplicate copy, same id
    }
    metrics = classify_catalog(catalog, {})
    stamped = catalog["mood_rails"]["comedy"][0]["moods"]
    assert "comedy" in stamped, f"rail mood missing from chips: {stamped}"
    assert len(stamped) <= 3
    assert metrics["stats"].get("rail_stamped", 0) >= 0
    # the duplicate copy inherits the stamped chips
    assert catalog["monthly"]["11"][0]["moods"] == stamped


def test_saturated_student_cannot_promote_a_mood_without_evidence() -> None:
    """Zero genre + zero lexicon evidence for a mood must keep its score well
    under the 0.42 selection threshold, even when the text student saturates."""
    clf = TeluguClassifier()
    docs = [_movie(i, f"Plot {i}", genres=[35 if i % 2 else 27], overview="a horror story of ghosts and spirits and demon curses " * 4) for i in range(80)]
    clf.fit(docs)
    innocent = _movie(200, "Happy Days", genres=[10749], overview="A love story with warm music and gentle laughter")
    scores = clf.classify(innocent)
    assert scores["horror"] < 0.42, f"horror leaked with no structural evidence: {scores['horror']}"


def test_social_gold_holdout_fixture_is_loadable_and_labelled() -> None:
    """The community-sourced XY fixture (Reddit/X/Instagram) must stay loadable
    with valid mood labels and rating bands — the audit gate depends on it."""
    import json
    from pathlib import Path

    fixture = Path(__file__).resolve().parent.parent / "tests" / "data" / "social_mood_gold.json"
    assert fixture.exists(), "social mood gold fixture missing"
    data = json.loads(fixture.read_text(encoding="utf-8"))
    items = data.get("items") or []
    assert items, "fixture has no gold mentions"
    for it in items:
        assert it["mood"] in MOODS
        assert it["rating_band"] in {"high", "mid", "low"}
        assert it["platform"] in {"reddit", "x", "instagram", "web"}


def test_ott_pick_always_names_a_streaming_platform() -> None:
    """The chosen menu (Netflix, Amazon Prime, ...) must match reality: for every
    catalog title, ott_pick.platform is one of the title's own platforms."""
    import json
    from pathlib import Path

    cache = Path(__file__).resolve().parent.parent / ".catalog_cache.json"
    if not cache.exists():
        return  # CI feeds build their own cache; nothing to check offline
    catalog = json.loads(cache.read_text(encoding="utf-8"))
    checked = 0
    for rail in (catalog.get("mood_rails") or {}).values():
        for m in rail or []:
            platforms = [str(p) for p in (m.get("platforms") or [])]
            pick = str((m.get("ott_pick") or {}).get("platform") or "")
            if not platforms:
                assert not pick, f"{m.get('title')} picked '{pick}' with no platforms"
                continue
            assert pick in platforms, f"{m.get('title')}: pick '{pick}' not in {platforms}"
            checked += 1
    assert checked > 0


def test_finalize_catalog_builds_edge_and_november_spotlight_rails() -> None:
    streaming = _movie(21, "418", date="2026-11-20", genres=[27, 53], overview="campus superstition thriller")
    theatrical = _movie(22, "Bhogi", date="2026-11-27", genres=[53], overview="a tense chase thriller", platforms=[])
    other = _movie(23, "Summer", date="2026-11-06", genres=[35, 10751], overview="a family comedy")
    catalog = {
        "year": 2026,
        "current_month": 11,
        "hero": streaming,
        "fresh_ott": [streaming],
        "social_trending": [],
        "classics_2000s": [],
        "mood_rails": {"thriller": [streaming, theatrical], "comedy": [other]},
        "monthly": {"11": [streaming, theatrical, other]},
    }
    metrics = finalize_catalog(catalog)

    assert metrics["nov_stats"]["month"] == 11
    assert metrics["nov_stats"]["streaming"] >= 1
    spotlight = catalog["nov_spotlight"]
    assert spotlight and spotlight[0]["platforms"], "streaming titles must lead the month spotlight"
    assert set(catalog["classifier_model"]) >= {"moods", "vocab", "weights", "labels", "stats"}

    edge = catalog["edge_of_seat"]
    assert edge and all(m.get("edge_score", 0) >= 1 for m in edge)
    assert catalog["mood_rails"]["edge_of_seat"] == edge
    assert all("edge_of_seat" in (m.get("moods") or []) for m in edge)
    assert catalog["classifier_engine"]


def test_multi_rail_stamping_preserves_all_rails_without_clobbering() -> None:
    """A movie in comedy + thriller + adventure rails (e.g. Kick) must keep
    comedy stamped even after later rails are visited."""
    kick_c = _movie(60807, "Kick", genres=[28, 35, 53], overview="A thrill-seeking man pulls off daring heists")
    kick_t = dict(kick_c)
    kick_a = dict(kick_c)
    catalog = {
        "year": 2026,
        "current_month": 11,
        "fresh_ott": [dict(kick_c)],
        "social_trending": [],
        "classics_2000s": [],
        "mood_rails": {
            "comedy": [kick_c],
            "thriller": [kick_t],
            "adventure": [kick_a],
        },
        "monthly": {"11": [dict(kick_c)]},
    }
    classify_catalog(catalog, {})
    for copy in (kick_c, kick_t, kick_a, catalog["fresh_ott"][0], catalog["monthly"]["11"][0]):
        assert {"comedy", "thriller", "adventure"} <= set(copy["moods"]), f"lost rail mood: {copy['moods']}"
        assert copy["moods"] == kick_c["moods"]


def test_duplicate_movie_copies_with_different_metadata_classify_identically() -> None:
    """When fresh_ott and monthly hold separate dicts for the same movie ID
    (monthly having extra cast/director text), both copies must receive the
    same mood_scores, moods, edge_score, and ott_pick."""
    fresh_copy = _movie(1428295, "Comrade Kalyan", genres=[10749, 28, 18], overview="An activist fights for his community")
    monthly_copy = dict(fresh_copy)
    monthly_copy["cast"] = "Sree Vishnu, Mahima Nambiar"
    monthly_copy["director"] = "Janakiram Marella"
    catalog = {
        "year": 2026,
        "current_month": 11,
        "fresh_ott": [fresh_copy],
        "social_trending": [],
        "classics_2000s": [],
        "mood_rails": {},
        "monthly": {"11": [monthly_copy]},
    }
    classify_catalog(catalog, {"Netflix": "com.netflix.ninja"})
    assert fresh_copy["mood_scores"] == monthly_copy["mood_scores"]
    assert fresh_copy["moods"] == monthly_copy["moods"]
    assert fresh_copy["edge_score"] == monthly_copy["edge_score"]
    assert fresh_copy["ott_pick"] == monthly_copy["ott_pick"]
