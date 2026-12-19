"""Playwright tests for TV D-pad navigation, overlay focus trapping, empty states,
mobile (390x844) layout polish, and phone remote accessibility/disconnect.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

playwright_sync = pytest.importorskip("playwright.sync_api")

REPO_ROOT = Path(__file__).resolve().parent.parent
INDEX_HTML = REPO_ROOT / "index.html"
REMOTE_HTML = REPO_ROOT / "remote.html"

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
  launchOtt: function () {},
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
    voice_cfg: bool = False,
):
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    page = ctx.new_page()
    if bridge:
        page.add_init_script(BRIDGE_INIT_SCRIPT)
    if voice_cfg:
        page.route(
            "**/voice-config.js",
            lambda route: route.fulfill(
                status=200,
                content_type="application/javascript",
                body='window.HT_VOICE_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseKey: "anon-key" };',
            ),
        )
        page.route(
            "https://cdn.jsdelivr.net/**",
            lambda route: route.fulfill(status=200, content_type="application/javascript", body=""),
        )
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(250)
    return ctx, page


def test_mobile_390x844_zero_overflow_and_responsive_overlays(browser: Any) -> None:
    ctx, page = _open(browser, 390, 844, ua=MOBILE_UA, voice_cfg=True)
    try:
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
        styles = page.evaluate(
            """() => {
                const rootCs = getComputedStyle(document.documentElement);
                const hero = document.getElementById('ht-hero-banner');
                const heroCs = hero ? getComputedStyle(hero) : null;
                const titleCs = document.getElementById('ht-hero-title') ? getComputedStyle(document.getElementById('ht-hero-title')) : null;
                const metaCs = document.getElementById('ht-hero-meta') ? getComputedStyle(document.getElementById('ht-hero-meta')) : null;
                return {
                    fontSize: rootCs.fontSize,
                    gutter: rootCs.getPropertyValue('--gutter').trim(),
                    heroHeight: hero ? hero.getBoundingClientRect().height : 0,
                    heroTitleSize: titleCs ? titleCs.fontSize : '',
                    heroMetaWrap: metaCs ? metaCs.flexWrap : '',
                };
            }"""
        )
        assert styles["fontSize"] == "16px", styles
        assert styles["gutter"] == "16px", styles
        assert styles["heroTitleSize"] == "28px", styles  # 1.75rem * 16px
        assert styles["heroMetaWrap"] == "wrap", styles

        # Bottom nav visible & sheet opens with zero overflow
        assert page.locator("#ht-bottom-nav").is_visible()
        # Search overlay padding & responsive input (opened via mobile bottom tab sheet)
        page.locator("#ht-tab-moods").click()
        page.wait_for_function("() => document.documentElement.classList.contains('ht-nav-open')")
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
        page.locator("#ht-search-trigger").click()
        page.wait_for_function("() => !document.getElementById('ht-search-overlay').hidden")
        search_metrics = page.evaluate(
            """() => {
                const ov = getComputedStyle(document.getElementById('ht-search-overlay'));
                const inp = getComputedStyle(document.getElementById('ht-global-search'));
                return {
                    pad: ov.paddingTop,
                    minW: inp.minWidth,
                    overflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
                };
            }"""
        )
        assert search_metrics["pad"] == "12px", search_metrics
        assert search_metrics["minW"] == "0px", search_metrics
        assert search_metrics["overflow"]
        page.locator("#ht-search-close").click()
        page.wait_for_function("() => document.getElementById('ht-search-overlay').hidden")

        # Likes overlay padding & zero overflow (via mobile Filters sheet)
        page.locator("#ht-tab-filters").click()
        page.wait_for_function("() => document.documentElement.classList.contains('ht-nav-open')")
        page.locator("#ht-pick-likes").click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        assert page.evaluate("() => getComputedStyle(document.getElementById('ht-likes-overlay')).paddingTop === '12px'")
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
        page.locator("#ht-likes-close").click()
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")

        # View-all overlay padding & zero overflow
        page.locator(".ht-viewall-card").first.click()
        page.wait_for_function("() => !document.getElementById('ht-viewall-overlay').hidden")
        assert page.evaluate("() => getComputedStyle(document.getElementById('ht-viewall-overlay')).paddingTop === '12px'")
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
        page.locator("#ht-viewall-close").click()
        page.wait_for_function("() => document.getElementById('ht-viewall-overlay').hidden")

        # Pair overlay padding & zero overflow (via mobile Moods sheet)
        page.locator("#ht-tab-moods").click()
        page.wait_for_function("() => document.documentElement.classList.contains('ht-nav-open')")
        page.locator("#ht-phone-btn").click()
        page.wait_for_function("() => !document.getElementById('ht-pair-overlay').hidden")
        assert page.evaluate("() => getComputedStyle(document.getElementById('ht-pair-overlay')).paddingTop === '12px'")
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth + 1")
        page.locator("#ht-pair-close").click()
        page.wait_for_function("() => document.getElementById('ht-pair-overlay').hidden")
    finally:
        ctx.close()


def test_tv_modal_dpad_reaches_rate_control_and_updates_helper_dock(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 720, ua=TV_UA, bridge=True)
    try:
        card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
        card.focus()
        page.keyboard.press("Enter")
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(150)

        # Step up through genres (if any) until #ht-rate-control receives focus.
        for _ in range(5):
            if page.evaluate("() => document.activeElement && document.activeElement.id === 'ht-rate-control'"):
                break
            page.keyboard.press("ArrowUp")
            page.wait_for_timeout(80)
        assert page.evaluate("() => document.activeElement && document.activeElement.id") == "ht-rate-control"
        assert "Left / Right to rate 1–5 stars" in page.locator("#ht-dock-text").inner_text()

        # Left / Right rates 0-5 via keyboard and remote bridge
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(150)
        assert page.locator("#ht-rate-control").get_attribute("aria-valuenow") == "2"

        page.evaluate("() => window.htHandleRemoteKey(39)")
        page.wait_for_timeout(150)
        assert page.locator("#ht-rate-control").get_attribute("aria-valuenow") == "3"

        page.keyboard.press("ArrowLeft")
        page.wait_for_timeout(150)
        assert page.locator("#ht-rate-control").get_attribute("aria-valuenow") == "2"

        # ArrowDown moves back into modal buttons
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(80)
        assert page.evaluate("() => document.activeElement && document.activeElement.id") != "ht-rate-control"

        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
    finally:
        ctx.close()


def test_tv_likes_overlay_dpad_trap_and_focus_restore(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 720, ua=TV_UA, bridge=True)
    try:
        pick_btn = page.locator("#ht-pick-likes")
        pick_btn.focus()
        pick_btn.click()
        page.wait_for_function("() => !document.getElementById('ht-likes-overlay').hidden")
        page.wait_for_timeout(120)

        # Up reaches .ht-likes-head (#ht-likes-close) inside overlay
        page.keyboard.press("ArrowUp")
        page.wait_for_timeout(80)
        assert page.evaluate(
            "() => Boolean(document.activeElement && document.activeElement.closest('#ht-likes-overlay'))"
        )
        assert page.evaluate("() => document.activeElement && document.activeElement.id") == "ht-likes-close"

        # Down enters the list, and repeatedly pressing Down reaches .ht-likes-actions without leaving overlay
        for _ in range(18):
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(40)
            in_overlay = page.evaluate(
                "() => Boolean(document.activeElement && document.activeElement.closest('#ht-likes-overlay'))"
            )
            assert in_overlay, "D-pad escaped #ht-likes-overlay"
            if page.evaluate("() => Boolean(document.activeElement && document.activeElement.closest('.ht-likes-actions'))"):
                break
        assert page.evaluate(
            "() => Boolean(document.activeElement && document.activeElement.closest('.ht-likes-actions'))"
        )

        # htHandleBack closes likes picker and restores focus to #ht-pick-likes
        handled = page.evaluate("() => window.htHandleBack()")
        assert handled is True
        page.wait_for_function("() => document.getElementById('ht-likes-overlay').hidden")
        assert page.evaluate("() => document.activeElement && document.activeElement.id") == "ht-pick-likes"
    finally:
        ctx.close()


def test_tv_pair_overlay_dpad_and_escape_close(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 720, ua=TV_UA, bridge=True, voice_cfg=True)
    try:
        phone_btn = page.locator("#ht-phone-btn")
        assert phone_btn.is_visible()
        phone_btn.focus()
        phone_btn.click()
        page.wait_for_function("() => !document.getElementById('ht-pair-overlay').hidden")
        page.wait_for_timeout(120)

        # ArrowUp navigates from #ht-pair-close to #ht-pair-shuffle inside .ht-pair-code-row
        assert page.evaluate("() => document.activeElement && document.activeElement.id") == "ht-pair-close"
        page.keyboard.press("ArrowUp")
        page.wait_for_timeout(80)
        assert page.evaluate("() => document.activeElement && document.activeElement.id") == "ht-pair-shuffle"
        assert page.evaluate(
            "() => Boolean(document.activeElement && document.activeElement.closest('#ht-pair-overlay'))"
        )

        # Escape closes #ht-pair-overlay and returns focus to #ht-phone-btn
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-pair-overlay').hidden")
        page.wait_for_timeout(100)
        assert page.evaluate("() => document.activeElement && document.activeElement.id") == "ht-phone-btn"
    finally:
        ctx.close()


def test_taste_home_paddles_and_empty_state_filter_resets(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800)
    try:
        # Seed a rating so #section-taste-home is visible with paddles.
        card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(250)
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(250)

        paddles = page.locator("#ht-taste-home-paddles")
        assert paddles.is_visible()
        left_p = paddles.locator('[data-rail-scroll="-1"]')
        right_p = paddles.locator('[data-rail-scroll="1"]')
        assert left_p.is_disabled()
        if not right_p.is_disabled():
            right_p.click()
            page.wait_for_timeout(350)
            assert page.evaluate("() => document.getElementById('rail-taste_home').scrollLeft > 0")
            assert not left_p.is_disabled()

        # Trigger zero-match OTT+lang filter combo so both #ht-taste-home-empty and #ht-global-empty show.
        combo = page.evaluate(
            """() => {
                const cat = Object.values(JSON.parse(document.getElementById('ht-catalog-data').textContent));
                const plats = Array.from(document.querySelectorAll('[data-filter-plat]'))
                    .map((b) => b.getAttribute('data-filter-plat'))
                    .filter((p) => p && p !== 'ALL');
                for (const lang of ['en', 'hi', 'te']) {
                    for (const plat of plats) {
                        const hits = cat.filter((m) => (m.lang_code || 'te') === lang && (m.platforms || []).includes(plat));
                        if (hits.length === 0) return { lang, plat };
                    }
                }
                return null;
            }"""
        )
        assert combo is not None, "expected a zero-match language + OTT combo in catalog"
        # Select the OTT pill first while visible, then switch language so the zero-match empty states trigger.
        page.locator(f'[data-filter-plat="{combo["plat"]}"]').click()
        page.select_option("#ht-movie-lang", combo["lang"])
        page.wait_for_timeout(300)

        assert page.locator("#section-taste-home").is_visible()
        assert page.locator("#ht-taste-home-empty").is_visible()
        assert page.locator("#ht-global-empty").is_visible()

        # Switching mood away hides #ht-global-empty.
        page.locator('button[data-mood-filter="comedy"]').click()
        page.wait_for_timeout(200)
        assert page.locator("#ht-global-empty").is_hidden()
        page.locator('button[data-mood-filter="ALL"]').click()
        page.wait_for_timeout(250)
        assert page.locator("#ht-global-empty").is_visible()

        # Clicking #ht-taste-home-reset-filters restores OTT & language filters and hides empty states.
        page.locator("#ht-taste-home-reset-filters").click()
        page.wait_for_timeout(350)
        assert page.locator("#ht-taste-home-empty").is_hidden()
        assert page.locator("#ht-global-empty").is_hidden()
        assert page.locator("#rail-taste_home .ht-card").count() >= 1
    finally:
        ctx.close()


def test_remote_html_keyboard_accessibility_and_disconnect(browser: Any) -> None:
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, user_agent=MOBILE_UA)
    page = ctx.new_page()
    try:
        page.add_init_script(
            """
            window.__removedChannels = 0;
            window.__sentPayloads = [];
            window.HT_VOICE_CONFIG = { supabaseUrl: 'https://example.supabase.co', supabaseKey: 'anon-key' };
            window.supabase = {
              createClient: function () {
                return {
                  channel: function (name) {
                    return {
                      name: name,
                      track: function () {},
                      send: function (msg) { window.__sentPayloads.push(msg); },
                      subscribe: function (cb) { cb('SUBSCRIBED'); }
                    };
                  },
                  removeChannel: function () { window.__removedChannels += 1; }
                };
              }
            };
            window.SpeechRecognition = function () {
              this.start = function () {};
              this.stop = function () {
                if (this.onresult) {
                  this.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: 'Athadu' } }] });
                }
                if (this.onend) this.onend();
              };
            };
            """
        )
        page.route(
            "**/voice-config.js",
            lambda route: route.fulfill(
                status=200,
                content_type="application/javascript",
                body='window.HT_VOICE_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseKey: "anon-key" };',
            ),
        )
        page.route(
            "https://cdn.jsdelivr.net/**",
            lambda route: route.fulfill(status=200, content_type="application/javascript", body=""),
        )
        page.goto(REMOTE_HTML.as_uri(), wait_until="domcontentloaded")
        assert page.locator("#code").get_attribute("aria-describedby") == "status"

        page.fill("#code", "4321")
        page.click("#connect-btn")
        page.wait_for_function("() => !document.getElementById('input-card').classList.contains('hidden')")

        # Keyboard Space on #mic-btn starts and releases push-to-talk
        mic = page.locator("#mic-btn")
        mic.focus()
        page.keyboard.down("Space")
        assert page.evaluate("() => document.getElementById('mic-btn').classList.contains('is-listening')")
        page.keyboard.up("Space")
        sent = page.evaluate("() => window.__sentPayloads")
        assert sent and sent[-1]["payload"]["text"] == "Athadu", sent

        # Disconnect tears down channel and returns to #connect-card
        page.click("#disconnect-btn")
        assert page.evaluate("() => window.__removedChannels >= 1")
        assert page.locator("#input-card").evaluate("el => el.classList.contains('hidden')")
        assert page.locator("#connect-card").evaluate("el => !el.classList.contains('hidden')")
        assert page.evaluate("() => document.activeElement && document.activeElement.id") == "code"
    finally:
        ctx.close()
