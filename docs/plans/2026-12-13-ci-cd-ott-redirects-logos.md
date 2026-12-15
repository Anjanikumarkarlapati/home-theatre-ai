# CI/CD Green Main + OTT Platform Redirects & Logo Refresh Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make CI/CD prove every shipped change on `main` (rating-alike, hidden gems, dice — currently never checked in CI), kill the dead ETV Win platform pill, refresh the 5 stale OTT brand logos, lock the platform-redirect contract with tests, and push it all green.

**Architecture:** Single-file app `generate_feed.py` (Python build + embedded client script rendered into `index.html`, deployed to GitHub Pages; Android TV WebView shell loads the same page). Platform pills render from `OTT_PLATFORMS` unconditionally today — they will render only for platforms present in the built catalog (`modal_registry`), so a configured-but-empty platform (ETV Win: 0 titles in the live catalog) leads to no dead grid. The 5 stale `OTT_ICONS` entries (Prime text, aha, SonyLIV, ZEE5, ETV Win) get brand-accurate SVG marks. CI gains the missing Playwright proof (`test_rating_alike.py` is in NO workflow suite today) and CD smoke gains the new feature invariants.

**Tech Stack:** Python 3 + pytest (unit + Playwright), vanilla-JS client script inside `render_html()`, GitHub Actions (reusable `_python-tests.yml` + 4 caller workflows), playwright-cli for live/manual verification, git push to `main`.

---

## Verified baseline (2026-12-13, this session — trust these numbers)

- GitHub `main` @ `e90e1a0`: **all 4 workflows green** (CD live smoke, UI Playwright tests, Pages deploy, feed update) — via public API `https://api.github.com/repos/Anjanikumarkarlapati/home-theatre-ai/actions/runs?per_page=10`.
- Live hub via playwright-cli: dice button ✅, Hidden Gems rail ✅, refresh stamp `2026-12-13 06:31 UTC` ✅, "Play on Netflix" redirects same-tab to `https://www.netflix.com/title/81699650` ✅.
- Built-catalog scan (`index.html`, 1,137 movies / 1,133 launch actions): every `web_url` host is allowlist-clean; JioHotstar uses `hotstar://` deep links (252), Sun NXT `sunnxt://` (52). **ETV Win: 0 titles / 0 actions — its pill filters to an empty grid.**
- **CI gap:** `tests/test_rating_alike.py` is in no workflow suite (`_python-tests.yml` ui list, `ui-tests.yml` paths, `weekly-update.yml` ignores) — the newest feature's Playwright proof never runs in CI.
- **CD gap:** `pages-smoke.yml` asserts only old invariants — `ht-dice-btn`, `renderModalAlike`, `ht_last_signal_v1` are not smoke-checked.
- Local: Python 3.14.4, pytest 9.1.1, playwright installed, playwright-cli 0.1.18 on PATH. `gh` CLI is **not** authenticated — verify Actions via the public REST API instead. `git push --dry-run` works (Windows credential manager).
- Full-suite baseline: **155 passed in 331s** (fresh local run completed 2026-12-13, this session — this is the authoritative pre-change number; final gate should show 155 + new tests).

## Conventions (match the repo)

- Client script lives inside `render_html()` in `generate_feed.py` with `{{`/`}}` f-string escaping; new SVG strings contain **no braces** so they paste literally.
- Unit tests import `render_html` and assert on rendered markup; fixtures use the legacy feed shape `{"family_telugu": {"fresh": [...], "picks": []}, "my_taste": {"fresh": [], "picks": []}}` (normalized by `_normalize_legacy_feeds`, `generate_feed.py:2180`).
- Playwright tests: `pytest.importorskip("playwright.sync_api")`, `page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")`, then `wait_for_function("() => document.documentElement.classList.contains('has-js')")`. **No network inside tests** (repo non-goal) — mock external navigation with `ctx.route(re.compile(r"^https?://"), ...)`.
- Sloplint gate stays at baseline (1 waived FAIL — a real title): `node C:\Users\anjan\.agents\skills\hallmark\scripts\sloplint.mjs index.html --genre editorial`.
- Commit style: `feat(tv): ...` / `ci: ...` / `chore: ...`, lowercase, one commit per task, `index.html` rebuilt and committed with each feature commit.
- Windows PowerShell env var for the render-only rebuild: `$env:HT_RENDER_ONLY='1'; python generate_feed.py; Remove-Item Env:HT_RENDER_ONLY` (needs `.catalog_cache.json`, present, 4 MB).
- Push race with the weekly bot: if rejected, `git pull --rebase --autostash origin main` then push again.

## Build/verify commands (repo root `C:\Users\anjan\Desktop\TV\home-theatre-ai`)

- Rebuild: `python -m pytest tests/test_ott_platforms.py -q` style gates below; full rebuild as above.
- Unit gate: `python -m pytest tests/test_ott_platforms.py -q`
- New Playwright gate: `python -m pytest tests/test_ott_redirects.py -q`
- Rating-alike Playwright gate: `python -m pytest tests/test_rating_alike.py -q`
- Full suite (final): `python -m pytest tests -q`
- Sloplint: as in Conventions.

---

### Task 1: Data-driven platform pills (kill the dead ETV Win pill)

**Files:**
- Create test: `tests/test_ott_platforms.py`
- Modify: `generate_feed.py:2742-2751` (platform pill loop)

**Step 1: Write the failing test** — create `tests/test_ott_platforms.py`:

```python
"""Build-level assertions for the platform-pill and brand-logo contract."""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from generate_feed import render_html  # noqa: E402


def _feeds(platforms_by_movie: dict[str, list[str]]) -> dict:
    fresh = []
    for title, plats in platforms_by_movie.items():
        fresh.append(
            {
                "id": len(fresh) + 1,
                "title": title,
                "original_language": "te",
                "release_date": "2026-11-01",
                "vote_average": 7.2,
                "genre_ids": [35],
                "overview": "Family drama.",
                "platforms": plats,
                "poster_url": "",
            }
        )
    return {"family_telugu": {"fresh": fresh, "picks": []}, "my_taste": {"fresh": [], "picks": []}}


def test_absent_platform_pill_is_not_rendered() -> None:
    """A configured platform with zero catalog titles must not offer a pill
    that filters the grid to a dead, empty result (ETV Win in live builds)."""
    out = render_html(_feeds({"Hi Nanna": ["Netflix"]}), updated_utc="2026-12-13 12:00 UTC")
    assert 'data-filter-plat="Netflix"' in out
    assert 'data-filter-plat="ETV Win"' not in out


def test_present_platform_pills_keep_curated_order() -> None:
    """Pills keep the curated OTT_PLATFORMS order (Netflix, Prime, JioHotstar,
    aha, SonyLIV, ZEE5, Sun NXT), not an alphabetical or catalog-scrambled one."""
    out = render_html(
        _feeds({"Movie A": ["ZEE5", "Netflix"], "Movie B": ["JioHotstar"]}),
        updated_utc="2026-12-13 12:00 UTC",
    )
    order = [
        out.index('data-filter-plat="Netflix"'),
        out.index('data-filter-plat="JioHotstar"'),
        out.index('data-filter-plat="ZEE5"'),
    ]
    assert order == sorted(order)
```

**Step 2: Run it, verify FAIL** — `python -m pytest tests/test_ott_platforms.py -q`
Expected: `test_absent_platform_pill_is_not_rendered` FAILS (`'data-filter-plat="ETV Win"'` renders today for every configured platform).

**Step 3: Implement** — in `generate_feed.py`, replace the pill loop (lines ~2742-2751):

```python
    # Platform filter buttons + Family Safe profile toggle (keeps Family (Telugu Focus) & My Taste accessible!)
    # data-platform is stamped on each pill so injectOttIcon draws the brand logo.
    # A pill only renders when the catalog actually carries the platform: a
    # configured platform with zero titles (ETV Win in some builds) must never
    # lead the viewer to a dead, empty grid.
    catalog_platforms = {
        p for entry in modal_registry.values() for p in (entry.get("platforms") or [])
    }
    plat_buttons = [
        '<button type="button" class="ht-chip is-active" data-filter-plat="ALL">All OTTs</button>'
    ]
    for plat in OTT_PLATFORMS:
        if plat not in catalog_platforms:
            continue
        plat_buttons.append(
            f'<button type="button" class="ht-chip" data-filter-plat="{html.escape(plat)}" '
            f'data-platform="{html.escape(plat)}" aria-label="Filter {html.escape(plat)} titles">{html.escape(plat)}</button>'
        )
```

(`modal_registry` is fully built at lines 2512-2538, before the pill markup at ~2742, and each entry keeps `"platforms"` via `_serialize_movie_for_modal`, line 2301. Client filter and pill now read the same movie set — exactly the fix.)

**Step 4: Run test, verify PASS** — `python -m pytest tests/test_ott_platforms.py -q` → 2 passed.

**Step 5: Rebuild + sanity + commit**

```powershell
$env:HT_RENDER_ONLY='1'; python generate_feed.py; Remove-Item Env:HT_RENDER_ONLY
python -m pytest tests/test_ott_platforms.py -q
git add tests/test_ott_platforms.py generate_feed.py index.html
git commit -m "feat(tv): platform pills render only for platforms the catalog carries"
```

Post-rebuild sanity (the live catalog carries 7 platforms, not ETV Win):
`Select-String -Path index.html -Pattern 'data-filter-plat="ETV Win"'` → no matches; `data-filter-plat="` count = 8 (All OTTs + 7).

---

### Task 2: Launch-URL allowlist gate over the built catalog

**Files:**
- Modify test: `tests/test_ott_platforms.py` (+1 test)

**Step 1: Append the gate test** — add to `tests/test_ott_platforms.py`:

```python
def test_built_catalog_launch_urls_are_allowlisted() -> None:
    """Every launch action in the committed build must point at its platform's
    allowlisted web host, and non-http TV deep links must use the platform's
    own scheme (hotstar://, sunnxt://). Locks the redirect contract on every
    rebuilt catalog."""
    import json
    import re
    from urllib.parse import urlparse

    import generate_feed

    text = (REPO_ROOT / "index.html").read_text(encoding="utf-8")
    m = re.search(r'<script id="ht-catalog-data" type="application/json">(.*?)</script>', text, re.S)
    assert m, "catalog data script missing from index.html"
    data = json.loads(m.group(1))
    allowed = generate_feed.PLATFORM_ALLOWED_HOSTS
    tv_schemes = {"JioHotstar": "hotstar", "Sun NXT": "sunnxt"}
    checked_web = 0
    for movie in data.values():
        for act in movie.get("actions") or []:
            plat = act.get("platform")
            web = (act.get("web_url") or "").strip()
            if web:
                host = urlparse(web).hostname
                assert host in allowed.get(plat, frozenset()), f"{plat} web host {host} not allowed"
                checked_web += 1
            tv = (act.get("tv_url") or "").strip()
            if tv and not tv.startswith("http"):
                assert tv.split(":")[0] == tv_schemes.get(plat, tv.split(":")[0]), (
                    f"{plat} tv scheme {tv.split(':')[0]}"
                )
    assert checked_web >= 300, "built catalog lost its platform launch links"
```

**Step 2: Run it, verify PASS immediately** — `python -m pytest tests/test_ott_platforms.py -q` → 3 passed.
This is a regression lock over already-verified data (1,133 actions scanned clean this session), not TDD of new behavior — passing on the first run is the expected outcome. If it FAILS, the rebuild in Task 1 changed catalog URLs — investigate before continuing.

**Step 3: Commit**

```powershell
git add tests/test_ott_platforms.py
git commit -m "test(tv): gate built catalog launch urls against the platform allowlist"
```

---

### Task 3: Brand logo refresh (5 stale SVG marks)

**Files:**
- Modify test: `tests/test_ott_platforms.py` (+1 test)
- Modify: `generate_feed.py:5215-5224` (the `OTT_ICONS` map in the client script)

**Design (verbatim final marks):** Netflix / JioHotstar / Sun NXT already use drawn symbols — keep. Replace the five stand-ins:
- **Amazon Prime Video** — drop the "prime" text entirely; bigger brand smile + arrow tip in Prime blue `#00A8E1` on navy.
- **aha** — brand red tile `#E11D48`, heavier white wordmark with tight tracking (aha's logo IS its wordmark; no symbol exists).
- **SonyLIV** — brand indigo `#1A237E`, heavier white "LIV".
- **ZEE5** — dark violet tile `#2E1065`, white "ZEE" + magenta "5" via tspan (the two-tone wordmark is the brand).
- **ETV Win** — brand deep red `#B91C1C`, heavier white "ETV".

**Step 1: Write the failing test** — append to `tests/test_ott_platforms.py`:

```python
def test_ott_logo_marks_ship() -> None:
    out = render_html(_feeds({"Hi Nanna": ["Netflix"]}), updated_utc="2026-12-13 12:00 UTC")
    # New brand marks present.
    assert 'stroke="#00A8E1" stroke-width="2.4"' in out        # Prime smile, no text
    assert 'fill="#E11D48"' in out                             # aha tile
    assert 'fill="#1A237E"' in out                             # SonyLIV tile
    assert '<tspan fill="#E879F9">5</tspan>' in out            # ZEE5 two-tone 5
    assert 'fill="#B91C1C"' in out                             # ETV Win tile
    # Stale stand-in gone: the old tiny "prime" text label.
    assert 'font-size="6.6"' not in out
```

Before locking the negative assertion, confirm the old hexes are unique to the icons (they must not appear in CSS tokens): `Select-String -Path generate_feed.py -Pattern '#8230C7|#0033CC|#F43F5E|#E23744|#0F171E'` — expect exactly the five OTT_ICONS lines. If any hex also appears in CSS, keep the positive assertions only.

**Step 2: Run, verify FAIL** — `python -m pytest tests/test_ott_platforms.py -q` → 1 failed (`stroke="#00A8E1" stroke-width="2.4"` missing).

**Step 3: Implement** — in `generate_feed.py`, replace the whole `OTT_ICONS` map (lines ~5215-5224) with:

```js
      const OTT_ICONS = {{
        "Netflix": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#141414"/><path fill="#E50914" d="M6.5 4h3v16h-3zM14.5 4h3v16h-3zM9.5 4h3l2 16h-3z"/></svg>',
        "Amazon Prime Video": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#0F171E"/><path d="M4.9 12.6q7.1 5.2 14.2 0" fill="none" stroke="#00A8E1" stroke-width="2.4" stroke-linecap="round"/><path d="M17 11.2l4.3-1.7-1.1 4.4z" fill="#00A8E1"/></svg>',
        "JioHotstar": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#0D1B4B"/><path fill="#1F80E0" d="M12 4.8l2 4 4.4.6-3.2 3.1.75 4.4L12 14.9l-3.95 2 .75-4.4-3.2-3.1 4.4-.6z"/><path fill="#FFB400" d="M12 9.4l.85 1.7 1.9.3-1.35 1.3.3 1.9-1.7-.9-1.7.9.3-1.9-1.35-1.3 1.9-.3z"/></svg>',
        "aha": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#E11D48"/><text x="12" y="16.6" font-family="Arial,Helvetica,sans-serif" font-size="9.2" font-weight="800" letter-spacing="-0.4" fill="#fff" text-anchor="middle">aha</text></svg>',
        "SonyLIV": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#1A237E"/><text x="12" y="16.1" font-family="Arial,Helvetica,sans-serif" font-size="9" font-weight="800" letter-spacing="-0.3" fill="#fff" text-anchor="middle">LIV</text></svg>',
        "ZEE5": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#2E1065"/><text x="12" y="15.9" font-family="Arial,Helvetica,sans-serif" font-size="7.4" font-weight="800" fill="#fff" text-anchor="middle">ZEE<tspan fill="#E879F9">5</tspan></text></svg>',
        "Sun NXT": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#F97A00"/><circle cx="12" cy="12" r="3.4" fill="#fff"/><g stroke="#fff" stroke-width="1.4" stroke-linecap="round"><path d="M12 4.6v2.4M12 17v2.4M4.6 12h2.4M17 12h2.4M6.9 6.9l1.7 1.7M15.4 15.4l1.7 1.7M17.1 6.9l-1.7 1.7M8.6 15.4l-1.7 1.7"/></g></svg>',
        "ETV Win": '<svg viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#B91C1C"/><text x="12" y="16" font-family="Arial,Helvetica,sans-serif" font-size="8.2" font-weight="800" fill="#fff" text-anchor="middle">ETV</text></svg>'
      }};
```

(Only the 5 target entries actually change; replacing the whole map keeps the diff unambiguous. No `{`/`}` inside the SVGs → no f-string escaping issues.)

**Step 4: Run, verify PASS** — `python -m pytest tests/test_ott_platforms.py -q` → 4 passed.

**Step 5: Rebuild + sloplint + commit**

```powershell
$env:HT_RENDER_ONLY='1'; python generate_feed.py; Remove-Item Env:HT_RENDER_ONLY
node C:\Users\anjan\.agents\skills\hallmark\scripts\sloplint.mjs index.html --genre editorial
git add tests/test_ott_platforms.py generate_feed.py index.html
git commit -m "feat(tv): brand-accurate ott logos; prime gets the smile mark, no text stand-in"
```

Sloplint must stay at baseline: exactly 1 waived FAIL (a real title).

---

### Task 4: Playwright proof — pills, logos and the redirect flow

**Files:**
- Create test: `tests/test_ott_redirects.py`

**Step 1: Write the test file** (hermetic — external navigation is route-mocked, `file://` untouched):

```python
"""Playwright proof: platform pills, brand logos and allowlisted OTT redirects."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

playwright_sync = pytest.importorskip("playwright.sync_api")

REPO_ROOT = Path(__file__).resolve().parent.parent
INDEX_HTML = REPO_ROOT / "index.html"

DESKTOP_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


@pytest.fixture(scope="module")
def browser():
    with playwright_sync.sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def _open(browser):
    ctx = browser.new_context(viewport={"width": 1280, "height": 800}, user_agent=DESKTOP_UA)
    # Mock only external http(s) traffic so the redirect flow can run without
    # hitting real OTT sites; the file:// hub itself is untouched.
    ctx.route(re.compile(r"^https?://"), lambda route: route.fulfill(status=200, content_type="text/html", body=""))
    page = ctx.new_page()
    page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
    page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
    page.wait_for_timeout(250)
    return ctx, page


def _catalog(page):
    return page.evaluate(
        "() => JSON.parse(document.getElementById('ht-catalog-data').textContent || '{}')"
    )


def test_pills_carry_brand_logos_and_never_filter_to_an_empty_grid(browser):
    ctx, page = _open(browser)
    try:
        pills = page.eval_on_selector_all(
            "[data-filter-plat]:not([data-filter-plat='ALL'])",
            "els => els.map(el => ({"
            "plat: el.getAttribute('data-filter-plat'),"
            "hasLogo: !!el.querySelector('.ht-ott-ico svg'),"
            "w: el.getBoundingClientRect().width}))",
        )
        assert pills, "platform pills must render"
        for p in pills:
            assert p["hasLogo"], f"{p['plat']} pill lost its brand logo"
            assert p["w"] > 0
        for p in pills:
            page.click(f"[data-filter-plat='{p['plat']}']")
            page.wait_for_timeout(200)
            visible = page.locator(".ht-card:not([hidden])").count()
            assert visible >= 1, f"{p['plat']} pill filtered to an empty grid"
        # Configured-but-absent platform (ETV Win) offers no dead pill.
        catalog = _catalog(page)
        carries_etv = any("ETV Win" in (m.get("platforms") or []) for m in catalog.values())
        plats = [p["plat"] for p in pills]
        if not carries_etv:
            assert "ETV Win" not in plats
    finally:
        ctx.close()


def test_launch_button_redirects_to_the_allowlisted_platform_host(browser):
    ctx, page = _open(browser)
    try:
        catalog = _catalog(page)
        expected = {"Netflix": "netflix.com", "JioHotstar": "hotstar.com", "ZEE5": "zee5.com"}
        for plat, host_frag in expected.items():
            page.goto(INDEX_HTML.as_uri(), wait_until="domcontentloaded")
            page.wait_for_function("() => document.documentElement.classList.contains('has-js')")
            page.wait_for_timeout(250)
            target = next(
                (m for m in catalog.values() if any(a.get("platform") == plat for a in (m.get("actions") or []))),
                None,
            )
            assert target, f"catalog carries no {plat} launch action"
            page.click(f"[data-open-movie='{target['id']}']")
            page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
            btn = page.locator("#ht-modal-backdrop .ht-ott-launch").first
            assert btn.get_attribute("data-platform") == plat
            btn.click()
            page.wait_for_url(f"**{host_frag}/**", timeout=8000)
            assert host_frag in page.url, f"{plat} redirected to {page.url}"
    finally:
        ctx.close()
```

**Step 2: Run it, verify PASS** (Tasks 1+3 rebuilt `index.html`; the built catalog carries Netflix/JioHotstar/ZEE5):

```powershell
python -m pytest tests/test_ott_redirects.py -q
```

Expected: 2 passed. If the `data-open-movie` card locator misses (card hidden in a rail), pick the card via `scroll_into_view_if_needed` or fall back to clicking the first `[data-platform='{plat}']` quick-play chip on a card — the goal is one real modal open + one real navigation per platform.

**Step 3: Commit**

```powershell
git add tests/test_ott_redirects.py
git commit -m "test(tv): playwright proof for platform pills, logos and allowlisted redirects"
```

---

### Task 5: CI/CD wiring — every change we made is now proven on main

**Files:**
- Modify: `.github/workflows/_python-tests.yml:70-77` (ui suite file list)
- Modify: `.github/workflows/ui-tests.yml:7-20` (push paths)
- Modify: `.github/workflows/weekly-update.yml:58-66` (browser-suite ignore list)
- Modify: `.github/workflows/pages-smoke.yml:33-63` (live smoke greps)

**Step 1: `_python-tests.yml`** — add the two missing Playwright files to the ui suite list (after `tests/test_ux_genre_and_scroll_lock.py`):

```yaml
            python -m pytest -q --durations=10 --junitxml=reports/ui.xml \
              tests/test_scroll_smoothness.py \
              tests/test_new_arrivals_and_recs.py \
              tests/test_recommendation_quality.py \
              tests/test_likes_picker.py \
              tests/test_ratings.py \
              tests/test_search_similar.py \
              tests/test_ux_genre_and_scroll_lock.py \
              tests/test_rating_alike.py \
              tests/test_ott_redirects.py
```

**Step 2: `ui-tests.yml`** — add to the `paths:` list (after `tests/test_ux_genre_and_scroll_lock.py`):

```yaml
      - "tests/test_rating_alike.py"
      - "tests/test_ott_redirects.py"
```

**Step 3: `weekly-update.yml`** — add to the unit-test ignore list (browser suites must not block the catalog refresh; keeps the importorskip intent explicit):

```yaml
          --ignore=tests/test_rating_alike.py
          --ignore=tests/test_ott_redirects.py
```

**Step 4: `pages-smoke.yml`** — extend BOTH the freshness loop condition and the final hard asserts with the shipped-feature invariants. In the loop condition add after the `section-new_arrivals` check:

```bash
              && grep -q 'ht-dice-btn' /tmp/live.html \
              && grep -q 'rollForTonight' /tmp/live.html \
              && grep -q 'renderModalAlike' /tmp/live.html \
              && grep -q 'ht_last_signal_v1' /tmp/live.html; then
```

And mirror them in the final assertions block:

```bash
          test "$code" = "200"
          grep -q 'ht-rate-control' /tmp/live.html
          grep -q 'ht-likes-overlay' /tmp/live.html
          grep -q 'section-new_arrivals' /tmp/live.html
          grep -q 'ht-dice-btn' /tmp/live.html
          grep -q 'rollForTonight' /tmp/live.html
          grep -q 'renderModalAlike' /tmp/live.html
          grep -q 'ht_last_signal_v1' /tmp/live.html
          grep -q 'Daily 00:00 IST' /tmp/live.html
          test "$fresh" = "true"
```

(Do NOT gate on `section-hidden_gems` — that rail is conditional on >= 8 qualifying gems and may legitimately drop out of a future daily build. The four added strings are static build-template invariants.)

**Step 5: Verify YAML + commit**

```powershell
python -c "import yaml,sys; [yaml.safe_load(open(p,encoding='utf-8')) for p in ['.github/workflows/_python-tests.yml','.github/workflows/ui-tests.yml','.github/workflows/weekly-update.yml','.github/workflows/pages-smoke.yml']]; print('yaml ok')"
git add .github/workflows/_python-tests.yml .github/workflows/ui-tests.yml .github/workflows/weekly-update.yml .github/workflows/pages-smoke.yml
git commit -m "ci: prove rating-alike and ott-redirect suites in ci; cd smoke asserts the shipped features"
```

---

### Task 6: Final gates, playwright-cli pass, push, verify Actions + live

**Step 1: Full local suite** — `python -m pytest tests -q` → all green (baseline 155 + 4 unit + 2 new Playwright + the rating-alike suite ~6-7 ≈ 167). Record the exact number.

**Step 2: Sloplint baseline** — command as in Conventions → exactly 1 waived FAIL.

**Step 3: playwright-cli pass on the rebuilt local file** (the manual proof the user asked for):

```powershell
playwright-cli open
playwright-cli goto "file:///C:/Users/anjan/Desktop/TV/home-theatre-ai/index.html"
playwright-cli --raw eval "JSON.stringify({dice: !!document.getElementById('ht-dice-btn'), pills: [...document.querySelectorAll('[data-filter-plat]:not([data-filter-plat=ALL])')].map(b => b.getAttribute('data-filter-plat')), primeSmile: !!document.querySelector('[data-platform=Amazon Prime Video] .ht-ott-ico path[stroke=#00A8E1], #ht-modal-backdrop, .ht-card .ht-ott-ico'), logos: document.querySelectorAll('.ht-ott-ico svg').length})"
```

Expected: dice true; 7 pills (no ETV Win); logos > 1000. Then click a Netflix-titled card, click Play, confirm the tab navigates to a netflix.com URL. `playwright-cli close`.

**Step 4: Push** (race-safe):

```powershell
git push origin main
# if rejected: git pull --rebase --autostash origin main; git push origin main
```

**Step 5: Verify Actions on GitHub via the public API** (no gh auth needed) — fetch `https://api.github.com/repos/Anjanikumarkarlapati/home-theatre-ai/actions/runs?per_page=12` and confirm the new commit's runs: CI (unit) ✅, UI tests (Playwright) ✅ (now including `test_rating_alike.py` + `test_ott_redirects.py`), pages build ✅, CD (live smoke) ✅. If any workflow is still queued, wait for completion before declaring done.

**Step 6: Live re-verify with playwright-cli** — open `https://anjanikumarkarlapati.github.io/home-theatre-ai/`, re-run the Step 3 eval (7 pills, logos, dice) plus the Netflix redirect click. The deployed page must show the refreshed logos and no ETV Win pill.

**Step 7: Record the work**

- Append the Task entries to `progress.txt` (repo): Task 21 (data-driven pills + launch-URL gate), Task 22 (logo refresh), Task 23 (CI/CD wiring), each with Files changed + Verification line.
- Add matching checkboxes to `C:\Users\anjan\Desktop\TV\PRD.md` (workspace file, outside the repo): Tasks 21-23 with the same verify commands.
- Append a dated section to `working.md`: CI gap closed (rating-alike + ott-redirect suites now in CI), CD smoke asserts shipped features, ETV Win pill returns automatically the day the catalog carries real ETV Win titles.
- Commit: `git add progress.txt working.md && git commit -m "chore: record ott redirect and ci/cd progress"` → push.

## Out of scope

- No Android shell (`MainActivity.java`) changes — the bridge contract stays frozen (`.gsd/SPEC.md` non-goal).
- ETV Win stays fully configured (table, package, allowlist, logo) — its pill returns automatically the moment a catalog build carries real ETV Win titles.
- No new OTT platforms, no platform removals from `OTT_PLATFORMS`.
- No keystore/history-purge work (separate decision, per working.md).
- No gh auth setup — Actions verified via the public REST API.
