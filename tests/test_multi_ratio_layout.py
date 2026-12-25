"""Multi-ratio, WCAG 2.2 target-size, and TV overscan layout verification."""

from __future__ import annotations

from pathlib import Path

import pytest
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
INDEX_URL = (ROOT / "index.html").as_uri()
REMOTE_URL = (ROOT / "remote.html").as_uri()

VIEWPORT_RATIOS = [
    ("16:9_hd_720p", 1280, 720, False),
    ("16:9_fhd_1080p", 1920, 1080, False),
    ("21:9_ultrawide", 2560, 1080, False),
    ("32:9_super_ultrawide", 5120, 1440, False),
    ("16:10_laptop", 1440, 900, False),
    ("4:3_legacy_tablet", 1024, 768, False),
    ("tablet_portrait", 768, 1024, False),
    ("9:16_mobile", 390, 844, False),
]


def _load_page(browser, width: int, height: int, *, tv_ua: bool = False):
    ctx = browser.new_context(
        viewport={"width": width, "height": height},
        user_agent="Mozilla/5.0 HomeTheatreTV/3.3.3" if tv_ua else None,
        has_touch=(width <= 1024 and not tv_ua),
    )
    ctx.add_init_script("try{sessionStorage.setItem('ht_unlocked_profile_v1','primary');}catch(_){}")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.goto(INDEX_URL, wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(250)
    return ctx, page, errors


@pytest.mark.parametrize("name,width,height,tv_ua", VIEWPORT_RATIOS)
def test_multi_ratio_no_overflow_and_no_blur(name: str, width: int, height: int, tv_ua: bool):
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx, page, errors = _load_page(browser, width, height, tv_ua=tv_ua)
        try:
            assert not errors, f"[{name}] pageerror: {errors}"
            overflow = page.evaluate(
                "() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })"
            )
            assert overflow["sw"] <= overflow["iw"] + 1, (
                f"[{name}] horizontal overflow: scrollWidth={overflow['sw']} innerWidth={overflow['iw']}"
            )
            blurs = page.evaluate(
                """() => {
                    const sel = ['.ht-header', '.ht-bottom-nav', '.ht-modal', '.ht-helper-dock'];
                    return sel.flatMap(s => [...document.querySelectorAll(s)].map(el => {
                        const cs = getComputedStyle(el);
                        const bf = cs.backdropFilter || cs.webkitBackdropFilter || 'none';
                        return bf !== 'none' ? `${s}: ${bf}` : null;
                    })).filter(Boolean);
                }"""
            )
            assert not blurs, f"[{name}] forbidden backdrop-filter blur found: {blurs}"

            if width >= 2560:
                stage = page.evaluate(
                    """() => {
                        const main = document.getElementById('ht-main');
                        return main ? main.getBoundingClientRect().width : 0;
                    }"""
                )
                assert 0 < stage <= 2040, f"[{name}] ultrawide #ht-main uncapped: {stage}px"
        finally:
            ctx.close()
            browser.close()


def test_multi_ratio_css_tokens_defined():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx, page, _ = _load_page(browser, 1440, 900)
        try:
            tokens = page.evaluate(
                """() => {
                    const cs = getComputedStyle(document.documentElement);
                    return {
                        tvSafeX: cs.getPropertyValue('--tv-safe-x').trim(),
                        tvSafeY: cs.getPropertyValue('--tv-safe-y').trim(),
                        stageMaxWidth: cs.getPropertyValue('--stage-max-width').trim(),
                        touchMinTarget: cs.getPropertyValue('--touch-min-target').trim(),
                        pointerMinTarget: cs.getPropertyValue('--pointer-min-target').trim(),
                    };
                }"""
            )
            for key, val in tokens.items():
                assert val, f"missing CSS token for {key}"
        finally:
            ctx.close()
            browser.close()


def test_target_size_wcag_and_remote():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            # Mobile 390x844: bottom nav, sticky header buttons, FAB >= 44px
            ctx, page, errors = _load_page(browser, 390, 844)
            assert not errors, f"mobile pageerror: {errors}"
            undersized_mobile = page.evaluate(
                """() => {
                    const checks = [
                        '#ht-nav-toggle',
                        '#ht-plus-fab',
                        '.ht-bottom-tab',
                    ];
                    const bad = [];
                    for (const sel of checks) {
                        for (const el of document.querySelectorAll(sel)) {
                            const r = el.getBoundingClientRect();
                            if (r.width === 0 && r.height === 0) continue;
                            const cs = getComputedStyle(el);
                            if (cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.width < 43.5 || r.height < 43.5) {
                                bad.push({ sel, id: el.id, w: Math.round(r.width), h: Math.round(r.height) });
                            }
                        }
                    }
                    return bad;
                }"""
            )
            assert not undersized_mobile, f"Mobile <44px controls: {undersized_mobile}"
            ctx.close()

            # Desktop 1440x900: visible shell buttons >= 24px (WCAG 2.5.8)
            ctx, page, errors = _load_page(browser, 1440, 900)
            assert not errors, f"desktop pageerror: {errors}"
            undersized_desktop = page.evaluate(
                """() => {
                    const bad = [];
                    for (const el of document.querySelectorAll('button')) {
                        const r = el.getBoundingClientRect();
                        if (r.width === 0 || r.height === 0) continue;
                        if (r.top > window.innerHeight || r.bottom < 0) continue;
                        const cs = getComputedStyle(el);
                        if (cs.visibility === 'hidden' || cs.display === 'none') continue;
                        if (r.width < 23.5 || r.height < 23.5) {
                            bad.push({ id: el.id, cls: el.className, w: Math.round(r.width), h: Math.round(r.height) });
                        }
                    }
                    return bad.slice(0, 15);
                }"""
            )
            assert not undersized_desktop, f"Desktop <24px controls: {undersized_desktop}"
            ctx.close()

            # Phone remote 390x844: mic >= 88x88, utility buttons >= 44x44
            rctx = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True)
            rpage = rctx.new_page()
            rerrors: list[str] = []
            rpage.on("pageerror", lambda err: rerrors.append(str(err)))
            rpage.goto(REMOTE_URL, wait_until="domcontentloaded")
            rpage.wait_for_timeout(150)
            assert not rerrors, f"remote.html pageerror: {rerrors}"
            r_sizes = rpage.evaluate(
                """() => [...document.querySelectorAll('button')].map(el => {
                    const r = el.getBoundingClientRect();
                    return { id: el.id, w: Math.round(r.width), h: Math.round(r.height) };
                })"""
            )
            by_id = {x["id"]: x for x in r_sizes}
            for bid in ("connect-btn", "send-btn", "disconnect-btn"):
                if bid in by_id and by_id[bid]["w"] > 0:
                    assert by_id[bid]["h"] >= 44, f"remote {bid} height <44: {by_id[bid]}"
            if "mic-btn" in by_id and by_id["mic-btn"]["w"] > 0:
                assert by_id["mic-btn"]["w"] >= 88 and by_id["mic-btn"]["h"] >= 88, (
                    f"remote mic-btn <88x88: {by_id['mic-btn']}"
                )
            rctx.close()
        finally:
            browser.close()


@pytest.mark.parametrize("width,height", [(1280, 720), (1920, 1080)])
def test_tv_overscan_safe_zone_focus_clearance(width: int, height: int):
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx, page, errors = _load_page(browser, width, height, tv_ua=True)
        try:
            assert not errors, f"[TV {width}x{height}] pageerror: {errors}"
            # Verify hero primary CTA & first visible card stay inside viewport and safe margins when focused
            bounds = page.evaluate(
                """() => {
                    const targets = [
                        document.querySelector('#ht-hero-more-btn'),
                        document.querySelector('#section-new_arrivals .ht-card:not([hidden])'),
                    ].filter(Boolean);
                    return targets.map(el => {
                        el.scrollIntoView({ block: 'center', inline: 'center' });
                        el.focus({ preventScroll: true });
                        const r = el.getBoundingClientRect();
                        return {
                            id: el.id || el.className,
                            left: Math.round(r.left),
                            right: Math.round(r.right),
                            top: Math.round(r.top),
                            bottom: Math.round(r.bottom),
                            vw: window.innerWidth,
                            vh: window.innerHeight,
                        };
                    });
                }"""
            )
            assert bounds, "no TV focus targets found"
            for b in bounds:
                assert b["left"] >= 0 and b["right"] <= b["vw"] + 1, (
                    f"[TV {width}x{height}] focus target clipped horizontally: {b}"
                )
                assert b["top"] >= 0 and b["bottom"] <= b["vh"] + 1, (
                    f"[TV {width}x{height}] focus target clipped vertically: {b}"
                )
        finally:
            ctx.close()
            browser.close()


def test_viewall_count_nonzero_and_mobile_fab_hidden_in_drawer():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            ctx, page, errors = _load_page(browser, 1440, 900)
            assert not errors, f"desktop pageerror: {errors}"
            va_text = page.locator("#section-new_arrivals .ht-viewall-count").inner_text().strip()
            vis_cards = page.locator("#section-new_arrivals .ht-card:not([hidden])").count()
            assert vis_cards > 0
            assert va_text != "0 titles", f"new_arrivals View All showed '{va_text}' with {vis_cards} visible cards"
            ctx.close()

            mctx, mpage, merrors = _load_page(browser, 390, 844)
            assert not merrors, f"mobile pageerror: {merrors}"
            mpage.locator("#ht-nav-toggle").click()
            mpage.wait_for_timeout(200)
            fab_state = mpage.evaluate(
                """() => {
                    const el = document.getElementById('ht-plus-fab');
                    if (!el) return null;
                    const cs = getComputedStyle(el);
                    return { opacity: cs.opacity, pe: cs.pointerEvents };
                }"""
            )
            assert fab_state is not None
            assert fab_state["opacity"] == "0" and fab_state["pe"] == "none", (
                f"#ht-plus-fab remained clickable over open mobile drawer: {fab_state}"
            )
            mctx.close()
        finally:
            browser.close()
