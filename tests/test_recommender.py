"""Unit tests for the pure recommendation helpers (no network, no browser)."""

from __future__ import annotations

from datetime import date

from recommender import (
    MIN_RELEASE_YEAR,
    bayesian_quality,
    build_tfidf_idf,
    detect_catalog_outliers,
    diverse_pick,
    evaluate_catalog_model,
    filter_modern_releases,
    freshness_score,
    interleave_rail_by_language,
    is_hidden_gem,
    is_modern_release,
    is_new,
    is_valid_english_year,
    mmr_rerank,
    movie_release_year,
    quality_score,
    rank_rail,
    similarity,
    tfidf_cosine_similarity,
    why_text,
)

TODAY = date(2026, 12, 10)


def _movie(mid: int, mood: str, *, released: str = "2026-12-01", score: float = 0.0,
           genres: list[int] | None = None, platform: str = "") -> dict:
    movie = {
        "id": mid,
        "title": f"Title {mid}",
        "release_date": released,
        "genre_ids": genres or [53],
        "moods": [mood],
        "vote_average": 8.0,
        "popularity": 20.0,
        "social": {"bayesian": 7.5, "social_score": 80.0, "match_pct": 90, "badge": "Pick"},
        "_score": score,
    }
    if platform:
        movie["platforms"] = [platform]
        movie["ott_pick"] = {"platform": platform}
    return movie


def test_freshness_is_bounded_and_decays() -> None:
    assert freshness_score("2026-12-10", TODAY) == 1.0
    assert freshness_score("2026-12-11", TODAY) == 0.0  # unreleased/future gets zero boost
    half = freshness_score("2026-11-10", TODAY)  # 30 days
    quarter = freshness_score("2026-10-11", TODAY)  # 60 days
    assert 0.49 <= half <= 0.51
    assert quarter < half
    assert freshness_score("2005-08-10", TODAY) < 0.01
    assert freshness_score("", TODAY) == 0.0
    assert freshness_score(None, TODAY) == 0.0


def test_is_new_window_only_includes_released_recent_titles() -> None:
    assert is_new("2026-12-05", TODAY)
    assert is_new("2026-11-25", TODAY)  # 15 days
    assert not is_new("2026-11-01", TODAY)  # 39 days
    assert not is_new("2026-12-11", TODAY)  # tomorrow (unreleased)
    assert not is_new("2027-01-10", TODAY)  # future unreleased
    assert not is_new("2027-06-01", TODAY)
    assert not is_new("not-a-date", TODAY)


def test_similarity_uses_genres_and_moods() -> None:
    a = _movie(1, "thriller", genres=[53, 80])
    b = _movie(2, "thriller", genres=[53, 80])
    c = _movie(3, "comedy", genres=[35])
    assert similarity(a, b) == 1.0
    assert similarity(a, c) == 0.0
    assert 0.0 < similarity(a, _movie(4, "thriller", genres=[53])) < 1.0


def test_diverse_pick_breaks_same_mood_run() -> None:
    thrillers = [_movie(i, "thriller", score=10 - i) for i in range(5)]
    comedy = _movie(99, "comedy", score=1.0)
    picked = diverse_pick(
        [*thrillers, comedy],
        limit=6,
        score_fn=lambda m: m["_score"],
        max_run=2,
    )
    assert picked[0]["moods"] == ["thriller"]
    assert picked[2]["moods"] == ["comedy"], "third pick should break the thriller run"


def test_diverse_pick_keeps_all_items_and_is_deterministic() -> None:
    items = [_movie(i, "thriller", score=float(i)) for i in range(4)]
    first = diverse_pick(items, None, score_fn=lambda m: m["_score"])
    second = diverse_pick(items, None, score_fn=lambda m: m["_score"])
    assert [m["id"] for m in first] == [m["id"] for m in second]
    assert {m["id"] for m in first} == {m["id"] for m in items}


def test_quality_score_rewards_freshness_all_else_equal() -> None:
    fresh = _movie(1, "thriller", released="2026-12-09")
    old = _movie(2, "thriller", released="2005-01-01")
    assert quality_score(fresh, TODAY) > quality_score(old, TODAY)


def test_why_text_explains_new_titles() -> None:
    text = why_text(_movie(1, "thriller", released="2026-12-09", platform="aha"), TODAY)
    assert "New this week" in text
    assert "aha" in text
    assert len(text) <= 88


def test_rank_rail_respects_limit() -> None:
    items = [_movie(i, "comedy", score=float(i)) for i in range(10)]
    ranked = rank_rail(items, 3, today=TODAY, score_fn=lambda m: m["_score"])
    assert len(ranked) == 3


def test_is_hidden_gem_gates() -> None:
    gem = {"vote_average": 8.1, "popularity": 3.0, "release_date": "2019-05-01"}
    assert is_hidden_gem(gem, popularity_cap=10.0, today="2026-12-13")
    # Too popular to be a gem.
    loud = {"vote_average": 7.2, "popularity": 120.0, "release_date": "2019-05-01"}
    assert not is_hidden_gem(loud, 10.0, today="2026-12-13")
    # Quality gate.
    weak = {"vote_average": 6.4, "popularity": 2.0, "release_date": "2019-05-01"}
    assert not is_hidden_gem(weak, 10.0, today="2026-12-13")
    # Fresh titles belong to the Just Added lane, not here.
    fresh = {"vote_average": 8.5, "popularity": 2.0, "release_date": "2026-12-10"}
    assert not is_hidden_gem(fresh, 10.0, today="2026-12-13")
    # Bayesian social score wins over raw vote_average.
    social = {
        "vote_average": 0.0,
        "popularity": 1.0,
        "release_date": "2018-02-02",
        "social": {"bayesian": 7.4},
    }
    assert is_hidden_gem(social, popularity_cap=5.0, today="2026-12-13")


def _lang_movie(mid: int, lang: str, score: float = 0.0) -> dict:
    return {"id": mid, "title": f"{lang} {mid}", "lang": lang, "_score": score}


def _bucket_by_lang(m: dict) -> str:
    return str(m.get("lang") or "")


def test_interleave_rail_leads_with_telugu_and_round_robins() -> None:
    # Hindi outnumbers Telugu 2:1, but Telugu must still lead the rail and no
    # language may run ahead of the others by more than one card.
    items = (
        [_lang_movie(1, "te", 9.0), _lang_movie(2, "te", 8.0), _lang_movie(3, "te", 7.0)]
        + [_lang_movie(i, "hi", 6.0) for i in range(10, 16)]
        + [_lang_movie(99, "en", 1.0)]
    )
    rail = interleave_rail_by_language(
        items, 9, bucket_fn=_bucket_by_lang, score_fn=lambda m: m["_score"]
    )
    langs = [m["lang"] for m in rail]
    assert langs[0] == "te"
    assert langs[1] == "hi"
    assert langs[2] == "en"
    # No language appears twice in a row while another has cards left.
    for i in range(1, len(langs)):
        if langs[i] == langs[i - 1]:
            remaining = set(langs[i:]) - {langs[i]}
            assert not remaining, f"language {langs[i]} ran ahead: {langs}"


def test_interleave_rail_respects_limit_and_skips_unknown_buckets() -> None:
    items = [_lang_movie(i, "te", float(i)) for i in range(5)]
    items += [_lang_movie(50 + i, "xx", 99.0) for i in range(3)]  # dubs / unknown
    rail = interleave_rail_by_language(
        items, 3, bucket_fn=_bucket_by_lang, score_fn=lambda m: m["_score"]
    )
    assert [m["lang"] for m in rail] == ["te", "te", "te"]
    assert all(m["lang"] != "xx" for m in rail)


def test_interleave_rail_single_language_keeps_ranking() -> None:
    items = [_lang_movie(i, "hi", float(i)) for i in range(6)]
    rail = interleave_rail_by_language(
        items, 4, bucket_fn=_bucket_by_lang, score_fn=lambda m: m["_score"]
    )
    assert [m["id"] for m in rail] == [5, 4, 3, 2]


def test_global_modern_year_floor_and_outlier_segregation() -> None:
    assert MIN_RELEASE_YEAR == 2000
    # Valid 2000+ across all languages
    assert is_modern_release({"id": 1, "title": "Definitely, Maybe", "lang_code": "en", "release_date": "2008-02-08"})
    assert is_modern_release({"id": 2, "title": "Hera Pheri", "lang_code": "hi", "year": 2000})
    assert is_modern_release({"id": 3, "title": "Lucky Baskhar", "lang_code": "te", "release_date": date(2024, 10, 31)})
    # Pre-2000 rejected for ALL languages (en, hi, te, unknown)
    assert not is_modern_release({"id": 4, "title": "Pulp Fiction", "lang_code": "en", "release_date": "1994-09-10"})
    assert not is_modern_release({"id": 5, "title": "DDLJ", "lang_code": "hi", "release_date": "1995-10-20"})
    assert not is_modern_release({"id": 6, "title": "Shiva", "lang_code": "te", "release_date": "1989-10-05"})
    assert not is_valid_english_year({"id": 6, "title": "Shiva", "lang_code": "te", "release_date": "1989-10-05"})
    # Missing/malformed dates never crash and are rejected
    for bad in ({}, {"release_date": ""}, {"release_date": "TBD"}, {"year": "99"}, {"year": float("nan")}, {"year": True}, None):
        assert movie_release_year(bad) is None
        assert not is_modern_release(bad)
    assert movie_release_year({"year": 2025.0}) == 2025

    filtered = filter_modern_releases([
        {"id": 1, "title": "Modern TE", "lang_code": "te", "release_date": "2024-05-01"},
        {"id": 2, "title": "Pre-2000 TE", "lang_code": "te", "release_date": "1991-08-18"},
        {"id": 3, "title": "Pre-2000 HI", "lang_code": "hi", "release_date": "1995-10-20"},
        {"id": 4, "title": "Pre-2000 EN", "lang_code": "en", "release_date": "1999-03-31"},
        {"id": 5, "title": "Modern EN", "lang_code": "en", "release_date": "2000-01-01"},
        {"id": 6, "title": "Malformed", "lang_code": "hi", "release_date": "unknown"},
    ])
    assert [m["id"] for m in filtered] == [1, 5]

    clean, rejected = detect_catalog_outliers(
        [
            {"id": 10, "title": "Definitely, Maybe", "lang_code": "en", "release_date": "2008-02-08", "vote_average": 7.1, "vote_count": 1200},
            {"id": 11, "title": "Old English", "lang_code": "en", "release_date": "1995-09-22", "vote_average": 8.4, "vote_count": 5000},
            {"id": 14, "title": "Old Hindi", "lang_code": "hi", "release_date": "1995-10-20", "vote_average": 8.5, "vote_count": 4000},
            {"id": 15, "title": "Old Telugu", "lang_code": "te", "release_date": "1991-08-18", "vote_average": 8.2, "vote_count": 500},
            {"id": 12, "title": "Brigaded", "lang_code": "te", "release_date": "2025-01-01", "vote_average": 9.8, "vote_count": 2},
            {"id": 13, "title": "Dubbed Leak", "lang_code": "te", "release_date": "2024-01-01", "is_dub": True},
            {"id": 0, "title": ""},
        ]
    )
    assert [m["id"] for m in clean] == [10]
    assert [r["reason"] for r in rejected] == [
        "pre_2000_release",
        "pre_2000_release",
        "pre_2000_release",
        "invalid_rating_outlier",
        "language_dub_leak",
        "missing_id_or_title",
    ]


def test_diverse_pick_exclude_soft_penalize_and_lead_word_dedupe() -> None:
    items = [
        {**_movie(1, "thriller", score=10.0), "title": "Pushpa: The Rise"},
        {**_movie(2, "thriller", score=9.9), "title": "Pushpa 2: The Rule"},
        {**_movie(3, "comedy", score=9.0), "title": "The Dark Knight"},
        {**_movie(4, "romance", score=8.5), "title": "The Girl Next Door"},
        {**_movie(5, "family", score=8.0), "title": "Hi Nanna"},
    ]
    # exclude_ids removes matching items cleanly.
    picked = diverse_pick(
        items,
        4,
        score_fn=lambda m: m["_score"],
        exclude_ids={1},
    )
    assert all(m["id"] != 1 for m in picked)

    # soft_penalize_ids defers matching items without dropping them on small pools.
    soft_picked = diverse_pick(
        items,
        5,
        score_fn=lambda m: m["_score"],
        soft_penalize_ids={1, 2},
        soft_penalty=5.0,
    )
    assert [m["id"] for m in soft_picked[:3]] == [3, 4, 5]
    assert {m["id"] for m in soft_picked} == {1, 2, 3, 4, 5}

    # dedupe_lead_words=True defers sequel clusters while keeping non-article titles distinct.
    deduped = diverse_pick(
        items,
        5,
        score_fn=lambda m: m["_score"],
        dedupe_lead_words=True,
    )
    first_four_titles = [m["title"] for m in deduped[:4]]
    assert "Pushpa: The Rise" in first_four_titles
    assert "Pushpa 2: The Rule" not in first_four_titles
    assert "The Dark Knight" in first_four_titles
    assert "The Girl Next Door" in first_four_titles

    # rank_rail and interleave_rail_by_language forward the new options.
    ranked = rank_rail(items, 4, today=TODAY, score_fn=lambda m: m["_score"], exclude_ids={3}, dedupe_lead_words=True)
    assert [m["id"] for m in ranked[:3]] == [1, 4, 5]

    lang_items = [
        {**m, "lang": "te"} for m in items[:3]
    ] + [{**items[3], "lang": "hi"}]
    interleaved = interleave_rail_by_language(
        lang_items,
        4,
        bucket_fn=lambda m: m["lang"],
        score_fn=lambda m: m["_score"],
        soft_penalize_ids={1},
        soft_penalty=5.0,
        dedupe_lead_words=True,
    )
    assert interleaved[0]["id"] == 2
    assert interleaved[1]["id"] == 4


def test_why_text_avoids_match_pct_and_uses_distinct_hooks() -> None:
    new_movie = {
        **_movie(1, "thriller", released="2026-12-09", platform="aha"),
        "edge_score": 88,
        "genres": ["Thriller"],
        "director": "Sesh",
    }
    text = why_text(new_movie, TODAY)
    assert "% match" not in text.lower()
    assert "New this week" in text
    assert "88 edge" in text

    catalog_pick = {
        **_movie(2, "drama", released="2022-05-01", platform="Netflix"),
        "social": {"match_pct": 94, "badge": ""},
        "genres": ["Drama"],
        "director": "Trivikram",
    }
    older_text = why_text(catalog_pick, TODAY)
    assert "% match" not in older_text.lower()
    assert "Drama" in older_text
    assert "dir. Trivikram" in older_text
    assert "on Netflix" in older_text


def test_similarity_includes_director_and_optional_lead() -> None:
    a = {**_movie(1, "thriller", genres=[53]), "title": "HIT: The First Case", "director": "Sailesh Kolanu"}
    b = {**_movie(2, "thriller", genres=[53]), "title": "HIT: The Second Case", "director": "Sailesh Kolanu"}
    c = {**_movie(3, "thriller", genres=[53]), "title": "Other Thriller", "director": "Other Dir"}
    assert similarity(a, b) > similarity(a, c)
    assert similarity(a, b, include_lead=True) >= 0.85


def test_bayesian_quality_shrinks_low_votes_and_quality_score_uses_it() -> None:
    # A 1-vote 10/10 must never beat an acclaimed 1000-vote 8.2/10.
    assert bayesian_quality(10.0, 1) < bayesian_quality(8.2, 1000)
    assert bayesian_quality(None, 0) == 6.6
    assert bayesian_quality("bad", "bad") == 6.6

    brigaded = {
        "id": 1, "release_date": "2025-01-01", "vote_average": 10.0, "vote_count": 2,
        "popularity": 10.0, "social": {},
    }
    proven = {
        "id": 2, "release_date": "2025-01-01", "vote_average": 8.4, "vote_count": 2500,
        "popularity": 10.0, "social": {},
    }
    assert quality_score(proven, TODAY) > quality_score(brigaded, TODAY)


def test_tfidf_cosine_similarity_uses_cast_director_and_keywords() -> None:
    corpus = [
        {"id": 1, "genre_ids": [53], "moods": ["thriller"], "director": "A", "cast": "Nani, Mrunal", "keywords": ["heist", "twist"]},
        {"id": 2, "genre_ids": [53], "moods": ["thriller"], "director": "A", "cast": "Nani", "keywords": ["heist", "detective"]},
        {"id": 3, "genre_ids": [53], "moods": ["thriller"], "director": "B", "cast": "X", "keywords": ["romance"]},
        {"id": 4, "genre_ids": [35], "moods": ["comedy"], "director": "C", "cast": "Y", "keywords": ["wedding"]},
    ]
    idf = build_tfidf_idf(corpus)
    assert idf["g53"] < idf["d:a"]  # rarer director feature carries higher IDF weight
    s12 = tfidf_cosine_similarity(corpus[0], corpus[1], idf=idf)
    s13 = tfidf_cosine_similarity(corpus[0], corpus[2], idf=idf)
    s14 = tfidf_cosine_similarity(corpus[0], corpus[3], idf=idf)
    assert s12 > s13 > s14 == 0.0


def test_mmr_rerank_prevents_franchise_and_genre_clustering() -> None:
    candidates = [
        {"id": 1, "title": "Pushpa: The Rise", "release_date": "2021-12-17", "genre_ids": [28, 80], "moods": ["adventure"], "director": "Sukumar", "vote_average": 8.2, "vote_count": 1000, "_score": 10.0},
        {"id": 2, "title": "Pushpa 2: The Rule", "release_date": "2024-12-05", "genre_ids": [28, 80], "moods": ["adventure"], "director": "Sukumar", "vote_average": 8.1, "vote_count": 900, "_score": 9.9},
        {"id": 3, "title": "Pushpa 3: The Rampage", "release_date": "2026-06-01", "genre_ids": [28, 80], "moods": ["adventure"], "director": "Sukumar", "vote_average": 8.0, "vote_count": 800, "_score": 9.8},
        {"id": 4, "title": "Laapataa Ladies", "release_date": "2024-03-01", "genre_ids": [35, 18], "moods": ["comedy", "family"], "director": "Kiran Rao", "vote_average": 8.0, "vote_count": 700, "_score": 8.6},
        {"id": 5, "title": "Conclave", "release_date": "2024-10-25", "genre_ids": [53, 9648], "moods": ["thriller"], "director": "Edward Berger", "vote_average": 7.9, "vote_count": 650, "_score": 8.4},
    ]
    reranked = mmr_rerank(candidates, lambda_param=0.72, limit=3, score_fn=lambda m: m["_score"])
    titles = [m["title"] for m in reranked]
    assert titles[0] == "Pushpa: The Rise"
    assert "Pushpa 2: The Rule" not in titles
    assert "Laapataa Ladies" in titles and "Conclave" in titles
    assert mmr_rerank([], limit=5) == []
    assert mmr_rerank(candidates, limit=0) == []


def test_evaluate_catalog_model_offline_metrics_and_year_gate() -> None:
    empty = evaluate_catalog_model([])
    assert empty["total_movies"] == 0 and empty["passed"] is False

    raw = [
        {"id": 1, "title": "Lucky Baskhar", "lang_code": "te", "release_date": "2024-10-31", "genre_ids": [80, 53], "moods": ["thriller"], "director": "Venky Atluri", "cast": "Dulquer Salmaan", "keywords": ["scam", "banking"], "vote_average": 8.2, "vote_count": 400, "popularity": 40.0},
        {"id": 2, "title": "Evaru", "lang_code": "te", "release_date": "2019-08-15", "genre_ids": [53, 9648], "moods": ["thriller", "edge_of_seat"], "director": "Venkat Ramji", "cast": "Adivi Sesh", "keywords": ["murder", "twist"], "vote_average": 8.1, "vote_count": 350, "popularity": 25.0},
        {"id": 3, "title": "Committee Kurrollu", "lang_code": "te", "release_date": "2024-08-09", "genre_ids": [35, 18], "moods": ["comedy", "family"], "director": "Yadhu Vamsi", "keywords": ["village", "friends"], "vote_average": 7.8, "vote_count": 200, "popularity": 22.0},
        {"id": 4, "title": "Laapataa Ladies", "lang_code": "hi", "release_date": "2024-03-01", "genre_ids": [35, 18], "moods": ["comedy", "family"], "director": "Kiran Rao", "keywords": ["wedding", "village"], "vote_average": 8.3, "vote_count": 600, "popularity": 38.0},
        {"id": 5, "title": "Stree 2", "lang_code": "hi", "release_date": "2024-08-15", "genre_ids": [27, 35], "moods": ["horror", "comedy"], "director": "Amar Kaushik", "keywords": ["ghost", "town"], "vote_average": 7.5, "vote_count": 500, "popularity": 55.0},
        {"id": 6, "title": "Kill", "lang_code": "hi", "release_date": "2024-07-05", "genre_ids": [28, 53], "moods": ["thriller", "edge_of_seat"], "director": "Nikhil Nagesh Bhat", "keywords": ["train", "action"], "vote_average": 7.6, "vote_count": 420, "popularity": 45.0},
        {"id": 7, "title": "Dune: Part Two", "lang_code": "en", "release_date": "2024-02-27", "genre_ids": [878, 12], "moods": ["adventure"], "director": "Denis Villeneuve", "cast": "Timothee Chalamet", "keywords": ["desert", "sci-fi"], "vote_average": 8.3, "vote_count": 4500, "popularity": 95.0},
        {"id": 8, "title": "The Wild Robot", "lang_code": "en", "release_date": "2024-09-27", "genre_ids": [16, 10751, 878], "moods": ["family", "adventure"], "director": "Chris Sanders", "keywords": ["robot", "island"], "vote_average": 8.4, "vote_count": 3200, "popularity": 80.0},
        {"id": 9, "title": "Conclave", "lang_code": "en", "release_date": "2024-10-25", "genre_ids": [53, 9648], "moods": ["thriller"], "director": "Edward Berger", "keywords": ["conspiracy", "election"], "vote_average": 7.5, "vote_count": 1200, "popularity": 50.0},
        # Pre-2000 outliers across all languages
        {"id": 100, "title": "DDLJ", "lang_code": "hi", "release_date": "1995-10-20", "genre_ids": [10749], "vote_average": 8.5, "vote_count": 3000},
        {"id": 101, "title": "Aditya 369", "lang_code": "te", "release_date": "1991-08-18", "genre_ids": [878], "vote_average": 8.1, "vote_count": 300},
    ]
    unfiltered_metrics = evaluate_catalog_model(raw, today=TODAY)
    assert unfiltered_metrics["pre_2000_count"] == 2
    assert unfiltered_metrics["outlier_count"] == 2
    assert unfiltered_metrics["passed"] is False

    clean = filter_modern_releases(raw)
    metrics = evaluate_catalog_model(clean, today=TODAY)
    assert metrics["pre_2000_count"] == 0
    assert metrics["missing_year_count"] == 0
    assert metrics["outlier_count"] == 0
    assert 0.5 <= metrics["ndcg_at_10"] <= 1.0
    assert metrics["genre_coverage"] >= 0.8
    assert set(metrics["language_balance"].keys()) == {"en", "hi", "te"}
    assert metrics["diversity_score"] >= 0.5
    assert metrics["passed"] is True


def test_classifier_seed_titles_exclude_pre_2000_classics() -> None:
    from telugu_classifier import SEED_TITLES

    flat = {t.lower() for titles in SEED_TITLES.values() for t in titles}
    assert "dilwale dulhania le jayenge" not in flat
    assert "tholi prema" not in flat
    assert "pushpa 2: the rule" in flat
    assert "laapataa ladies" in flat
    assert "dune: part two" in flat
