# SPEC — Agent Reach × Recommendation × Daily UI Refresh

**Goal (one sentence):** Give every reader of this repo one reusable Agent Reach structure, use it to make the
recommendation engine fresher and more diverse, surface a daily "Just Added" experience for every
language/device/OTT, and prove the whole hub still works with Playwright.

**Scope:** bounded slice. No rewrite of `generate_feed.py`; additive modules + surgical edits.

## Coverage locked by the user
- All languages: Telugu, Hindi, English (and ALL).
- All 8 OTT platforms (Netflix, Prime Video, JioHotstar, aha, SonyLIV, ZEE5, Sun NXT, ETV Win).
- All devices: TV (1280×720), desktop (1280×800), mobile (390×844).
- All profiles: default + Family (Telugu Focus) + A+ Easy Mode.
- Daily catalog refresh at 00:00 IST with a "Just Added / New This Week" section.
- All genre rails stay populated and coherent.

## Research basis (Agent Reach, 2026-12-10)
- Netflix: personalized video ranker blends **popularity + predicted quality**, rows are selected
  for **relevance AND diversity**, and **freshness** is an explicit page-optimisation term; new
  titles need a **warm-start/cold-start** path because launch-week metadata is thin.
- Netflix cold-start lesson: new members get a **taste survey**; here the equivalent is the
  watch-list taste profile seeded from the local library.
- Reviewers of Netflix-style systems repeatedly flag: **overspecialisation** (rows of near-duplicates),
  **popularity echo** (everyone sees the same row), and **stale rows** — addressed by MMR-style
  diversity, social/quality blending, and recency decay.

## Non-goals
- No new paid dependency, no model download in CI, no network calls inside tests.
- No change to the Android shell contract (`htOnVoiceResult`, OTT deep-links).

## Definition of done
1. `agent_reach_sources.py` exposes a documented, channel-agnostic read layer + tests.
2. `recommender.py` exposes freshness, diversity, and explanation helpers + tests.
3. `generate_feed.py` emits `new_arrivals`, freshness-aware `_rank_score`, diverse rails,
   `data-is-new` cards, and a visible refresh stamp.
4. `weekly-update.yml` runs daily at 00:00 IST (18:00 UTC) and includes the new modules.
5. `pytest -q` green; Playwright proves the new rail on TV/desktop/mobile, language filtering,
   modal open, and no horizontal overflow.
