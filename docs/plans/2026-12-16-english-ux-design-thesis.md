# Design Thesis & Cross-Device UX Architecture (2026-12-16)

> **Grounded in:** Netflix Technology Blog (*Bringing Rich Experiences to Memory-Constrained TV Devices*, *System Architectures for Personalization and Recommendation*, *Decision Making at Netflix*), JioHotstar Design & Engineering (*From "Not For Me" to "Hotstar Knows Me": Designing Content Reactions*, *Hotstar X*), MX Player Engineering, Android TV 10-Foot UI Guidelines, Reddit (`r/movies`, `r/MovieSuggestions`), and `docs/RECOMMENDATION_RESEARCH.md` (§1–§6).

---

## 1. Core Thesis

**A household movie hub succeeds when discovery feels like a trusted friend on the couch, not a spreadsheet—and when every device adapts its interaction model to the viewer's distance, input hardware, and memory budget without fragmenting their taste profile.**

Three empirical findings from OTT engineering blogs and user research drive this architecture:

1. **Enjoyment ≠ Watch Time (JioHotstar "Content Paradox" Thesis)**
   Viewers often finish a mediocre film just to see how it ends. Treating completion or clicks alone as positive affinity poisons future recommendations. Explicit reactions—5★ love, 1–2★ "not for me", and instant visible feedback ("Because you rated…", "Less like…")—create a *Trust-Engagement Loop*: viewers rate when they immediately see the shelf re-rank around their taste.
2. **Graceful Degradation by Device Class (Netflix Gibbon / TVUI Thesis)**
   Smart TVs range from high-end boxes to memory- and CPU-constrained panels (comparable to older mobile chipsets). Shipping one responsive web bundle works only when heavy visual effects (GPU blurs, parallax, backdrop auto-play) degrade cleanly on TV, focus traversal is deterministic (single active element, zero hover-only affordances), and critical controls stay inside the 5% overscan safe zone.
3. **Bounded Daily Freshness Over Churn (Taste-Home Banding Thesis)**
   Viewers complain when a home shelf looks frozen for weeks, *and* complain when random shuffling buries their 5★ matches under weak filler. Clamping daily rotation (`tasteDailyHash`) inside a narrow relevance band (`bandWidth = 0.15`) gives a fresh **Daily edit** at IST midnight while guaranteeing high-affinity matches and steer-aways always hold.

---

## 2. Cross-Device Interaction Matrix (TV-First, Universal Fit)

| Dimension | Smart TV (10-Foot Primary, `1280×720` / `1920×1080`) | Laptop / Desktop (`1280×800+`) | Tablet (`768×1024` / `1024×768`) | Mobile (`390×844`) |
|---|---|---|---|---|
| **Viewing Distance** | ~3m (10 ft) | ~0.6m (2 ft) | ~0.4m | ~0.3m |
| **Input Model** | D-pad (`ArrowUp/Down/Left/Right`, `OK/Enter/DPAD_CENTER`, `Back`), number keys `1–9`, Voice/Phone mic | Mouse + keyboard + trackpad hover/click | Touch tap/swipe + optional keyboard | One-thumb touch tap/swipe |
| **Focus & Affordance** | Single active focus ring (`4px` gold + `2px` inner rim), zero hover-only actions, bottom helper dock inside 5% overscan | Pointer hover + keyboard focus parity | ≥44px touch targets, no hover-gated actions | ≥44–48px touch targets, zero horizontal page overflow |
| **Layout & Density** | Horizontal rails (`LazyRow`-style glide scroll), 5 cards + peek, spotlight backdrop, concise 1-line reasons | Multi-card rails + full modal + filter chips | Adaptive 2–4 card viewports, touch-scrollable rails | Vertical stack + horizontal swipe rails, compact spotlight |
| **Text Entry** | Avoid on-screen typing; Voice (`RecognizerIntent`) + QR Phone Remote (`remote.html`) | Direct search input (`/` or click) | Touch keyboard + search input | Touch keyboard + quick mood/genre chips |
| **Performance Guard** | Zero `backdrop-filter` blur on TV cards, calibrated CSS zoom (`calibrateTvZoom`), 60fps `rAF` glide | Full transitions | Smooth touch momentum | Lightweight images (`w342` posters), minimal reflow |

---

## 3. English Catalog, Feel-Good Romance & Data Hygiene Thesis

### Problem Identified
- English recommendations lacked iconic 2000s+ feel-good/nostalgic romance anchors (*Definitely, Maybe* [2008], *The Girl Next Door* [2004], *A Lot Like Love* [2005], *Music and Lyrics* [2007], *Just Like Heaven* [2005], *Chasing Liberty* [2004], *Win a Date with Tad Hamilton!* [2004], *Nick and Norah's Infinite Playlist* [2008], *She's Out of My League* [2010]).
- Older pre-2000 English catalog entries could leak into English discovery rails and category pools when the user wants modern (2000+) English picks.

### Data Pipeline Architecture (Outlier Detection → Segregation → Model Fitting)
1. **Outlier Detection (`recommender.py` / `genre_expansion.py`)**:
   - Reject titles with missing/malformed `release_date`, implausible `vote_average` on tiny vote counts (handled via Bayesian shrinkage `m=55` toward `6.6`), or `release_year < 2000` for English (`lang_code == "en"`).
   - Reject Reddit/web-scraped "troll" picks whose TMDB `genre_ids` or `original_language` fail the hard category/language gate.
2. **Strict Language & Dub Segregation (`telugu_classifier.py` / `generate_feed.py`)**:
   - Keep `te` (Telugu originals), `hi` (Hindi), and `en` (English, `>= 2000`) strictly partitioned by `original_language` + `is_dub` checks so dubbed imports never masquerade as Telugu originals, and pre-2000 English titles are excluded from English rails and `genre_expansion`.
3. **Model Fitting & Evaluation**:
   - Fit and audit `telugu_classifier.py` (NLI teacher + TF-IDF/Bernoulli-NB student + lexicon rules) and `recommender.py` (`is_hidden_gem`, `freshness_score`, `diverse_pick`, `rank_rail`) across all 11 selectable genres for both English and Telugu, gated in CI by `tools/audit_classifier.py` and `pytest`.

---

## 4. CI/CD & Daily Refresh Alignment

1. **Unify UI Test Discovery**: Tag Playwright suites (including `tests/test_search.py`, which was previously skipped/unlisted) with `@pytest.mark.ui` so `ui-tests.yml` runs *every* browser test and `ci.yml` / `weekly-update.yml` run *every* unit test without 3-way `--ignore` drift.
2. **IST Midnight Alignment**: Run `weekly-update.yml` daily refresh at `30 18 * * *` (00:00 IST) instead of `0 18 * * *` (23:30 IST) so server catalog updates and client `tasteDailyKey()` rollover align on the same IST day.
3. **Release Gates**: Gate `weekly-update.yml` and `pages-smoke.yml` on English `>= 2000` compliance, feel-good romance/hidden-gem presence, classifier accuracy, and live Playwright verification.

---

## 5. India "Where to Watch" & Metadata UX Thesis (Agent Reach: JustWatch IN & Plex Discover)

- **Three-Bucket India Availability (`Stream` / `Free` / `Rent / Buy`)**: Following JustWatch India's grouping across ~20 Indian services, `extract_india_provider_details` in `generate_feed.py` resolves `flatrate`, `free`/`ads`, and `rent`/`buy` buckets across 13 India platforms (`Netflix`, `Amazon Prime Video` incl. Amazon Video, `JioHotstar`, `aha`, `SonyLIV`, `ZEE5`, `Sun NXT`, `ETV Win`, `Apple TV`, `Lionsgate Play`, `MUBI`, `Vi Movies & TV`, `YouTube`).
- **Complete Title Details in One Modal (Plex Discover pattern)**: Every title embeds `platforms`, `ott_access` (`Stream`, `Free`, `Rent / Buy`), direct/fallback `actions`, `director`, and top-4 `cast` from TMDB `/watch/providers` (`IN`) and `/credits`, rendered in `#ht-modal-sub` (`India OTT: …`) and `#ht-modal-credits` (`Director: … | Cast: …`) without cluttering 10-foot TV cards.
- **No Dead Filter Pills**: Header OTT filter pills (`[data-filter-plat]`) render only platforms carried by visible Telugu rails so the default view never filters to an empty grid, while all 13 platforms render brand icons and launch buttons inside cards and modals.
