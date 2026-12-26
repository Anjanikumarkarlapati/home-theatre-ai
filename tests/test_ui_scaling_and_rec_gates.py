"""TDD checks for laptop UI density, unslop-ui tokens/contrast, and released/year>=2000 rec gates."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
GEN_FEED = ROOT / "generate_feed.py"
INDEX_HTML = ROOT / "index.html"

DESKTOP_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
MOBILE_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
)
TV_UA = (
    "Mozilla/5.0 (Linux; Android 11; HomeTheatreTV) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


def _extract_catalog(html_text: str) -> dict:
    m = re.search(
        r'<script[^>]*id="ht-catalog-data"[^>]*>(.*?)</script>',
        html_text,
        re.DOTALL,
    )
    assert m, "ht-catalog-data script block missing"
    return json.loads(m.group(1))


def test_plus_css_has_zero_off_token_slop_fallbacks_and_caps_font_weight() -> None:
    src = GEN_FEED.read_text(encoding="utf-8")
    css_match = re.search(r"<style>(.*?)</style>", src, re.DOTALL)
    assert css_match
    css = css_match.group(1)

    for bad in ("#e50914", "#15171e", "#f5f6fa", "#aab1c2"):
        assert bad not in css.lower(), f"off-token fallback {bad} still in CSS"
    assert "font-weight: 800" not in css and "font-weight:800" not in css
    assert "font-weight: 700" not in css and "font-weight:700" not in css
    assert "scale(1.02)" not in css


def test_built_index_excludes_unreleased_and_pre2000_rereleases() -> None:
    today_iso = datetime.now(timezone.utc).date().isoformat()
    catalog = _extract_catalog(INDEX_HTML.read_text(encoding="utf-8"))
    assert len(catalog) >= 100

    future = []
    pre_2000 = []
    verified_pre2000_ids = {289, 509, 694}
    leaked_ids = []
    for mid, m in catalog.items():
        if int(mid) in verified_pre2000_ids:
            leaked_ids.append((mid, m.get("title"), m.get("release_date")))
        rd = str(m.get("release_date") or "").strip()[:10]
        if rd and re.match(r"^\d{4}-\d{2}-\d{2}$", rd):
            if rd > today_iso:
                future.append((mid, m.get("title"), rd))
            if int(rd[:4]) < 2000:
                pre_2000.append((mid, m.get("title"), rd))
        else:
            yr = int(m.get("year") or 0)
            if yr < 2000:
                pre_2000.append((mid, m.get("title"), m.get("release_date")))

    assert not leaked_ids, f"pre-2000 re-release IDs leaked into index.html: {leaked_ids}"
    assert not future, f"unreleased/future movies in index.html ({len(future)}): {future[:8]}"
    assert not pre_2000, f"pre-2000 movies in index.html ({len(pre_2000)}): {pre_2000[:8]}"


@pytest.mark.parametrize(
    ("width", "height", "min_full_h"),
    [(1280, 800, 5), (1366, 768, 5), (1440, 900, 6)],
)
def test_laptop_density_and_above_the_fold_cards(width: int, height: int, min_full_h: int) -> None:
    pw = pytest.importorskip("playwright.sync_api")
    errors: list[str] = []
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": width, "height": height}, user_agent=DESKTOP_UA)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
        page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        page.wait_for_timeout(150)

        m = page.evaluate(
            """() => {
                const doc = document.documentElement;
                const sb = document.getElementById('ht-sidebar').getBoundingClientRect();
                const hero = document.getElementById('ht-hero-banner').getBoundingClientRect();
                const rail = document.querySelector('#section-new_arrivals .ht-rail');
                const rr = rail.getBoundingClientRect();
                const cards = Array.from(rail.querySelectorAll('.ht-card')).map(c => c.getBoundingClientRect());
                const fullH = cards.filter(r => r.left >= rr.left - 1 && r.right <= window.innerWidth + 1).length;
                const fullHV = cards.filter(r =>
                    r.left >= rr.left - 1 && r.right <= window.innerWidth + 1 &&
                    r.top >= 0 && r.bottom <= window.innerHeight + 1
                ).length;
                const fab = document.getElementById('ht-plus-fab');
                const fabCs = getComputedStyle(fab);
                return {
                    overflow: doc.scrollWidth > window.innerWidth + 1,
                    isPointer: doc.classList.contains('ht-input-pointer'),
                    sbW: Math.round(sb.width),
                    heroH: Math.round(hero.height),
                    cardW: cards[0] ? Math.round(cards[0].width) : 0,
                    cardH: cards[0] ? Math.round(cards[0].height) : 0,
                    fullH,
                    fullHV,
                    fabColor: fabCs.color,
                };
            }"""
        )
        browser.close()

    assert errors == []
    assert m["overflow"] is False
    assert m["isPointer"] is True, m
    assert m["sbW"] <= 248, m
    assert m["heroH"] <= 268, m
    assert m["cardW"] <= 184, m
    assert m["fullH"] >= min_full_h, m
    assert m["fullHV"] >= min_full_h - 1, m
    assert m["fabColor"] == "rgb(18, 13, 11)", m


def test_mobile_plus_modal_44px_targets_single_row_tabs_and_tv_fab() -> None:
    pw = pytest.importorskip("playwright.sync_api")
    errors: list[str] = []
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        m_page = browser.new_page(viewport={"width": 390, "height": 844}, user_agent=MOBILE_UA)
        m_page.add_init_script("sessionStorage.setItem('ht_unlocked_profile_v1','primary');")
        m_page.on("pageerror", lambda e: errors.append(str(e)))
        m_page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
        m_page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        m_page.locator("#ht-plus-fab").click()
        m_page.fill("#ht-plus-search", "RRR")
        metrics = m_page.evaluate(
            """() => {
                const tabs = Array.from(document.querySelectorAll('.ht-plus-tab')).filter(el => el.offsetParent !== null);
                const tabTops = new Set(tabs.map(el => Math.round(el.getBoundingClientRect().top)));
                const closeH = document.getElementById('ht-plus-close').getBoundingClientRect().height;
                const chips = Array.from(document.querySelectorAll('#ht-plus-results .ht-plus-chip'));
                const minChipH = chips.length ? Math.min(...chips.map(c => c.getBoundingClientRect().height)) : 0;
                const activeTabColor = getComputedStyle(document.querySelector('.ht-plus-tab.is-active')).color;
                return {
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                    tabRows: tabTops.size,
                    closeH,
                    minChipH,
                    activeTabColor,
                };
            }"""
        )

        t_page = browser.new_page(viewport={"width": 1280, "height": 720}, user_agent=TV_UA)
        t_page.add_init_script("sessionStorage.setItem('ht_unlocked_profile_v1','primary');")
        t_page.on("pageerror", lambda e: errors.append(str(e)))
        t_page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
        t_page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        t_page.wait_for_timeout(150)
        tv = t_page.evaluate(
            """() => {
                const fab = document.getElementById('ht-plus-fab');
                const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
                const r = fab.getBoundingClientRect();
                return {
                    isTv: document.documentElement.classList.contains('ht-tv'),
                    zoom,
                    fabW: r.width,
                    fabH: r.height,
                    overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                };
            }"""
        )
        browser.close()

    assert errors == []
    assert metrics["overflow"] is False
    assert metrics["tabRows"] == 1, metrics
    assert metrics["closeH"] >= 44, metrics
    assert metrics["minChipH"] >= 44, metrics
    assert metrics["activeTabColor"] == "rgb(18, 13, 11)", metrics
    assert tv["isTv"] is True
    assert tv["overflow"] is False
    assert tv["fabW"] >= 44 and tv["fabH"] >= 44, tv


def test_js_is_recommendable_gate_blocks_future_and_pre2000() -> None:
    pw = pytest.importorskip("playwright.sync_api")
    with pw.sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 800}, user_agent=DESKTOP_UA)
        page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
        page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
        res = page.evaluate(
            """() => {
                if (typeof window.isRecommendableMovie !== 'function') return { missing: true };
                const fn = window.isRecommendableMovie;
                return {
                    missing: false,
                    validModern: fn({ id: 1, release_date: '2024-05-10' }),
                    future: fn({ id: 2, release_date: '2099-01-01' }),
                    tba: fn({ id: 3, release_date: 'TBA' }),
                    empty: fn({ id: 4, release_date: '' }),
                    pre2000: fn({ id: 5, release_date: '1999-12-31' }),
                    badCal: fn({ id: 6, release_date: '2024-02-31' }),
                };
            }"""
        )
        browser.close()
    assert res["missing"] is False, "window.isRecommendableMovie not exposed"
    assert res["validModern"] is True
    assert res["future"] is False
    assert res["tba"] is False
    assert res["empty"] is False
    assert res["pre2000"] is False
    assert res["badCal"] is False
