# Home Theatre AI: Design Synthesis & Design Thesis

- **Date:** 2026-12-19
- **Status:** Grounded in live source (`generate_feed.py`, `remote.html`, `logo.svg`), Playwright measurements (`@ui-auditor`, board `#20`), and documented Figma metadata (`mtV0ffSLpu7Ngin3LxgZyV` in `working.md`).
- **Figma MCP Status:** **Pending user sign-in.** Live Figma canvas reads and edits weren't executed in this session. All Figma references in this document come from `working.md` (lines 23, 36–37, 41, 63). No live canvas node inspections are claimed.
- **Methodology Credit:** The 5-line product direction frame, 9-pass redline order, and design-token constraints adapt `unslop-ui` by Damir Sokolovsky (`@heydamir`, `https://heydamir.design/unslop`), licensed CC BY 4.0.

---

## 1. Product Direction (`unslop-ui` 5-Line Frame)

- **Product:** A single-profile movie discovery and launch hub for Telugu, Hindi, and English films streaming in India across Smart TV, laptop, tablet, and mobile.
- **Character:** Grounded, legible, warm, deliberate, decisive.
- **World:** **Matinee Charcoal & Vermilion**: a darkened single-screen screening room built from warm espresso charcoal surfaces, ticket-stub ivory ink, projection-booth vermilion accents, and brass rating cues.
- **Moments:** (1) The active hero film backdrop with its single vermilion play/aperture lead and quiet hairline actions, and (2) the live **Movies for your taste** shelf (`#section-taste-home`) pairing a backdrop spotlight, Taste DNA share bars, and rating-anchored evidence lines.
- **Signature:** The **Projection Gate** brand mark (`logo.svg`: symmetric architectural H pillars framing a centered play aperture on a `#e66c49` tile), paired with small `tabular-nums` keycaps (`[1]`–`[9]`, `OK`), the IST-midnight `Daily edit` stamp, and honest match telemetry.

---

## 2. Design Thesis

Home Theatre AI serves one household taste profile across three distinct physical postures, plus two supporting surfaces (Tablet and Phone Remote). Rather than scaling one desktop canvas proportionally up or down, every posture owns its own density, input contract, and fold composition while sharing one token ramp, one accent role, and one brand mark.

1. **Posture 1: 10-foot lean-back Smart TV (`1280×720`, ~3 m viewing distance)**
   - **Goal:** Effortless D-pad navigation with zero hover-only affordances and zero GPU stutter on low-RAM WebViews.
   - **Ergonomics:** Calibrated CSS zoom (`calibrateTvZoom()`, `scale = 0.666667` against a `1920×1080` design canvas, `vhFit=1080px`, `vwFit=1920px`). Critical controls stay inside a 5% overscan safe zone. Focus uses a static 3-cue ring: `4px solid var(--key-gold)` (`#f2d08a`, `12.63:1` on canvas), `2px` inner canvas rim, and zero GPU blur (`backdrop-filter: none`).
   - **Navigation contract:** 304 px design-space left rail (`202.7 px` visual at `0.666667` zoom), Hero -> `#section-taste-home` -> `#ht-genre-bar` -> rails, `#ht-helper-dock` pinned bottom-right, number keys `[1]`–`[9]` for instant mood jumps, and 3-tier Smart Back. A+ Easy Mode enlarges controls to `>= 58px`–`62px` and widens the rail to `312px`.
   - **Current defect to fix:** `#ht-plus-fab` is declared at `52×52` and shrunk by TV zoom to `34.7×34.7` visual pixels while overlapping card titles. TV needs a zoom-compensated target (or sidebar/tool entry point) that clears `#ht-helper-dock` and posters.

2. **Posture 2: Lean-forward Laptop (`1280×800`, `1366×768`, `1440×900`, ~0.6 m viewing distance)**
   - **Goal:** Fast scanning across many films per viewport with pointer + keyboard parity, showing **complete Rail 1 cards above the fold** on `1280×800` and `1366×768` rather than clipping them halfway.
   - **Why the current UI feels too large on laptop:** `@ui-auditor` (`#20`) confirmed `zoom: 1` is active (no TV zoom leak), yet four CSS rules combine to produce oversized chrome and zero fully visible Rail 1 cards on every laptop width:
     1. Cascade override: `generate_feed.py:5755-5758` (`@media (min-width: 1025px)`) sets `--card-w: 196px`, `font-size: 16px`, and `--gutter: 28px`, overriding the earlier compact rule at `generate_feed.py:4395-4396` (`@media (max-height: 880px)` `clamp(160px, 14.5vw, 190px)`).
     2. Above-the-fold stack: fixed hero height `340px` + vertical margins (`16px` / `12px`) + genre bar (`52px`) + onboard banner (`73.3px`) + rail header (`~64px`) push Card 1 down to `Y = 577px` (`1280×800` / `1366×768`) and `Y = 590px` (`1440×900`).
     3. Stretched cards: `.ht-rail` (`generate_feed.py:3835-3845`) uses default `align-items: stretch`, pulling every card in a row to the tallest outlier (`427.9px`–`590.9px` tall, `2.2–3.0×` card width).
     4. Overflowing sidebar: `272px` wide, stacking 27 rows at `38–40px` each (`scrollHeight = 1454px` against `768–900px` heights), clipping items below the fold.
   - **Initial modality bug:** `setPointerModality(false)` runs on load (`generate_feed.py:9266-9270`), putting `ht-input-dpad` on `<html>` on laptop before any key press. That hides `.ht-card-cta-row` and paints a focus ring onto `#ht-search-trigger` on initial mouse visits.

3. **Posture 3: One-thumb Mobile (`390×844`, ~0.3 m viewing distance)**
   - **Goal:** Effortless single-handed filtering, rating, and library management with `>= 44×44px` touch targets, safe-area inset clearance, and zero horizontal overflow.
   - **Ergonomics:** `60px` sticky top bar (`56px` min-height), fixed `#ht-bottom-nav` (`Home`, `Moods`, `Filters`, `Library`, `Remote`, `64px + safe-area-inset-bottom`), bottom-sheet filter drawer with sticky header, balanced 2-column modal secondary action grid, and `scroll-padding-bottom: calc(80px + env(safe-area-inset-bottom))` (WCAG 2.2 Focus Not Obscured).
   - **Current defects to fix:** `#ht-plus-chip` buttons (`Close`, `1★`–`5★`, `+ List`) render at `36px` tall (`generate_feed.py:6219`), failing the `44px` target floor. `#ht-plus-tabs` wraps `"My Profile"` onto a lonely second row at `390px`. `#ht-plus-fab` sits at `right: 20px; bottom: 76px`, overlapping poster badges (`"New"` badge on `Srimathi`).

4. **Supporting Surface A: Tablet (`768×1024`, ~0.4 m viewing distance)**
   - **Ergonomics:** Native scale (`15.5px` base font, `--gutter: 20px`, `--card-w: 192px`), collapsed `68px` icon-only left rail that expands to a `280px` overlay drawer on tap (`generate_feed.py:5875-5987`), `310px` hero height, 2-column modal (`200px` poster + fluid copy) with stacked buzz bars (`1fr`), and `>= 44px` touch targets across controls.

5. **Supporting Surface B: Phone Remote (`remote.html`, `390×844`)**
   - **Ergonomics:** Turns any phone into the TV's near-field push-to-talk microphone and keyboard over an ephemeral 4-digit Supabase Realtime broadcast channel (necessary on panels with dead mic hardware). Uses the identical Matinee Charcoal & Vermilion `:root` tokens (`remote.html:23-47`), `min-height: 52px` inputs/buttons, `96px`-tall hold-to-speak mic button, `100dvh`, `prefers-reduced-motion: reduce`, `role="status"` live status announcements, and zero emoji. `remote.html` passes `sloplint.mjs` at `0 FAIL, 0 REFLEX, 0 WARN` (`working.md:32`).

6. **Trust & RecSys UX Invariant (cross-posture)**
   - Visual chrome stays calm so film artwork, match %, and rating-anchored evidence carry the visual richness. Every recommendation surface reflects explicit viewer signals (5★ love, 1–2★ steer-away, watchlist, watched, dismissed) without exposing raw ML internals (`"Stage 0: Few-Shot Hybrid -> Stage 1 GBDT Gate"` belongs in docs or developer telemetry, not user-facing copy). Unreleased (`release_date > today`) and pre-2000 titles are excluded from discovery rails and recommendation surfaces.

---

## 3. Synthesis of Existing Design System & Figma Spec (`mtV0ffSLpu7Ngin3LxgZyV`)

> **Verification boundary:** Figma file `https://www.figma.com/design/mtV0ffSLpu7Ngin3LxgZyV` is documented in `working.md` lines 23, 36–37, 41, and 63. Live Figma MCP canvas access requires user sign-in, so live node trees and variable collection names could not be queried in this session. Note also that `working.md:63` originally logged the collection name as `Dark Cinema`, while `working.md:41` and `generate_feed.py:3318` migrated the tokens to **Matinee Charcoal & Vermilion**. Verify the collection name after sign-in.

### 3.1 Color Ramp & Verified WCAG 2.1 Contrast Ratios

All ratios below were computed directly from the linear sRGB relative luminance formula against exact hex values in `generate_feed.py:3316-3436` and `remote.html:23-47`.

#### Warm Espresso Neutral Ramp & Ink Roles

| Token | Hex | Role | Contrast on `#131210` (canvas) | Contrast on `#181613` (elevated) | Contrast on `#1b1916` (card) | Contrast on `#25221d` (card-hover) |
| --- | --- | --- | --- | --- | --- | --- |
| `--bg-deep` | `#0e0d0b` | Deepest backdrop / TV overscan ground | — | — | — | — |
| `--bg-canvas` | `#131210` | Primary page background | — | — | — | — |
| `--bg-elevated` | `#181613` | Sidebar, bottom nav, sheets, Taste Home shell | — | — | — | — |
| `--bg-card` | `#1b1916` | Movie card surface | — | — | — | — |
| `--bg-card-hover` | `#25221d` | Hovered/raised card or control | — | — | — | — |
| `--ink-primary` | `#f0ebe1` | Ticket-stub ivory primary text | **15.76:1** (AAA) | — | **14.76:1** (AAA) | **13.34:1** (AAA) |
| `--ink-secondary` | `#b5ada0` | Secondary copy, metadata, inactive icons | **8.42:1** (AAA) | — | **7.89:1** (AAA) | **7.13:1** (AAA) |
| `--ink-muted` | `#8f877b` | Captions, counts, hints | **5.28:1** (AA) | **5.09:1** (AA) | **4.94:1** (AA) | **4.47:1** (0.03 shy of AA!) |
| `--line-subtle` | `rgba(240,235,225,0.08)` | Quiet 8% hairline dividers | Decorative | Decorative | Decorative | Decorative |
| `--line-strong` | `rgba(240,235,225,0.18)` | Interactive outlines / sheet edges | Decorative | Decorative | Decorative | Decorative |
| `--scrollbar-thumb` | `#3f3a33` | Subtle scroll thumb | **1.66:1** | — | — | — |

> **Actionable contrast catch:** `--ink-muted` (`#8f877b`) passes WCAG AA on `--bg-deep` (`5.48:1`), `--bg-canvas` (`5.28:1`), `--bg-elevated` (`5.09:1`), and `--bg-card` (`4.94:1`), but drops to **`4.47:1`** on `--bg-card-hover` (`#25221d`). Inside hovered cards or raised active rows, use `--ink-secondary` (`7.13:1`) for muted labels.

#### Brand Accent & Semantic Tokens

| Token | Hex | Role | Foreground Pairing | Contrast Ratio | WCAG AA Status |
| --- | --- | --- | --- | --- | --- |
| `--accent-cinema` | `#e66c49` | Primary brand accent (Cinema Vermilion) | `#e66c49` on `#131210` | **5.89:1** | Pass (AA) |
| `--accent-cinema` | `#e66c49` | On `--bg-elevated` / `--bg-card` | `#e66c49` on `#181613` / `#1b1916` | **5.68:1** / **5.52:1** | Pass (AA) |
| `--ink-on-accent` | `#120d0b` | Ink inside `#e66c49` fills (FAB, active tabs, mark) | `#120d0b` on `#e66c49` | **6.07:1** | Pass (AA) |
| `--accent-cinema-hover` | `#ee7e5e` | Hover fill for vermilion actions | `#120d0b` on `#ee7e5e` (`6.94:1` on canvas) | **7.15:1** | Pass (AAA) |
| Deep Vermilion (doc ref) | `#b54122` | Optional dark vermilion surface with `#f7f2ec` ivory | `#f7f2ec` on `#b54122` | **5.04:1** | Pass (AA) |
| `--accent-gold` | `#c9a461` | Rating Brass (star scores, credits highlight) | `#c9a461` on `#131210` / `#1b1916` | **7.99:1** / **7.49:1** | Pass (AAA) |
| `--accent-match` | `#63b58b` | Match % / Live Moss / connected status | `#63b58b` on `#131210` / `#1b1916` | **7.59:1** / **7.11:1** | Pass (AAA) |
| `--ink-on-match` | `#0e1a14` | Ink on moss fills | `#0e1a14` on `#63b58b` | **7.24:1** | Pass (AAA) |
| `--focus-ring` / `--key-gold` | `#f2d08a` | 10-foot TV focus outline, keycaps, remote focus ring | `#f2d08a` on `#131210` / `#181613` | **12.63:1** / **12.18:1** | Pass (AAA) |
| `--accent-err` (`remote.html`) | `#eb8475` | Validation / connection errors | `#eb8475` on `#131210` / `#181613` | **7.21:1** / **6.96:1** | Pass (AA/AAA) |

#### Mood Pigments (Desaturated Matinee Set, all AA on `#131210`)

| Mood Token | Hex | Contrast on `#131210` |
| --- | --- | --- |
| `--mood-all` / `--mood-fallback` | `#c9a461` | 7.99:1 |
| `--mood-comedy` | `#d99d52` | 7.93:1 |
| `--mood-thriller` | `#d96b57` | 5.52:1 |
| `--mood-edge_of_seat` | `#e66c49` | 5.89:1 |
| `--mood-adventure` | `#cf7c48` | 5.91:1 |
| `--mood-romance` | `#c77d8a` | 6.00:1 |
| `--mood-family` | `#63b58b` | 7.59:1 |
| `--mood-horror` | `#9b88b5` | 5.87:1 |
| `--mood-classics_2000s` | `#b89c6a` | 7.13:1 |
| `--mood-library` | `#8fa876` | 7.16:1 |
| `--mood-monthly_only` | `#6ca1b0` | 6.56:1 |

### 3.2 Typography Scale & Weights

- **Families:** `--font-sans: "Inter", ui-sans-serif, system-ui, -apple-system, sans-serif` (interface & headings); `--font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, monospace` (counts, pairing codes, keycaps, meta figures).
- **Numeric treatment:** `font-variant-numeric: tabular-nums` on `.ht-match-pill`, `.ht-month-count`, `.ht-stat-chip strong`, `.ht-taste-home-count`, `.ht-viewall-count` (`generate_feed.py:3473`), and `remote.html` `.code-input` (`remote.html:82`).
- **Display wrapping:** `text-wrap: balance` on `.ht-hero-title`, `.ht-modal-title`, `.ht-pair-title`, `.ht-viewall-head h2`, `.ht-taste-home-head h2` (`generate_feed.py:3476`), and `remote.html` `h1`.
- **Target weights:** `400` (body/meta), `500` (labels/nav), `600` (rare emphasis, brand wordmark, modal/hero headings). Cap all `700` and `800` declarations to `600`.
- **Case & tracking:** Sentence case across navigation, pills, rail headers, and modal labels (`0` uppercase tracked labels detected by `@ui-auditor`). Small text (`< 16px`) uses `0` or slightly positive tracking; tight negative tracking (`-0.02em`) applies only to large display titles (`>= 24px`).

### 3.3 Spacing Grid (4 px Base)

Base grid uses multiples of `4px`: `4, 8, 12, 16, 20, 24, 32, 40, 48`. A `2px` micro-step is allowed only for compact vertical nudges inside dense controls. Hallmark/UI-UX Pro Max snapped 201 `padding`/`margin`/`gap` rules to 4px in `generate_feed.py` and `remote.html` (`working.md:25`), dropping `REFLEX 24b` from `197` to `0`. New Task 7 `#ht-plus-*` styles reintroduced off-grid values (`10px`, `14px`, `18px`), listed in §3.7.

### 3.4 Radii Nesting

Rule: `inner radius = outer radius - padding`, never below `4px` on controls inside cards/panels.

| Token / Element | Value | Role |
| --- | --- | --- |
| `--radius-sm` | `6px` | Badges (`4px`–`6px`), small chips, keycaps |
| `--radius-md` | `8px` | Buttons, inputs, movie cards, tabs, toasts |
| `--radius-lg` | `12px` | Hero frame, Taste Home shell, dialogs/modals |
| `--radius-pill` | `8px` | Intentionally flattened from full pills to prevent pill soup (`generate_feed.py:3375`) |
| Phone Remote `.card` / `button` | `16px` / `12px` (`20px` pad) | Matches touch ergonomics; note `16 - 20` clamps to `12px` inner controls |
| `#ht-plus-modal` target | `12px` outer / `16px` pad -> `8px` controls (`6px` chips) | Aligns with `--radius-lg` / `--radius-md` / `--radius-sm` |

### 3.5 Motion Tokens

One curve across every interactive surface: `--ease-standard` = `--ease-entrance` = `--ease-move` = `--ease-exit` = `cubic-bezier(0.22, 1, 0.36, 1)`.

| Duration Token | Value | Use |
| --- | --- | --- |
| `--duration-fast-min` | `120ms` | Hover tint, press feedback, TV card focus |
| `--duration-fast` / `--duration-exit` | `160ms` | Toggles, tab changes, exit fade |
| `--duration-fast-max` | `180ms` | Hero buttons, card lifts |
| `--duration-medium-min`..`max` | `240ms`..`400ms` (`320ms` default) | Dialog entrance, drawers, view swaps |

Only `color`, `background-color`, `border-color`, `opacity`, and `transform` transition. No `transition: all`, no `animate-pulse` on static chrome, no card `scale()` zoom on hover. `@media (prefers-reduced-motion: reduce)` disables non-essential animations across `index.html` and `remote.html`.

### 3.6 Component Inventory

| Component | Source / ID | Documented Figma Status (`working.md`) | Role & Key Details |
| --- | --- | --- | --- |
| **Brand Mark (`Projection Gate`)** | `logo.svg` + inline SVG | Synced (`brandMark`, node `2:23`, `working.md:37`) | `32×32` `viewBox`, `#e66c49` `rx=7` tile, symmetric `#120d0b` H pillars + play aperture (`6.07:1`, 3 shapes, 2 colors) |
| **Left Rail / Top Bar (`#ht-sidebar`)** | `generate_feed.py:5600-6045` | Synced (Laptop resized to `272px`, `working.md:36`; target `240px`) | Language, Search, Voice, Phone, Moods (`[1]`–`[9]`), Profile, OTTs, Tools; collapses to `68px` on Tablet, `60px` top bar on Mobile |
| **Hero Banner (`#ht-hero-banner`)** | `generate_feed.py:2893-2909, 3668-3786, 5859-5866` | In 6-frame baseline | Backdrop + single primary Play action + Details button + eyebrow telemetry |
| **Taste Home (`#section-taste-home`)** | `generate_feed.py:5200-5280` | Not confirmed post-redesign (pending sign-in) | Hidden in cold start; reveals spotlight, Taste DNA share bars, `Daily edit` stamp, and 12 ranked cards |
| **Genre Bar (`#ht-genre-bar`)** | `generate_feed.py:5701-5709, 5867-5868, 5976-5977` | In TV/Laptop frames | Placed below `#section-taste-home` to keep Hero -> Taste Home D-pad focus contract |
| **Horizontal Rails & Movie Cards (`.ht-rail`, `.ht-card`)** | `generate_feed.py:2726-2740, 3835-4058` | In 6-frame baseline | Poster frame (`w342`), title, meta row, rating brass score, OTT chips, match pill |
| **Title Detail Modal (`#ht-modal`)** | `generate_feed.py:4224-4280, 4811-4824, 5871, 5979-5986` | Not itemized individually in `working.md` | India OTT 3-bucket availability, credits, 1–5★ rating, trailer, More like this |
| **`+` Quick-Add / Profile Drawer (`#ht-plus-fab`, `#ht-plus-modal`)** | `generate_feed.py:6170-6223, 13509-13689` | **Missing from Figma** (added in Task 7 after last sync) | Single-profile Add/Rate, IMDb/Letterboxd CSV & JSON Import/Export, My Profile stats + gate bar |
| **Mobile Bottom Nav (`#ht-bottom-nav`)** | `generate_feed.py:6135-6169, 6439` | In Mobile `390×844` frame | 5-tab bar: `Home`, `Moods`, `Filters`, `Library`, `Remote`; hidden on TV |
| **Phone Remote (`remote.html`)** | `remote.html:1-348` | Synced (`Phone Remote 390×844`, `working.md:36, 63`) | 4-digit pairing code, language selector (`te-IN`/`en-IN`/`hi-IN`), push-to-talk mic, text send |
| **TV Helper Dock (`#ht-helper-dock`)** | `generate_feed.py:4932-4989, 5735-5744, 6553` | In Smart TV frame | Live remote key hints inside the 5% overscan safe zone; hidden off-TV |

### 3.7 Code vs Design-System / Figma Delta Table

| Location (`generate_feed.py`) | Current Code (Drift) | Design-System / Figma Token Target | Impact |
| --- | --- | --- | --- |
| `6179, 6216, 6220, 6222` (`#ht-plus-*`) | Fallback `#e50914` (Netflix red) | `var(--accent-cinema)` (`#e66c49`, no stale fallback) | Wrong hue if CSS vars ever fail |
| `6180, 6216, 6220` (`#ht-plus-fab`, `.is-active`, `.is-on`) | **`color: #fff` on `#e66c49` (`3.18:1`)** | **`var(--ink-on-accent)` (`#120d0b`, `6.07:1`)** | **WCAG AA failure** on active tabs, selected ratings, and FAB `+` |
| `6207, 6208, 6223` (`#ht-plus-modal`, `.ht-plus-meta`) | Fallbacks `#15171e`, `#f5f6fa`, `#aab1c2` | `#181613`, `#f0ebe1`, `#8f877b` (`--bg-elevated`, `--ink-primary`, `--ink-muted`) | Cold slate leak from pre-Matinee tokens |
| `6190` (`.ht-plus-fab:focus-visible`) | `outline: 3px solid #fff` | `outline: 2px solid var(--focus-ring)` (`#f2d08a`) | Inconsistent focus ring hue vs TV/remote |
| `6196` (`.ht-plus-backdrop`) | `rgba(0,0,0,0.72)` | `var(--scrim-modal)` (`rgba(10,9,8,0.86)`) | Off-token backdrop scrim |
| `6178, 6209, 6215, 6217-6219, 6221` | Literal `rgba(255,255,255, 0.05..0.22)` | `--line-subtle`, `--line-strong`, `--paper-a06`, `--paper-a12`, `--bg-card` | Cool white tint instead of warm ivory hairline |
| `6185` (`.ht-plus-fab`) | Heavy `box-shadow: 0 8px 24px rgba(0,0,0,0.45)` | Quiet dark elevation / hairline border (`--line-strong`) | Competes with hero & cards on dark theme |
| `6177, 6210, 6215, 6217, 6219, 6221` | Radii `999px`, `16px`, `10px`, `8px` | `--radius-lg` (`12px`), `--radius-md` (`8px`), `--radius-sm` (`6px`); bar `4px` | Breaks nested radius math & reintroduces full pills |
| `6211, 6214, 6215, 6217-6219, 6221`, `13523, 13532` | Off-grid spacing: `18px`, `14px`, `10px` | 4px scale: `16px`/`20px`, `12px`, `8px` | Reintroduces `REFLEX 24b` spacing violations |
| `6219` (`.ht-plus-chip`) | `min-height: 36px; min-width: 36px` | `min-height: 44px; min-width: 44px` on touch/mobile | Fails mobile touch-target floor |
| `6170-6191` (`#ht-plus-fab` on TV) | `52×52` shrunk by `zoom: 0.666667` -> `34.7×34.7` visual | Compensate for TV zoom or dock inside sidebar/tools | Undersized hit area overlapping card titles |
| `5828` (laptop `.ht-mood-pill`) | `border-radius: 9px` | `var(--radius-md)` (`8px`) | Off-token 1 px drift |
| `4395-4396` vs `5755-5758` | `@media (min-width: 1025px)` overrides compact `max-height: 880px` `--card-w` | Place compact height-aware rule **after** base desktop rule | Root cause of oversized laptop cards |
| `4918` (`.ht-prompt kbd`) | `font-weight: 800` | `font-weight: 600` | Breaks 400–600 weight ceiling |
| `3584, 3929, 3967, 4005, 4217, 4448, 4471, 4493, 4625, 4710, 4712, 4997, 5366, 5383` | `font-weight: 700` (34 visible elements) | `font-weight: 600` (or `500` for small meta) | Weight noise instead of size/color hierarchy |
| `4407, 4410, 4784` | `scale(1.02)` on card hover/focus/edge-bump | `translate3d(0, -3px, 0)` only on hover/focus | Violates `unslop-ui` Motion pass |
| `13513, 13522, 13526, 13580, 13619, 13644, 13650` | `"+ Add Data · My Profile"`, `"..."`, `"+ List"`, `"Stage 0: Few-Shot Hybrid -> Stage 1 GBDT Gate"`, trailing periods | Plain sentence-case copy (see §5 Pass 4) | Internal jargon & redundant glyph prefix |
| `remote.html` vs `index.html` (`font-size`/radii) | `remote.html` uses `16px` card / `12px` controls, `--focus-ring` | Keep documented as phone-touch variant; `0` sloplint issues | Minor intentional touch rounding |
| `working.md:63` vs `working.md:41` | Figma collection logged as `Dark Cinema` earlier | Confirm rename to `Matinee Charcoal & Vermilion` post-sign-in | Naming mismatch in docs vs code |

---

## 4. Before vs After Responsive Scaling Matrix

Baseline **Before** values come from `@ui-auditor` (`#20`) live Playwright runs on `index.html` (`0 pageerror`, `0 console.error`, `0 overflowX` at all 5 audited viewports). Tablet `768×1024` wasn't in `@ui-auditor`'s 5-viewport brief. Its Before figures are sourced strictly from CSS (`generate_feed.py:5875-5987`) and `working.md:59` and marked `(CSS/doc)`.

| Viewport | Metric | Before (Measured `#20` / CSS) | After Target | Rationale |
| --- | --- | --- | --- | --- |
| **Laptop `1280×800`** | Root `font-size` / `zoom` | `16px` / `1` | `14.5px`–`15px` / `1` | Native 1:1 sharpness; slightly tighter rem rhythm |
| | Sidebar `w` / `scrollH` | `272px` (`21.3%`) / `1454px` | **`240px`** (`18.8%`) / compact rows (`32–34px`, `gap: 2px`) | Reclaims `32px` width; fits core mood & OTT groups without slicing |
| | Hero `h` / pad / H1 | `340px` / `32px` / `42.4px` | **`248px`** / `24px` / **`32–34px`** (`~2.1rem`) | Frees `~108px` above the fold while keeping backdrop dominant |
| | `--gutter` / `--card-w` | `28px` / `196px` | **`24px`** / **`168px`–`172px`** | Enables **5+ full horizontal cards** beside a `240px` rail |
| | Rail 1 card Y / card `h` | `Y = 577px` / `427.9px` (52% vis) | **`Y <= 380–420px`** / **`<= 340px`** | Shows **5 full horizontal × 1 full vertical row** above `800px` |
| | Rail 2 max card `h` | `526px` (`2.68×` width) | **`<= 356px`** (`align-items: flex-start`, 1-line title/OTT) | Stops outlier rows stretching sibling cards |
| | `#ht-plus-modal` / FAB | `560×688` (pad `18px`), FAB `52×52` | `min(520px, 100%)` (pad `20px`), FAB `44×44`–`48×48` | Balanced laptop dialog, less overlap on right card |
| **Laptop `1366×768`** | Root `font-size` / `zoom` | `16px` / `1` | `14.5px` / `1` | Tightest common Windows laptop height (`768px`) |
| | Sidebar `w` / `scrollH` | `272px` (`19.9%`) / `1454px` | **`240px`** (`17.6%`) / compact rows | Keeps mood list scannable above `768px` |
| | Hero `h` / pad / H1 | `340px` / `32px` / `42.4px` | **`240px`–`248px`** / `20px 24px` / **`30–32px`** | Critical vertical reclamation for `768px` fold |
| | `--gutter` / `--card-w` | `28px` / `196px` | **`24px`** / **`164px`–`168px`** | Fits **5–6 full horizontal cards** in `1078px` main width |
| | Rail 1 card Y / card `h` | `Y = 577px` / `427.9px` (45% vis) | **`Y <= 370–400px`** / **`<= 332px`** | **1 full row of cards** completely visible above `768px` |
| | Rail 2 max card `h` | `526px` | **`<= 348px`** | Consistent card silhouette |
| **Laptop `1440×900`** | Root `font-size` / `zoom` | `16px` / `1` | `15px` / `1` | Comfortable 2-foot reading without looking zoomed-in |
| | Sidebar `w` / `scrollH` | `272px` (`18.9%`) / `1454px` | **`240px`** (`16.7%`) / compact rows | Within `unslop-ui` `240–280px` app-shell band |
| | Hero `h` / pad / H1 | `340px` / `32px` / `42.4px` | **`268px`** / `24px 28px` / **`34–36px`** | Balanced proportion on `900px` canvas |
| | `--gutter` / `--card-w` | `28px` / `196px` | **`24px`** / **`180px`–`184px`** | **5–6 full horizontal cards** with calm poster presence |
| | Rail 1 card Y / card `h` | `Y = 590px` / `490.9px` (63% vis) | **`Y <= 400–430px`** / **`<= 360px`** | Full first rail + peek of Rail 2 heading above `900px` |
| | Rail 2 max card `h` | **`590.9px`** (`Aadarsha Kutumbam...`) | **`<= 376px`** | Eliminates `299px` runaway card body |
| **Smart TV `1280×720`** | `zoom` / `fontSize` | `0.666667` / `24px` (`16px` vis) | **`0.666667` / `24px` (preserved)** | Protects calibrated 10-foot `1920×1080` contract |
| (`HomeTheatreTV`) | Sidebar `w` | `304px` design (`202.7px` vis) | **`304px` design** (`312px` Easy Mode) | Keeps 10-foot readability + D-pad nav contract intact |
| | Hero `h` / H1 | `240px` vis (`360px` design) / `42.4px` vis | **`240px` vis** / `42.4px` vis | Preserved; matches existing TV screenshots |
| | Rail 1 card Y / `w×h` | `Y = 412px` / `150.7×327.4` (94% vis) | `Y <= 388px` / `150.7×<=304px` (**100% vis**) | Eliminates 6% bottom clip on TV fold |
| | `#ht-plus-fab` | `34.7×34.7` vis (shrunk by zoom) | **`>= 44×44` vis** (or dock in sidebar) | Fixes undersized target overlapping `"Rowdy Janardhan"` |
| **Tablet `768×1024`** | `fontSize` / `--gutter` / `--card-w` | `15.5px` / `20px` / `192px` (CSS/doc) | `15px` / `20px` / `176px`–`184px` | Fits 3–4 full cards across `700px` main column |
| *(not live-audited in `#20`)* | Rail / Hero `h` / Modal | `68px` rail / `310px` hero / `200px 1fr` (CSS) | `68px` rail / `268px` hero / `200px 1fr` | Preserves touch drawer + above-the-fold rail preview |
| **Mobile `390×844`** | `fontSize` / `--gutter` / `--card-w` | `16px` / `16px` / `162px` | `16px` / `16px` / `162px` (2 full + peek) | Keeps 2-card horizontal rhythm + zero `overflowX` |
| | Top bar / Bottom nav | `60px` top / `64px + safe` bottom | `56px`–`60px` top / `64px + safe` bottom | Preserved safe-area clearance |
| | Rail 1 card Y / `w×h` | `Y = 683px` / `162×453.9` (36% vis) | `Y <= 480px` / `162×<=328px` (**100% vis**) | Trims stretched card bodies so 1 full row fits above `844px` |
| | `#ht-plus-chip` / Tabs | **`36px` tall** / 2nd orphan tab row | **`>= 44×44px`** / **3-col single-row grid** | Passes touch-target AA & eliminates wrapped `"My Profile"` tab |
| | `#ht-plus-fab` | `52×52` at `r:20 / b:76` (overlaps badge) | `48×48` at `r:16 / b:calc(76px + safe)` or integrated into top/bottom bar | Clears poster `New` badges without overlap |

---

## 5. 9-Pass `unslop-ui` Audit & Remediation Blueprint

Ordered strictly per `unslop-ui` (`Spacing -> Color -> Icons -> Copy -> Type -> Layout -> Details -> Visuals -> Motion`). Exact line numbers correspond to `generate_feed.py` (`#20` audit + direct read verification).

### Pass 1: Spacing (4 px grid)
- **Findings:** `#ht-plus-*` reintroduced off-grid measurements: `18px` modal padding (`6211`), `14px` tabs margin (`6214`), `14px` tab horizontal padding (`6215`), `10px` input/row/bar/inline margins (`6217`, `6218`, `6219`, `6221`, `13523`, `13532`). Laptop `.ht-mood-pill` uses `min-height: 38px` (`5825`, renders `40px`). `.ht-plus-chip` is `36px` tall (`6219`), below the `44px` mobile floor.
- **Fix:** Snap every `#ht-plus-*` spacing value to `4/8/12/16/20px` (modal padding `20px` desktop / `16px` mobile; tabs gap `8px`, margin-bottom `12px`; inputs `8px 12px`; rows `12px 0`; progress bar `8px` tall). Bump `.ht-plus-chip` to `min-height: 44px; min-width: 44px` on touch/mobile (`32px–36px` fine-pointer desktop acceptable only inside dense tables, `44px` default recommended for consistency). Compact laptop sidebar rows to `32px–34px` (`gap: 2px`) so navigation sits tighter than content cards.

### Pass 2: Color & Contrast
- **Findings:**
  - **WCAG AA failure (`3.18:1`):** `.ht-plus-fab` (`6179–6180`), `.ht-plus-tab.is-active` (`6216`), and `.ht-plus-chip.is-on` (`6220`) place `#fff` on `#e66c49`.
  - Off-token fallbacks: `#e50914` (`6179, 6216, 6220, 6222`), `#15171e` (`6207`), `#f5f6fa` (`6208`), `#aab1c2` (`6223`), `#fff` outline (`6190`), `rgba(0,0,0,0.72)` (`6196`), cool-white `rgba(255,255,255,0.05..0.22)` (`6178, 6209, 6215, 6217–6219, 6221`).
  - Subtle AA risk: `--ink-muted` (`#8f877b`) on `--bg-card-hover` (`#25221d`) = `4.47:1`.
  - Heavy FAB shadow (`6185`).
- **Fix:** Replace every `#fff` foreground on `--accent-cinema` with `var(--ink-on-accent)` (`#120d0b`, **`6.07:1`**). Remove all `#e50914`/`#15171e`/`#f5f6fa`/`#aab1c2` fallbacks and replace literal white/black alphas with `--line-subtle`, `--line-strong`, `--paper-a06`, `--paper-a12`, `--scrim-modal`, and `--bg-card`. Change FAB focus outline to `2px solid var(--focus-ring)` (`#f2d08a`). Soften FAB elevation to a quiet hairline (`1px solid var(--line-strong)`) with a faint neutral shadow. Use `--ink-secondary` (`7.13:1`) for muted text inside hovered cards (`#25221d`).

### Pass 3: Icons & Emoji
- **Findings:** `Projection Gate` SVG (`logo.svg`) and sidebar lucide-style line icons are consistent (`0` nav emoji). Remaining drift: literal `"+ "` text prefix inside `#ht-plus-title` (`"+ Add Data · My Profile"`, `13513`), and Unicode `★` glyphs inside `1★–5★` chip labels (`13608`) and `.ht-meta-score`.
- **Fix:** Remove redundant `"+ "` prefix from the modal heading. Keep crisp monochrome inline star SVGs (matching modal rating stars at `16px`, stroke `1.5`, inheriting text role color) or plain numeric rating chips (`1`–`5` with accessible `aria-label`). Keep zero emoji across chrome, badges, and buttons.

### Pass 4: Copy
- **Findings (from `generate_feed.py:13513–13650`):**
  - `"+ Add Data · My Profile"` (`13513`) -> redundant prefix + robotic wording.
  - `"Search Telugu, Hindi, or English movie to rate or save..."` (`13522`) -> wordy placeholder.
  - `"+ List"` (`13619`) -> terse symbol label.
  - `"Stage 0: Few-Shot Hybrid -> Stage 1 GBDT Gate: 0 / 500 impressions (0 labeled, 0 / 50 negatives)"` (`13650`) -> exposes internal ML jargon and ASCII `->` arrow.
  - `"My Profile (Single Profile · Local uncapped only)"` (`13644`) -> repetitive parenthetical.
  - `"Sync Legacy Data"` (`13535`) -> developer jargon.
  - Trailing periods on short strings (`13526`, `13580`, `13687`, `13696`).
- **Fix:**
  - Modal heading: `"Library and ratings"` (or `"Add or rate"`).
  - Search placeholder: `"Search movies or directors"`.
  - Watchlist button: `"Save"` / `"Saved"`.
  - Progress label: `"Personalization progress: 0 of 500 views logged (0 rated or hidden, 0 of 50 skips)"` with `tabular-nums`, keeping internal gate names (`Stage 0`, `Stage 1 GBDT`) in technical docs only.
  - Profile heading: `"My profile"` with quiet subtitle `"Local storage · Uncapped history"` (or `"Cloud sync active"`).
  - Legacy button: `"Import older history"`.
  - Strip trailing periods from short labels, status strings, and empty states.

### Pass 5: Type
- **Findings:** `34` visible elements use `font-weight: 700` (`3584, 3929, 3967, 4005, 4217, 4448, 4471, 4493, 4625, 4710, 4712, 4997, 5366, 5383`), and `.ht-prompt kbd` uses `font-weight: 800` (`4918`). Modal title sets inline `font-size: 1.15rem` (`13513`). `.ht-plus-meta` and stage counts lack `tabular-nums`. `0` uppercase tracked labels detected.
- **Fix:** Cap all UI headings, badges, kbd keycaps, and scores at `font-weight: 600` (body `400`, nav/labels `500`). Move modal title size into `.ht-plus-title` CSS (`1.125rem`, `line-height: 1.25`). Add `font-variant-numeric: tabular-nums` to `.ht-plus-meta`, rating counts, and progress readouts. Keep sentence case and zero italic emphasis.

### Pass 6: Layout
- **Findings:** Laptop above-the-fold stack (`577px`–`590px` before Card 1) leaves `0` full vertical Rail 1 cards visible on all 5 audited viewports (`#20`). `@media (min-width: 1025px)` (`5755–5758`) cancels `@media (max-height: 880px)` (`4395–4396`). `.ht-rail` stretches sibling cards up to `590.9px`. Sidebar overflows `1454px` vertically. `#ht-plus-tabs` wraps `"My Profile"` onto a second row at `390px`. Initial `ht-input-dpad` runs on desktop load (`9266–9270`).
- **Fix:** Apply the responsive targets in §4: reorder height-aware laptop rules after base desktop rules; set `.ht-rail { align-items: flex-start; }`; clamp `.ht-movie-title` to 1 line on compact laptop rails and keep `.ht-ott-row` single-line `nowrap`; shrink laptop sidebar to `240px` with `32–34px` rows; convert `#ht-plus-tabs` on mobile (`<= 760px`) to `display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));` with concise labels (`Add`, `Import`, `Profile`); initialize pointer modality on non-TV devices so hover/CTA rows behave naturally on laptop until a D-pad/arrow key is pressed.

### Pass 7: Details & Radii
- **Findings:** Mixed radii in `#ht-plus-*` (`999px`, `16px`, `10px`, `8px`) and `9px` on laptop `.ht-mood-pill` (`5828`). Unstyled scrollbars inside `#ht-plus-modal`. Duplicate `"ZEE5"` text observed in one card body text snapshot (`#20`).
- **Fix:** Standardize `#ht-plus-modal` to `var(--radius-lg)` (`12px`), tabs/inputs to `var(--radius-md)` (`8px`), chips/keycaps to `var(--radius-sm)` (`6px`), progress bar track/fill to `4px` (`var(--radius-sm)` or `4px`), and laptop `.ht-mood-pill` to `var(--radius-md)` (`8px`). Verify card CTA vs OTT badge text deduplication when inspecting card markup. Keep quiet `tabular-nums` mono counters and `1px` hairlines instead of glowing pills.

### Pass 8: Visuals
- **Findings:** Hero backdrop artwork (`418` in `#20` capture) is calm and atmospheric. Fallback poster cards (e.g. `Rayavalasa`) show an oversized blank dark slab with a low-contrast monogram. No decorative blobs, orbs, or hue-to-hue washes remain after `2026-12-19b`.
- **Fix:** Keep card chrome dark and quiet so real TMDB posters carry the color. Tighten missing-poster fallback cards with subtle warm surface framing (`--bg-hero-fallback`), crisp monogram (`--ink-secondary`, `font-weight: 500`), release year, and language metadata so missing artwork looks deliberate rather than broken. Keep zero generated decorative blobs or stock imagery.

### Pass 9: Motion
- **Findings:** `scale(1.02)` remains on `.ht-card:hover`/focus inside `@media (max-height: 880px)` (`4407, 4410`) and `.is-edge-bump` (`4784`). `#ht-plus-*` lacks hover/press transition tokens. No `transition: all` or active `animate-pulse` found.
- **Fix:** Remove `scale(1.02)` from card hover/focus (`4407, 4410`), leaving crisp `transform: translate3d(0, -3px, 0)` with `var(--duration-fast-min)` `var(--ease-standard)`. Transition `background-color`, `border-color`, `color`, `opacity`, and `transform` explicitly on `#ht-plus-*` controls (press scale `0.98`, zero layout-property animations). Respect `@media (prefers-reduced-motion: reduce)` everywhere.

---

## 6. Figma Sync Checklist (Pending User Sign-In)

- **Target file:** `https://www.figma.com/design/mtV0ffSLpu7Ngin3LxgZyV`
- **Status:** Blocked on user Figma MCP sign-in. Don't mark synced until authenticated updates are pushed and visually verified.

1. **Rename / verify variable collection:** Confirm whether the collection is still named `Dark Cinema` (`working.md:63`); rename to `Matinee Charcoal & Vermilion` and verify all 35+ tokens match `generate_feed.py:3316-3436` (including `--ink-on-accent: #120d0b`, `--focus-ring: #f2d08a`, `--accent-err: #eb8475`, `--scrollbar-thumb: #3f3a33`, and `ink-secondary` rule for hover card muted labels).
2. **Update Laptop `1440×900` frame:** Resize left rail from `272px` to `240px`, compact rows (`32–34px`, `gap: 2px`), hero `268px`, `--gutter: 24px`, `--card-w: 180px–184px`, `align-items: flex-start` cards (`<= 376px` tall), full Rail 1 visible above fold.
3. **Add Laptop `1280×800` density frame:** Show `240px` rail, `248px` hero, `168px–172px` cards, **5 full horizontal × 1 full vertical row** above the fold, zero sidebar text slicing.
4. **Add Laptop `1366×768` density frame:** Show `240px` rail, `240px–248px` hero, `164px–168px` cards, **5–6 full horizontal × 1 full vertical row** above `768px`.
5. **Add `+` Quick-Add / Profile Modal frames (Laptop `1280×800` & Mobile `390×844`):** Bind every fill, border, scrim, and text color to Matinee Charcoal & Vermilion variables (`--ink-on-accent` on vermilion, zero `#e50914`/`#15171e`), `3-column` single-row mobile tabs (`Add`, `Import`, `Profile`), `44×44px` chips, `12px`/`8px`/`6px` radii, and updated plain-language copy from §5 Pass 4.
6. **Add Taste Home (`#section-taste-home`) component & frame:** Spotlight backdrop, Taste DNA share bars, `Daily edit` stamp, ranked rail cards with match telemetry.
7. **Update Smart TV `1280×720` frame:** Confirm `304px` design rail, `360px` design hero, `100%` visible Rail 1 card bottom edge, and zoom-compensated `>= 44×44px` visual entry point for Add/Rate (docked inside sidebar or clear of `"Rowdy Janardhan"` and `#ht-helper-dock`).
8. **Update Mobile `390×844` frame:** Confirm `>= 44×44px` touch floor, `<= 328px` rail cards, and repositioned FAB clear of poster `New` badges.
9. **Sync Tablet `768×1024` frame:** Match `268px` hero height and `176px–184px` cards beside the `68px` expandable rail.
10. **Keep `Projection Gate` (`2:23`) & `Phone Remote 390×844` locked:** Both already match source and pass contrast/sloplint gates.

---

## 7. Verification Status & Honest Limits

- **Live Figma MCP:** Not accessed (requires user sign-in). Sync items in §6 remain queued.
- **Tablet `768×1024` live DOM:** Not captured in `@ui-auditor` `#20` (which covered `1280×800`, `1366×768`, `1440×900`, `390×844`, and `1280×720`). Tablet Before metrics cite CSS (`generate_feed.py:5875-5987`) and `working.md:59` directly.
- **Contrast math:** Every contrast ratio in §3.1 was computed directly with linear sRGB relative luminance from the exact hex literals in `generate_feed.py` and `remote.html`.
- **Prose check (`unslop` CLI):** Run via `C:\Users\anjan\.local\bin\unslop.exe --stdin --deterministic` (version `0.7.0`); result recorded on the swarm board alongside the commit hash.
- **Code ownership:** This document owns design specifications only. Implementation changes in `generate_feed.py` and `index.html` belong to `@ui-fixer`, verified independently by `@ui-verifier`.
