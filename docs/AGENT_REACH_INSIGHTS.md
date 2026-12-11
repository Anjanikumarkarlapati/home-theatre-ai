# Agent Reach Research Plan & Recommendation System Upgrade Report

## 0.1 v3.4 Recommendation Upgrade — what Netflix, Prime Video & Amazon MX Player got wrong (2026-12-10)

Research re-run through **Agent Reach** (`agent-reach web search`, Exa backend). The goal was not
to copy a model but to copy the *corrections* those teams published after shipping.

| Platform | What went wrong (published) | Correction they shipped | What this repo now does |
|---|---|---|---|
| **Amazon / Prime Video** | ML trained on the whole catalog learned to recommend **safe bets** — classics with high ratings ("Casablanca", "Breakfast Club") — instead of what a member wants **tonight**. Many AI approaches initially did worse than human curation. ([Variety, 2019](https://variety.com/2019/digital/news/amazon-prime-video-algorithms-1203233844/)) | Train on the full catalog but **apply the knowledge to new titles**, recommending latest releases; reported ~2× improvement over collaborative filtering. | `recommender.freshness_score()` adds a bounded, decaying recency term to `quality_score()`; the daily **Just Added** rail surfaces new titles without letting last month's premiere outrank a true classic forever. |
| **Prime Video** | Offline workflows refreshed home-page personalisation **every 2–3 days**, so the page "often wouldn't reflect a customer's latest viewing history". ([AWS case study](https://aws.amazon.com/solutions/case-studies/prime-video-lambda-case-study/)) | Event-driven near-real-time recomputation after each stream; material improvement across active and least-active segments. | The hub already recomputes the taste profile **on every mark-watched** (`renderLibrary()`), and now weights the most recent library additions higher (`recency` in `tasteProfile()`). The catalog itself refreshes daily at 00:00 IST. |
| **Prime Video page composition** | Multiple carousels themed around offers/content types could repeat the same type next to each other; pure relevance ignored long-term propensity and exploration. ([Amazon Science](https://www.amazon.science/publications/customer-long-term-propensity-driven-prime-video-page-composition)) | Long-term propensity model, UCB bandit for exploration, and a **customised MMR** so neighbouring carousels are not the same offer/content type; +4.6% engagement. | `recommender.diverse_pick()` is a greedy MMR-lite with a hard `max_run=2` cap; every mood rail is re-ordered through it, and the new rail **interleaves** Telugu/Hindi/English instead of stacking one language. |
| **Prime Video ranking rebuild** | Offline metrics were an **unreliable guide** to production impact; label design mattered more than architecture. ([CIKM 2026](https://dl.acm.org/doi/10.1145/3799682.3839265)) | Continuous online A/B measurement; feature store reconstructed serving-time features correctly. | The build keeps a **hold-out** classifier report and `tools/audit_classifier.py` gates every CI build on label F1, seed retention, and the community social-gold fixture; Playwright asserts the rendered experience, not just Python internals. |
| **Amazon MX Player** | Generic, English-only, one-size messaging; home page is where most time is spent, so relevance there decides retention. ([Research NXT](https://researchnxt.com/resources/experts-view/ai-led-personalization/abhishek-joshi), [Forbes, 2025](https://www.forbes.com/sites/swetakaushal/2025/02/12/how-amazon-mx-player-plans-to-use-ai-for-avod-growth/)) | Personalised homepages, **genre-specific rows**, viewing history + engagement signals, and segmentation by language and genre. | The hub keeps language-specific rails and copy (`activeMovieLang`, `syncSectionCopy`), mood/genre rails are classifier-ranked per language, and the daily rail reserves slots per language. |
| **MX Player engagement** | Uniform campaigns and endless scrolling; audiences are multilingual and genre-diverse (e.g. English action originals vs. Korean drama dubbed in the mother tongue). ([CleverTap case study](https://clevertap.com/case-study/mx-player-captivates-indias-diverse-audiences-with-personalized-engagement-driven-by-clevertap/)) | Tailored content genres, language-aware segments, and analysis of 90–180 days of viewing patterns; CTR gains up to 40%. | `tasteProfile()` blends mood + genre + recency; the "Recommended for your taste" subhead now explains the reason in plain language, and every card carries a short `why` ("New this week · 94% match · on aha"). |
| **MX Player social signals** | Personalisation limited to in-app behaviour misses intent expressed on social. | Monitored social posts, comments, likes, and genre preference. | `social_pulse.py` + the new `agent_reach_sources.py` layer merge X/Reddit/Instagram signals; `HT_AGENT_REACH_SNAPSHOT` lets a daily snapshot feed mention counts into ranking without hard-coding a network call. |
| **Netflix** | Row-level relevance alone produced **overspecialisation** — a page of near-duplicates — and cold-start members were poorly served. ([Netflix RecSys paper](https://dl.acm.org/doi/pdf/10.1145/2843948), [PyImageSearch](https://pyimagesearch.com/2023/07/03/netflix-movies-and-series-recommendation-systems/)) | Rows/pages optimised for **relevance *and* diversity**, freshness as a page term, and a taste survey for new members. | `diverse_pick()` caps same-mood runs; `quality_score()` blends Bayesian quality + social + popularity + freshness; the watch-list profile acts as the taste survey. |

**Net effect on this repo:** new titles are discoverable the day they stream, rails stop repeating one
genre, every language has a populated daily row, and the recommendation reason is visible to the viewer.
Tests: `tests/test_recommender.py`, `tests/test_new_arrivals_build.py`, `tests/test_new_arrivals_and_recs.py`.

---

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
