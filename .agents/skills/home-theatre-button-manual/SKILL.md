---
name: home-theatre-button-manual
description: Use when adding, moving, resizing, or reviewing any button, pill, chip, tab, modal action, or responsive breakpoint in Home Theatre AI across Smart TV, desktop, ultrawide, tablet, mobile, or Phone Remote.
---

# Home Theatre AI — Button Placement & Multi-Ratio Skill

**Core principle:** Every button obeys one priority tier, one safe-area rule, and one input-appropriate target size across every screen ratio and TV ecosystem.

Reference manual: [docs/BUTTON_PLACEMENT_MANUAL.md](../../../docs/BUTTON_PLACEMENT_MANUAL.md) · Tokens: [docs/DESIGN_THESIS.md](../../../docs/DESIGN_THESIS.md).

## Quick Reference: Button Tiers

| Tier | Token | Allowed Controls | Placement Rule |
|---|---|---|---|
| **1 · Primary** | `--accent-cinema` (`#e66c49`) | Hero Play, Save, Start, Remote Send/Mic | First focus stop above fold; bottom thumb arc on mobile |
| **2 · Core Nav & Filter** | `--bg-card` (`#1b1916`) | Search, Voice, Phone, Moods, Genres, OTT chips, Tabs | Left rail (`Find` → `Moods` → `Tools`) on TV/Desktop; `68px` rail on Tablet; top bar + 5 bottom tabs + sheet on Mobile |
| **3 · Contextual** | Ghost / icon circle | Info, Paddles, View All, Quick Search, `+` FAB, Reset filters | Paddles hidden on touch mobile; never float buttons between horizontal rails |
| **4 · Dismiss / Destructive** | Muted ghost | Close `×`, Skip, Reset ignored, Delete profile, Disconnect | Top-right of modal/sheet (+ `Back`/`Escape`); destructive isolated at bottom |

## Target Size & Safe-Area Table

| Viewport / Ecosystem | Min Button Size | Safe-Area Inset |
|---|---|---|
| **Smart TV (`16:9` 720p/1080p/4K)** | `48×48` logical (`62px` Easy Mode) | `80px × 60px` at 1080p (`64px × 36px` at 720p) |
| **Ultrawide (`21:9` / `32:9`)** | `40×40` mouse (`48×48` TV) | Center stage capped `1920–2000px`; backdrops bleed |
| **Laptop (`16:10` / `16:9`)** | `24×24` min (WCAG 2.5.8), `36×36` preferred | `24px × 16px` |
| **Tablet / Legacy (`4:3` / `3:2`)** | `44×44` touch / `48×48` TV | `max(48px, 5vw) × 36px` (HbbTV safe) |
| **Mobile (`9:16` / `19.5:9`)** | `44×44` min (`48×48` FAB) | `16px × env(safe-area-inset-top/bottom)` |
| **Phone Remote (`remote.html`)** | `88×88` Mic CTA, `44×44` others | Single vertical thumb stack |

## Common Mistakes (Never Do These)

1. **Never use `padding: 5%` on TV screens** — CSS percentage padding resolves against width and over-pads top/bottom on 16:9 and 21:9. Use `vw` for sides, `vh`/`dvh` for top/bottom, or explicit pixel tokens.
2. **Never add `backdrop-filter: blur`** on headers, drawers, bottom navs, or modals (drops Smart TV WebView frame rates).
3. **Never put more than 2 CTAs in the Hero** or **more than 5 tabs in Mobile `#ht-bottom-nav`**.
4. **Never place a destructive button next to Play or Save** without separation and undo/confirmation.
5. **Never skip `#f2d08a` focus ring clearance** — allow `>= 12px` inside overscan safe edges so `translate3d(0, -3px, 0)` + `4px` outline never clips.
6. **Never drop focus to the page header** after rating, watching, or hiding a card — restore focus to the next visible card in the **same rail**.

## Pre-Finish Verification Checklist

- [ ] Rebuilt `index.html` with `HT_RENDER_ONLY=1 python generate_feed.py` (when `generate_feed.py` changed).
- [ ] Playwright check: `scrollWidth <= innerWidth + 1` and zero `pageerror` at `1280×720`, `1440×900`, `768×1024`, `390×844` (plus `2560×1080` and `1024×768` for multi-ratio edits).
- [ ] Every visible touch button `>= 44×44px` on mobile/tablet; `backdropFilter === 'none'`.
- [ ] Rating/filtering/closing modal preserves D-pad focus and updates `#rail-taste_home`.
