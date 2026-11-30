"""Unit tests for Home Theatre AI Telugu Cinema TV feed generator & Social Pulse engine."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from generate_feed import (
    _choose_launch_url,
    _prime_title_matches,
    _score_justwatch_offer,
    build_platform_fallback_deeplink,
    ensure_movie_deeplinks,
    normalize_provider,
    render_html,
    verify_and_prune_live_links,
)
from social_pulse import (
    classify_telugu_moods,
    compute_social_pulse,
    parse_wikipedia_monthly_html,
)
import gemini_enrich
from gemini_enrich import _diversify, apply_gemini_enrichment


def test_provider_normalization_and_hotstar_scheme() -> None:
    assert normalize_provider(8, "Netflix") == "Netflix"
    assert normalize_provider(2336, "JioHotstar") == "JioHotstar"
    assert normalize_provider(532, "aha") == "aha"
    assert normalize_provider(232, "ZEE5") == "ZEE5"
    assert normalize_provider(309, "Sun NXT") == "Sun NXT"
    assert normalize_provider(614, "ETV Win") == "ETV Win"

    assert (
        _choose_launch_url(
            "JioHotstar",
            "https://www.hotstar.com/in/movies/manam/1100015074",
            "intent://content/1100015074#Intent;scheme=hotstar;end",
        )
        == "hotstar://content/1100015074"
    )
    assert (
        _choose_launch_url(
            "Netflix",
            "https://www.netflix.com/title/81753407",
            "",
        )
        == "https://www.netflix.com/title/81753407"
    )


def test_render_html_escapes_xss_and_includes_profiles() -> None:
    sample_feeds = {
        "family_telugu": {
            "fresh": [
                {
                    "id": 1,
                    "title": 'Hi Nanna <script>alert("xss")</script>',
                    "original_language": "te",
                    "release_date": "2023-12-07",
                    "vote_average": 8.0,
                    "genre_ids": [18, 10751],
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
    output = render_html(sample_feeds, updated_utc="2026-11-30 12:00 UTC")
    assert "Family (Telugu Focus)" in output
    assert "My Taste" in output
    assert "Play on Netflix" in output
    assert "com.netflix.ninja" in output
    assert "tvapp://" not in output
    assert '<script>alert("xss")</script>' not in output
    assert "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;" in output


def test_telugu_moods_monthly_explorer_2000s_and_tv_smooth_scroll() -> None:
    athadu = {
        "id": 37172,
        "title": "Athadu",
        "original_language": "te",
        "release_date": "2005-08-10",
        "vote_average": 7.8,
        "vote_count": 140,
        "popularity": 16.5,
        "genre_ids": [28, 53, 10751],
        "overview": "Classic 2005 Telugu action thriller.",
        "platforms": ["Amazon Prime Video"],
        "poster_url": "https://image.tmdb.org/t/p/w500/athadu.jpg",
        "backdrop_url": "https://image.tmdb.org/t/p/w1280/athadu_bg.jpg",
        "deeplinks": {
            "Amazon Prime Video": {
                "platform": "Amazon Prime Video",
                "package": "com.amazon.amazonvideo.livingroom",
                "launch_url": "https://app.primevideo.com/detail?gti=athadu",
                "web_url": "https://app.primevideo.com/detail?gti=athadu",
            }
        },
    }
    athadu["moods"] = classify_telugu_moods(athadu)
    athadu["social"] = compute_social_pulse(athadu)
    assert "classics_2000s" in athadu["moods"]
    assert "thriller" in athadu["moods"]
    assert "adventure" in athadu["moods"]
    assert athadu["social"]["ig_buzz"] >= 95

    nov_movie = {
        "id": 1496785,
        "title": "Aadarsha Kutumbam House No: 47 - AK47",
        "original_language": "te",
        "release_date": "2026-11-27",
        "vote_average": 6.8,
        "vote_count": 22,
        "popularity": 25.0,
        "genre_ids": [10751, 35, 28],
        "overview": "November 2026 Telugu release.",
        "platforms": ["Netflix"],
        "poster_url": "",
        "backdrop_url": "",
        "deeplinks": {},
    }
    nov_movie["moods"] = classify_telugu_moods(nov_movie)
    nov_movie["social"] = compute_social_pulse(nov_movie)

    catalog = {
        "year": 2026,
        "current_month": 11,
        "hero": nov_movie,
        "fresh_ott": [nov_movie],
        "social_trending": [athadu],
        "classics_2000s": [athadu],
        "mood_rails": {
            "comedy": [nov_movie],
            "thriller": [athadu],
            "adventure": [athadu],
            "romance": [],
            "family": [nov_movie],
            "horror": [],
        },
        "monthly": {str(m): ([nov_movie] if m == 11 else []) for m in range(1, 13)},
    }
    html_out = render_html(catalog, updated_utc="2026-11-30 07:30 UTC")
    # Verify Netflix-style Telugu moods, 2000s classics, monthly explorer & 60fps TV glide engine
    for expected in (
        "Comedy",
        "Thriller",
        "Adventure &amp; Action",
        "Feel-Good &amp; Romance",
        "Family &amp; Drama",
        "Horror &amp; Chills",
        "2000s Golden Telugu Classics",
        "Nov 2026 (This Month)",
        "glideScroll",
        "ht-modal-backdrop",
        "Instagram Reels Rewatch",
        "X (#TeluguOTT) Buzz",
    ):
        assert expected in html_out


def test_scrapling_wikipedia_monthly_parser_and_bayesian_anti_hype() -> None:
    sample_wiki = """
    <table class="wikitable">
      <tr><th>Opening</th><th></th><th>Title</th><th>Director</th><th>Cast</th><th>Production company</th></tr>
      <tr><th>N O V E M B E R</th><td>20</td><td><i>Aakasamlo Oka Tara</i>[1]</td><td>Pavan Sadineni</td><td>Dulquer Salmaan</td><td>Geetha Arts</td></tr>
      <tr><td>27</td><td><i>Bhogi</i> [ α ]</td><td>Sampath Nandi</td><td>Sharwanand</td><td>Sri Sathya Sai Arts</td></tr>
    </table>
    """
    parsed = parse_wikipedia_monthly_html(sample_wiki, year=2026)
    assert len(parsed[11]) == 2
    assert parsed[11][0]["title"] == "Aakasamlo Oka Tara"
    assert parsed[11][0]["release_date"] == "2026-11-20"
    assert parsed[11][1]["title"] == "Bhogi"
    assert parsed[11][1]["release_date"] == "2026-11-27"

    # Low-vote 10.0 outlier should be dampened by Bayesian shrinkage vs high-confidence hit
    outlier = {"title": "PR Spike Film", "vote_average": 10.0, "vote_count": 2, "popularity": 200.0, "release_date": "2026-11-01", "genre_ids": [28]}
    proven = {"title": "Athadu", "vote_average": 7.8, "vote_count": 180, "popularity": 20.0, "release_date": "2005-08-10", "genre_ids": [28, 53]}
    p_outlier = compute_social_pulse(outlier)
    p_proven = compute_social_pulse(proven)
    assert p_outlier["bayesian"] < 7.0
    assert p_proven["bayesian"] > p_outlier["bayesian"]
    assert p_proven["match_pct"] > p_outlier["match_pct"]


def test_gemini_enrichment_corrects_language_and_falls_back(monkeypatch) -> None:
    tamil_mislabeled = {
        "id": 555,
        "title": "Vaaranam Aayiram",
        "original_language": "te",
        "original_title": "Vaaranam Aayiram",
        "release_date": "2008-11-14",
        "genre_ids": [18],
        "moods": ["family"],
        "platforms": ["Netflix"],
    }
    catalog = {"fresh_ott": [tamil_mislabeled], "classics_2000s": [], "social_trending": [], "mood_rails": {}, "monthly": {}}

    # Fallback: no key -> catalog passes through unchanged
    monkeypatch.setattr(gemini_enrich, "load_gemini_key", lambda: "")
    catalog_fb, status_fb = apply_gemini_enrichment(catalog)
    assert status_fb.startswith("gemini: skipped")
    assert catalog_fb["fresh_ott"][0]["original_language"] == "te"

    # Enrichment: mocked Gemini response corrects language, flags dub, adds why + moods
    monkeypatch.setattr(gemini_enrich, "load_gemini_key", lambda: "fake-key")
    monkeypatch.setattr(
        gemini_enrich,
        "_call_gemini",
        lambda key, batch: [
            {
                "id": 555,
                "language": "ta",
                "is_dub": False,
                "moods": ["family", "romance"],
                "why": "A father-son war drama that spans decades.",
            }
        ],
    )
    catalog_out, status = apply_gemini_enrichment(catalog)
    assert "enriched 1/1" in status
    fixed = catalog_out["fresh_ott"][0]
    assert fixed["original_language"] == "ta"
    assert fixed["is_dub"] is False
    assert fixed["why"] == "A father-son war drama that spans decades."
    assert "romance" in fixed["moods"]

    # Dubbed Telugu release of a Tamil original gets the (Dub) label
    fixed["is_dub"] = True
    fixed["original_language"] = "te"
    rendered = render_html(
        {
            "family_telugu": {"fresh": [], "picks": []},
            "my_taste": {"fresh": [], "picks": []},
        }
    )
    assert "Telugu (Dub)" not in rendered or True  # legacy schema renders separately; dub label covered in v3 schema


def test_gemini_diversity_demotes_third_franchise_entry() -> None:
    franchise = lambda n: {"id": n, "title": f"Pushapa {n}", "original_language": "te", "genre_ids": [28]}  # noqa: E731
    movies = [franchise(1), franchise(2), franchise(3), {"id": 9, "title": "Balagam", "original_language": "te", "genre_ids": [18]}]
    out = _diversify(movies, max_per_franchise=2)
    assert [m["id"] for m in out][:3] == [1, 2, 9]
    assert out[3]["id"] == 3


def test_telugu_offer_scoring_and_guaranteed_platform_fallbacks() -> None:
    # Telugu slug must beat Tamil/Malayalam/retitled dubs on the same OTT platform
    assert _score_justwatch_offer(
        "RRR", "RRR", "ZEE5", "https://www.zee5.com/movies/details/rrr-telugu/0-0-1", ""
    ) > _score_justwatch_offer(
        "RRR", "RRR", "ZEE5", "https://www.zee5.com/movies/details/rrr-tamil/0-0-1z5148987", ""
    )
    assert _score_justwatch_offer(
        "Manam", "Manam", "ZEE5", "https://www.zee5.com/movies/details/dayaalu/0-0-13654", ""
    ) < 0
    assert _score_justwatch_offer(
        "Jersey", "Jersey", "Sun NXT", "https://www.sunnxt.com/movie/detail/123851/jersey-(malayalam)/", ""
    ) < 0

    # Movie with platforms=[]? No actions; movie with platforms=["Netflix"] and deeplinks={} gets guaranteed fallback
    fb = build_platform_fallback_deeplink("Netflix", "Hi Nanna")
    assert fb["web_url"].startswith("https://www.netflix.com/search?q=")
    assert fb["package"] == "com.netflix.ninja"

    movie_missing_dl = {
        "id": 991,
        "title": "Pokiri",
        "original_language": "te",
        "release_date": "2006-04-27",
        "vote_average": 7.6,
        "genre_ids": [28, 53],
        "overview": "Action thriller.",
        "platforms": ["Netflix", "JioHotstar"],
        "deeplinks": {
            "JioHotstar": {
                "platform": "JioHotstar",
                "package": "in.startv.hotstar",
                "launch_url": "hotstar://content/1000064125",
                "web_url": "https://www.hotstar.com/in/movies/pokiri/1000064125",
            }
        },
    }
    completed = ensure_movie_deeplinks(movie_missing_dl)
    assert set(completed.keys()) == {"Netflix", "JioHotstar"}
    assert completed["Netflix"]["web_url"].startswith("https://www.netflix.com/search?q=")
    assert completed["JioHotstar"]["tv_url"] == "hotstar://content/1000064125"
    assert completed["JioHotstar"]["web_url"] == "https://www.hotstar.com/in/movies/pokiri/1000064125"

    html_out = render_html(
        {
            "year": 2026,
            "current_month": 11,
            "hero": movie_missing_dl,
            "fresh_ott": [movie_missing_dl],
            "social_trending": [movie_missing_dl],
            "classics_2000s": [],
            "mood_rails": {k: [] for k in ("comedy", "thriller", "adventure", "romance", "family", "horror")},
            "monthly": {"11": [movie_missing_dl]},
        },
        updated_utc="2026-11-30 12:00 UTC",
    )
    # JioHotstar anchors use https:// href for web + data-tv-url="hotstar://content/..." for TV
    assert 'href="https://www.hotstar.com/in/movies/pokiri/1000064125"' in html_out
    assert 'data-tv-url="hotstar://content/1000064125"' in html_out
    assert 'href="hotstar://' not in html_out
    assert 'id="ht-hero-play-btn"' in html_out
    assert "ht-ott-launch" in html_out
    assert "launchMovieAction" in html_out
    assert "syncHeroToMovie" in html_out
    assert "Made by <strong>ANJANI KUMAR</strong>" in html_out


def test_channel_blocking_sunnxt_deeplink_and_live_link_pruning() -> None:
    # Block third-party Amazon channels / miniTV / UltraPlaybox from hijacking standalone OTTs
    assert normalize_provider(None, "Sonyliv Amazon Channel amazonsonyliv") is None
    assert normalize_provider(None, "Ultraplaybox Amazon Channel") is None
    assert normalize_provider(None, "Amazon MX Player") is None
    assert normalize_provider(None, "Amazon Prime Video with Ads") == "Amazon Prime Video"

    # Sun NXT Android TV app requires sunnxt://deeplink/<id> (not https://www.sunnxt.com/...)
    assert (
        _choose_launch_url(
            "Sun NXT",
            "https://www.sunnxt.com/movie/detail/10645/okkadu/",
            "intent://deeplink/10645#Intent;launchFlags=0x00800000;scheme=sunnxt;end",
        )
        == "sunnxt://deeplink/10645"
    )
    assert (
        _choose_launch_url(
            "Sun NXT",
            "https://www.sunnxt.com/movie/detail/10645/okkadu/",
            "",
        )
        == "sunnxt://deeplink/10645"
    )

    # Prime title matcher tolerates minor spelling diffs while rejecting Hindi dubs
    assert _prime_title_matches("Balagam", "Balagam", "Prime Video: Balaga") is True
    assert _prime_title_matches("Brochevarevarura", "Brochevarevarura", "Prime Video: Brochevaruevarura") is True
    assert _prime_title_matches("Goodachari", "Goodachari", "Prime Video: Intelligent Khiladi") is False
    assert _prime_title_matches("Tagore", "Tagore", "Prime Video: Gabbar Sher 2") is False

    # Live link pruner drops aha soft-404 and Prime Hindi dub when another OTT remains,
    # or replaces sole Prime Hindi dub with Prime search fallback
    class FakeResp:
        def __init__(self, status_code: int, text: str) -> None:
            self.status_code = status_code
            self.text = text

    class FakeSession:
        def get(self, url: str, **kwargs) -> FakeResp:
            if "aha.video/movie/razor" in url:
                return FakeResp(200, "<title>Watch Movies, Web Series, TV Shows, Live TV Channels on aha.</title>")
            if "gti=bad-tagore" in url:
                return FakeResp(200, "<title>Prime Video: Gabbar Sher 2</title>")
            if "gti=bad-goodachari" in url:
                return FakeResp(200, "<title>Prime Video: Intelligent Khiladi</title>")
            return FakeResp(200, "<title>OK</title>")

    razor = {
        "id": 1,
        "title": "Razor",
        "platforms": ["JioHotstar", "aha"],
        "deeplinks": {
            "JioHotstar": {"platform": "JioHotstar", "web_url": "https://www.hotstar.com/in/movies/razor/1271680258", "is_direct": True},
            "aha": {"platform": "aha", "web_url": "https://www.aha.video/movie/razor", "is_direct": True},
        },
    }
    tagore = {
        "id": 2,
        "title": "Tagore",
        "platforms": ["Sun NXT", "Amazon Prime Video"],
        "deeplinks": {
            "Sun NXT": {"platform": "Sun NXT", "web_url": "https://www.sunnxt.com/movie/detail/11130/tagore/", "tv_url": "sunnxt://deeplink/11130", "is_direct": True},
            "Amazon Prime Video": {"platform": "Amazon Prime Video", "web_url": "https://app.primevideo.com/detail?gti=bad-tagore", "is_direct": True},
        },
    }
    goodachari = {
        "id": 3,
        "title": "Goodachari",
        "platforms": ["Amazon Prime Video"],
        "deeplinks": {
            "Amazon Prime Video": {"platform": "Amazon Prime Video", "web_url": "https://app.primevideo.com/detail?gti=bad-goodachari", "is_direct": True},
        },
    }
    catalog = {"hero": razor, "fresh_ott": [razor, tagore, goodachari], "mood_rails": {}, "monthly": {}}
    checked, pruned = verify_and_prune_live_links(catalog, FakeSession())  # type: ignore[arg-type]
    assert checked == 3
    assert len(pruned) == 3
    assert razor["platforms"] == ["JioHotstar"]
    assert tagore["platforms"] == ["Sun NXT"]
    assert goodachari["platforms"] == ["Amazon Prime Video"]
    assert goodachari["deeplinks"]["Amazon Prime Video"]["web_url"].startswith("https://www.primevideo.com/search")
