"""Virtual Smart TV (10-foot) end-to-end Playwright simulation.

Simulates an Android TV / Google TV / Tizen / webOS WebView user navigating
exclusively via IR remote keys (D-pad arrows, OK/Enter, 1-9 mood shortcuts,
Back/Escape), rating movies live, and verifying taste-driven re-ranking,
overscan safe zones, GPU blur ban, and Web Crypto pairing code generation.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
INDEX_URL = (ROOT / "index.html").as_uri()


@pytest.mark.parametrize("width,height", [(1280, 720), (1920, 1080)])
def test_virtual_tv_dpad_rating_and_smart_back(width: int, height: int) -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(
            viewport={"width": width, "height": height},
            user_agent="Mozilla/5.0 HomeTheatreTV/3.3.3",
        )
        ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
        page = ctx.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        try:
            page.goto(INDEX_URL, wait_until="domcontentloaded")
            page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
            page.wait_for_timeout(350)

            # 1. TV shell class, safe-area tokens, and zero GPU blur overlays
            env = page.evaluate(
                """() => {
                    const doc = document.documentElement;
                    const cs = getComputedStyle(doc);
                    const blurs = ['.ht-header', '.ht-modal', '.ht-helper-dock']
                        .flatMap(sel => [...document.querySelectorAll(sel)])
                        .filter(el => {
                            const s = getComputedStyle(el);
                            return (s.backdropFilter || s.webkitBackdropFilter || 'none') !== 'none';
                        }).length;
                    return {
                        isTv: doc.classList.contains('ht-tv') || doc.classList.contains('is-tv'),
                        safeX: cs.getPropertyValue('--tv-safe-x').trim(),
                        safeY: cs.getPropertyValue('--tv-safe-y').trim(),
                        overflowX: doc.scrollWidth > window.innerWidth + 1,
                        blurs,
                    };
                }"""
            )
            assert env["isTv"], f"Virtual TV UA did not activate TV mode: {env}"
            assert env["safeX"] and env["safeY"], f"Missing TV safe-area tokens: {env}"
            assert not env["overflowX"], f"Virtual TV horizontal overflow at {width}x{height}"
            assert env["blurs"] == 0, f"Forbidden backdrop-filter blur count: {env['blurs']}"

            # 2. IR D-pad movement stays strictly visible and non-empty
            page.keyboard.press("ArrowRight")
            page.keyboard.press("ArrowDown")
            page.wait_for_timeout(150)
            focused = page.evaluate(
                """() => {
                    const el = document.activeElement;
                    if (!el || el === document.body) return null;
                    const r = el.getBoundingClientRect();
                    return { tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth };
                }"""
            )
            assert focused is not None and focused["w"] > 0 and focused["h"] > 0, (
                f"Virtual TV lost focus after D-pad arrows: {focused}"
            )

            # 3. Number shortcut '3' jumps to Thriller mood filter
            page.keyboard.press("3")
            page.wait_for_timeout(250)
            active_mood = page.evaluate(
                "() => (document.querySelector('.ht-mood-pill.is-active') || {}).textContent || ''"
            )
            assert "Thriller" in active_mood, f"Number key 3 did not activate Thriller mood: {active_mood!r}"

            # Reset back to All (key '1') before rating flow
            page.keyboard.press("1")
            page.wait_for_timeout(250)

            # 4. Open first card modal, rate 5★ via keyboard, verify Taste Home opens
            first_card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
            first_card.scroll_into_view_if_needed()
            first_card.click()
            page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
            page.locator("#ht-rate-control").focus()
            for _ in range(5):
                page.keyboard.press("ArrowRight")
            page.wait_for_timeout(250)
            assert page.locator("#ht-rate-control").get_attribute("aria-valuenow") == "5"
            # Smart Back tier 1: closes modal
            page.keyboard.press("Escape")
            page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
            page.wait_for_timeout(300)

            assert page.locator("#section-taste-home").is_visible(), "Taste Home did not open after 5★ rating"
            daily_key = page.locator("#section-taste-home").get_attribute("data-taste-daily") or ""
            assert re.match(r"^\d{4}-\d{2}-\d{2}$", daily_key)
            before_ids = page.locator("#rail-taste_home .ht-card").evaluate_all(
                "els => els.map(e => e.getAttribute('data-movie-id') || e.textContent.trim().slice(0, 32))"
            )
            assert len(before_ids) >= 5, f"Too few taste recommendations: {len(before_ids)}"

            # 5. Re-rate top pick 1★ and confirm recommendations change & disliked pick is gone
            top_rec = page.locator("#rail-taste_home .ht-card").first
            top_id = before_ids[0]
            top_rec.scroll_into_view_if_needed()
            top_rec.click()
            page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
            page.locator("#ht-rate-stars .ht-rate-star[data-value='1']").click()
            page.wait_for_timeout(250)
            page.keyboard.press("Escape")
            page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
            page.wait_for_timeout(300)

            after_ids = page.locator("#rail-taste_home .ht-card").evaluate_all(
                "els => els.map(e => e.getAttribute('data-movie-id') || e.textContent.trim().slice(0, 32))"
            )
            assert after_ids != before_ids, "Virtual TV recommendations did not update after 1★ rating"
            assert top_id not in after_ids, f"Disliked 1★ movie {top_id} leaked back into #rail-taste_home"

            # 6. Smart Back closes '+' modal cleanly without crashing
            page.locator("#ht-plus-fab").click()
            page.wait_for_timeout(200)
            assert page.locator("#ht-plus-backdrop").is_visible()
            page.keyboard.press("Escape")
            page.wait_for_timeout(200)
            assert not page.locator("#ht-plus-backdrop").is_visible()

            assert not errors, f"Virtual TV pageerror(s): {errors}"
        finally:
            ctx.close()
            browser.close()


def test_pairing_code_uses_web_crypto_csprng() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    m = re.search(r"function newPairCode\(\)\s*\{(.*?)\n\s*\}", html, re.S)
    assert m, "newPairCode() not found in index.html"
    body = m.group(1)
    assert "crypto.getRandomValues" in body, "newPairCode() must prefer Web Crypto CSPRNG"
    assert "b[0] < 250" in body, "newPairCode() should use rejection sampling to avoid modulo bias"
