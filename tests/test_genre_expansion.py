"""Offline tests for genre expansion (>50 fan-acclaimed per genre)."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

import genre_expansion as ge

REPO_ROOT = Path(__file__).resolve().parent.parent


# --------------------------------------------------------------------------
# Prompt templates / Agent Reach queries (prompt-engineering patterns)
# --------------------------------------------------------------------------


def test_query_templates_have_hierarchy_fewshot_and_verification() -> None:
    for key in ("web_imdb", "web_justwatch", "reddit_fan", "web_fan_poll"):
        assert key in ge.QUERY_TEMPLATES
        tpl = ge.QUERY_TEMPLATES[key]
        assert tpl["system"] and tpl["instruction"] and tpl["output_format"]
        assert tpl["few_shot"], f"{key} needs few-shot examples (show, don't tell)"
        assert tpl["verify"], f"{key} needs a self-verification checklist"
    prompt = ge.render_prompt("reddit_fan", genre="Horror", lang="te")
    assert "r/tollywood" in prompt
    assert "Horror" in prompt and "Telugu" in prompt
    assert "VERIFY BEFORE ANSWERING" in prompt


def test_build_queries_order_and_channels() -> None:
    queries = ge.build_queries("Horror", "te")
    assert [q["channel"] for q in queries] == ["web", "reddit", "web", "web"]
    assert "horror" in queries[0]["query"] and "imdb" in queries[0]["query"].lower()
    assert "2000-2026" in queries[0]["query"]
    assert "r/tollywood" in queries[1]["query"]
    assert all(q["action"] == "search" for q in queries)


# --------------------------------------------------------------------------
# Extraction from real-shaped Agent Reach payloads
# --------------------------------------------------------------------------

IMDB_LIST_TEXT = """### 3. Masooda

2022
7.2 (1.6K)Rate

A mother and daughter turn.

### 6. Arundhati

2009
7.4 (3.5K)Rate

A brave queen battles an evil mystic.

# Pindam (7.7)

One of the best Telugu horror films.

Masooda

IMDb rating: 7.2/10
"""


def test_extract_imdb_ratings_from_list_and_roundup_shapes() -> None:
    hits = ge.extract_imdb_ratings(IMDB_LIST_TEXT)
    assert hits[ge.norm_key("Masooda")]["imdb_rating"] == 7.2
    assert hits[ge.norm_key("Arundhati")]["imdb_rating"] == 7.4
    assert hits[ge.norm_key("Pindam")]["imdb_rating"] == 7.7
    assert hits[ge.norm_key("Masooda")]["imdb_votes"] == "1.6K"


def test_extract_imdb_ratings_rejects_junk() -> None:
    hits = ge.extract_imdb_ratings("Top telugu horror movies (no dubbing)\nIMDb rating: 9.9/10\nBy HighOnMovie")
    assert all(len(k) >= 4 for k in hits)
    assert ge.norm_key("Top telugu horror movies (no dubbing)") not in hits


def test_extract_ranked_titles_from_reddit_comments() -> None:
    text = """> Masooda,aa intlo,kshudra
> 1.Deyyam (peak RGV films basically)
> Arundhati 2009
**u/someone** · 17 points · July 6, 2026
Is there any good horror movies from Tollywood recently?"""
    titles = ge.extract_ranked_titles(text)
    assert "Masooda" in titles
    assert "Aa intlo" in titles or "aa intlo" in titles
    assert not any("points" in t for t in titles)


def test_collect_signals_merges_imdb_and_mentions() -> None:
    items = [
        {"title": "Any Good Telugu Horror Movies : r/tollywood", "text": "Masooda is great. Deyyam is peak."},
        {"title": "Best horror OTT", "text": "### 1. Masooda\n\n7.2 (1.6K)"},
    ]
    signals = ge.collect_signals(items, "reddit")
    assert signals[ge.norm_key("Masooda")]["imdb_rating"] == 7.2
    assert signals[ge.norm_key("Masooda")]["mentions"] >= 2
    assert "reddit" in signals[ge.norm_key("Masooda")]["sources"]


# --------------------------------------------------------------------------
# Fan-consensus classifier + gates
# --------------------------------------------------------------------------


def test_bayesian_shrinks_low_vote_outliers() -> None:
    assert ge.bayesian_rating(10.0, 3) < ge.bayesian_rating(8.0, 5000)
    assert ge.bayesian_rating(0, 0) == 6.6


def test_rating_gate_strict_and_relaxed() -> None:
    strong = {"vote_average": 8.0, "vote_count": 500, "release_date": "2024-01-01"}
    weak = {"vote_average": 9.0, "vote_count": 2, "release_date": "2024-01-01"}
    assert ge.passes_rating_gate(strong, None)
    assert not ge.passes_rating_gate(weak, None)
    # Fan-vouched: 2 TMDB votes alone never pass, but >=3 fan mentions with a
    # strong TMDB average do (scarce-genre long tail), as does an IMDb rating.
    assert ge.passes_rating_gate(weak, {"mentions": 5}, relaxed=True) is True
    assert ge.passes_rating_gate(weak, {"mentions": 1}, relaxed=True) is False
    assert ge.passes_rating_gate({"vote_average": 7.0, "vote_count": 4, "release_date": "2023-06-01"}, {"mentions": 4}, relaxed=True)
    assert ge.passes_rating_gate(weak, {"imdb_rating": 7.5}, relaxed=True)
    # Global year >= 2000 enforced across ALL languages (te, hi, en) + missing year.
    for lang in ("te", "hi", "en"):
        old = {"vote_average": 8.8, "vote_count": 2000, "original_language": lang, "release_date": "1995-05-01"}
        assert not ge.passes_rating_gate(old, {"imdb_rating": 9.0}, relaxed=True)
    assert not ge.passes_rating_gate({"vote_average": 8.8, "vote_count": 2000}, None)


def test_fan_consensus_rewardss_multi_source_acclaim() -> None:
    movie = {"vote_average": 7.4, "vote_count": 3000, "platforms": ["Netflix"]}
    solo = ge.fan_consensus_score(movie, None)
    fan = ge.fan_consensus_score(movie, {"imdb_rating": 8.6, "mentions": 10, "sources": {"reddit", "web"}})
    assert fan["score"] > solo["score"]
    assert fan["imdb_rating"] == 8.6 and fan["reddit_mentions"] == 10
    assert "TMDB" in fan["sources"] and "reddit" in fan["sources"]
    assert fan["grade"].startswith("A") or fan["grade"].startswith("S")


# --------------------------------------------------------------------------
# Counting / planning: scarce genres report ceilings, never pad
# --------------------------------------------------------------------------


def _movie(mid, genres, lang, *, dub=False, rating=7.5, votes=500):
    return {
        "id": mid,
        "title": f"Film {mid}",
        "genre_ids": genres,
        "original_language": lang,
        "lang_code": lang,
        "is_dub": dub,
        "vote_average": rating,
        "vote_count": votes,
        "release_date": "2020-01-01",
    }


def test_count_excludes_dubs_synthetics_and_pre_2000() -> None:
    movies = [
        _movie(1, [878], "te"),                      # Telugu Sci-Fi counts
        _movie(2, [878], "te", dub=True),            # Telugu dub must not count
        _movie(9_000_001, [878], "te"),              # synthetic placeholder
        _movie(3, [878], "en"),
        {**_movie(4, [878], "te"), "release_date": "1991-08-18"},  # pre-2000 te excluded
        {**_movie(5, [878], "hi"), "release_date": "1995-10-20"},  # pre-2000 hi excluded
        {**_movie(6, [878], "en"), "release_date": "1999-03-31"},  # pre-2000 en excluded
    ]
    counts = ge.count_by_genre_language(movies)
    assert counts["Sci-Fi"]["te"] == 1
    assert counts["Sci-Fi"]["total"] == 2


def test_curated_modern_seeds_strictly_2000_plus_and_cover_2024_2026() -> None:
    assert ge.MIN_RELEASE_YEAR == 2000
    assert ge.CURATED_MODERN_SEEDS
    assert all(entry["year"] >= 2000 for entry in ge.CURATED_MODERN_SEEDS)
    for lang in ("te", "hi", "en"):
        recent = [e for e in ge.curated_seed_titles(lang=lang) if e["year"] >= 2024]
        assert len(recent) >= 8, f"expected >=8 2024+ curated seeds for {lang}"
    hi_comedy = {e["title"] for e in ge.curated_seed_titles(lang="hi", genre="Comedy")}
    assert "Laapataa Ladies" in hi_comedy
    te_thriller = {e["title"] for e in ge.curated_seed_titles(lang="te", genre="Thriller")}
    assert "Lucky Baskhar" in te_thriller and "Court: State vs a Nobody" in te_thriller
    en_scifi = {e["title"] for e in ge.curated_seed_titles(lang="en", genre="Sci-Fi")}
    assert "Dune: Part Two" in en_scifi and "Mickey 17" in en_scifi


def test_shortfalls_lists_per_language_then_overall() -> None:
    counts = ge.count_by_genre_language([_movie(1, [35], "en")])
    gaps = ge.shortfalls(counts, target=3, genres=["Comedy"])
    assert {g["lang"] for g in gaps} == {"te", "hi", "en", None}
    assert gaps[0]["need"] == 3


# --------------------------------------------------------------------------
# End-to-end expansion with injectable fetchers (offline fakes)
# --------------------------------------------------------------------------


def _fake_world():
    """TMDB supply: en Comedy abundant, te Sci-Fi ceiling is 2 titles."""
    pool = []
    mid = 100
    for i in range(4):
        pool.append(_movie(mid, [35], "en", rating=8.0 - i * 0.1))
        mid += 1
    for i in range(2):
        pool.append(_movie(mid, [878], "te", rating=7.8 - i * 0.2, votes=80))
        mid += 1
    # A Reddit troll pick: fans joke-list it as horror, TMDB says Comedy.
    pool.append(_movie(mid, [35], "te", rating=5.0, votes=900))
    troll_id = mid
    return pool, troll_id


def test_expand_genres_tops_up_and_reports_ceiling(monkeypatch) -> None:
    pool, troll_id = _fake_world()
    existing = [_movie(1, [35], "en")]  # en Comedy already has 1

    def discover(*, lang, genre_id, sort_by, vote_gte, ott_only, pages):
        return [dict(m) for m in pool if genre_id in m["genre_ids"] and (lang is None or m["original_language"] == lang)]

    def search(title, lang):
        for m in pool:
            if ge.norm_key(m["title"]) == ge.norm_key(title):
                return dict(m)
        return None

    def enrich(candidates, require_ott):
        out = []
        for c in candidates:
            item = dict(c)
            item["platforms"] = ["Netflix"] if not require_ott or int(c["id"]) % 2 == 0 else []
            out.append(item)
        return out

    def agent(genre, lang):
        signals = {
            ge.norm_key("Film 999"): {"title": "Film 999", "imdb_rating": 7.9, "mentions": 6, "sources": {"web", "reddit"}},
        }
        return signals, []

    new_movies, report = ge.expand_genres(
        existing_movies=existing,
        discover_fn=discover,
        search_fn=search,
        enrich_fn=enrich,
        agent_fetch_fn=agent,
        target=3,
        genres=["Comedy", "Sci-Fi"],
    )
    added_ids = {int(m["id"]) for m in new_movies}
    assert troll_id not in added_ids  # low-rated, wrong-genre troll pick dies at gates
    assert report["counts_after"]["Comedy"]["en"] >= 3
    # Telugu Sci-Fi supply ceiling (2) is reported, not padded with the troll/dubs.
    te_scifi = [s for s in report["shortfalls_remaining"] if s["genre"] == "Sci-Fi" and s["lang"] == "te"]
    assert te_scifi and te_scifi[0]["have"] == 2
    assert all(m["fan_consensus"]["score"] > 0 for m in new_movies)
    assert all("genre_expansion" in (m.get("categories") or []) for m in new_movies)


def test_expand_genres_never_raises_on_fetch_failures() -> None:
    def boom(*a, **k):
        raise RuntimeError("network down")

    new_movies, report = ge.expand_genres(
        existing_movies=[],
        discover_fn=boom,
        search_fn=boom,
        enrich_fn=boom,
        agent_fetch_fn=lambda g, l: (_ for _ in ()).throw(RuntimeError("no cli")),
        target=2,
        genres=["Horror"],
    )
    assert new_movies == []
    assert report["shortfalls_remaining"]


def test_fetch_agent_signals_maps_upstream_errors() -> None:
    class Result:
        ok = False
        error_code = "NEED_SETUP"
        items = []

    signals, errors = ge.fetch_agent_signals("Horror", "te", runner=lambda *a, **k: Result())
    assert signals == {}
    assert errors and all("NEED_SETUP" in e for e in errors)


# --------------------------------------------------------------------------
# Built page: every selectable genre has >50 titles; showcase is fan-ranked
# --------------------------------------------------------------------------


def _built_catalog() -> dict:
    index = REPO_ROOT / "index.html"
    text = index.read_text(encoding="utf-8", errors="ignore")
    m = re.search(r'id="ht-catalog-data"[^>]*>(.*?)</script>', text, re.S)
    assert m, "built index.html must embed ht-catalog-data"
    import html as html_mod

    return json.loads(html_mod.unescape(m.group(1).strip()))


@pytest.mark.skipif(not (REPO_ROOT / "index.html").exists(), reason="index.html not built yet")
def test_built_catalog_has_over_50_per_selectable_genre() -> None:
    catalog = _built_catalog()
    counts = ge.count_by_genre_language(list(catalog.values()))
    for genre in ge.SELECTABLE_GENRES:
        assert counts[genre]["total"] >= 51, (
            f"{genre} has only {counts[genre]['total']} titles in the built catalog (need >50)"
        )


@pytest.mark.skipif(not (REPO_ROOT / "index.html").exists(), reason="index.html not built yet")
def test_built_catalog_expansion_titles_carry_fan_consensus() -> None:
    catalog = _built_catalog()
    expanded = [m for m in catalog.values() if "genre_expansion" in (m.get("categories") or [])]
    if not expanded:
        # Pre-expansion index (e.g. the commit that introduces this feature):
        # the daily CI rebuild populates genre_expansion, after which this
        # assertion becomes live. Skipping here avoids deadlocking that rebuild.
        pytest.skip("index built before genre expansion; CI rebuild will populate it")
    assert all((m.get("fan_consensus") or {}).get("score") for m in expanded)
