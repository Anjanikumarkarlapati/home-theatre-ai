"""Playwright proof for the home "Movies for your taste" section.

Covers the cold-start hand-off, first-rating personalisation, high- vs
low-rating steering, live profile/filters, Tune taste, Not for me, TV D-pad
navigation, launch hand-off into Continue Watching, and mobile fit.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

playwright_sync = pytest.importorskip("playwright.sync_api")

REPO_ROOT = Path(__file__).resolve().parent.parent
INDEX_HTML = REPO_ROOT / "index.html"

TV_UA = (
    "Mozilla/5.0 (Linux; Android 11; HomeTheatreTV) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
DESKTOP_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)

BRIDGE_INIT_SCRIPT = """
window.HTAndroidBridge = {
  launchOtt: function () { window.__htLaunched = (window.__htLaunched || 0) + 1; },
  playClickSound: function () {},
  hasVoiceSearch: function () { return false; },
  startVoiceSearch: function () {}
};
"""


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open(
    browser: Any,
    width: int,
    height: int,
    *,
    ua: str = DESKTOP_UA,
    bridge: bool = False,
    daily_key: str = "",
):
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    if bridge:
        page.add_init_script(BRIDGE_INIT_SCRIPT)
    if daily_key:
        page.add_init_script(f"window.__HT_TASTE_DAILY_KEY__ = {daily_key!r};")
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(250)
    return ctx, page


def _reload(page: Any) -> None:
    page.reload(wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(450)


def _seed(page: Any, device_class: str, **signals: Any) -> dict[str, str]:
    """Write device-scoped taste signals straight into localStorage, then reload."""
    return page.evaluate(
        """({ cls, ratings, likes, watched, launches, last }) => {
            const dev = localStorage.getItem('ht_device_v1') || 'test01';
            localStorage.setItem('ht_device_v1', dev);
            const key = (kind) => 'ht_' + kind + '_v2_' + cls + '_' + dev;
            localStorage.setItem(key('ratings'), Object.keys(ratings)
                .map((id) => Number(id).toString(36) + ':' + ratings[id]).join('.'));
            localStorage.setItem(key('likes'), likes.map((id) => Number(id).toString(36)).join('.'));
            localStorage.setItem('ht_ai_watched_v1', JSON.stringify(watched));
            localStorage.setItem('ht_ai_launch_v1', JSON.stringify(launches));
            if (last) localStorage.setItem('ht_last_signal_v1', JSON.stringify(last));
            else localStorage.removeItem('ht_last_signal_v1');
            localStorage.removeItem('ht_ai_ignored_v1');
            localStorage.removeItem('ht_in_progress_v1');
            localStorage.removeItem('ht_taste_onboard_v1');
            return { dev: dev, ratingsKey: key('ratings'), likesKey: key('likes') };
        }""",
        {
            "cls": device_class,
            "ratings": signals.get("ratings", {}),
            "likes": signals.get("likes", []),
            "watched": signals.get("watched", []),
            "launches": signals.get("launches", {}),
            "last": signals.get("last"),
        },
    )


def _movie_ids(page: Any) -> dict[str, str]:
    return page.evaluate(
        """() => {
            const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
            const list = Object.values(cat);
            const by = (title, lang, mood) => (
                list.find((m) => m.title === title)
                || list.find((m) => m.lang_code === lang && (m.moods || []).includes(mood))
                || list.find((m) => m.lang_code === lang)
                || list[0]
            );
            return {
                athadu: String(by('Athadu', 'te', 'thriller').id),
                evaru: String(by('Evaru', 'te', 'thriller').id),
                srimathi: String(by('Srimathi', 'te', 'family').id),
                sita: String(by('Sita Ramam', 'te', 'romance').id),
                masooda: String(by('Masooda', 'te', 'horror').id),
                jersey: String(by('Jersey', 'te', 'family').id),
                hi_nanna: String(by('Hi Nanna', 'te', 'family').id),
            };
        }"""
    )


def _seed_mixed_profile(page: Any, device_class: str) -> dict[str, Any]:
    ids = _movie_ids(page)
    _seed(
        page,
        device_class,
        ratings={ids["athadu"]: 5, ids["evaru"]: 5, ids["srimathi"]: 5, ids["masooda"]: 1, ids["sita"]: 4},
        likes=[ids["jersey"]],
        watched=[ids["hi_nanna"]],
        launches={"Amazon Prime Video": 4, "Netflix": 1},
        last={"type": "rated", "id": int(ids["sita"]), "value": 4},
    )
    _reload(page)
    return ids


def _spot_state(page: Any) -> dict[str, Any]:
    return page.evaluate(
        """() => ({
            title: (document.getElementById('ht-taste-spot-title') || {}).textContent || '',
            id: (document.getElementById('ht-taste-home-spotlight') || { dataset: {} }).dataset.movieId || '',
            reason: (document.getElementById('ht-taste-spot-reason') || {}).textContent || '',
            match: (document.getElementById('ht-taste-spot-match') || {}).textContent || '',
            sub: (document.getElementById('ht-taste-home-sub') || {}).textContent || '',
            dna: Array.from(document.querySelectorAll('#ht-taste-home-dna .ht-taste-dna-cell'))
                .map((c) => c.innerText.replace(/\\s+/g, ' ').trim()),
            cards: Array.from(document.querySelectorAll('#rail-taste_home .ht-card')).map((c) => ({
                id: c.getAttribute('data-movie-id') || '',
                title: (c.querySelector('h3') || {}).textContent || '',
                match: c.getAttribute('data-taste-match') || '',
                why: (c.querySelector('.ht-why-line') || {}).textContent || '',
                lang: c.getAttribute('data-lang') || '',
                moods: c.getAttribute('data-moods') || '',
            })),
            count: (document.getElementById('ht-taste-home-count') || {}).textContent || '',
            dailyKey: (document.getElementById('section-taste-home') || {}).getAttribute?.('data-taste-daily') || ''
        })"""
    )


def test_cold_start_then_first_rating_builds_personal_section(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800)
    try:
        section = page.locator("#section-taste-home")
        assert section.is_hidden(), "no signals: the taste shelf stays out of the way"
        assert page.locator("#ht-taste-onboard").is_visible()

        card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
        card.scroll_into_view_if_needed()
        movie_id = card.get_attribute("data-movie-id") or ""
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(150)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(450)
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(450)

        assert section.is_visible(), "first rating must light up the home taste shelf"
        assert page.locator("#ht-taste-onboard").is_hidden()
        assert page.evaluate(
            """() => {
                const hero = document.getElementById('ht-hero-banner');
                const shelf = document.getElementById('section-taste-home');
                const rails = document.getElementById('ht-rails-container');
                return Boolean(hero.compareDocumentPosition(shelf) & Node.DOCUMENT_POSITION_FOLLOWING)
                    && Boolean(shelf.compareDocumentPosition(rails) & Node.DOCUMENT_POSITION_FOLLOWING);
            }"""
        ), "taste shelf must sit between the hero and the rail stack"
        assert "Live" in page.locator(".ht-taste-home-live").inner_text()

        spot = _spot_state(page)
        assert spot["sub"] == "Tailored from your 1 rating. Updates the moment you rate."
        assert spot["title"] and spot["id"] and spot["id"] != movie_id
        assert spot["reason"].startswith("Because you rated "), spot["reason"]
        assert "5★" in spot["reason"], spot["reason"]
        assert int(re.sub(r"[^0-9]", "", spot["match"]) or 0) >= 90, spot["match"]
        assert spot["dna"] and spot["dna"][0].startswith("Top mood"), spot["dna"]
        assert len(spot["dna"]) >= 3
        assert 5 <= len(spot["cards"]) <= 12
        assert "picks" in spot["count"]
        for pick in spot["cards"]:
            assert pick["id"] not in ("", movie_id)
            assert 58 <= int(pick["match"]) <= 99
            assert pick["why"], pick
        assert spot["cards"][0]["why"].startswith(("Like ", "More like ")), spot["cards"][0]["why"]
        assert page.locator("#rail-taste_home .ht-why-line").first.is_visible(), (
            "personal evidence must stay visible on the home shelf"
        )
    finally:
        ctx.close()


def test_low_rating_steers_away_and_high_rating_follows_mood(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800)
    try:
        section = page.locator("#section-taste-home")
        card = page.locator("#section-mood_horror .ht-card:not([hidden])").first
        card.scroll_into_view_if_needed()
        horror_id = card.get_attribute("data-movie-id") or ""
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(150)

        # 5 stars: horror leads the shelf.
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(450)
        assert section.is_visible()
        high = _spot_state(page)
        assert high["reason"].startswith("Because you rated "), high["reason"]
        assert any("Top mood" in cell and "Horror" in cell for cell in high["dna"]), high["dna"]
        assert high["id"] != horror_id
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(400)

        # 1 star: the same title now steers the shelf away from horror.
        card.scroll_into_view_if_needed()
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(150)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='1']").click()
        page.wait_for_timeout(450)
        assert section.is_visible(), "a low rating is still taste data; the shelf stays up"
        low = _spot_state(page)
        assert low["reason"].startswith("Less like ") and "more of what you love" in low["reason"], low["reason"]
        assert low["id"] != high["id"], "a 1-star rating must re-rank the top pick"
        assert any("Less of" in cell and "Horror" in cell for cell in low["dna"]), low["dna"]
        assert low["cards"] and all("horror" not in c["moods"].split(",") for c in low["cards"]), (
            f"disliked horror titles should not fill the shelf: {low['cards'][:4]}"
        )
        assert all(c["id"] != horror_id for c in low["cards"])
        assert low["sub"] == "Tailored from your 1 rating. Updates the moment you rate."
    finally:
        ctx.close()


def test_taste_home_uses_ratings_profile_filters_tune_and_dismiss(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800)
    try:
        ids = _seed_mixed_profile(page, "desktop")
        section = page.locator("#section-taste-home")
        assert section.is_visible()

        spot = _spot_state(page)
        assert spot["sub"] == "Tailored from your 5 ratings, 1 like and 1 watched title. Updates the moment you rate."
        labels = [cell.split(" ")[0] for cell in spot["dna"]]
        assert "Top" in labels and "Era" in labels and "Less" in labels
        assert any("Home OTT" in cell and "Prime Video" in cell for cell in spot["dna"]), spot["dna"]
        assert any("Less of" in cell and "Horror" in cell for cell in spot["dna"]), spot["dna"]
        assert "Sita Ramam" in spot["reason"] and "4★" in spot["reason"], spot["reason"]
        assert spot["reason"].startswith("Because you rated "), spot["reason"]
        assert int(re.sub(r"[^0-9]", "", spot["match"]) or 0) >= 90
        used = set(ids.values())
        assert spot["id"] not in used
        assert all(c["id"] not in used for c in spot["cards"])
        assert all(c["why"] for c in spot["cards"])

        # Language filter: every surface re-ranks inside the active language.
        page.select_option("#ht-movie-lang", "hi")
        page.wait_for_timeout(550)
        hi = _spot_state(page)
        assert hi["cards"] and all(c["lang"] == "hi" for c in hi["cards"])
        hi_lang = page.evaluate(
            """(id) => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                return (cat[id] || {}).lang_code || '';
            }""",
            hi["id"],
        )
        assert hi_lang == "hi", f"spotlight {hi['id']} should be Hindi under the Hindi filter"
        page.select_option("#ht-movie-lang", "te")
        page.wait_for_timeout(450)

        # Mood switches hide the shelf on non-home views and restore it on ALL.
        page.locator('button[data-mood-filter="comedy"]').click()
        page.wait_for_timeout(300)
        assert section.is_hidden()
        page.locator('button[data-mood-filter="ALL"]').click()
        page.wait_for_timeout(350)
        assert section.is_visible()

        # Tune taste opens the likes picker; saving another like updates the count.
        page.locator("#ht-taste-home-tune").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        assert page.locator("#ht-likes-title").inner_text().strip() == "Pick a few you like"
        page.locator("#ht-likes-list .ht-like-row[aria-pressed='false']").first.click()
        page.locator("#ht-likes-save").click()
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")
        page.wait_for_timeout(350)
        assert "2 likes" in _spot_state(page)["sub"]

        # Not for me removes the top pick everywhere and promotes the next match.
        old = _spot_state(page)
        page.locator("#ht-taste-home-spotlight .ht-taste-spot-dismiss").click()
        page.wait_for_timeout(450)
        ignored = page.evaluate("() => JSON.parse(localStorage.getItem('ht_ai_ignored_v1') || '[]')")
        assert int(old["id"]) in [int(v) for v in ignored]
        fresh = _spot_state(page)
        assert fresh["id"] and fresh["id"] != old["id"]
        assert all(c["id"] != old["id"] for c in fresh["cards"])
        assert page.evaluate(
            """(id) => document.querySelectorAll(`.ht-card[data-movie-id="${id}"]:not([hidden])`).length === 0""",
            old["id"],
        )
        assert "Hidden from recommendations" in page.locator("#ht-toast").inner_text()
    finally:
        ctx.close()


def test_taste_home_tv_dpad_focus_and_launch_handoff(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 720, ua=TV_UA, bridge=True)
    try:
        _seed_mixed_profile(page, "tv")
        assert page.locator("#section-taste-home").is_visible()
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
        tv_spot = _spot_state(page)
        assert re.match(r"^\d{4}-\d{2}-\d{2}$", tv_spot["dailyKey"]), tv_spot
        assert tv_spot["count"].startswith("Daily edit · "), tv_spot["count"]

        def active() -> dict[str, Any]:
            return page.evaluate(
                """() => {
                    const a = document.activeElement;
                    const r = a ? a.getBoundingClientRect() : { top: 0, bottom: 0 };
                    return {
                        id: a ? a.id : '',
                        cls: String((a && a.className) || ''),
                        section: a && a.closest('section') ? a.closest('section').id : '',
                        movie: a && a.getAttribute ? (a.getAttribute('data-movie-id') || '') : '',
                        top: Math.round(r.top), bottom: Math.round(r.bottom)
                    };
                }"""
            )

        assert active()["id"] == "ht-hero-play-btn"
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(450)
        first = active()
        assert first["id"] == "ht-taste-home-tune", first
        assert first["top"] >= 0 and first["bottom"] <= 720, first

        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(450)
        second = active()
        assert "ht-taste-spot-play" in second["cls"] and second["section"] == "section-taste-home", second
        assert second["top"] >= 0 and second["bottom"] <= 720, second

        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(450)
        third = active()
        assert "ht-card" in third["cls"] and third["section"] == "section-taste-home", third
        assert third["top"] >= 0 and third["bottom"] <= 720, third

        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(350)
        fourth = active()
        assert fourth["movie"] and fourth["movie"] != third["movie"], (third, fourth)

        page.keyboard.press("Enter")
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(200)
        expected = page.locator(f"#rail-taste_home .ht-card[data-movie-id='{fourth['movie']}'] h3").inner_text().strip()
        assert page.locator("#ht-modal-title").inner_text().strip() == expected
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(400)

        # Playing the top pick hands it to Continue Watching and re-ranks the shelf.
        page.evaluate("() => document.getElementById('section-taste-home').scrollIntoView({ block: 'center' })")
        page.wait_for_timeout(350)
        old = _spot_state(page)
        page.locator("#ht-taste-home-spotlight .ht-taste-spot-play").click()
        page.wait_for_timeout(500)
        assert page.evaluate("() => window.__htLaunched || 0") == 1
        progress = page.evaluate("() => JSON.parse(localStorage.getItem('ht_in_progress_v1') || '[]')")
        assert progress and int(progress[0]["id"]) == int(old["id"])
        fresh = _spot_state(page)
        assert fresh["id"] and fresh["id"] != old["id"]
        assert all(c["id"] != old["id"] for c in fresh["cards"])
    finally:
        ctx.close()


def test_taste_home_mobile_fits_without_horizontal_overflow(browser: Any) -> None:
    ctx, page = _open(browser, 390, 844, ua=MOBILE_UA)
    try:
        _seed_mixed_profile(page, "mobile")
        section = page.locator("#section-taste-home")
        assert section.is_visible()
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
        assert page.locator("#ht-taste-spot-title").inner_text().strip()
        assert page.locator("#rail-taste_home .ht-card").count() >= 3
        box = section.bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= 391, box
        assert page.locator("#ht-taste-spot-reason").is_visible()
        assert page.locator("#rail-taste_home .ht-why-line").first.is_visible()
        page.locator("#ht-taste-home-tune").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")
    finally:
        ctx.close()


def test_daily_edit_rotates_deterministically(browser: Any) -> None:
    days = ["2026-12-16", "2026-12-17", "2026-12-18"]
    states = []
    for day in days:
        ctx, page = _open(browser, 1280, 800, daily_key=day)
        try:
            state = _seed_mixed_profile(page, "desktop")
            spot = _spot_state(page)
            assert spot["dailyKey"] == day, spot
            assert spot["count"].startswith("Daily edit · "), spot["count"]
            assert spot["id"] and spot["id"] not in state.values()
            assert all(c["id"] not in state.values() for c in spot["cards"])
            assert all("horror" not in c["moods"].split(",") for c in spot["cards"]), spot["cards"][:4]
            ordered = [spot["id"]] + [c["id"] for c in spot["cards"]]
            states.append(ordered)
            # Same day reloaded must be identical (deterministic edit).
            _reload(page)
            again = _spot_state(page)
            assert [again["id"]] + [c["id"] for c in again["cards"]] == ordered
        finally:
            ctx.close()
    assert states[0] != states[1], "taste picks must rotate on the next IST day"
    assert states[1] != states[2], "taste picks must rotate again on the following IST day"


def test_daily_top_pick_changes_between_dates(browser: Any) -> None:
    days = ["2026-12-16", "2026-12-20"]
    top_picks = []
    for day in days:
        ctx, page = _open(browser, 1280, 800, daily_key=day)
        try:
            _seed_mixed_profile(page, "desktop")
            spot = _spot_state(page)
            assert spot["id"], spot
            top_picks.append(spot["id"])
        finally:
            ctx.close()
    assert top_picks[0] != top_picks[1], f"daily top pick did not change between {days}: {top_picks}"


def test_daily_rotation_stays_inside_relevance_band(browser: Any) -> None:
    """A weaker match must never displace a materially stronger 5-star match across dates."""
    days = ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]
    for day in days:
        ctx, page = _open(browser, 1280, 800, daily_key=day)
        try:
            _seed_mixed_profile(page, "desktop")
            spot = _spot_state(page)
            spot_match = int(re.sub(r"[^0-9]", "", spot["match"]) or 0)
            card_matches = [int(c["match"]) for c in spot["cards"]]
            assert card_matches, spot
            assert spot_match >= max(card_matches) - 1, (
                f"{day}: spotlight {spot['title']} ({spot_match}%) beaten by {spot['cards'][0]}"
            )
            # Adjacent rail cards must not leapfrog a higher-band match by >2% matchPct (STAGE0_EXPLORE_SLOTS / dailyBoost band).
            for idx in range(len(card_matches) - 1):
                assert card_matches[idx] >= card_matches[idx + 1] - 2, (
                    f"{day}: lower-band card {spot['cards'][idx]} displaced {spot['cards'][idx + 1]}"
                )
        finally:
            ctx.close()


def test_daily_rollover_rerenders_live_session(browser: Any) -> None:
    """Crossing IST midnight in an open session re-ranks the shelf without reload."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 800}, user_agent=DESKTOP_UA)
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    try:
        page.clock.install()
        page.add_init_script("window.__HT_TASTE_DAILY_KEY__ = '2026-12-16';")
        page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
        page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        page.clock.run_for(300)
        _seed_mixed_profile(page, "desktop")
        page.clock.run_for(300)
        day1 = _spot_state(page)
        assert day1["dailyKey"] == "2026-12-16"
        assert day1["count"].startswith("Daily edit · 16 Dec"), day1["count"]
        day1_order = [day1["id"]] + [c["id"] for c in day1["cards"]]

        page.evaluate("() => { window.__HT_TASTE_DAILY_KEY__ = '2026-12-17'; }")
        page.clock.run_for(61_000)
        day2 = _spot_state(page)
        assert day2["dailyKey"] == "2026-12-17"
        assert day2["count"].startswith("Daily edit · 17 Dec"), day2["count"]
        day2_order = [day2["id"]] + [c["id"] for c in day2["cards"]]
        assert day2_order != day1_order, "live rollover must re-rank the shelf without a reload"
    finally:
        ctx.close()


def test_taste_home_tablet_and_english_feel_good_romance(browser: Any) -> None:
    """Tablet viewport fits cleanly and 5-star English romance surfaces 2000+ rom-com peers."""
    ctx, page = _open(browser, 768, 1024, ua=MOBILE_UA)
    try:
        seed_info = page.evaluate(
            """() => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                const list = Object.values(cat);
                const dm = list.find((m) => m.title === 'Definitely, Maybe' && m.lang_code === 'en');
                return dm ? { id: String(dm.id) } : null;
            }"""
        )
        assert seed_info and seed_info["id"], "Definitely, Maybe must exist in English catalog"
        _seed(
            page,
            "mobile",
            ratings={seed_info["id"]: 5},
            last={"type": "rated", "id": int(seed_info["id"]), "value": 5},
        )
        _reload(page)
        page.locator("#ht-nav-toggle").click()
        page.wait_for_function("() => document.documentElement.classList.contains('ht-nav-open')")
        page.select_option("#ht-movie-lang", "en")
        page.locator("#ht-nav-close").click()
        page.wait_for_timeout(450)
        assert page.locator("#section-taste-home").is_visible()
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")

        spot = _spot_state(page)
        all_ids = [spot["id"]] + [c["id"] for c in spot["cards"] if c["id"]]
        years_and_langs = page.evaluate(
            """(ids) => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                return ids.map((id) => ({
                    title: (cat[id] || {}).title || '',
                    lang: (cat[id] || {}).lang_code || '',
                    year: Number(String((cat[id] || {}).release_date || '').slice(0, 4) || 0),
                }));
            }""",
            all_ids,
        )
        assert years_and_langs and all(x["lang"] == "en" and x["year"] >= 2000 for x in years_and_langs), years_and_langs

        # Open spotlight Details modal via real click and verify India OTT + Director/Cast details.
        page.locator("#ht-taste-home-spotlight .ht-taste-spot-details").click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(250)
        sub_txt = page.locator("#ht-modal-sub").inner_text()
        cred_txt = page.locator("#ht-modal-credits").inner_text()
        assert "India OTT:" in sub_txt, sub_txt
        assert "Director:" in cred_txt and "Cast:" in cred_txt, cred_txt
    finally:
        ctx.close()


def test_three_star_excluded_from_anchors_and_same_director_cast_reason(browser: Any) -> None:
    """3★ ratings must never appear as Like/More like anchors; shared director/cast surfaces in reasons."""
    ctx, page = _open(browser, 1280, 800)
    try:
        ids = _movie_ids(page)
        # Seed ONLY a 3-star ("Okay") rating: shelf opens, but 3★ must not be cited as a positive anchor.
        _seed(
            page,
            "desktop",
            ratings={ids["athadu"]: 3},
            last={"type": "rated", "id": int(ids["athadu"]), "value": 3},
        )
        _reload(page)
        assert page.locator("#section-taste-home").is_visible()
        spot = _spot_state(page)
        assert spot["sub"] == "Tailored from your 1 rating. Updates the moment you rate."
        all_reasons = [spot["reason"]] + [c["why"] for c in spot["cards"]]
        assert all("Athadu" not in r for r in all_reasons), f"3★ rating leaked into anchor reason: {all_reasons}"

        # Seed a 5-star title that shares a director with another catalog title (plus a second 5-star
        # title as last signal so card picks cite the shared-director anchor via bestTasteAnchor).
        pair = page.evaluate(
            """() => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                const list = Object.values(cat).filter((m) => (m.lang_code || 'te') === 'te' && !m.is_dub);
                const byDir = new Map();
                list.forEach((m) => {
                    const d = String(m.director || '').split(',')[0].trim().toLowerCase();
                    if (!d) return;
                    if (!byDir.has(d)) byDir.set(d, []);
                    byDir.get(d).push(m);
                });
                for (const [, group] of byDir) {
                    if (group.length >= 2) {
                        const other = list.find((m) => !group.some((g) => g.id === m.id) && (m.moods || [])[0] !== (group[0].moods || [])[0]);
                        if (other) return { seedId: String(group[0].id), seedTitle: group[0].title, otherId: String(other.id) };
                    }
                }
                return null;
            }"""
        )
        assert pair is not None, "expected a Telugu director pair in catalog"
        _seed(
            page,
            "desktop",
            ratings={pair["seedId"]: 5, pair["otherId"]: 5},
            last={"type": "rated", "id": int(pair["otherId"]), "value": 5},
        )
        _reload(page)
        dir_spot = _spot_state(page)
        card_reasons = [c["why"] for c in dir_spot["cards"]]
        assert any(
            ("same director" in r or "same cast" in r) and r.startswith(("Like ", "More like "))
            for r in card_reasons
        ), card_reasons
    finally:
        ctx.close()


def test_ignored_steers_picks_without_inflating_summary_counts(browser: Any) -> None:
    """Not-for-me titles steer away from their mood without changing rating/like/watched counts."""
    ctx, page = _open(browser, 1280, 800)
    try:
        ids = _movie_ids(page)
        horror_ids = page.evaluate(
            """() => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                return Object.values(cat)
                    .filter((m) => (m.lang_code || 'te') === 'te' && (m.moods || [])[0] === 'horror')
                    .slice(0, 3)
                    .map((m) => Number(m.id));
            }"""
        )
        assert horror_ids
        _seed(
            page,
            "desktop",
            ratings={ids["athadu"]: 5},
            last={"type": "rated", "id": int(ids["athadu"]), "value": 5},
        )
        page.evaluate(
            "(ignored) => localStorage.setItem('ht_ai_ignored_v1', JSON.stringify(ignored))",
            horror_ids,
        )
        _reload(page)
        spot = _spot_state(page)
        assert spot["sub"] == "Tailored from your 1 rating. Updates the moment you rate."
        assert any("Less of" in cell and "Horror" in cell for cell in spot["dna"]), spot["dna"]
        ignored_strs = {str(i) for i in horror_ids}
        assert spot["id"] not in ignored_strs
        assert all(c["id"] not in ignored_strs for c in spot["cards"])
    finally:
        ctx.close()


def test_pure_negative_profile_fallback_and_taste_aware_roll(browser: Any) -> None:
    """Pure 1-star negative profile keeps the taste shelf alive and steers Roll for tonight."""
    ctx, page = _open(browser, 1280, 800)
    try:
        neg_ids = page.evaluate(
            """() => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                return Object.values(cat)
                    .filter((m) => (m.lang_code || 'te') === 'te' && (m.moods || []).includes('horror'))
                    .slice(0, 3)
                    .map((m) => String(m.id));
            }"""
        )
        assert len(neg_ids) >= 2
        _seed(
            page,
            "desktop",
            ratings={neg_ids[0]: 1, neg_ids[1]: 1},
            last={"type": "rated", "id": int(neg_ids[1]), "value": 1},
        )
        _reload(page)
        assert page.locator("#section-taste-home").is_visible()
        spot = _spot_state(page)
        assert spot["id"] and len(spot["cards"]) >= 4
        assert all("horror" not in c["moods"].split(",") for c in spot["cards"]), spot["cards"][:4]

        # Roll for tonight must use the taste model and avoid the 1-star disliked mood.
        page.locator("#ht-dice-btn").click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        rolled_title = page.locator("#ht-modal-title").inner_text().strip()
        rolled_moods = page.evaluate(
            """(title) => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                const hit = Object.values(cat).find((m) => m.title === title);
                return hit ? (hit.moods || []) : [];
            }""",
            rolled_title,
        )
        assert "horror" not in rolled_moods, (rolled_title, rolled_moods)
    finally:
        ctx.close()


def test_likes_picker_cold_start_samples_across_moods(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800)
    try:
        page.locator("#ht-pick-likes").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        first_moods = page.evaluate(
            """() => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent);
                return Array.from(document.querySelectorAll('#ht-likes-list .ht-like-row'))
                    .slice(0, 7)
                    .map((row) => {
                        const m = cat[row.getAttribute('data-like-id') || ''];
                        return m && m.moods && m.moods[0] ? m.moods[0] : '';
                    });
            }"""
        )
        assert len(set(m for m in first_moods if m)) >= 4, first_moods
    finally:
        ctx.close()


def test_multi_signal_per_movie_cap_prevents_drowning_out_other_ratings(browser: Any) -> None:
    """One liked+watched+5★ title (capped <= 2.2) must not beat two distinct 5★ titles."""
    ctx, page = _open(browser, 1280, 800)
    try:
        picks = page.evaluate(
            """() => {
                const cat = Object.values(JSON.parse(document.getElementById('ht-catalog-data').textContent))
                    .filter((m) => (m.lang_code || 'te') === 'te' && !m.is_dub);
                const pure = (mood, disallow) => cat.filter((m) => {
                    const ms = m.moods || [];
                    return ms[0] === mood && !disallow.some((d) => ms.includes(d));
                });
                const horrors = pure('horror', ['comedy', 'romance', 'family']);
                const comedies = pure('comedy', ['horror']);
                if (horrors.length >= 1 && comedies.length >= 2) {
                    return { heavyId: String(horrors[0].id), pairIds: [String(comedies[0].id), String(comedies[1].id)] };
                }
                return null;
            }"""
        )
        assert picks is not None
        _seed(
            page,
            "desktop",
            ratings={picks["heavyId"]: 5, picks["pairIds"][0]: 5, picks["pairIds"][1]: 5},
            likes=[picks["heavyId"]],
            watched=[picks["heavyId"]],
            last={"type": "rated", "id": int(picks["pairIds"][1]), "value": 5},
        )
        _reload(page)
        spot = _spot_state(page)
        assert spot["dna"] and "Comedy" in spot["dna"][0], spot["dna"]
    finally:
        ctx.close()
