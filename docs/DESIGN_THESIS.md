# Home Theatre AI — Multi-Device Design Thesis & Manual

A single-source design manual for **Home Theatre AI** across **Smart TV (10-foot)**, **Laptop / Desktop**, **Tablet**, **Mobile**, and **Phone Remote** ecosystems. Built on the **Matinee Charcoal & Vermilion** token system, **Netflix × Criterion** editorial composition, and **Neon (Lakebase Postgres 17) + FastAPI** multi-profile architecture.

> For the complete **1,701-button inventory**, **4-tier placement contract**, **multi-ratio viewport matrix** (`16:9`, `21:9`, `32:9`, `16:10`, `4:3`, `3:2`, `9:16`), and **TV overscan rules**, see [BUTTON_PLACEMENT_MANUAL.md](BUTTON_PLACEMENT_MANUAL.md) (implemented via [2026-12-21-cross-device-button-manual.md](superpowers/plans/2026-12-21-cross-device-button-manual.md)).

---

## 1. Core Design Thesis

1. **One Identity, Four Ergonomics** — Color, typography, hierarchy, and taste logic stay identical across every screen. Only **navigation chrome**, **card density**, **touch/focus target size**, and **viewing distance scale** adapt per device.
2. **Cinema Quiet, Never Neon Slop** — Warm espresso neutrals (`#0e0d0b`–`#25221d`) keep posters dominant and prevent eye strain in dark rooms. One signature accent (**Cinema Vermilion `#e66c49`**) drives primary action; **Rating Brass (`#c9a461`)** marks star scores; **Match Moss (`#63b58b`)** marks personal match affinity and live sync.
3. **10-Foot GPU Discipline** — Zero `backdrop-filter: blur` on headers, rails, bottom navs, or modals. Smart TV WebViews stay smooth at 60 fps during 4-direction D-pad glides.
4. **Honest Signals & Editorial Calm** — Every recommendation explains *why* it appears (`Because you rated X 5★`, `Like Y`). Every counter uses `tabular-nums`. Every user string renders via safe `textContent` escaping.
5. **Primary First, Infinite Profiles** — **Anjani** (`primary`) is always first and protected against deletion (enforced in UI, FastAPI `409 Conflict`, and Postgres `prevent_primary_delete()` trigger). Other viewers join via the **`+ Add Profile`** action with isolated ratings, likes, dislikes, watchlist, recommendations, and custom add-on info.

---

## 2. Color & Token System (`Matinee Charcoal & Vermilion`)

| Role | Token | Hex | Contrast / Usage |
|---|---|---|---|
| Deep Void | `--bg-deep` | `#0e0d0b` | Outer shell, deep scrim backing |
| Canvas | `--bg-canvas` | `#131210` | Main page background |
| Elevated Surface | `--bg-elevated` | `#181613` | Left rail, top bar, modals, sheets |
| Card Surface | `--bg-card` | `#1b1916` | Movie cards, profile tiles, KPI cells |
| Card Hover / Focus | `--bg-card-hover` | `#25221d` | Active hover/pressed surface |
| Primary Ink | `--ink-primary` | `#f0ebe1` | `15.76:1` on canvas — headings, titles |
| Secondary Ink | `--ink-secondary` | `#b5ada0` | `8.42:1` on canvas — descriptions, metadata |
| Muted Ink | `--ink-muted` | `#8f877b` | `5.28:1` on canvas / `4.94:1` on card — labels |
| On-Accent Ink | `--ink-on-accent` | `#120d0b` | `6.07:1` on `#e66c49` — button/avatar text |
| Cinema Vermilion | `--accent-cinema` | `#e66c49` | `5.89:1` on canvas — primary CTAs, active tabs |
| Rating Brass | `--accent-gold` | `#c9a461` | `7.49:1` on canvas — star rating pills |
| Match Moss | `--accent-match` | `#63b58b` | `7.11:1` on canvas — match %, live sync, liked |
| Focus Ring | `--focus-ring` / `--key-gold` | `#f2d08a` | `12.63:1` on canvas — keyboard & 10-foot D-pad focus |

---

## 3. Spatial Grid, Radii & Motion

- **Base Rhythm**: Strict `4px` / `8dp` spacing scale (`4`, `8`, `12`, `16`, `20`, `24`, `32`).
- **Radii**: `--radius-sm: 4px` (badges), `--radius-md: 8px` (buttons, inputs, KPI cells, pills), `--radius-lg: 12px` (modals, FAB, poster shells).
- **Motion**: Crisp `150ms` transitions (`ease-standard`). Card focus uses subtle `translate3d(0, -3px, 0)` (no jarring zoom jumps). Respects `prefers-reduced-motion: reduce` by disabling animations/transitions.
- **No Glass Blurs**: Solid `--bg-elevated` surfaces replace translucent blurred backdrops across all devices.

---

## 4. Device-by-Device Layout Blueprint

| Axis | Smart TV (10-foot) | Laptop / Desktop | Tablet | Mobile |
|---|---|---|---|---|
| **Viewport / Scale** | `1280×720` (`zoom: 0.6667` via `calibrateTvZoom`) | `1440×900` / `1280×800` (`zoom: 1`) | `768×1024` (`15.5px` base) | `390×844` (`100dvh`, safe-area inset) |
| **Navigation Chrome** | Fixed `304px` left rail + bottom-right helper dock | Fixed `272px` left rail | `68px` icon-only expandable left rail | `61px` sticky top bar + fixed bottom tab bar (`Home`, `Moods`, `Filters`, `Library`, `Remote`) |
| **Card Geometry** | 6 full cards + OTT chips above fold | Full multi-card horizontal rails | Compact `192px`-wide cards | Snap-friendly horizontal rails, `44px+` controls |
| **Profile Switcher** | Left-rail rounded-square monogram pills + `+ Add Profile` | Left-rail + wide `780px` Profile Studio modal | Expandable rail + responsive modal | Drawer/Profile tab, 3×2 KPI grid, 1-col boards |
| **Modal Layout** | Full-contrast elevated dialog, D-pad `Escape`/Back | `min(780px, 100%)`, 6-up KPI strip, 2-col boards | 2-col boards, 6-up/3×2 KPI strip | `100%` width, 3×2 KPI strip (`For You` label avoids clipping), 1-col boards |
| **Primary Input** | IR D-pad (`Up/Down/Left/Right/OK/Back`), number keys `1–9`, Voice, Phone Remote | Mouse, trackpad, keyboard arrows, `Escape` | Touch (`44px+` targets), optional keyboard | Single-thumb touch (`44px+` targets), bottom-sheet Filters |
| **FAB (`+`) Size** | `68×68px` (`right: 32px; bottom: 32px`) | `44×44px` (`right: 20px; bottom: 20px`) | `44×44px` | `48×48px` above fixed bottom nav (`bottom: 76px`) |

---

## 5. Multi-Profile Studio Specification

Every profile renders identically across devices using safe DOM text insertion (`textContent`):

1. **Switcher Row**: `32×32` rounded-square monogram avatars with `2px` vermilion active border. **Anjani** is always slot #1 (`isPrimary: true`). Trailing dashed **`+ Add Profile`** button opens the creation form (`Name`, `Bio`, `Favorite genres`, `Languages`).
2. **Profile Hero Banner**: `52×52` monogram badge, display name, `Primary` badge (for Anjani only), `Neon API connected` / `Local storage` status badge, bio, and favorite genre chips. Non-primary profiles show `Delete profile`.
3. **6-Up KPI Strip (`tabular-nums`)**: `Ratings` · `Likes` · `Dislikes` · `For You` · `Watchlist` · `Watched`.
4. **Personalization Progress Bar**: `views / 500`, `labeled`, and `dislikes / 50` toward the next recommender stage.
5. **Two-Column Editorial Boards** (1 column on `<= 680px`):
   - **Movies Liked** (moss `Liked` pill)
   - **All Ratings** (brass `N★` pill, sorted highest first)
   - **Recommendations** (full-width card, moss `% · reason`)
   - **Movies Disliked** (explicit skips + `1–2★` low ratings)
   - **Watchlist** (`Saved` items)
6. **Add-on: Store Your Information**: Bio, favorite genres, personal notes, plus dynamic custom key/value add-on entries (e.g., `Fav Director: S. S. Rajamouli`) synced per profile.

---

## 6. Cross-Ecosystem Input & Accessibility Manual

- **Keyboard & TV D-Pad**: `Tab` / `Arrow` navigation never traps focus; `.ht-skip-link` jumps straight to `#ht-main`. Focused controls ALWAYS display the `2px` `#f2d08a` ring (`12.63:1`). `Escape` / Android `Back` closes modals and drawers before scrolling up.
- **Touch Ergonomics**: Every interactive button, chip, tab, and pill targets `min-height: 44px` on touch viewports with `touch-action: manipulation`.
- **Screen Readers & Contrast**: All text meets WCAG 2.2 AA (`>= 4.94:1` even on muted card captions). Dynamic count banners expose `role="status" aria-atomic="true"`. Modals use `role="dialog" aria-modal="true" aria-labelledby`.
- **Reduced Motion**: `@media (prefers-reduced-motion: reduce)` halts transitions and micro-lifts immediately.
- **Phone Remote Companion (`remote.html`)**: Mirrors the exact same `Matinee Charcoal & Vermilion` tokens, `0 FAIL / 0 REFLEX / 0 WARN` sloplint score, and pairs via 4-digit code to send voice/keyboard queries to any TV WebView.

---

## 7. Backend & Data Architecture Summary

- **Database**: **Neon Lakebase Postgres 17** (`home-theatre-ai` / `winter-scene-97280118`, `pgvector` exact scan, 11 base tables + 2 views, `uq_profiles_single_primary` + `prevent_primary_delete()` protecting **Anjani**).
- **API**: **FastAPI** (`backend/main.py`, 28 OpenAPI operations under `/health` and `/api/v1/*`, optional `HT_API_TOKEN` Bearer auth, `CORS` allowlist, idempotent `/api/v1/events/batch`, plus `/recommendations/generate` and `/concierge`).
- **Offline-First Sync**: Browser uses `ProfileStore` (`localStorage`) immediately with zero latency; `SyncAdapter` flushes queued events to `HT_NEON_CONFIG.apiBaseUrl` when configured. Zero database credentials ever ship to client JavaScript.

---

## 8. QA Checklist Before Any UI Change

- [ ] No hardcoded off-token hexes where a CSS variable exists.
- [ ] Zero `backdrop-filter: blur` introduced on Smart TV or overlay surfaces.
- [ ] All touch targets `>= 44×44px` on Mobile/Tablet; focus ring `#f2d08a` visible on TV/Desktop.
- [ ] `overflowX === false` and zero `pageerror`s at `1280×720` (TV), `1440×900` (Laptop), `768×1024` (Tablet), and `390×844` (Mobile).
- [ ] KPI labels & board titles never clip or wrap awkwardly on `390×844`.
- [ ] `Anjani` remains first (`is_primary = true`), and non-primary profiles isolate ratings/likes/dislikes/add-ons cleanly.
- [ ] `python -m pytest tests/test_plus_data_ui.py tests/test_profile_store_migration.py tests/test_sync_and_impressions.py tests/test_fastapi_backend.py -v` passes.
