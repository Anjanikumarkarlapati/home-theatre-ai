"""Search overlay integrity: typing, honest empty states, OTT and mood matching.

Root cause these lock in: the global remote-key engine mapped physical keyboard
letters onto Android remote keyCodes (B=66 "OK", T=84 "Search", U=85 "Play") and
digits onto mood hotkeys, so typing "Baahubali" or "Netflix" inside the search
field silently dropped letters and could fire Search/Play. The same keydown
engine also let the statistical mood classifier answer a typo with 18 unrelated
titles instead of an empty state.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

playwright_sync = pytest.importorskip("playwright.sync_api")

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from generate_feed import render_html  # noqa: E402

TV_UA = (
    "Mozilla/5.0 (Linux; Android 11; HomeTheatreTV) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


def _movie(mid: int, title: str, platform: str, genre_id: int, moods: list[str],
           lang: str = "te") -> dict:
    lang_label = {"te": "Telugu", "hi": "Hindi", "en": "English"}.get(lang, "Telugu")
    return {
        "id": mid,
        "title": title,
        "original_language": lang,
        "lang_code": lang,
        "language": lang_label,
        "release_date": "2025-06-01",
        "vote_average": 7.9,
        "genre_ids": [genre_id],
        "overview": "Feature film used by the search test.",
        "platforms": [platform],
        "poster_url": "",
        "cast": "Mahesh Babu" if mid == 1 else "Someone Else",
        "moods": moods,
        "social": {"match_pct": 70},
        "deeplinks": {
            platform: {
                "platform": platform,
                "package": "com.example.ott",
                "launch_url": "https://example.com/title/" + str(mid),
                "web_url": "https://example.com/title/" + str(mid),
            }
        },
    }


@pytest.fixture(scope="module")
def html_uri(tmp_path_factory: pytest.TempPathFactory) -> str:
    movies = [
        _movie(1, "Hi Nanna", "Netflix", 18, ["family"]),
        _movie(2, "HIT: The First Case", "aha", 53, ["thriller"]),
        _movie(3, "Nuvvu Naaku Nachav", "ZEE5", 35, ["comedy"]),
        _movie(4, "Bāhubali: The Beginning", "Netflix", 28, ["adventure"]),
        _movie(5, "Jawan", "Netflix", 28, ["adventure"], lang="hi"),
        _movie(6, "Inception", "Amazon Prime Video", 28, ["thriller"], lang="en"),
    ]
    # Full catalog shape (mood_rails + monthly) so _normalize_legacy_feeds does
    # not drop the Hindi/English entries: the legacy path is Telugu-only.
    feeds = {
        "year": 2026,
        "current_month": 12,
        "fresh_ott": movies,
        "social_trending": movies,
        "classics_2000s": [],
        "mood_rails": {
            "family": [movies[0], movies[2]],
            "thriller": [movies[1], movies[5]],
            "comedy": [movies[2]],
            "adventure": [movies[3], movies[4]],
        },
        "monthly": {str(m): (movies if m == 12 else []) for m in range(1, 13)},
    }
    out = tmp_path_factory.mktemp("search") / "index.html"
    out.write_text(render_html(feeds, updated_utc="2026-12-01 00:00 UTC"), encoding="utf-8")
    return out.as_uri()


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


@pytest.fixture()
def search_page(browser, html_uri: str):
    page = browser.new_page(viewport={"width": 1280, "height": 720}, user_agent=TV_UA)
    page.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page.goto(html_uri, wait_until="domcontentloaded")
    page.wait_for_timeout(600)
    page.click("#ht-search-trigger")
    page.wait_for_timeout(350)
    yield page
    page.close()


def _type(page, text: str) -> None:
    page.locator("#ht-global-search").click()
    page.evaluate("document.getElementById('ht-global-search').value = ''")
    if any(ord(ch) > 127 for ch in text):
        page.keyboard.insert_text(text)
        page.wait_for_timeout(350)
        return
    for ch in text:
        page.keyboard.press("Space" if ch == " " else ch)
        page.wait_for_timeout(55)
    page.wait_for_timeout(350)


def _results(page) -> dict:
    return page.evaluate(
        """() => {
          const hits = [...document.querySelectorAll('#ht-search-results .ht-search-hit')];
          return {
            value: document.getElementById('ht-global-search').value,
            titles: hits.map((h) => (h.querySelector('b') || {}).textContent || ''),
            meta: hits.map((h) => (h.querySelector('.ht-hit-plat') || {}).textContent || ''),
            hint: (document.getElementById('ht-search-hint') || {}).textContent || '',
            activeId: (document.activeElement || {}).id || '',
          };
        }"""
    )


def test_typing_letters_and_digits_inside_search_is_never_hijacked(search_page) -> None:
    # b/t/u and digits 1-9 collide with remote keyCodes (OK/Search/Play/hotkeys).
    _type(search_page, "but tub 249")
    data = _results(search_page)
    assert data["value"] == "but tub 249"
    assert data["activeId"] == "ht-global-search", "focus must stay in the field"
    # Typing digits must not switch the mood filter (hotkey 2 used to pick Comedy).
    assert search_page.evaluate(
        "document.querySelector('.ht-mood-pill.is-active').getAttribute('data-mood-filter')"
    ) == "ALL"


def test_short_token_matches_whole_words_only(search_page) -> None:
    _type(search_page, "hi")
    data = _results(search_page)
    assert data["titles"] == ["Hi Nanna"], data
    # "HIT: The First Case" starts with the letters but is not the word "hi".
    assert "HIT: The First Case" not in data["titles"]


def test_unknown_query_shows_no_matches_not_random_titles(search_page) -> None:
    _type(search_page, "zzzzqqq")
    data = _results(search_page)
    assert data["titles"] == []
    assert "No matches" in data["hint"]


def test_ott_chip_searches_the_platform_catalog(search_page) -> None:
    _type(search_page, "zee5")
    data = _results(search_page)
    assert data["titles"] == ["Nuvvu Naaku Nachav"], data
    assert "ZEE5" in data["meta"][0]


def test_diacritic_titles_match_ascii_typing(search_page) -> None:
    # TMDB spells it "Bāhubali"; a TV keyboard types "baahubali".
    for typed in ("baahubali", "bahubali", "Bāhubali"):
        _type(search_page, typed)
        data = _results(search_page)
        assert data["titles"] == ["Bāhubali: The Beginning"], (typed, data)


def test_mood_word_still_returns_the_mood_rail(search_page) -> None:
    _type(search_page, "funny")
    data = _results(search_page)
    assert data["titles"] and data["titles"][0] == "Nuvvu Naaku Nachav", data
    assert "match" in data["hint"]


def test_search_spans_telugu_hindi_and_english(search_page) -> None:
    # Default catalog language is Telugu; Hindi/English titles must still be found.
    _type(search_page, "jawan")
    data = _results(search_page)
    assert data["titles"] == ["Jawan"], data
    assert "Hindi" in data["meta"][0]

    _type(search_page, "inception")
    data = _results(search_page)
    assert data["titles"] == ["Inception"], data
    assert "English" in data["meta"][0]

    _type(search_page, "hi nanna")
    data = _results(search_page)
    assert "Telugu" in data["meta"][0], data

    # A language word is a language, not a title substring ("...chindi").
    _type(search_page, "hindi")
    data = _results(search_page)
    assert data["titles"] == ["Jawan"], data
    assert "Hindi" in data["meta"][0]


def test_remote_search_key_still_opens_the_overlay(search_page) -> None:
    search_page.click("#ht-search-close")
    search_page.wait_for_timeout(350)
    search_page.evaluate("window.htHandleRemoteKey(84)")
    search_page.wait_for_timeout(250)
    assert search_page.evaluate(
        "!document.getElementById('ht-search-overlay').hidden"
    ) is True


def test_unidentified_tv_keycodes_are_treated_as_typing(search_page) -> None:
    """Older TV WebViews send key:"Unidentified" with keyCode 84 (T), 66 (B),
    85 (U) or 32 (space). They must reach the field, never fire Search/OK."""
    search_page.locator("#ht-global-search").click()
    for key_code in (84, 66, 85, 32):
        prevented = search_page.evaluate(
            """(code) => {
              const input = document.getElementById('ht-global-search');
              const ev = new KeyboardEvent('keydown', {
                key: 'Unidentified', bubbles: true, cancelable: true
              });
              Object.defineProperty(ev, 'keyCode', { get: () => code });
              Object.defineProperty(ev, 'which', { get: () => code });
              input.dispatchEvent(ev);
              return ev.defaultPrevented;
            }""",
            key_code,
        )
        assert prevented is False, f"keyCode {key_code} was swallowed"
    # The overlay must still be open (Search was never fired a second time).
    assert search_page.evaluate(
        "!document.getElementById('ht-search-overlay').hidden"
    ) is True
