# Agent Reach Research Plan & Recommendation System Upgrade Report

## 0. v3.3 "Every-Age One-Press" Button & Navigation Upgrade (2026-12-01)

Research re-run via agent-reach (public web/Exa+Jina, GitHub search; no authenticated
channels) across Android TV Developers (design-for-tv, focus-system, components/buttons,
RecognizerIntent, navigation-on-tv), Apple tvOS HIG, Netflix TechBlog, BBC GEL TV &
Focus, Smashing Magazine "Designing For TV" (Sep 2025), YouTube TV Engineering, Mercury
nav survey, Ofcom UK inclusivity study, DTG U-Book 4.0, GitHub spatial-nav libraries
(Norigin, js-spatial-navigation, WICG/spatial-navigation), and Reddit (r/AndroidTV,
r/ShieldAndroidTV, r/accessibility, r/dementia).

### 7 defects → v3.3 fixes (all shipped in `generate_feed.py` + `MainActivity.java`)

| # | Defect (codebase) | Source-driven fix |
|---|---|---|
| 1 | Modal ArrowRight teleported to the last "More like this" card; ArrowLeft jumped to items[0] | **2D visual-row modal navigation**: rows grouped by measured top; L/R steps within a row, U/D between rows, Left at Row 0 scrolls the panel to the top (BBC GEL focus order rule) |
| 2 | Only Enter mapped; Select/Accept/Space/DPAD_CENTER, Play-Pause, Search, Ch±, 1-9 dropped; held OK double-fired | **Key normalizer** (keys 13/23/66/160 + Space), `e.repeat` guard, 350ms double-launch guard; Play/Pause = 1-tap direct OTT launch; Search opens the overlay; Ch± = rail jump; 1-9 = mood shortcuts, 0 = top (Ofcom: trick keys + number keys are the top remote patterns for older viewers) |
| 3 | Monthly search unreachable by D-pad; no voice input; D-pad typing is the #1 pain point | Monthly search + Clear wrapped in `data-tv-row="controls"`, ArrowRight at input end → Clear; 1-tap quick-search chips (Comedy/Family/Thriller/Action/2000s/Netflix/Prime/ZEE5); native `RecognizerIntent` voice search via `HTAndroidBridge.startVoiceSearch()` → `window.htOnVoiceResult()` (Ofcom: voice 60% unprompted success vs <25% menus) |
| 4 | 24+ ungrouped pills spilled off-screen; Back 6 rails down exited the app | Function grouping with `.ht-filter-sep` divider; OTT brand logos stamped on filter pills; Restore Watched renamed "My Library · Restore"; overflow edge-fades only when a row actually overflows; **3-tier Smart Back** (overlay → top menu + "Back again to exit" → background app) |
| 5 | Focus dropped to `document.body` after mark-watched/filter changes; lost after returning from an OTT app | `recoverFocus()` appended to `applyFilters()`; `window.htRestoreFocus()` called from `MainActivity.onResume()` + `visibilitychange` |
| 6 | Flat 3px ring; 3 unfocusable inner buttons per card; <44px pointer targets; no pressed/audio feedback | **3-cue focus**: 4px `#FFD60A` outline + 2px `#07090e` inner rim + elevation (zero GPU blur); `.is-tv-pressed`/`.is-edge-bump`; native `playClickSound()`; input-modality tracker `ht-input-dpad` (clean "OK · Open & Play" prompt chip, inner buttons hidden) vs `ht-input-pointer` (≥44px targets, 48px on touch) |
| 7 | Tech jargon + dense AI/social charts; remote hint hid on scroll | **A+ Easy Mode** (`html.ht-easy`, persisted `localStorage("ht_easy_mode")`): ≥62px buttons, 5px ring, larger print, AI/social charts hidden, simplified modal; **live Bottom Remote Helper Dock** ("OK · Open & Play on ZEE5") fixed inside the 5% overscan safe zone, updated on every focusin |

### Mood-pill activation (approved UX decision)
OK on a mood pill lands focus **straight on the first card** of that mood rail
(saves 2 D-pad presses); Back/Up returns via row memory.

### OTT logo sizing (user request)
Card chips 24px, quick-play/modal buttons 26px, modal primary 30px, header filter
pills 26px — all inline SVG (no network fetch, low-RAM safe), scaled ×1.25 in Easy Mode.

---

## 1. User-Benefit Plan (Agent Reach + Scrapling + Astryx Architecture)

Using **Agent Reach** (`Panniantong/Agent-Reach`), **Scrapling** (`D4Vinci/Scrapling`), and **Astryx** (`meta/astryx`) design principles, we audited developer forums (Hacker News RecSys discussions, Android TV D-pad spatial navigation guides, WebView ScrollView issue trackers) alongside Telugu cinema communities across **Reddit** (`r/tollywood`, `r/MoviesTelugu`), **X** (`#Tollywood`, `#TeluguOTT`), and **Instagram Reels**.

### Core Goals for Living-Room TV Viewers
1. **Zero-Stutter 60fps TV Remote Navigation**: Replace tall vertical 3-column grids with Netflix-style horizontal poster rails, a velocity-preserving `requestAnimationFrame` lerp scroll engine (`glideScroll`), and deterministic 2D D-pad row memory.
2. **100% Authentic Telugu Cinema ("Netflix, but Purely Telugu")**: Eliminate non-Telugu filler and expand India OTT coverage across **Netflix, Amazon Prime Video, JioHotstar, aha, SonyLIV, ZEE5, Sun NXT, and ETV Win**.
3. **Mood-First Couch Discovery**: Let viewers filter or browse dedicated rails by mood—**Comedy**, **Thriller**, **Adventure & Action**, **Feel-Good & Romance**, **Family & Drama**, **Horror & Chills**, and **2000s Golden Classics**.
4. **Complete Monthly Telugu Calendar & Title Selector**: Combine Scrapling's live 12-month Wikipedia Telugu release parser with TMDB & JustWatch India so every monthly release (especially the current month) is listed and selectable via a TV-remote-friendly **Movie Detail Modal**.

---

## 2. Critical Shortcomings Identified & How We Solved Them

| Source Channel | Critical Shortcoming Identified | Architectural Fix Implemented |
| :--- | :--- | :--- |
| **X (`#Tollywood`, `#TeluguOTT`) & `r/tollywood`** | **Star-PR & Day-1 Brigading Bias**: Coordinated fan wars and paid hashtags inflate raw `popularity` and polarize early 10/10 vs 1/10 ratings, burying rooted Telugu stories (*35 Chinna Katha Kaadhu*, *Balagam*, *Masooda*, *Garividi Lakshmi*). | **Bayesian Shrinkage (`m=55` prior) + Anti-PR Cap**: Dampens low-vote 10/10 outliers and caps raw popularity spikes unless backed by sustained community word-of-mouth. |
| **Instagram Reels & Hacker News RecSys** | **Quality vs. Rewatchability / Mood Blindness ("Friday Night Problem")**: Single scores treat heavy tragedies identically to comfort comedies; Instagram Reels proves Telugu comedy & song rewatchability (*Athadu*, *Manmadhudu*, *Venky*, *Ee Nagaraniki Emaindi*) is an independent axis. | **Orthogonal Telugu Mood Rails + IG Rewatch Index**: Explicit mood classification (`comedy`, `thriller`, `adventure`, `romance`, `family`, `horror`, `classics_2000s`) plus per-title Instagram Reels rewatch scoring. |
| **RecSys Developer Forums & TMDB** | **Cold-Start Blindness on Monthly New Releases**: Brand-new monthly releases have `<15` votes for weeks, causing standard `vote_count.gte` filters to drop current-month theatrical and fresh OTT titles. | **Scrapling + TMDB Hybrid Monthly Pipeline**: Scrapes all 12 months of `List_of_Telugu_films_of_2026` via `Scrapling` and merges with TMDB + JustWatch without vote-count penalties. |
| **`r/MoviesTelugu` & Indian OTT Catalogs** | **OTT Fragmentation & 2000s Vault Gaps**: Iconic 2000–2009 Telugu hits (*Nuvvu Naaku Nachav*, *Okkadu*, *Pokiri*, *Bommarillu*, *Anand*, *Godavari*, *Magadheera*) are split across JioHotstar, Prime, aha, Sun NXT, ZEE5, and ETV Win. | **8-Platform Provider & Deep-Link Engine + 2000s Classics Vault**: Added ZEE5, Sun NXT, and ETV Win alongside Netflix, Prime Video, JioHotstar, aha, and SonyLIV with direct Android TV deep-links. |
| **Android TV Developer Forums** | **WebView Spatial Navigation Traps & Back-Key Exit**: Tall cards clip posters off-screen on 1080p/4K TVs, D-pad Right jumps across adjacent rows, and pressing TV Back on an overlay exits the app. | **2D `data-tv-row` Spatial Controller + `pushState` Modal Trap**: Locks left/right inside the active rail, remembers column position across vertical rails, enables GPU WebView hardware layers, and binds TV `Back` to close the selected Movie Detail Modal cleanly. |
