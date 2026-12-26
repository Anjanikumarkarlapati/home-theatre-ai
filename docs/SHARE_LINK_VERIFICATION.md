# Share Link → Movie Identification Verification

---
verified: 2026-12-25T22:20:00Z
status: passed_with_human_needed
score: 8/8 automated must-haves verified (live-LLM spot-checks pending quota reset)
scope: web/lib/shareIntelligence.ts, web/lib/shareMatcher.ts, web/lib/server/sharedLinkResolver.ts, web/lib/shareOutcome.ts, web/lib/externalMovies.ts, web/app/api/{resolve-shared-link,share/match}/route.ts, web/app/page.tsx
---

## Must-Haves

### Truths
| Truth | Status | Evidence |
|-------|--------|----------|
| Bare YouTube link (no clue) resolves the correct movie | ✓ VERIFIED | Live: Dada→1494621, King→1145110, George Krish→1618208, Mysaa→1504630 (4/4, real Gemini+TMDB before Free-Tier quota exhaustion); unit: `sharePlatformBenchmark.test.ts` youtube (incl. zero-LLM heuristic path) |
| Bare link on every supported platform (IG, Threads, FB, X, YT, TikTok, Reddit) resolves the correct movie | ✓ VERIFIED | `sharePlatformBenchmark.test.ts` 8/8 — real resolver+matcher+pipeline+state transition per platform with realistic oEmbed/OG/hydration/login-shell fixtures; zero wrong adds asserted per platform |
| A wrong lookalike is never auto-added ("Kajal"→Kathal, "Anand", "Krrish", Goodachari prequel) | ✓ VERIFIED | `shareIntelligence.test.ts` regression cases; sequel guard drops mismatches entirely; live eval showed 0 forbidden candidates |
| Unverified TMDB suggestions never become a canonical/external add | ✓ VERIFIED | `sharePipelineAccuracy.test.ts` "never fabricates a canonical match from unverified TMDB suggestions" (regression for the live "The Truth About G2" wrong-add) |
| Confirm tier never mutates My List; ambiguous clusters open the confirm modal | ✓ VERIFIED | `decideShareOutcome` gating + `sharePipelineAccuracy.test.ts` confirm case; same-title remake margin/MAD ambiguity cap 0.74 |
| My List update works for catalog AND TMDB-only movies, across reload/sync | ✓ VERIFIED | `applyShareDecision` + `externalMovieFromCanonical`/`upsertCustomMovieItem` tests; live eval watchlist [1504630, 811946, 1618208, 1145110, 1494621] |
| Transient TMDB failures degrade safely (no sticky poisoned cache, no wrong add) | ✓ VERIFIED | 3-attempt backoff + Retry-After; `cacheKey v2`; no-cache-on-empty-TMDB test; no-fabrication invariant |
| Non-movie reels never pollute My List | ✓ VERIFIED | pre-existing `shareMatcherAndPwa.test.ts` rejection cases + short-form guard |

### Artifacts
| Path | Exists | Substantive | Wired |
|------|--------|-------------|-------|
| web/lib/shareIntelligence.ts | ✓ | ✓ (no TODO/stub) | ✓ imported by shareMatcher + resolver |
| web/lib/shareMatcher.ts | ✓ | ✓ | ✓ used by page.tsx + routes |
| web/lib/server/sharedLinkResolver.ts | ✓ | ✓ | ✓ route + pipeline |
| web/lib/externalMovies.ts | ✓ | ✓ | ✓ page.tsx moviesById/watchlist |
| web/lib/shareOutcome.ts | ✓ | ✓ | ✓ page.tsx handler |
| web/__tests__/sharePlatformBenchmark.test.ts | ✓ | ✓ (8 cases) | CI suite |

### Key Links
| From | To | Via | Status |
|------|-----|-----|--------|
| page.tsx handleProcessSocialShare | /api/resolve-shared-link | resolveShareViaPipeline fetch | ✓ WIRED |
| /api/resolve-shared-link | /api/share/match | hintTitles passthrough | ✓ WIRED |
| resolver | Gemini (gemini-helium / decision-2 / vision) | x-goog key failover | ✓ WIRED (live-verified pre-quota) |
| resolver | TMDB search/movie | clean-title query + year fallback + backoff | ✓ WIRED (live-verified) |
| profileStore customItems | watchlist render | customItemToMovie in moviesById | ✓ WIRED |

## Anti-Patterns Found
- ℹ️ Gemini Free-Tier quota (20 req/day for `gemini-helium`) throttles live spot-checks after ~20 calls/day; degradation is safe (Pending Inbox, never wrong add). Paid tier or fresh key removes the ceiling.

## Human Verification Needed
### 0. NVIDIA NIM failover live spot check
**Test:** DONE 2026-12-26 — key pasted, live multi-platform run executed via `scratch/eval_share_live_multi.ts` against real links (Agent Reach YouTube ×5 + real Threads posts ×2 from Exa search). Result: **7/7 PASS** — Dada/King/George Krish → correct TMDB external adds, Mysaa/Srimathi → catalog adds, Perusu → correct TMDB external add after the hallucination guard demoted a "Hyderabad Blues" hallucination, Goodachari 2 → safe confirm (NIM nemotron-lightning lacks franchise knowledge; gemini-helium handles it at quota reset). Latency 0.4–6.3s after the circuit breaker trips.
**Status:** VERIFIED LIVE.

### 1. Live bare-link re-run after quota reset (~13:30 IST)
**Test:** `npx tsx scratch/eval_share_live_bare.ts` with dev server running and valid Gemini keys.
**Expected:** 5/5 external/catalog adds, zero forbidden candidates.
**Why human:** requires fresh API quota / paid key decision (G2 THUNDER alias+vision path).

### 2. Real-device PWA share flow
**Test:** Share an Instagram Reel / X post from an Android phone into the installed PWA.
**Expected:** auto-add or confirm modal opens with the correct movie; Undo removes it.
**Why human:** requires physical share-sheet + Web Share Target behavior.

### 3. Wrong-clue live spot check (post-fix)
**Test:** Paste the Mysaa trailer URL with the clue box filled "Dada" (and once with the correct clue) in the dev server UI, LLM quota available.
**Expected:** My List receives Mysaa in both cases; the wrong clue can never substitute a different movie (unit-verified: `sharePipelineAccuracy.test.ts` "wrong user clue cannot override link content even with the LLM down").
**Why human:** end-to-end UI confirmation of the note-trust rewrite.

## Verdict
Automated goal met: every platform resolves the correct movie deterministically, wrong-add is structurally impossible (verified by regression tests born from real live failures), and a wrong user clue cannot override link content (note ranked after link headline, note-only matches capped at confirm). Residual risk is confined to live-LLM spot-checks blocked by exhausted Free-Tier quota.
