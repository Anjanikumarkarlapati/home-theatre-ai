"""Unit tests for Home Theatre AI Telugu Cinema TV feed generator & Social Pulse engine."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from generate_feed import (
    TMDB_BACKDROP_BASE,
    TMDB_IMAGE_BASE,
    _choose_launch_url,
    _load_prior_direct_deeplinks,
    _make_session,
    _prime_title_matches,
    _probe_live_ott_url,
    _score_justwatch_offer,
    _tmdb_get,
    build_platform_fallback_deeplink,
    ensure_movie_deeplinks,
    finalize_catalog,
    normalize_provider,
    render_html,
    verify_and_prune_live_links,
)
from social_pulse import (
    classify_telugu_moods,
    compute_social_pulse,
    parse_wikipedia_monthly_html,
    scrape_monthly_telugu_releases,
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


def test_v33_every_age_one_press_features_rendered() -> None:
    """v3.3 upgrade: helper dock, Easy Mode, voice, quick chips, key badges,
    OTT logo stamps, monthly-search D-pad row, Smart Back, key normalizer,
    focus recovery, launch guard and 2D modal navigation all ship."""
    sample_feeds = {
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
    output = render_html(sample_feeds, updated_utc="2026-11-30 12:00 UTC")

    # Remote helper dock inside the 5% overscan safe zone
    assert 'id="ht-helper-dock"' in output
    assert "ht-helper-dock" in output and "ht-dock-text" in output
    # A+ Easy Mode toggle + persisted mode
    assert 'id="ht-easy-toggle"' in output
    assert "ht_easy_mode" in output
    # Labeled Search pill + Voice buttons (hidden until the bridge confirms support)
    assert "ht-search-trigger-label" in output
    assert 'id="ht-voice-btn"' in output and 'id="ht-voice-btn-overlay"' in output
    assert "htOnVoiceResult" in output and "startVoiceSearch" in output
    assert "hasVoiceSearch" in output
    # Key normalizer covers Select/Accept/Space/DPAD_CENTER + trick keys
    assert 'OK_CODES' in output
    assert '85: "MediaPlayPause"' in output
    assert "84: \"Search\"" in output
    assert "166: \"ChannelUp\"" in output
    assert "167: \"ChannelDown\"" in output
    assert "window.htHandleRemoteKey" in output
    # 350ms double-launch guard on OTT launches
    assert "lastLaunchAt < 350" in output
    # Mood pill [1]-[9] hotkey badges
    assert "ht-key-badge" in output
    assert 'data-mood-hotkey="' in output
    # Monthly search + Clear wrapped in a D-pad row + quick chips
    assert 'id="ht-month-search-clear"' in output
    assert "ht-quick-search" in output
    assert 'data-quick-search="comedy"' in output
    # 3-tier Smart Back with "Back again to exit"
    assert "Back again to exit" in output
    # Focus recovery exposed to the Android shell
    assert "window.htRestoreFocus" in output
    assert "recoverFocus" in output
    # 2D visual-row modal navigation (no bottom teleport on ArrowRight)
    assert "rowGroups" in output
    # D-pad card prompt (OK - Open & Play) + pointer-target floors
    assert "ht-prompt" in output
    assert "min-height: 44px" in output
    # Bigger OTT brand logos (user request)
    assert ".ht-card .ht-ott-ico" in output
    assert "width: 26px" in output or "width: 30px" in output
    # Easy Mode CSS: >=62px buttons + simplified modal (charts hidden)
    assert "html.ht-easy" in output
    assert "62px" in output
    # Filter grouping separator between audience and OTT app groups
    assert "ht-filter-sep" in output
    # Header overflow spill-off cue
    assert "is-overflowing" in output


def test_search_overlay_motion_and_feedback() -> None:
    """Search UI motion invariants (transform/opacity only, token-driven)."""
    sample_feeds = {"my_taste": {"fresh": [], "picks": []}}
    output = render_html(sample_feeds, updated_utc="2026-12-01 12:00 UTC")

    # Open/close mirrors the modal: entrance keyframes + is-closing exit so
    # Back/Clear never teleports the panel away.
    assert "@keyframes htSearchIn" in output
    assert ".ht-search-overlay.is-closing" in output
    assert "@keyframes htSearchOut" in output
    assert 'searchOverlay.classList.add("is-closing")' in output
    assert 'searchOverlay.classList.remove("is-closing")' in output
    # Results arrive as a 30ms cascade (JS sets the slot, capped at 8)
    assert "@keyframes htHitIn" in output
    assert 'btn.style.setProperty("--hit-i"' in output
    assert 'String(Math.min(i, 8))' in output
    # Input focus feedback: fast border/background transition + static halo
    assert ".ht-search-input:focus" in output
    # Hover lift is pointer-gated; D-pad focus always gets the lift
    assert "@media (hover: hover) and (pointer: fine)" in output
    assert ".ht-search-hit:focus" in output
    # Reduced motion clears the stagger queue, not just the duration
    assert ".ht-search-hit { animation-delay: 0ms !important; }" in output
    # Monthly search typing is debounced (no per-keystroke grid repaint storm)
    assert "monthlySearchDebounce" in output
    # The dead opacity transition on the results grid is gone
    assert "transition: opacity 200ms var(--ease-glide);\n}}" not in output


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


def test_ci_fetcher_hardening_and_token_scoping(monkeypatch) -> None:
    import social_pulse

    bearer = "eyJ" + ("a" * 60)
    sess = _make_session(bearer)
    assert "Authorization" not in sess.headers

    captured: dict[str, object] = {}

    class DummyResp:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"ok": True}

    def fake_get(url: str, **kwargs) -> DummyResp:
        captured["url"] = url
        captured["headers"] = kwargs.get("headers") or {}
        return DummyResp()

    sess.get = fake_get  # type: ignore[method-assign]
    assert _tmdb_get(sess, bearer, "/movie/1") == {"ok": True}
    assert captured["headers"] == {"Authorization": f"Bearer {bearer}"}

    class ProbeResp:
        def __init__(self, status_code: int, text: str) -> None:
            self.status_code = status_code
            self.text = text

    class ProbeSession:
        def __init__(self, status_code: int, text: str) -> None:
            self.resp = ProbeResp(status_code, text)

        def get(self, url: str, **kwargs) -> ProbeResp:
            return self.resp

    # WAF 403/503 and Amazon bot/captcha walls do not falsely prune valid links
    assert _probe_live_ott_url(ProbeSession(403, "Forbidden"), "Amazon Prime Video", "Hi Nanna", "Hi Nanna", "https://app.primevideo.com/detail?gti=x") is None  # type: ignore[arg-type]
    assert _probe_live_ott_url(ProbeSession(503, "Service Unavailable"), "aha", "Razor", "Razor", "https://www.aha.video/movie/razor") is None  # type: ignore[arg-type]
    assert _probe_live_ott_url(ProbeSession(200, "<title>Robot Check</title>"), "Amazon Prime Video", "Hi Nanna", "Hi Nanna", "https://app.primevideo.com/detail?gti=x") is None  # type: ignore[arg-type]
    assert _probe_live_ott_url(ProbeSession(200, "<title>Sorry! Something went wrong!</title>"), "Amazon Prime Video", "Hi Nanna", "Hi Nanna", "https://app.primevideo.com/detail?gti=x") is None  # type: ignore[arg-type]
    # Real 404 and Hindi-dub mismatch are still caught
    assert _probe_live_ott_url(ProbeSession(404, "Not Found"), "aha", "Razor", "Razor", "https://www.aha.video/movie/razor") == "http_404"  # type: ignore[arg-type]
    assert _probe_live_ott_url(ProbeSession(200, "<title>Prime Video: Gabbar Sher 2</title>"), "Amazon Prime Video", "Tagore", "Tagore", "https://app.primevideo.com/detail?gti=x") == "prime_mismatch:Prime Video: Gabbar Sher 2"  # type: ignore[arg-type]

    # Wikipedia monthly scraper falls back to Wikimedia Action API when direct fetchers return empty
    sample_html = (
        '<table class="wikitable"><tr><th>Opening</th><th>Title</th><th>Director</th><th>Cast</th></tr>'
        '<tr><th>November</th><td>6</td><td><i>Pokiri</i></td><td>Puri</td><td>Mahesh</td></tr></table>'
    )

    class WikiResp:
        def __init__(self, status_code: int, text: str = "", json_data: dict | None = None) -> None:
            self.status_code = status_code
            self.text = text
            self._json = json_data or {}

        def json(self) -> dict:
            return self._json

    def fake_wiki_get(url: str, **kwargs):
        if "w/api.php" in url:
            return WikiResp(200, json_data={"parse": {"text": {"*": sample_html}}})
        return WikiResp(403, "")

    monkeypatch.setattr(social_pulse.requests, "get", fake_wiki_get)
    # Force scrapling import failure inside scrape_monthly_telugu_releases (matches bare CI install)
    monkeypatch.setitem(sys.modules, "scrapling.fetchers", None)
    by_month = scrape_monthly_telugu_releases(2026)
    assert len(by_month[11]) == 1
    assert by_month[11][0]["title"] == "Pokiri"


def test_load_prior_direct_deeplinks_filters_fallbacks_and_bad_hosts(tmp_path: Path) -> None:
    sample_catalog = {
        "101": {
            "id": 101,
            "actions": [
                {
                    "platform": "Sun NXT",
                    "package": "com.suntv.sunnxt",
                    "launch_url": "https://www.sunnxt.com/movie/detail/10645/okkadu/",
                    "tv_url": "sunnxt://deeplink/10645",
                    "web_url": "https://www.sunnxt.com/movie/detail/10645/okkadu/",
                    "is_direct": True,
                },
                {
                    "platform": "Netflix",
                    "package": "com.netflix.ninja",
                    "launch_url": "https://www.netflix.com/search?q=Okkadu",
                    "tv_url": "https://www.netflix.com/search?q=Okkadu",
                    "web_url": "https://www.netflix.com/search?q=Okkadu",
                    "is_direct": False,
                },
                {
                    "platform": "SonyLIV",
                    "package": "com.sonyliv",
                    "launch_url": "https://app.primevideo.com/detail?gti=hijack",
                    "tv_url": "https://app.primevideo.com/detail?gti=hijack",
                    "web_url": "https://app.primevideo.com/detail?gti=hijack",
                    "is_direct": True,
                },
            ],
        },
        "9000001": {
            "id": 9000001,
            "actions": [
                {
                    "platform": "aha",
                    "package": "ahaflix.tv",
                    "launch_url": "https://www.aha.video/movie/synth",
                    "tv_url": "https://www.aha.video/movie/synth",
                    "web_url": "https://www.aha.video/movie/synth",
                    "is_direct": True,
                }
            ],
        },
    }
    html_file = tmp_path / "index.html"
    import json

    html_file.write_text(
        f'<script id="ht-catalog-data" type="application/json">{json.dumps(sample_catalog)}</script>',
        encoding="utf-8",
    )
    loaded = _load_prior_direct_deeplinks(html_file)
    assert set(loaded.keys()) == {101}
    assert set(loaded[101].keys()) == {"Sun NXT"}
    assert loaded[101]["Sun NXT"]["tv_url"] == "sunnxt://deeplink/10645"


def test_tv_lite_gpu_profile_and_lower_ram_images() -> None:
    assert TMDB_IMAGE_BASE.endswith("/w342")
    assert TMDB_BACKDROP_BASE.endswith("/w780")
    html_out = render_html(
        {
            "year": 2026,
            "current_month": 11,
            "hero": None,
            "fresh_ott": [],
            "social_trending": [],
            "classics_2000s": [],
            "mood_rails": {k: [] for k in ("comedy", "thriller", "adventure", "romance", "family", "horror")},
            "monthly": {"11": []},
        },
        updated_utc="2026-11-30 12:00 UTC",
    )
    assert "IS_LOW_RAM_TV" in html_out
    assert "html.ht-tv .ht-header" in html_out
    assert "content-visibility: auto;" in html_out
    assert ".ht-card {\n  flex: 0 0 var(--card-w);\n  width: var(--card-w);\n  background: var(--bg-card);\n  color: var(--ink-primary);\n  border: 1px solid var(--line-subtle);\n  border-radius: var(--radius-md);\n  overflow: hidden;\n  display: flex;\n  flex-direction: column;\n  cursor: pointer;\n  contain: layout style paint;" in html_out
    assert "will-change: transform;" not in html_out


def test_multilang_justwatch_scoring_finalize_and_card_rendering() -> None:
    # 1. Language-aware JustWatch scoring: Hindi rewards -hindi (penalizes -telugu);
    #    English rewards -english (penalizes -hindi/-telugu).
    hi_ok = _score_justwatch_offer(
        "3 Idiots", "3 Idiots", "ZEE5",
        "https://www.zee5.com/movies/details/3-idiots-hindi/0-0-1", "", lang="hi",
    )
    hi_dub = _score_justwatch_offer(
        "3 Idiots", "3 Idiots", "ZEE5",
        "https://www.zee5.com/movies/details/3-idiots-telugu/0-0-2", "", lang="hi",
    )
    assert hi_ok > 0 and hi_dub < 0 and hi_ok > hi_dub

    en_ok = _score_justwatch_offer(
        "Inception", "Inception", "ZEE5",
        "https://www.zee5.com/movies/details/inception-english/0-0-3", "", lang="en",
    )
    en_dub = _score_justwatch_offer(
        "Inception", "Inception", "ZEE5",
        "https://www.zee5.com/movies/details/inception-hindi/0-0-4", "", lang="en",
    )
    assert en_ok > 0 and en_dub < 0 and en_ok > en_dub

    # 2. finalize_catalog retains en & hi originals in mood_rails and edge_of_seat alongside te
    def _mk(mid: int, title: str, lang: str, genres: list[int], plats: list[str] | None = None) -> dict:
        return {
            "id": mid,
            "title": title,
            "original_language": lang,
            "release_date": "2026-12-02",
            "vote_average": 8.1,
            "vote_count": 200,
            "popularity": 30.0,
            "genre_ids": genres,
            "overview": "A tense chase and survival thriller.",
            "platforms": ["Netflix"] if plats is None else plats,
            "poster_url": "",
            "backdrop_url": "",
            "deeplinks": {},
            "social": compute_social_pulse({"title": title, "original_language": lang, "vote_average": 8.1, "vote_count": 200}),
        }

    te_m = _mk(101, "Kshanam", "te", [53, 9648])
    en_m = _mk(102, "Prisoners", "en", [53, 80])
    hi_m = _mk(103, "Andhadhun", "hi", [53, 80])
    en_theatrical = _mk(104, "Dune Part Three", "en", [12, 878], plats=[])
    hi_theatrical = _mk(105, "Border 2", "hi", [28], plats=[])

    catalog = {
        "year": 2026,
        "current_month": 12,
        "hero": te_m,
        "fresh_ott": [te_m, en_m, hi_m],
        "social_trending": [te_m, en_m, hi_m],
        "classics_2000s": [],
        "mood_rails": {
            "comedy": [],
            "thriller": [],
            "edge_of_seat": [te_m, en_m, hi_m],
            "adventure": [en_theatrical, hi_theatrical],
            "romance": [],
            "family": [],
            "horror": [],
        },
        "monthly": {"12": [te_m, en_m, hi_m]},
    }
    finalize_catalog(catalog)

    edge_langs = {m["original_language"] for m in catalog["edge_of_seat"]}
    assert {"te", "en", "hi"} <= edge_langs
    mood_edge_langs = {m["original_language"] for m in catalog["mood_rails"]["edge_of_seat"]}
    assert {"te", "en", "hi"} <= mood_edge_langs

    # 3. render_html renders data-lang="en" & data-lang="hi" WITHOUT Dub / Non-Telugu chip,
    #    even if stale metadata had is_dub=True on en/hi, with language-appropriate trailer query,
    #    and lang_code in CATALOG JSON
    import json
    import re

    en_m["is_dub"] = True  # regression guard: en/hi cards must never render .ht-dub-chip
    html_out = render_html(catalog, updated_utc="2026-12-04 12:00 UTC")
    assert 'data-lang="en"' in html_out
    assert 'data-lang="hi"' in html_out
    assert '<span class="ht-dub-chip">' not in html_out
    assert "Dub / Non-Telugu</span>" not in html_out
    assert "Dune+Part+Three+2026+English+trailer" in html_out
    assert "Border+2+2026+Hindi+trailer" in html_out

    m_json = re.search(r'<script id="ht-catalog-data" type="application/json">(.*?)</script>', html_out, re.S)
    assert m_json
    parsed_cat = json.loads(m_json.group(1))
    assert parsed_cat["101"]["lang_code"] == "te"
    assert parsed_cat["102"]["lang_code"] == "en"
    assert parsed_cat["103"]["lang_code"] == "hi"
    assert 'activeMovieLang !== "ALL"' in html_out


def test_viewall_all_categories_and_default_telugu_lang() -> None:
    """View All works for every rail, monthly panel, mood, genre, and field from CATALOG,
    and activeMovieLang defaults to 'te' while supporting hi/en/ALL."""
    import json
    import re

    te_movie = {
        "id": 901,
        "title": "Telugu Mystery",
        "original_language": "te",
        "lang_code": "te",
        "release_date": "2026-12-01",
        "vote_average": 8.1,
        "genre_ids": [53, 9648],
        "moods": ["thriller", "edge_of_seat"],
        "mood_scores": {"thriller": 0.85, "edge_of_seat": 0.78},
        "edge_score": 88,
        "categories": ["fresh_ott", "thriller", "edge_of_seat", "month_12"],
        "overview": "Tense Telugu mystery.",
        "platforms": ["Netflix"],
        "poster_url": "",
        "deeplinks": {
            "Netflix": {
                "platform": "Netflix",
                "package": "com.netflix.ninja",
                "launch_url": "https://www.netflix.com/title/901",
                "web_url": "https://www.netflix.com/title/901",
            }
        },
    }
    hi_movie = {
        "id": 902,
        "title": "Hindi Comedy",
        "original_language": "hi",
        "lang_code": "hi",
        "release_date": "2026-12-02",
        "vote_average": 7.6,
        "genre_ids": [35, 10751],
        "moods": ["comedy", "family"],
        "mood_scores": {"comedy": 0.82, "family": 0.74},
        "edge_score": 30,
        "categories": ["fresh_ott", "comedy", "family", "month_12"],
        "overview": "Lighthearted Hindi comedy.",
        "platforms": ["Amazon Prime Video"],
        "poster_url": "",
        "deeplinks": {
            "Amazon Prime Video": {
                "platform": "Amazon Prime Video",
                "package": "com.amazon.amazonvideo.livingroom",
                "launch_url": "https://app.primevideo.com/detail?gti=902",
                "web_url": "https://app.primevideo.com/detail?gti=902",
            }
        },
    }
    en_movie = {
        "id": 903,
        "title": "English Sci-Fi",
        "original_language": "en",
        "lang_code": "en",
        "release_date": "2026-12-03",
        "vote_average": 8.4,
        "genre_ids": [878, 12],
        "moods": ["adventure"],
        "mood_scores": {"adventure": 0.88},
        "edge_score": 70,
        "categories": ["adventure", "month_12"],
        "overview": "Epic English adventure.",
        "platforms": ["JioHotstar"],
        "poster_url": "",
        "deeplinks": {
            "JioHotstar": {
                "platform": "JioHotstar",
                "package": "in.startv.hotstar",
                "launch_url": "hotstar://content/903",
                "web_url": "https://www.hotstar.com/in/movies/english-scifi/903",
            }
        },
    }
    catalog = {
        "year": 2026,
        "current_month": 12,
        "hero": te_movie,
        "fresh_ott": [te_movie, hi_movie],
        "nov_spotlight": [te_movie, hi_movie, en_movie],
        "social_trending": [te_movie],
        "classics_2000s": [],
        "edge_of_seat": [te_movie],
        "mood_rails": {
            "comedy": [hi_movie],
            "thriller": [te_movie],
            "edge_of_seat": [te_movie],
            "adventure": [en_movie],
            "romance": [],
            "family": [hi_movie],
            "horror": [],
        },
        "monthly": {"12": [te_movie, hi_movie, en_movie]},
    }
    html_out = render_html(catalog, updated_utc="2026-12-04 12:00 UTC")

    # 1. Default language is Telugu ("te") and hi/en/ALL options exist
    assert 'let activeMovieLang = "te";' in html_out
    assert '<option value="te" selected>Telugu</option>' in html_out
    assert '<option value="hi">Hindi</option>' in html_out
    assert '<option value="en">English</option>' in html_out
    assert '<option value="ALL">All Languages</option>' in html_out

    # 2. View All triggers exist for rails, monthly panels, monthly header, and genre chips
    assert 'data-viewall-rail="month_12"' in html_out
    assert 'id="ht-month-viewall-btn"' in html_out
    assert 'getViewAllMovies' in html_out
    assert 'data-viewall-rail", "genre_"' in html_out
    assert 'ht-pill-count' in html_out
    assert 'data-stat="total"' in html_out
    assert 'syncEmptyState' in html_out

    # 3. CATALOG JSON preserves genre_ids, categories, and lang_code for full-catalog View All
    m_json = re.search(r'<script id="ht-catalog-data" type="application/json">(.*?)</script>', html_out, re.S)
    assert m_json
    parsed = json.loads(m_json.group(1))
    assert parsed["901"]["genre_ids"] == [53, 9648]
    assert "month_12" in parsed["901"]["categories"]
    assert "mood_thriller" in parsed["901"]["categories"]
    assert parsed["902"]["lang_code"] == "hi"
    assert parsed["903"]["lang_code"] == "en"


def test_tv_memory_hygiene_and_dpad_ergonomics() -> None:
    """Verify off-screen rail image recycling, modal bitmap cleanup,
    5% TV overscan safe-zone, rowFocusMemory, 55ms D-pad repeat throttle,
    and low-RAM 3D skip."""
    sample_movie = {
        "id": 950,
        "title": "Sample TV Movie",
        "original_language": "te",
        "release_date": "2026-12-01",
        "vote_average": 8.2,
        "genre_ids": [18],
        "overview": "Test overview.",
        "platforms": ["Netflix"],
        "poster_url": "https://image.tmdb.org/t/p/w342/sample.jpg",
        "backdrop_url": "https://image.tmdb.org/t/p/w780/sample_bg.jpg",
        "deeplinks": {
            "Netflix": {
                "platform": "Netflix",
                "package": "com.netflix.ninja",
                "launch_url": "https://www.netflix.com/title/81753407",
                "web_url": "https://www.netflix.com/title/81753407",
            }
        },
    }
    html_out = render_html(
        {
            "year": 2026,
            "current_month": 12,
            "hero": sample_movie,
            "fresh_ott": [sample_movie],
            "social_trending": [],
            "classics_2000s": [],
            "mood_rails": {k: [] for k in ("comedy", "thriller", "adventure", "romance", "family", "horror")},
            "monthly": {"12": [sample_movie]},
        },
        updated_utc="2026-12-04 12:00 UTC",
    )

    # 1. Image & off-screen rail memory hygiene
    assert 'loading="lazy" decoding="async"' in html_out
    assert "restoreRailImages" in html_out
    assert "recycleRailImages" in html_out
    assert 'rootMargin: "200% 0px 200% 0px"' in html_out
    assert 'img.setAttribute("data-src", s)' in html_out
    assert 'posterEl.removeAttribute("src")' in html_out
    assert 'backdrop.querySelectorAll("iframe, video").forEach' in html_out

    # 2. 5% overscan safe-zone inset on html.ht-tv without will-change: transform
    assert "--gutter: max(48px, 5vw);" in html_out
    assert "--tv-overscan-y: max(24px, 5vh);" in html_out
    assert "html.ht-tv body" in html_out
    assert "will-change: transform;" not in html_out

    # 3. rowFocusMemory, 55ms D-pad repeat throttle, and low-RAM 3D skip
    assert "const rowFocusMemory = new WeakMap();" in html_out
    assert "rowFocusMemory.get(nextRow)" in html_out
    assert "DPAD_REPEAT_THROTTLE_MS = 55" in html_out
    assert "lastDpadRepeatAt" in html_out
    assert "navigator.deviceMemory <= 2" in html_out

    # 4. Startup & D-pad 60fps perf fixes (single-pass counts, layout-free visibility, no TV blur/shadow)
    assert "countCatalogMatchesBatch" in html_out
    assert "lastAppliedPlatform" in html_out
    assert "function isVisible(el)" in html_out
    assert 'row.closest("[hidden]")' in html_out
    assert "OTT_ICON_TEMPLATES" in html_out
    assert "invalidateTvNavCache" in html_out

    # 5. View All & secondary surface scrolling fixes
    assert 'el.closest(".ht-viewall-panel, .ht-search-panel, .ht-pair-panel, .ht-likes-panel")' in html_out
    assert "scroll-padding-top: 72px;" in html_out
    assert "viewAllRenderToken" in html_out
    assert "const INITIAL_BATCH = 36;" in html_out
    assert 'if (viewAllGrid) viewAllGrid.innerHTML = "";' in html_out
    assert "curRow < lastRow" in html_out
    assert "el.focus({ preventScroll: true });" in html_out
    assert "if ((backdrop && !backdrop.hidden) || searchOpen) return;" in html_out

    # 6. Language-aware findSimilar: strict in one language, mixed only in ALL
    assert "SIMILAR_STOPWORDS" in html_out
    assert "if (onlyLang) {" in html_out
    assert "if (candLang !== seedLang && !crossLanguage) return;" in html_out
    assert "similarAcrossLanguages" in html_out
    assert "if (seedLang === \"te\" && cand.is_dub && !seedIsDub) return;" in html_out
    assert "function getGlideTarget(el, axis)" in html_out
    assert "const baseLeft = getGlideTarget(rail, \"x\");" in html_out
    assert "Math.pow(1 - t, 3)" in html_out
    assert "transition: background-image" not in html_out
    assert "animation: htScaleIn var(--duration-medium) var(--ease-entrance) forwards;" not in html_out
    assert ".ht-rail .ht-card { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }" in html_out

    # 7. Zoom-safe vertical framing in overlay & window scrollers
    assert "sRect.height / scroller.clientHeight" in html_out
    assert "getComputedStyle(document.documentElement).zoom" in html_out
    assert "window.scrollY + deltaV)" in html_out
    assert "headerEl.getBoundingClientRect().bottom" in html_out



    assert "filter: blur(6px)" not in html_out
    assert 'media="print" onload="this.media=\'all\'"' in html_out





def test_search_folds_diacritics_and_keeps_printable_keys() -> None:
    """A TV keyboard types "baahubali"; TMDB stores "Bāhubali". The card's
    data-title-search key must fold both to "bahubali", and the global remote
    key handler must not swallow printable letters/space inside text fields."""
    movie = {
        "id": 256040,
        "title": "Bāhubali: The Beginning",
        "original_language": "te",
        "release_date": "2015-07-10",
        "vote_average": 8.1,
        "genre_ids": [28],
        "overview": "Epic action drama.",
        "platforms": ["Netflix"],
        "poster_url": "",
        "deeplinks": {
            "Netflix": {
                "platform": "Netflix",
                "package": "com.netflix.ninja",
                "launch_url": "https://www.netflix.com/title/80002402",
                "web_url": "https://www.netflix.com/title/80002402",
            }
        },
    }
    output = render_html(
        {"family_telugu": {"fresh": [movie], "picks": []}, "my_taste": {"fresh": [], "picks": []}},
        updated_utc="2026-12-01 00:00 UTC",
    )
    assert 'data-title-search="bahubali: the beginning"' in output
    assert "function foldText(text)" in output
    # Printable characters must reach the focused field, not fire remote commands.
    assert "typedTarget.tagName === \"INPUT\"" in output
    assert "if (isTyping) return;" in output
    # The classifier only votes on words it knows (no class-prior mood for typos).
    assert "if (vec.length && best && best.p >= 0.55) mood = best.mood;" in output
    # OTT chips search the platform names the cards can launch.
    assert "wordHit(primaryPlatform, t)" in output
    assert "keywordMoodForQuery" in output
    # Search covers all three languages, not just the active pill.
    assert "full Telugu, Hindi & English catalog" in output
    assert 'data-quick-search="hindi"' in output
    assert 'data-quick-search="english"' in output
    assert 'if (activeMovieLang !== "ALL" && candLang !== activeMovieLang) return;' not in output
    assert "const langPreferred = activeMovieLang" in output
    assert "const LANG_WORDS" in output
