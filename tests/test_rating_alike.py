"""Playwright checks for rating-driven alike recommendations."""

from __future__ import annotations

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

VIEWPORTS = [
    pytest.param(1280, 720, True, False, id="tv-1280x720"),
    pytest.param(1280, 800, False, False, id="desktop-1280x800"),
    pytest.param(390, 844, False, True, id="mobile-390x844"),
]


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open(browser: Any, width: int, height: int, *, tv: bool, mobile: bool):
    ua = TV_UA if tv else (MOBILE_UA if mobile else DESKTOP_UA)
    ctx = browser.new_context(viewport={"width": width, "height": height}, user_agent=ua)
    page = ctx.new_page()
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(250)
    return ctx, page


def _open_first_card(page: Any) -> None:
    card = page.locator("#section-new_arrivals .ht-card:not([hidden])").first
    card.scroll_into_view_if_needed()
    card.click()
    page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
    page.wait_for_timeout(200)


@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_rating_surfaces_alike_and_anchors_for_you(
    browser: Any, width: int, height: int, tv: bool, mobile: bool
) -> None:
    ctx, page = _open(browser, width, height, tv=tv, mobile=mobile)
    try:
        _open_first_card(page)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(300)

        head = page.locator(".ht-similar-head")
        assert head.count() == 1
        head_text = head.inner_text()
        assert head_text.startswith("Because you rated")
        assert head_text.endswith("5/5 · more like this")
        assert page.locator(".ht-similar-btn").count() >= 3

        sub = page.evaluate("() => document.getElementById('ht-foryou-sub').textContent")
        assert "Because you rated" in sub
        assert "5 stars" in sub

        sig = page.evaluate("() => JSON.parse(localStorage.getItem('ht_last_signal_v1'))")
        assert sig["type"] == "rated"
        assert int(sig["value"]) == 5

        # A low rating steers away and rewrites the for-you anchor.
        page.locator("#ht-rate-stars .ht-rate-star[data-value='2']").click()
        page.wait_for_timeout(300)
        sub = page.evaluate("() => document.getElementById('ht-foryou-sub').textContent")
        assert "low" in sub
        sig = page.evaluate("() => JSON.parse(localStorage.getItem('ht_last_signal_v1'))")
        assert int(sig["value"]) == 2

        # Clearing the rating falls back to the legacy anchor chain.
        page.keyboard.press("Home")
        page.wait_for_timeout(200)
        sig = page.evaluate("() => JSON.parse(localStorage.getItem('ht_last_signal_v1'))")
        assert int(sig["value"]) == 0
    finally:
        ctx.close()


def test_rating_timestamps_persist_and_clear(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800, tv=False, mobile=False)
    try:
        _open_first_card(page)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(250)

        ts_map = page.evaluate("() => JSON.parse(localStorage.getItem('ht_rating_ts_v1') || '{}')")
        assert ts_map, "rating timestamp map must be populated after rating"
        assert any(int(v) > 0 for v in ts_map.values())
        sig = page.evaluate("() => JSON.parse(localStorage.getItem('ht_last_signal_v1'))")
        assert int(sig["value"]) == 5

        # Timestamp survives reload alongside the existing ratings map.
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        page.wait_for_timeout(200)
        ts_reloaded = page.evaluate("() => JSON.parse(localStorage.getItem('ht_rating_ts_v1') || '{}')")
        assert ts_reloaded == ts_map

        # Clear rating and verify timestamp entry is removed.
        _open_first_card(page)
        page.locator("#ht-rate-control").focus()
        page.keyboard.press("Home")
        page.wait_for_timeout(200)
        ts_after = page.evaluate("() => JSON.parse(localStorage.getItem('ht_rating_ts_v1') || '{}')")
        assert len(ts_after) == 0
    finally:
        ctx.close()


def test_dice_button_opens_a_fresh_pick(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800, tv=False, mobile=False)
    try:
        page.locator("#ht-dice-btn").click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        assert page.locator("#ht-modal-title").inner_text().strip()
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.locator("#ht-dice-btn").click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        assert page.locator("#ht-modal-title").inner_text().strip()
    finally:
        ctx.close()


def test_director_affinity_and_aversion_shift_for_you_and_taste_home(browser: Any) -> None:
    ctx, page = _open(browser, 1280, 800, tv=False, mobile=False)
    try:
        pair = page.evaluate(
            """() => {
                const cat = JSON.parse(document.getElementById('ht-catalog-data').textContent || '{}');
                const byDir = {};
                Object.values(cat).forEach((m) => {
                    if (String(m.lang_code || '').toLowerCase() !== 'te') return;
                    const d = String(m.director || '').split(',')[0].trim().toLowerCase();
                    if (!d) return;
                    if (!byDir[d]) byDir[d] = [];
                    byDir[d].push(String(m.id));
                });
                const cards = Array.from(document.querySelectorAll('.ht-card:not([hidden])'));
                const visibleSet = new Set(cards.map((c) => c.getAttribute('data-movie-id')));
                const candidates = [];
                for (const card of cards) {
                    const id = card.getAttribute('data-movie-id');
                    const m = cat[id];
                    if (!m || String(m.lang_code || '').toLowerCase() !== 'te') continue;
                    const d = String(m.director || '').split(',')[0].trim().toLowerCase();
                    if (!d || !byDir[d] || byDir[d].length < 2) continue;
                    const leadA = String(m.title || '').toLowerCase().split(/[\s:]+/)[0];
                    const moodsA = new Set(m.moods || []);
                    byDir[d].forEach((x) => {
                        if (x === id || !visibleSet.has(x)) return;
                        const pm = cat[x];
                        const leadB = String((pm && pm.title) || '').toLowerCase().split(/[\s:]+/)[0];
                        const sharesMood = (pm && pm.moods || []).some((mm) => moodsA.has(mm));
                        const bay = Number((pm && pm.social && pm.social.bayesian) || 0);
                        if (pm && (pm.actions || []).length > 0 && leadB !== leadA && sharesMood && bay >= 7.0) {
                            const score = bay + Number(pm.freshness || 0) * 3 + (pm.is_new ? 2 : 0);
                            candidates.push({ id, peer: x, score });
                        }
                    });
                }
                candidates.sort((a, b) => b.score - a.score);
                return candidates.length ? [candidates[0].id, candidates[0].peer] : null;
            }"""
        )
        assert pair and len(pair) == 2, "expected at least one visible Telugu card whose director has >=2 visible titles"
        seed_id, peer_id = pair

        card = page.locator(f'.ht-card:not([hidden])[data-movie-id="{seed_id}"]').first
        card.scroll_into_view_if_needed()
        card.click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        page.wait_for_timeout(200)

        # 5-star rating on seed_id should surface peer_id in For You / Taste Home.
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(300)

        pos_for_you = page.evaluate(
            """() => Array.from(document.querySelectorAll('#rail-for_you .ht-card')).map((c) => c.getAttribute('data-movie-id'))"""
        )
        pos_home = page.evaluate(
            """() => Array.from(document.querySelectorAll('#ht-taste-home [data-movie-id]')).map((c) => c.getAttribute('data-movie-id'))"""
        )
        assert len(pos_for_you) > 0
        pos_rank = min(
            pos_for_you.index(peer_id) if peer_id in pos_for_you else 999,
            pos_home.index(peer_id) if peer_id in pos_home else 999,
        )

        # 1-star rating on seed_id should demote peer_id relative to 5-star affinity.
        page.locator("#ht-rate-stars .ht-rate-star[data-value='1']").click()
        page.wait_for_timeout(300)

        neg_for_you = page.evaluate(
            """() => Array.from(document.querySelectorAll('#rail-for_you .ht-card')).map((c) => c.getAttribute('data-movie-id'))"""
        )
        neg_home = page.evaluate(
            """() => Array.from(document.querySelectorAll('#ht-taste-home [data-movie-id]')).map((c) => c.getAttribute('data-movie-id'))"""
        )
        neg_rank = min(
            neg_for_you.index(peer_id) if peer_id in neg_for_you else 999,
            neg_home.index(peer_id) if peer_id in neg_home else 999,
        )
        assert pos_rank < neg_rank, f"expected 5-star director peer ({peer_id}) to rank better than 1-star ({pos_rank} vs {neg_rank})"
    finally:
        ctx.close()
