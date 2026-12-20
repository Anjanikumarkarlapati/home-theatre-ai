# Cross-Device Button Placement & Multi-Ratio Layout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce the v3.0 Cross-Device Button Placement & Multi-Ratio Manual across every viewport (`16:9` 720p/1080p/4K, `21:9` ultrawide, `32:9`, `16:10` laptop, `4:3` legacy/tablet, `3:2` foldable, `9:16` mobile, and `remote.html`) without breaking TV 60 fps performance or D-pad navigation.

**Architecture:** Introduce semantic CSS safe-area and max-theater-width tokens in `generate_feed.py` (propagated to rebuilt `index.html`), lock button hit-targets and tier placement using existing `Matinee Charcoal & Vermilion` variables, add automated Playwright multi-ratio overflow/target-size/focus-obscured tests, and keep `remote.html` aligned with the same rules. No new runtime JS framework or CSS blur effects.

**Tech Stack:** Python (`generate_feed.py`), vanilla HTML/CSS/JS (`index.html`, `remote.html`), Playwright (`pytest`), Figma (`mtV0ffSLpu7Ngin3LxgZyV`).

**Spec:** `docs/BUTTON_PLACEMENT_MANUAL.md` (companion to `docs/DESIGN_THESIS.md`)

## Global Constraints

- Zero `backdrop-filter: blur` on headers, rails, bottom navs, drawers, or modals (10-foot GPU 60 fps discipline).
- Use `env(safe-area-inset-*)`, `vw` (horizontal), and `vh`/`dvh` (vertical) — NEVER `padding: 5%` on TV viewports.
- Touch targets MUST be `>= 44×44 CSS px` on mobile/tablet (`390×844`, `768×1024`), `>= 24×24 CSS px` on desktop pointer (WCAG 2.5.8), and `>= 48×48` logical on TV (`62px` in Easy Mode).
- Focus ring MUST use `#f2d08a` (`12.63:1` contrast) and stay unobscured (`scroll-padding-bottom: calc(80px + env(safe-area-inset-bottom))`).
- Reuse `Matinee Charcoal & Vermilion` tokens from `docs/DESIGN_THESIS.md` — no off-token hardcoded hexes.
- Never commit `working.md`, `.env`, or cache JSON files.

## Review Focus

1. **Ultrawide `21:9` / `32:9` button stranding** (`2560×1080`, `3440×1440`, `5120×1440`): ensure the theater content container caps cleanly around `1920px–2000px` centered while backdrop fills bleed edge-to-edge and no button drifts past readable sightlines.
2. **`4:3` legacy TV / iPad (`1024×768`) hero wrapping**: ensure hero CTAs (`Play`, `More info`) never clip or collide with the left rail and rails remain horizontally scrollable with zero page `overflowX`.
3. **Overscan clipping of focused cards (`1280×720` / `1920×1080` TV mode)**: ensure a focused card with `translate3d(0, -3px, 0)` + `4px` outline remains strictly inside the `5%` / `80×60px` safe zone.
4. **Compact icon hit-box overlap on `390×844` mobile**: verify `.ht-info-btn`, modal close `×`, and rating stars achieve `>= 44px` effective tap target without overlapping adjacent buttons.
5. **Hybrid pointer + D-pad mode switching (LG webOS / desktop keyboard)**: confirm switching between mouse move and arrow keys never hides focused elements, loses focus, or shifts layout geometry.

---

### Task 1: Add Multi-Ratio Safe-Area & Ultrawide Stage Tokens

**Files:**
- Modify: `generate_feed.py` (base `:root` tokens & `@media` breakpoints)
- Rebuild: `index.html` (`HT_RENDER_ONLY=1 python generate_feed.py`)
- Test: `tests/test_multi_ratio_layout.py` (new)

**Interfaces:**
- Produces CSS tokens: `--tv-safe-x`, `--tv-safe-y`, `--stage-max-width`, `--touch-min-target: 44px`, `--pointer-min-target: 24px`.

- [ ] **Step 1: Write failing Playwright multi-ratio test**

Create `tests/test_multi_ratio_layout.py` testing:
- `1280×720` (16:9 HD TV), `1920×1080` (16:9 FHD TV), `2560×1080` (21:9 ultrawide), `5120×1440` (32:9 super-ultrawide), `1440×900` (16:10 laptop), `1024×768` (4:3 legacy/tablet), `768×1024` (tablet portrait), `390×844` (mobile).
- Assert `document.documentElement.scrollWidth <= window.innerWidth + 1` at every ratio.
- Assert zero `pageerror`s and zero `backdropFilter !== 'none'`.
- Assert ultrawide (`2560×1080`, `5120×1440`) main rail stage stays capped (`<= 2040px`) and centered.

- [ ] **Step 2: Run test to verify it fails on uncovered ratios/tokens**

Run: `pytest tests/test_multi_ratio_layout.py -q`
Expected: FAIL on missing `--tv-safe-x` / uncapped ultrawide stage width.

- [ ] **Step 3: Add safe-area tokens and ultrawide max-width cap in `generate_feed.py`**

Define `--tv-safe-x`, `--tv-safe-y`, `--stage-max-width: 1960px` in `:root`; apply `max-width: var(--stage-max-width)` to the main scrollable rail column on `@media (min-width: 2100px)` while keeping hero/canvas backgrounds full-bleed; ensure `@media (max-aspect-ratio: 4/3)` tightens hero gap and collapses rail cleanly. Rebuild `index.html` with `HT_RENDER_ONLY=1 python generate_feed.py`.

- [ ] **Step 4: Run test to verify it passes**

Run: `pytest tests/test_multi_ratio_layout.py -q`
Expected: PASS (8/8 viewport ratios).

- [ ] **Step 5: Commit**

```bash
git add generate_feed.py index.html tests/test_multi_ratio_layout.py
git commit -m "feat(ui): add multi-ratio safe-area and ultrawide stage tokens"
```

---

### Task 2: Enforce Touch & Pointer Target Sizes (WCAG 2.5.5 / 2.5.8)

**Files:**
- Modify: `generate_feed.py` (button sizing for `.ht-info-btn`, `.ht-drawer-close`, `.ht-paddle`, `.ht-chip`, `.ht-mood-pill`, `.ht-bottom-tab`, `#ht-plus-fab`)
- Modify: `remote.html` (verify `#mic-btn >= 88px`, utility buttons `>= 44px`)
- Test: `tests/test_multi_ratio_layout.py`

**Interfaces:**
- Consumes `--touch-min-target` and `--pointer-min-target` from Task 1.

- [ ] **Step 1: Add failing target-size & non-overlap assertions to `tests/test_multi_ratio_layout.py`**

Assert visible interactive `<button>` controls meet:
- `width >= 44 && height >= 44` (or non-overlapping `::after` hit-area) at `390×844` and `768×1024`.
- `width >= 24 && height >= 24` at `1440×900`.
- `#mic-btn` `>= 88×88` and other remote buttons `>= 44×44` on `remote.html` at `390×844`.

- [ ] **Step 2: Run test to verify any undersized or overlapping controls**

Run: `pytest tests/test_multi_ratio_layout.py -k target_size -q`

- [ ] **Step 3: Patch only the failing control rules in `generate_feed.py` / `remote.html`**

Use minimal CSS `min-width`/`min-height` or expanded hit-area pseudo-elements; rebuild `index.html`.

- [ ] **Step 4: Re-run target-size + existing UI tests**

Run: `pytest tests/test_multi_ratio_layout.py tests/test_tv_nav_and_mobile_polish.py tests/test_voice_pairing.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add generate_feed.py remote.html index.html tests/test_multi_ratio_layout.py
git commit -m "fix(a11y): enforce WCAG 2.2 button target sizes across devices"
```

---

### Task 3: Lock TV Overscan Safe Zone & Focus-Clearance Contract

**Files:**
- Modify: `generate_feed.py` (TV `.is-tv` padding and focused card margin/clearance)
- Test: `tests/test_multi_ratio_layout.py`

**Interfaces:**
- Uses `--tv-safe-x` / `--tv-safe-y` from Task 1.

- [ ] **Step 1: Add failing overscan & focus-clearance test**

Simulate TV UA (`HomeTheatreTV`) at `1280×720` and `1920×1080`; focus the first Hero CTA, first rail card, and last rail card. Assert focused bounding box (`getBoundingClientRect()`) stays strictly inside inner 90% horizontal and vertical bounds (no clipping of `4px` `#f2d08a` focus ring or `translate3d(0, -3px, 0)` lift).

- [ ] **Step 2: Run test to verify baseline behavior**

Run: `pytest tests/test_multi_ratio_layout.py -k overscan -q`

- [ ] **Step 3: Adjust `.is-tv` safe padding and rail edge scroll-padding in `generate_feed.py`**

Keep full-bleed hero artwork outside safe padding; inset interactive text/buttons/cards cleanly inside `--tv-safe-x` / `--tv-safe-y`. Rebuild `index.html`.

- [ ] **Step 4: Re-run overscan + existing TV focus tests**

Run: `pytest tests/test_multi_ratio_layout.py tests/test_taste_home.py tests/test_ui_rating_and_animations.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add generate_feed.py index.html tests/test_multi_ratio_layout.py
git commit -m "feat(tv): lock overscan safe zone and focus ring clearance"
```

---

### Task 4: Wire Multi-Ratio Suite Into CI & Document Figma Sync

**Files:**
- Modify: `.github/workflows/ui-tests.yml`
- Modify: `.github/workflows/_python-tests.yml`
- Optional Figma sync: Update page `8:249` (`Design Thesis · Multi-Device Manual`) in `mtV0ffSLpu7Ngin3LxgZyV` with a new `05 · Multi-Ratio & Button Tier Matrix` frame using `figma-generate-design` + `figma-use` (only when user requests pushing live to Figma).

- [ ] **Step 1: Add `tests/test_multi_ratio_layout.py` to `ui-tests.yml` and `_python-tests.yml`**
- [ ] **Step 2: Validate all workflow YAMLs parse cleanly**

Run: `python -c "import glob, yaml; [yaml.safe_load(open(f, encoding='utf-8')) for f in glob.glob('.github/workflows/*.yml')]; print('OK')"`
Expected: `OK`.

- [ ] **Step 3: Run full targeted verification**

Run: `pytest tests/test_multi_ratio_layout.py tests/test_tv_nav_and_mobile_polish.py tests/test_plus_data_ui.py tests/test_ratings.py -q`
Expected: 0 failures.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/ui-tests.yml .github/workflows/_python-tests.yml
git commit -m "ci: run multi-ratio layout and target-size tests in UI suite"
```
