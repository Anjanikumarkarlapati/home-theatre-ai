# Home Theatre AI — Cross-Device Button Placement & Design Thesis Manual (v3.0)

Companion to [DESIGN_THESIS.md](DESIGN_THESIS.md) (v2.0, tokens & multi-profile spec) and Figma file `mtV0ffSLpu7Ngin3LxgZyV` (`Direction B · All Devices` + `Design Thesis · Multi-Device Manual`).

This manual governs **every button, pill, chip, tab, icon trigger, and focus target** in Home Theatre AI across **all TV ecosystems**, **all screen aspect ratios**, **desktop/tablet/mobile**, and the **Phone Remote (`remote.html`)**.

---

## 1. Grounded Source Standards (Verified via `agent-reach`)

| Ecosystem / Standard | Published Safe Area / Target Rule | Source |
|---|---|---|
| **Android TV / Google TV** | 5% overscan margin (`48dp` left/right, `27dp` top/bottom at 1080p); strict grid D-pad nav; Back retreats one level | [Android TV Layouts](https://developer.android.com/training/tv/playback/compose/layouts) |
| **Apple tvOS** | `80pt` sides, `60pt` top/bottom (`@1x` at 1080p, `@2x` at 4K = `160×120px`); `53.3×40px` at 720p; full-bleed backgrounds only | [TV Safe Area Calculator](https://www.faisalwahab.com/tools/smart-tv/safe-area-calculator/) |
| **Samsung Tizen Smart TV** | 3 m (10 ft) viewing distance; 4-direction + Select + Return + Exit only; strict grid (no diagonal jumps); single clear focus indicator; no selectable controls flanking scroll ends | [Samsung Design Principles](https://developer.samsung.com/smarttv/design/design-principles.html) · [UX Checklist](https://developer.samsung.com/smarttv/design/ux-checklist.html) |
| **LG webOS TV** | `20px` safe margin around all edges (webOS 6.0; default `1920×1080` or `1280×720`) | [LG webOS Overscan](https://webostv.developer.lge.com/develop/guides/overscan) |
| **Fire TV** | Keep interactive UI inside inner 90% (5% outer edge margin); custom focus indicator replacing default browser ring | [TV & 10-Foot Guide](https://ux.detroit3d.com/platforms/tv-10-foot.html) |
| **HbbTV / Legacy Broadcast** | `10%` left/right + `5%` top/bottom (`1024×648` inside `1280×720`) for older 4:3 / overscanning sets | [HbbTV Safe Area](https://developer.hbbtv.org/guide/introduction/screen-resolution-and-safe-area) |
| **WCAG 2.2 AA (`2.5.8` / `2.5.5` / `2.4.11`)** | Pointer minimum `24×24 CSS px` (2.5.8); touch enhanced `44×44 CSS px` (2.5.5); focused element never fully obscured by author chrome (2.4.11) | [W3C 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum) · [W3C 2.5.5](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced) · [Chrome Form-Factor](https://developer.chrome.com/docs/modern-web-guidance/guides/user-experience/form-factor-adaptation) |

> **CSS Safe-Area Rule:** Never use `padding: 5%` on TV screens — CSS percentage padding resolves against **width**, inflating top/bottom margins on 16:9 and 21:9 displays. Always use `env(safe-area-inset-*)`, `vw` for horizontal insets, and `vh`/`dvh` for vertical insets (or explicit CSS variables per ecosystem).

---

## 2. Multi-Ratio & Multi-Ecosystem Viewport Matrix

Every layout uses **one fluid container grid** plus **max-content readable width** for ultra-wide ratios so controls never drift to opposite walls.

| Aspect Ratio | Representative Devices / Resolutions | Chrome Pattern | Safe-Area Inset (L/R × T/B) | Max Focusable Row Density | Button Min Size |
|---|---|---|---|---|---|
| **16:9 HD** | Budget Android TV, older WebView (`1280×720`) | Fixed `304px` left rail (`zoom: 0.6667` TV mode) + bottom-right helper dock | `64px × 36px` (5% union, rounded to 4px grid) | 6 cards / rail, max 2 hero CTAs | `48×48` logical (`62px` Easy Mode) |
| **16:9 FHD / 4K / 8K** | Modern Android TV, Samsung Tizen, LG webOS, Apple tvOS, Fire TV (`1920×1080`, `3840×2160`) | Fixed `304px` left rail + overscan-safe rails; backgrounds bleed edge-to-edge | `80px × 60px` at 1080p (covers tvOS + Android TV + webOS + Fire TV) | 6–7 cards / rail, max 2 hero CTAs | `48×48` logical (`64px` Easy Mode) |
| **21:9 Ultrawide** | Cinema monitors, ultra-wide TVs (`2560×1080`, `3440×1440`) | Fixed `280px` left rail + centered content column capped at `1920px` (ambient backdrop fills bleed) | `max(80px, 4vw) × 48px` | 7–8 cards / rail, max 2 hero CTAs | `40×40` mouse / `48×48` TV |
| **32:9 Super-Ultrawide** | Dual-wide desktop displays (`5120×1440`) | Rail + centered `2000px` theater stage; side wings remain ambient canvas (no orphaned buttons) | `max(80px, 6vw) × 40px` | 8 cards / rail | `40×40` mouse |
| **16:10 Laptop / Desktop** | MacBook, Surface, Linux laptops (`1280×800`, `1440×900`, `1920×1200`) | Fixed `272px` left rail (`zoom: 1`) | `24px × 16px` | 5–6 cards / rail | `36×36` mouse / `44×44` hybrid touch |
| **4:3 Legacy / Tablet Landscape** | Older TVs (`1024×768`), iPad landscape (`1024×768`), HbbTV fallback | Collapsible `68px` icon rail (auto-expands on focus/tap) | `max(48px, 5vw) × 36px` | 4 cards / rail, hero CTAs stacked if `<900px` | `44×44` touch / `48×48` TV |
| **3:2 / Foldable Open** | Surface, Pixel Fold / Galaxy Fold inner (`~960×840`) | `68px` icon rail + 2-column modal boards | `20px × 16px` | 4 cards / rail | `44×44` touch |
| **9:16 / 19.5:9 Mobile** | Phones (`360×800`, `390×844`, `430×932`) | Sticky `61px` top bar + fixed bottom tab bar (`5` tabs) + bottom-sheet Filters | `16px × env(safe-area-inset-top/bottom)` | 2.2 cards visible / rail (horizontal snap) | `44×44` minimum (`48×48` FAB & primary CTAs) |

---

## 3. Live Project Button Inventory (`1,701` static in `index.html` + `4` in `remote.html`)

Verified directly against rendered DOM (excluding `<style>` and `<script>`):

- **Total static `<button>` elements in `index.html`**: `1,701`
  - **Per-card info triggers** (`.ht-info-btn`): `1,546` (1 per card across rails)
  - **Platform/OTT filter chips** (`.ht-chip`): `60`
  - **Horizontal rail scroll paddles** (`.ht-paddle`): `28`
  - **View-all rail header cards** (`.ht-viewall-card`): `26`
  - **Quick-search chips** (`.ht-quick-search`): `15`
  - **Genre bar pills** (`.ht-genre-pill`): `12`
  - **Monthly calendar tabs** (`.ht-month-tab`): `12`
  - **Mood pills** (`.ht-mood-pill`): `11`
  - **Plus-modal tabs** (`.ht-plus-tab`): `6`
  - **Mobile bottom tabs** (`.ht-bottom-tab`): `5`
  - **Named action / shell buttons (39 unique IDs)** — grouped below into Priority Tiers.
- **Total `<button>` elements in `remote.html`**: `4` (`connect-btn`, `mic-btn`, `send-btn`, `disconnect-btn`).

---

## 4. Four-Tier Button Hierarchy & Placement Contract

Every button MUST belong to exactly **one** tier. Never place two Tier-1 buttons competing side-by-side unless one is `Play` and the other is `Details`.

| Tier | Role | Visual Token | Exact Controls (IDs / Classes) | Placement Rule Across Devices |
|---|---|---|---|---|
| **Tier 1 · Primary Action** | Immediate playback or commit | `--accent-cinema` (`#e66c49`) fill, `--ink-on-accent` (`#120d0b`) | Hero Play (primary link), `#ht-likes-save`, `#ht-taste-start`, `#send-btn`, `#mic-btn` (Remote) | **Above fold, first focus stop**. On Mobile: bottom-right thumb arc or full-width modal footer. On TV: first `OK` press activates immediately. |
| **Tier 2 · Core Navigation & Discovery** | Switch context, filter, search, voice, phone pair | `--bg-card` (`#1b1916`) surface, subtle border, `--focus-ring` (`#f2d08a`) on focus | `#ht-search-trigger`, `#ht-voice-btn`, `#ht-phone-btn`, `#ht-dice-btn`, `#ht-easy-toggle`, `#ht-tab-home/moods/filters/library/remote`, `.ht-mood-pill`, `.ht-genre-pill`, `.ht-month-tab`, `.ht-chip`, `#ht-hero-more-btn`, `#ht-pick-likes`, `#ht-taste-home-tune`, `#ht-month-viewall-btn` | **TV/Desktop**: Left rail grouped into 3 clear bands (`Find` → `Moods` → `Tools`). **Tablet**: Icon-only `68px` rail expanding on tap/focus. **Mobile**: Top bar (`Filters` toggle) + 5-tab bottom bar + bottom-sheet drawer. **Never put horizontal filter rows floating over the hero poster.** |
| **Tier 3 · Contextual Card & Modal Actions** | Inspect, rate, reset, scroll rails | Ghost outline or icon circle with expanded hit box | `.ht-info-btn`, `.ht-paddle`, `.ht-viewall-card`, `.ht-quick-search`, `#ht-plus-fab`, `#ht-plus-tab` (`6`), `#ht-plus-export-btn`, `#ht-plus-import-csv-btn`, `#ht-plus-migrate-btn`, `#ht-taste-home-reset-filters`, `#ht-global-reset-filters`, `#ht-showcase-reset`, `#ht-month-search-clear`, `#ht-pair-shuffle`, `#ht-scroll-top` | **Paddles (`.ht-paddle`)**: Hidden on touch-only Mobile (swipe instead); shown on Mouse/Laptop/Ultrawide; never intercept D-pad `Left`/`Right` at rail ends (Samsung UX Checklist §1.3). **FAB (`#ht-plus-fab`)**: TV `68×68px` (`right: 32px; bottom: 32px`), Desktop `44×44px`, Mobile `48×48px` at `bottom: 76px` above `#ht-bottom-nav`. |
| **Tier 4 · Dismiss, Close & Destructive** | Escape overlays, clear history, disconnect | Muted ghost button; destructive requires confirmation or undo | `#ht-nav-close`, `#ht-search-close`, `#ht-likes-close`, `#ht-likes-cancel`, `#ht-pair-close`, `#ht-plus-close`, `#ht-viewall-close`, `#ht-voice-btn-overlay`, `#ht-phone-btn-overlay`, `#ht-taste-skip`, `#reset-ignored`, `#restore-watched`, `#disconnect-btn` | **Always top-right of modal/sheet** (plus hardware `Back` / `Escape` parity). Destructive actions (`#reset-ignored`, `Delete profile`) stay isolated at bottom of Library/Profile views — never adjacent to Tier-1 Play or Save. |

---

## 5. Button Budgets & Anti-Clutter Rules (Per Viewport)

| Surface | Maximum Visible Buttons in One Focus Group | Max Cards/Controls Per Row | Rule When Exceeded |
|---|---|---|---|
| **Smart TV Hero** | `2` (`Play`, `More info`) | `1` horizontal pair | Move secondary actions into Movie Modal |
| **Smart TV Left Rail** | `3` grouped sections (`Find`, `Moods`, `Tools`) | Single vertical column (no 2-col tiny icons!) | Collapse overflow into `#ht-plus-modal` or drawer |
| **Mobile Sticky Top Bar** | `3` (`Brand`, `Language`, `Filters`) | `1` row (`61px` height) | Push Voice, Remote, Search, Profile into bottom bar / drawer |
| **Mobile Bottom Tab Bar** | `5` (`Home`, `Moods`, `Filters`, `Library`, `Remote`) | `5` equal columns (`min-height: 56px`) | Never add a 6th tab — group inside existing tabs |
| **Movie Modal Action Row** | `3` primary (`Play`, `Trailer`, `Watched`) + rating strip | Wrap cleanly on `<= 680px` to 2-col grid | Keep `Not for me` visually separated |
| **Phone Remote (`remote.html`)** | `1` dominant mic CTA (`>= 88×88px`), `2` utility (`Connect`, `Send`), `1` muted (`Disconnect`) | Single vertical thumb stack | Zero secondary menus on Remote |

---

## 6. Focus Ring, D-Pad & Thumb-Zone Engineering Rules

1. **Focus Indicator (TV & Keyboard)**: Every focusable control shows a `4px` outer `--focus-ring` (`#f2d08a`, `12.63:1` contrast) + `2px` inner dark rim (zero GPU `box-shadow` blur or `backdrop-filter: blur`). Focused cards lift `translate3d(0, -3px, 0)` only — leave `>= 12px` clearance inside the overscan safe area so focused scale/lift never clips.
2. **Strict Grid D-Pad Routing (Android TV / Tizen / webOS / Fire TV)**:
   - `ArrowLeft` / `ArrowRight` move within one row or enter/exit the left rail.
   - `ArrowUp` / `ArrowDown` jump across aligned rows preserving column index.
   - **No diagonal traps**: Never place floating buttons inside the gap between two horizontal rails.
   - **Back / Escape 3-tier contract**: (1) close open modal/sheet/drawer → (2) jump to top menu with toast → (3) allow OS back/exit.
   - **Focus recovery**: Rating, marking watched, or hiding a card MUST restore focus to the next visible card in the **same rail** (never teleporting to page header).
3. **Mobile Thumb-Zone Contract (`390×844` & `360×800`)**:
   - Frequent actions (`Home`, `Moods`, `Filters`, `Library`, `Remote`, `+` FAB, primary modal CTAs) sit in the **bottom 45%** of the screen.
   - Read-only branding and rare destructive resets sit in the **top 20%**.
   - Minimum `scroll-padding-bottom: calc(80px + env(safe-area-inset-bottom))` guarantees WCAG `2.4.11 Focus Not Obscured` above `#ht-bottom-nav`.
4. **Hit-Box Extension Without Visual Bloat**:
   - Compact icon buttons (`.ht-info-btn`, close `×`, rating stars) keep sleek visible icons (`20–24px`) while guaranteeing `44×44px` minimum clickable/tappable area on touch screens (`48×48px` on TV, `24×24px` minimum on desktop mouse per WCAG 2.5.8).

---

## 7. Ecosystem-Specific Adaptation Rules

| Ecosystem | Unique Quirk | Mandatory Handling |
|---|---|---|
| **Android TV / Fire TV WebView** | Overscan + low-RAM GPU + remote `DPAD_CENTER` (23) / `KEYCODE_ENTER` (66) | `zoom: 0.6667` via `calibrateTvZoom()` (re-measured at `+1.2s`/`+3.2s` and resize); normalize keycodes `13/23/66/160`; `350ms` double-launch guard; no `backdrop-filter: blur` |
| **Samsung Tizen** | Return key (`10009`) + strict seller checklist | Map Return cleanly to 3-tier Back; keep horizontal rail ends clear of stray focusable buttons |
| **LG webOS** | Magic Remote pointer + D-pad hybrid + `20px` safe area | Support both `ht-input-dpad` and `ht-input-pointer` modes dynamically without layout shift |
| **Apple tvOS / Safari TV AirPlay** | `80×60pt` safe zone (`@1x`/`@2x`) + `100dvh` quirks | Honor safe-area tokens; keep full-bleed artwork behind `80px × 60px` inset |
| **Ultrawide Desktop (`21:9` / `32:9`)** | Buttons stranded at extreme left/right edges | Cap readable theater container (`max-width: 1920px–2000px`, centered); keep backdrops full-bleed |
| **iOS / Android Mobile** | Notch/home-bar overlap + software keyboard push | Use `100dvh` + `env(safe-area-inset-*)`; keep bottom-sheet headers sticky with solid `--bg-elevated` background |
