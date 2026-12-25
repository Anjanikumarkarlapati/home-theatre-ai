"""Cross-device Playwright proof for rating stability, home animations,
personalized Taste Home updates, zero console errors, and year >= 2000 hygiene.
"""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Any

import pytest

playwright_sync = pytest.importorskip("playwright.sync_api")

_PIXEL_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)

REPO_ROOT = Path(__file__).resolve().parent.parent
INDEX_HTML = REPO_ROOT / "index.html"
SCREENSHOT_DIR = Path(
    r"C:\Users\anjan\.gemini\antigravity-cli\brain\beeb1ebe-c533-4c46-99e1-2e11789af23a"
)

TV_UA = (
    "Mozilla/5.0 (Linux; Android 11; HomeTheatreTV) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
PHONE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)
TABLET_UA = (
    "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)
LAPTOP_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

BRIDGE_INIT_SCRIPT = """
window.HTAndroidBridge = {
  launchOtt: function () {},
  playClickSound: function () {},
  hasVoiceSearch: function () { return false; },
  startVoiceSearch: function () {}
};
"""

DEVICE_PROFILES = [
    pytest.param(
        {"name": "tv", "width": 1280, "height": 720, "ua": TV_UA, "has_touch": False, "is_tv": True},
        id="tv-1280x720",
    ),
    pytest.param(
        {"name": "phone", "width": 390, "height": 844, "ua": PHONE_UA, "has_touch": True, "is_tv": False},
        id="phone-390x844",
    ),
    pytest.param(
        {"name": "tablet", "width": 768, "height": 1024, "ua": TABLET_UA, "has_touch": True, "is_tv": False},
        id="tablet-768x1024",
    ),
    pytest.param(
        {"name": "laptop", "width": 1280, "height": 800, "ua": LAPTOP_UA, "has_touch": False, "is_tv": False},
        id="laptop-1280x800",
    ),
]


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


@pytest.mark.ui
@pytest.mark.parametrize("profile", DEVICE_PROFILES)
def test_cross_device_rating_stability_animations_and_modern_catalog(
    browser: Any,
    profile: dict[str, Any],
) -> None:
    console_errors: list[str] = []
    page_errors: list[str] = []
    ctx = browser.new_context(
        viewport={"width": profile["width"], "height": profile["height"]},
        user_agent=profile["ua"],
        has_touch=profile["has_touch"],
    )
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    page.on(
        "console",
        lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
    )
    page.on("pageerror", lambda err: page_errors.append(str(err)))
    if profile["is_tv"]:
        page.add_init_script(BRIDGE_INIT_SCRIPT)
    # Stub external CDN/font/poster requests so tests are deterministic and offline-safe
    page.route(
        "https://fonts.googleapis.com/**",
        lambda route: route.fulfill(status=200, content_type="text/css", body=""),
    )
    page.route(
        "https://fonts.gstatic.com/**",
        lambda route: route.fulfill(status=200, content_type="font/woff2", body=b""),
    )
    page.route(
        "https://esm.sh/**",
        lambda route: route.fulfill(status=200, content_type="application/javascript", body=""),
    )
    page.route(
        "https://cdn.jsdelivr.net/**",
        lambda route: route.fulfill(status=200, content_type="application/javascript", body=""),
    )
    page.route(
        "https://image.tmdb.org/**",
        lambda route: route.fulfill(status=200, content_type="image/png", body=_PIXEL_PNG),
    )
    page.route(
        "**/voice-config.js",
        lambda route: route.fulfill(status=200, content_type="application/javascript", body=""),
    )

    try:
        page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
        page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        page.wait_for_timeout(300)

        # 0. TV class check on TV profile
        if profile["is_tv"]:
            assert page.evaluate("() => document.documentElement.classList.contains('ht-tv')")

        # 1. Global year >= 2000 invariant in embedded CATALOG JSON
        year_check = page.evaluate(
            """() => {
                const raw = document.getElementById('ht-catalog-data').textContent || '{}';
                const cat = JSON.parse(raw);
                const list = Object.values(cat);
                const bad = [];
                for (const m of list) {
                    const y = Number(m.year || String(m.release_date || '').slice(0, 4) || 0);
                    if (!y || y < 2000) bad.push({ id: m.id, title: m.title, release_date: m.release_date, y });
                }
                return { total: list.length, bad: bad.slice(0, 10), badCount: bad.length };
            }"""
        )
        assert year_check["total"] >= 1000, year_check
        assert year_check["badCount"] == 0, f"Pre-2000 or invalid year found: {year_check['bad']}"

        # 2. Zero horizontal overflow on initial load
        assert page.evaluate(
            "() => document.documentElement.scrollWidth <= window.innerWidth + 1"
        ), f"Horizontal overflow on {profile['name']}"

        # 3. Home animation stability: visible rail cards sit at opacity 1 with no htScaleIn loop
        anim_check = page.evaluate(
            """() => {
                const cards = Array.from(document.querySelectorAll('.ht-rail .ht-card:not([hidden])')).slice(0, 18);
                const stuck = [];
                const looping = [];
                for (const c of cards) {
                    const cs = getComputedStyle(c);
                    if (cs.opacity !== '1') stuck.push({ id: c.dataset.movieId, opacity: cs.opacity });
                    if (cs.animationName && cs.animationName.includes('htScaleIn')) {
                        looping.push({ id: c.dataset.movieId, anim: cs.animationName });
                    }
                }
                return { checked: cards.length, stuck, looping };
            }"""
        )
        assert anim_check["checked"] > 0
        assert not anim_check["stuck"], f"Cards stuck invisible: {anim_check['stuck']}"
        assert not anim_check["looping"], f"Cards still running htScaleIn: {anim_check['looping']}"

        # 4. Rating stability ("not going back after rating"):
        # Scroll to a lower rail, open a movie modal, rate 5 stars, confirm modal stays open
        # & scroll position does not jump back to top on close.
        lower_card = page.evaluate(
            """() => {
                const secs = Array.from(document.querySelectorAll('#ht-rails-container .ht-rail-section:not([hidden])'));
                const targetSec = secs.find((s) => s.id !== 'section-new_arrivals' && s.id !== 'section-fresh_ott' && s.querySelector('.ht-card:not([hidden])'))
                    || secs[secs.length - 1];
                if (!targetSec) return null;
                targetSec.scrollIntoView({ block: 'center', behavior: 'instant' });
                const card = targetSec.querySelector('.ht-card:not([hidden])');
                return {
                    sectionId: targetSec.id,
                    movieId: card ? card.getAttribute('data-movie-id') : '',
                    scrollY: window.scrollY
                };
            }"""
        )
        assert lower_card and lower_card["movieId"], "Could not find a lower rail card"
        page.wait_for_timeout(120)
        scroll_before_open = page.evaluate("() => window.scrollY")
        assert scroll_before_open > 150, f"Expected scrolled down viewport, got scrollY={scroll_before_open}"

        card_loc = page.locator(
            f'#{lower_card["sectionId"]} .ht-card[data-movie-id="{lower_card["movieId"]}"]'
        ).first
        card_loc.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(150)

        # Touch target check on Phone & Tablet for rating stars
        if profile["has_touch"]:
            star_box = page.evaluate(
                """() => {
                    const s = document.querySelector('#ht-rate-stars .ht-rate-star');
                    if (!s) return null;
                    const r = s.getBoundingClientRect();
                    return { w: r.width, h: r.height };
                }"""
            )
            assert star_box and star_box["w"] >= 44 and star_box["h"] >= 44, star_box

        # Capture phone modal screenshot
        if profile["name"] == "phone" and SCREENSHOT_DIR.exists():
            try:
                page.screenshot(path=str(SCREENSHOT_DIR / "phone_modal.png"), full_page=False)
            except Exception:
                pass

        # Click the 5th star (scroll into view first so Playwright's click auto-scroll isn't blamed on the rating handler)
        star5 = page.locator('#ht-rate-stars .ht-rate-star[data-value="5"]')
        star5.scroll_into_view_if_needed()
        modal_scroll_before = page.evaluate(
            "() => (document.getElementById('ht-modal') || {}).scrollTop || 0"
        )
        star5.click()
        page.wait_for_timeout(200)

        # Modal must stay open, show 5/5, keep scroll, and not jump window.scrollY
        assert page.evaluate("() => !document.getElementById('ht-modal-backdrop').hidden")
        assert page.locator("#ht-rate-control").get_attribute("aria-valuenow") == "5"
        assert "5/5" in page.locator("#ht-rate-value").inner_text()
        modal_scroll_after = page.evaluate(
            "() => (document.getElementById('ht-modal') || {}).scrollTop || 0"
        )
        assert abs(modal_scroll_after - modal_scroll_before) <= 24, (
            modal_scroll_before,
            modal_scroll_after,
        )
        alike_head = page.locator("#ht-modal-actions .ht-similar-head")
        if alike_head.count() > 0:
            assert "Because you rated" in alike_head.first.inner_text()

        # Close modal via Escape / Close button
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(250)

        scroll_after_close = page.evaluate("() => window.scrollY")
        assert scroll_after_close > 150, (
            f"Jumped back toward top after rating! before={scroll_before_open}, after={scroll_after_close}"
        )
        assert abs(scroll_after_close - scroll_before_open) <= 320, (
            f"Excessive scroll drift after rating! before={scroll_before_open}, after={scroll_after_close}"
        )

        # Cards must remain opacity 1 after rating & closing modal
        post_rate_anim = page.evaluate(
            """() => {
                const cards = Array.from(document.querySelectorAll('.ht-rail .ht-card:not([hidden])')).slice(0, 12);
                return cards.filter((c) => getComputedStyle(c).opacity !== '1').length;
            }"""
        )
        assert post_rate_anim == 0

        # 5. Taste Home / Movies for You updates and excludes the rated movie
        taste_state = page.evaluate(
            """(ratedId) => {
                const sec = document.getElementById('section-taste-home');
                const spot = document.getElementById('ht-taste-home-spotlight');
                const railCards = Array.from(document.querySelectorAll('#rail-taste_home .ht-card'));
                const ids = railCards.map((c) => c.getAttribute('data-movie-id'));
                if (spot && spot.getAttribute('data-movie-id')) ids.push(spot.getAttribute('data-movie-id'));
                return {
                    hidden: sec ? sec.hidden : true,
                    pickCount: ids.length,
                    containsRated: ids.includes(String(ratedId)),
                    spotReason: spot ? (spot.querySelector('.ht-taste-spot-reason') || {}).textContent || '' : '',
                    overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
                };
            }""",
            lower_card["movieId"],
        )
        assert taste_state["hidden"] is False, taste_state
        assert taste_state["pickCount"] >= 1, taste_state
        assert taste_state["containsRated"] is False, f"Rated movie appeared in Taste Home: {taste_state}"
        assert taste_state["overflow"] is True

        # Save key screenshots
        if SCREENSHOT_DIR.exists():
            try:
                if profile["name"] == "tv":
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(120)
                    page.screenshot(path=str(SCREENSHOT_DIR / "tv_home.png"), full_page=False)
                elif profile["name"] == "tablet":
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(120)
                    page.screenshot(path=str(SCREENSHOT_DIR / "tablet_home.png"), full_page=False)
                elif profile["name"] == "laptop":
                    page.evaluate(
                        "() => { const s = document.getElementById('section-taste-home'); if (s) s.scrollIntoView({ behavior: 'instant', block: 'start' }); }"
                    )
                    page.wait_for_timeout(120)
                    page.screenshot(path=str(SCREENSHOT_DIR / "laptop_taste_home.png"), full_page=False)
            except Exception:
                pass

        # 6. Zero console errors & zero uncaught page errors
        assert not page_errors, f"Uncaught page errors on {profile['name']}: {page_errors}"
        assert not console_errors, f"Console errors on {profile['name']}: {console_errors}"
    finally:
        ctx.close()
