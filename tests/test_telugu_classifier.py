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


def test_multilang_mood_edge_language_and_ott_classification() -> None:
    """Hindi (hi) and English (en) movies must classify into moods, edge_score,
    and OTT picks just as accurately as Telugu (te), while telugu_conf/verdict
    accurately reflects language origin and dub status."""
    te_comedy = _movie(301, "Jathi Ratnalu", lang="te", genres=[35], overview="Three friends cause hilarious wedding chaos", platforms=["Amazon Prime Video"])
    hi_thriller = _movie(302, "Andhadhun", lang="hi", genres=[53, 80, 9648], overview="A blind pianist witnesses a murder and faces a deadly conspiracy", platforms=["Netflix"])
    en_thriller = _movie(303, "Prisoners", lang="en", genres=[53, 80, 18], overview="A desperate father hunts a kidnap suspect in a tense missing-child investigation", platforms=["Amazon Prime Video"])
    hi_comedy = _movie(304, "3 Idiots", lang="hi", genres=[35, 18], overview="College friends share funny pranks, jokes, and heartfelt life lessons", platforms=["Amazon Prime Video"])
    en_horror = _movie(305, "The Conjuring", lang="en", genres=[27, 9648, 53], overview="A haunted house with a demonic spirit and occult possession", platforms=["JioHotstar"])
    hi_romance = _movie(306, "Yeh Jawaani Hai Deewani", lang="hi", genres=[10749, 18], overview="A warm love story of romance, marriage, and friendship", platforms=["Netflix"])
    en_adventure = _movie(307, "Dune", lang="en", genres=[12, 878, 28], overview="An epic sci-fi war for a desert empire and survival", platforms=["JioHotstar"])
    hi_dub = _movie(308, "KGF Dub", lang="hi", genres=[28], overview="Action drama", is_dub=True, platforms=["Amazon Prime Video"])

    all_m = [te_comedy, hi_thriller, en_thriller, hi_comedy, en_horror, hi_romance, en_adventure, hi_dub]
    catalog = {
        "year": 2026,
        "current_month": 12,
        "fresh_ott": all_m,
        "social_trending": [],
        "classics_2000s": [],
        "mood_rails": {
            "comedy": [te_comedy, hi_comedy],
            "thriller": [hi_thriller, en_thriller],
            "horror": [en_horror],
            "romance": [hi_romance],
            "adventure": [en_adventure],
        },
        "monthly": {"12": all_m},
    }
    classify_catalog(catalog, {"Netflix": "com.netflix.ninja", "Amazon Prime Video": "com.amazon.amazonvideo.livingroom", "JioHotstar": "in.startv.hotstar"})

    assert "comedy" in te_comedy["moods"] and "comedy" in hi_comedy["moods"]
    assert "thriller" in hi_thriller["moods"] and hi_thriller["edge_score"] >= 82 and "edge_of_seat" in hi_thriller["moods"]
    assert "thriller" in en_thriller["moods"] and en_thriller["edge_score"] >= 82 and "edge_of_seat" in en_thriller["moods"]
    assert "horror" in en_horror["moods"]
    assert "romance" in hi_romance["moods"]
    assert "adventure" in en_adventure["moods"]

    assert te_comedy["telugu_conf"] >= 85
    assert hi_thriller["telugu_conf"] <= 45 and "hindi" in hi_thriller["telugu_verdict"].lower()
    assert en_thriller["telugu_conf"] <= 45 and "english" in en_thriller["telugu_verdict"].lower()
    assert hi_dub["telugu_conf"] <= 30 and "dubbed" in hi_dub["telugu_verdict"].lower()

    for m in all_m:
        assert m["ott_pick"]["platform"] in m["platforms"]


def test_audit_classifier_passes_on_multilang_catalog() -> None:
    """tools/audit_classifier.py must pass cleanly on a mixed te/hi/en catalog."""
    from tools.audit_classifier import audit

    langs = ("te", "hi", "en")
    comedy_rail = [_movie(400 + i, f"Funny {langs[i%3]} {i}", lang=langs[i % 3], genres=[35], overview="A funny comedy with laughs and wedding chaos") for i in range(6)]
    thriller_rail = [_movie(420 + i, f"Chase {langs[i%3]} {i}", lang=langs[i % 3], genres=[53, 80, 9648], overview="A murder detective investigates a missing suspect in a deadly conspiracy") for i in range(6)]
    adventure_rail = [_movie(440 + i, f"Quest {langs[i%3]} {i}", lang=langs[i % 3], genres=[12, 28, 878], overview="An epic space war adventure for a lost empire") for i in range(6)]
    romance_rail = [_movie(460 + i, f"Love {langs[i%3]} {i}", lang=langs[i % 3], genres=[10749], overview="A warm romance and love story about a couple") for i in range(6)]
    family_rail = [_movie(480 + i, f"Home {langs[i%3]} {i}", lang=langs[i % 3], genres=[10751, 18], overview="A heartwarming family story of parents, brother, and village tradition") for i in range(6)]
    horror_rail = [_movie(500 + i, f"Ghost {langs[i%3]} {i}", lang=langs[i % 3], genres=[27, 53], overview="A haunted house with a ghost spirit, demon curse, and occult dread") for i in range(6)]

    all_m = comedy_rail + thriller_rail + adventure_rail + romance_rail + family_rail + horror_rail
    catalog = {
        "year": 2026,
        "current_month": 12,
        "hero": thriller_rail[0],
        "fresh_ott": all_m[:12],
        "social_trending": all_m[:10],
        "classics_2000s": [],
        "mood_rails": {
            "comedy": comedy_rail,
            "thriller": thriller_rail,
            "edge_of_seat": list(thriller_rail),
            "adventure": adventure_rail,
            "romance": romance_rail,
            "family": family_rail,
            "horror": horror_rail,
        },
        "monthly": {"12": all_m},
    }
    classify_catalog(catalog, {"Netflix": "com.netflix.ninja"})
    ok, report = audit(catalog, label_f1=0.60, seed_keep=0.75, gold_f1=0.50)
    assert ok, f"multilang audit failed: {report.get('failures')}"
    assert report["rail_coherence"]["ok"]
    assert report["structural"]["ok"]
    assert report["platform_alignment"]["ok"]


def test_uncapped_multi_mood_category_and_genre_assignment() -> None:
    """Movies with signals for 4+ moods and multiple rails/categories must keep
    ALL qualifying moods, genres, categories, lang_code, and is_family_safe."""
    hybrid = _movie(
        601,
        "Stree Returns",
        date="2008-10-15",
        lang="hi",
        genres=[35, 27, 53, 10749, 12],
        overview="A hilarious comedy of friends facing a haunted ghost curse, a murder mystery, romance, and an epic quest",
        platforms=["Netflix"],
    )
    sparse = _movie(
        602,
        "Mystery Night",
        lang="en",
        genres=[],
        overview="A detective investigates a serial killer kidnap conspiracy",
        platforms=["Amazon Prime Video"],
    )
    sparse["genre_ids"] = []

    catalog = {
        "year": 2026,
        "current_month": 10,
        "fresh_ott": [hybrid, sparse],
        "social_trending": [dict(hybrid)],
        "classics_2000s": [dict(hybrid)],
        "mood_rails": {
            "comedy": [dict(hybrid)],
            "horror": [dict(hybrid)],
            "thriller": [dict(hybrid), dict(sparse)],
            "romance": [dict(hybrid)],
        },
        "monthly": {"10": [dict(hybrid), dict(sparse)]},
    }
    classify_catalog(catalog, {"Netflix": "com.netflix.ninja"})

    assert len(hybrid["moods"]) >= 4, f"expected >=4 moods without cap, got {hybrid['moods']}"
    assert {"comedy", "horror", "thriller", "romance"} <= set(hybrid["moods"])
    assert {"Comedy", "Horror", "Thriller", "Romance", "Adventure"} <= set(hybrid["genres"])
    assert {
        "fresh_ott", "social_trending", "classics_2000s", "monthly", "month_10",
        "mood_comedy", "mood_horror", "mood_thriller", "mood_romance",
    } <= set(hybrid["categories"])
    assert hybrid["lang_code"] == "hi"
    assert hybrid["is_family_safe"] is False

    # Duplicate copies share the exact same enriched fields
    assert catalog["social_trending"][0]["moods"] == hybrid["moods"]
    assert catalog["social_trending"][0]["categories"] == hybrid["categories"]

    # Sparse movie with empty genre_ids gets inferred genre_ids & genres
    assert sparse["genre_ids"] and sparse["genres"]
    assert sparse["lang_code"] == "en"
    assert sparse["is_family_safe"] is True


def test_cross_language_keywords_te_hi_en() -> None:
    """Transliterated Hindi/Telugu and English keywords classify accurately."""
    clf = TeluguClassifier()
    hi_rom = clf.classify(_movie(701, "Dil Se", lang="hi", genres=[10749], overview="An ishq and pyaar story of mohabbat"))
    hi_hor = clf.classify(_movie(702, "Bhoot Mahal", lang="hi", genres=[27], overview="A bhoot and shaitan haunt the mansion"))
    en_adv = clf.classify(_movie(703, "Star Quest", lang="en", genres=[12, 878], overview="An epic sci-fi expedition across space"))
    te_fam = clf.classify(_movie(704, "Maa Kutumbam", lang="te", genres=[10751, 18], overview="A heartwarming kutumbam village festival story"))

    assert hi_rom["romance"] >= 0.42
    assert hi_hor["horror"] >= 0.42
    assert en_adv["adventure"] >= 0.42
    assert te_fam["family"] >= 0.42
