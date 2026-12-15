# Recommendation Experience Upgrade — Agent Reach Research + Implementation Plan

**Status:** Implemented 2026-12-15 — build suite 4 passed, Playwright suite 8 passed, targeted regression suites 59 passed, sloplint unchanged (1 waived real title).
**Date:** 2026-12-15
**Goal:** Make the TV hub feel personal from the first minute and keep explaining every pick: a Continue Watching shelf, a pick-three cold-start prompt, taste-ordered discovery rails, and per-card evidence anchors on the For You rail.

**Research method:** Agent Reach 1.6.1 (`web` channel / Exa search + Jina/Exa reader). `reddit` and `twitter` channels returned `NEED_SETUP` (OpenCLI browser extension not installed), so community posts were gathered through Exa `site:reddit.com` searches instead. Findings and sources live in `docs/RECOMMENDATION_RESEARCH.md` (§6, dated 2026-12-15).

**Architecture:** Single-file app: Python build + embedded client script inside `render_html()` in `generate_feed.py`; built HTML is `index.html`; Android TV WebView shell is unchanged.

**Conventions (match existing repo):**
- Client script lives inside `render_html()` in `generate_feed.py` with `{{` / `}}` f-string escaping.
- Build-level tests call `render_html(feeds, updated_utc=...)` and assert on rendered markup/JS strings.
- Playwright tests load `index.html` from `file://` with TV (1280x720), desktop (1280x800), and mobile (390x844) viewports; no real network calls.
- Client storage keys are versioned `ht_*_v1`; PII is never stored.
- Copy must pass `hallmark/scripts/sloplint.mjs --genre editorial` (baseline: 1 waived FAIL — a real title).
- Commit style: `feat(tv): ...` / `test(tv): ...` / `ci: ...` / `chore: ...`, lowercase.

**Build / verify commands (repo root `C:\Users\anjan\Desktop\TV\home-theatre-ai`):**
- Rebuild from cache: `$env:HT_RENDER_ONLY='1'; python generate_feed.py; Remove-Item Env:HT_RENDER_ONLY`
- Unit: `python -m pytest tests/test_recommendation_experience_build.py tests/test_recommender.py -q`
- Playwright: `python -m pytest tests/test_recommendation_experience.py -q`
- Full gate: `python -m pytest tests -q`
- Sloplint: `node C:\Users\anjan\.agents\skills\hallmark\scripts\sloplint.mjs index.html --genre editorial`

**Existing contracts to preserve:**
- `#section-new_arrivals` remains visible at default filters; first-card locators still find it.
- `#ht-likes-overlay`, `#ht-likes-list`, `#ht-likes-count`, `#ht-likes-save`, `#ht-likes-cancel`, `#ht-likes-close`, `#ht-pick-likes` behave as tested in `tests/test_likes_picker.py`.
- `#rail-for_you` subhead remains `Because you liked …` / `Because you rated …` / `Because you watched …`.
- `#section-my_library` stays hidden until the Library mood pill is chosen.
- All cards still carry the `data-*` attributes `applyFilters()` relies on; dynamic cards use `cardFromCatalog()`.

---

### Task 1: Continue Watching shelf ("titles you opened in an OTT app, not yet marked watched")

**Why (research):** Continue Watching is the top-value row in 2026 streaming UX: Fora Soft's 2026 UX playbook puts it first on Home (48% of viewers say a pinned Continue Watching row would make them keep a subscription; 43% say the same for a watch list); Accedo (2025-11-18) reports 83% of viewers pick from the first three rows; Netflix Tech Blog (2025-03-21) names Continue Watching as a distinct specialized ranker alongside Top Picks.

**Honest limit:** the hub hands playback to external OTT apps, so it cannot know seek position. This shelf records **OTT launches on this TV** (not modal inspections), labels them "Opened on this TV · not marked watched", and removes a title as soon as it is marked watched or "Not for me".

**Files:**
- Modify `generate_feed.py` (static markup inside `#ht-rails-container`, client storage + render functions, click wiring, `renderLibrary()`).
- Create tests: `tests/test_recommendation_experience_build.py`, `tests/test_recommendation_experience.py`.

**Behavior:**
- Storage key `ht_in_progress_v1`: array of `{ id, ts, platform }`, newest first, capped at 20 entries.
- `recordInProgress(id, platform)` runs when any `.ht-ott-launch` action is clicked (card quick-play, modal Play, hero Play), using `data-movie-id` / `data-platform`. It preserves an existing platform when the new launch omits one.
- `clearInProgress(id)` runs in Mark Watched and Not for me handlers so the shelf never resurrects a dismissed title.
- Static section markup sits before Just Added inside `#ht-rails-container`:
  - `<section class="ht-rail-section" id="section-continue_watching" data-mood-section="ALL" hidden>`
  - header `Continue Watching`, sub `#ht-continue-sub`, rail `#rail-continue_watching` (`data-tv-row="rail"`).
- `renderContinueWatching()` (called from `renderLibrary()`) builds cards with `cardFromCatalog(cand, "continue_watching", reason)` for titles still present in `CATALOG`, not in `allHidden()`, matching active filters (`matchesActiveFilters`), sorted by newest `ts`; caps at 12. Reason names the platform if known: `Continue on Netflix` (or `Opened on this TV`), plus `not marked watched` only when no platform. Dedupe by id so Continue Watching never shows duplicates.
- Section visibility: hidden unless `activeMood === "ALL"`, not in genre showcase (rails container hides it), and at least one qualifying title exists. `applyFilters()` hides/shows sections by `data-mood-section="ALL"`; `renderLibrary()` sets `section.hidden = activeMood !== "ALL" || !items.length`.
- Do not add a View All card; 12 items is the shelf.

**Tests:**
- Build test asserts `id="section-continue_watching"`, `ht_in_progress_v1`, `recordInProgress`, `clearInProgress`, `renderContinueWatching` ship.
- Playwright test: open a card in `#section-new_arrivals`, click its primary `.ht-ott-launch` (external HTTP(S) routes fulfilled empty so navigation is harmless), reload `index.html` in the same context, assert `#section-continue_watching` is visible, comes before `#section-new_arrivals` in DOM, has a card with the launched title, and `#ht-continue-sub` names the platform. Then open that card from the Continue Watching rail, click `Mark Watched`, wait, and assert the section is hidden and the title is gone from `#rail-continue_watching`. Also check switching to a non-ALL mood hides the Continue Watching section.

---

### Task 2: Pick 3 cold-start onboarding prompt

**Why (research):** Tubi (Sriram PK) and HBO Max (Christina Eland, 2025-2026) both replaced a generic cold-start homepage with explicit preference capture first; HBO Max's genre-and-brands-first flow lifted My List adds ~50% with no viewing loss, and Cine.pick's 2026 rebuild found recognition beats recall (reacting to 10 films, not reconstructing history). Fora Soft's 2026 playbook recommends a pick-three card for new users. This repo already ships a full Pick Likes picker and ratings — the missing piece is a visible, low-effort first-run hint that routes into it without blocking the remote.

**Files:**
- Modify `generate_feed.py` (onboarding markup, CSS, `syncTasteOnboard`, `openLikesPicker(mode)`, handlers).
- Tests in `tests/test_recommendation_experience_build.py` / `tests/test_recommendation_experience.py`.

**Behavior:**
- Add non-blocking card `#ht-taste-onboard` at the top of `#ht-rails-container` (before Continue Watching), `hidden` by default, with `data-tv-row="controls"` so D-pad reaches its two buttons in DOM order.
- Copy: title "Sharper picks start with three titles"; sub "Pick three you love and this TV tunes its rails to your taste. Stored on this device only."; buttons `#ht-taste-start` ("Pick 3", primary) and `#ht-taste-skip` ("Not now").
- `syncTasteOnboard(hasSignals)` shows the card only when there are zero taste signals (watched + liked + rated + in-progress all empty), `activeMood === "ALL"`, and `localStorage["ht_taste_onboard_v1"] !== "1"`; otherwise hides it. `renderLibrary()` calls it.
- `#ht-taste-start` opens the existing likes overlay through `openLikesPicker("onboarding")`: heading becomes "Pick 3 you like", sub becomes "Tap three favourites. You can change these any time."; default `openLikesPicker()` keeps the existing heading/sub. Saving calls `saveLikesPicker()` as today; the onboarding card disappears once likes exist.
- `#ht-taste-skip` sets `localStorage["ht_taste_onboard_v1"] = "1"`, hides the card, and shows toast "Pick likes any time from the header".
- Does not auto-open an overlay or steal focus; existing first-run D-pad focus (Hero Play) and all existing tests are unchanged.

**Test:** Fresh context shows `#ht-taste-onboard`; "Not now" hides it and persists across reload. Another fresh context clicks "Pick 3", selects 3 rows, saves, asserts onboarding hidden, likes stored compactly, and `#rail-for_you` populated.

---

### Task 3: Personalized discovery-rail ordering

**Why (research):** Accedo (2025-11-18) and Netflix's page-level work both show row placement is part of the recommender: 83% of picks come from the first three rows, and pages are optimized for relevance + diversity. Fora Soft's 2026 recipe: Continue Watching first, then Trending/New, then 6–10 personalized rows, then themed rows. The hub's rails are currently fixed in build order.

**Files:**
- Modify `generate_feed.py` client script (`orderRailsForTaste`, `railTasteAffinity`, called from `renderLibrary()`).
- Tests in new Playwright file.

**Behavior:**
- Pin the editorial/top rows in their existing relative order: `continue_watching` (when present), `new_arrivals`, `fresh_ott`, `nov_spotlight`, `social_trending`.
- Reorder the remaining discovery sections (`mood_*`, `hidden_gems`, `classics_2000s`) by taste affinity desc; ties keep the original DOM order. `section-my_library` always stays last and is never scored/moved.
- `railTasteAffinity(sec, prof)` averages over up to the first 12 cards in the rail: `cosine(prof.moodW, cand mood_scores) * 2.2 + cosine(prof.genreW, cand genres) * 1.0 - cosine(prof.negMoodW, cand mood_scores) * 1.2`. Unknown cards are skipped.
- Store each scored section's original position in `data-base-order` once at init. When there are no taste signals, restore base order. Never change hidden state, card contents, or View All counts.
- Keep DOM reordering cheap (a handful of sections) and call `invalidateTvNavCache()` after ordering.

**Test:** On a fresh page, record the non-pinned section id order; open/rate 5★ a card inside `#section-mood_horror`; close modal; assert `#section-mood_horror` now appears earlier among non-pinned sections than its base position, `section-my_library` stays last, and pinned rows remain first in order. Then ensure fresh context (no signals) keeps original order.

---

### Task 4: Per-card evidence anchors on the For You rail

**Why (research):** Netflix's "Because you watched…" UI and IMDb Top Picks show the anchor title on every card; Jellyfin Reco+ states a reason for every recommendation; 2025 explanation studies (ACM "Tell Me the Good Stuff", eye-tracking "When Recommendations are Explainable", LLM explanation user study) find concrete reasons improve understanding/trust. Today only the first For You card names the lead title; the rest say generic "same mood".

**Files:**
- Modify `generate_feed.py` client script (`tasteSignalList`, `bestTasteAnchor`, `forYouReason`, `renderLibrary`).
- Tests in new Playwright file.

**Behavior:**
- `tasteSignalList(watchedIds, likedIds, ratings)` returns positive signals `{ id, kind, value, title, weight }`: liked weight 1.35; rated 4→1.1, 5→1.5, 3→0.35 (1–2 are negative only, not anchors); watched weight `1 + freshness*0.3 + recency bump` (newest watch leads). Dedupe by id, keeping the strongest positive signal.
- `bestTasteAnchor(cand, signals)` scores each signal against the candidate using mood cosine between the anchor's `classifier.mood_scores` and the candidate's (weight 2.0), shared genre Jaccard (weight 1.2), and a small signal-weight factor; requires mood cosine ≥ 0.35 or genre overlap ≥ 0.25; skips the candidate itself. Returns `{ title, kind, value }` for the best anchor or null.
- `forYouReason(cand, prof, topPlatform, leadPrefix, anchor)`: keeps existing first-card `leadPrefix`; for every other card that has an anchor, uses `"Like " + anchor.title` (or `"More like " + anchor.title` when kind is liked) as the first bit; appends up to one existing secondary bit (same mood / matches your era / on platform / new this week). If no bits exist, falls back to `"matches your taste"` so every card explains itself.
- Keep reason strings short (two bits max) so card height/layout stays stable; no new DOM elements, still `.ht-why-line`.

**Test:** Select 3 likes in the picker, save, then inspect every `.ht-why-line` in `#rail-for_you`: all are non-empty; the first card starts with `Because you liked `; at least one later card's reason starts with `Like ` or `More like ` and names one of the three selected titles; no liked title appears as a recommended card id.

---

### Task 5: CI wiring, rebuild, final gates, record work

**Files:**
- Modify `.github/workflows/_python-tests.yml` (add `tests/test_recommendation_experience.py` to UI suite; add `--ignore=tests/test_recommendation_experience.py` to unit suite).
- Modify `.github/workflows/ui-tests.yml` (add path trigger).
- Modify `.github/workflows/weekly-update.yml` (add ignore line to unit-test step).
- Modify `.github/workflows/pages-smoke.yml` (assert new static invariants: `ht_in_progress_v1`, `section-continue_watching`, `ht-taste-onboard`, `orderRailsForTaste`, `bestTasteAnchor`).
- Rebuild `index.html` via `HT_RENDER_ONLY=1 python generate_feed.py`.
- Append `progress.txt` entries; add PRD tasks 22-26 to `C:\Users\anjan\Desktop\TV\PRD.md`; append dated section to `working.md`.
- Run full suite and sloplint baseline; commit per task (no push unless asked).

**Verification:**
- `python -m pytest tests/test_recommendation_experience_build.py tests/test_recommender.py -q` → all pass.
- `python -m pytest tests/test_recommendation_experience.py -q` → all pass.
- `node C:\Users\anjan\.agents\skills\hallmark\scripts\sloplint.mjs index.html --genre editorial` → same baseline (1 waived FAIL).
- `python -m pytest tests -q` → green (record exact count).
- YAML parse check for touched workflows.
