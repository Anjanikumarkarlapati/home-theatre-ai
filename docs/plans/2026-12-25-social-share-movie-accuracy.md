# Social Share → Movie Identification Accuracy Implementation Plan

**Status:** Implemented 2026-12-25 — unit suites `shareIntelligence.test.ts`, `shareServerAccuracy.test.ts`, `sharePipelineAccuracy.test.ts`, `sharePlatformBenchmark.test.ts` (7-platform bare-link benchmark), `resolveSharedLink.test.ts`, `shareMatcherAndPwa.test.ts`, `uxMicAndShareFixes.test.ts` pass; full web Vitest suite passes (27 files / 182 tests, excl. parallel-session neonAuth work); `tsc --noEmit` and `next build` pass; live Agent Reach 5-link eval 5/5 correct (full-payload) + 4/4 bare-link pre-quota; verifier report: `docs/SHARE_LINK_VERIFICATION.md` (passed_with_human_needed — live re-run after Gemini quota reset).

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make shared social links (YouTube, Instagram, Threads, Facebook, X, TikTok, Reddit) identify the correct movie and add only that movie to the user's My List / watchlist, instead of auto-adding a wrong catalog match.

**Architecture:** Keep the existing 7-platform SSRF-hardened resolver and 6-tier extraction ladder, but add a three-stage accuracy pipeline: (1) deterministic title standardization (`shareIntelligence.ts`) that strips platform/cast/crew noise and isolates the title zone, (2) Gemini LLM title extraction + TMDB canonicalization inside `/api/resolve-shared-link`, and (3) calibrated multi-signal catalog matching with robust MAD outlier detection, sequel guards, and strict tier gating on the client. External TMDB-only movies are added as persisted `customItems` (rendered in My List) instead of mis-matching a catalog lookalike.

**Tech Stack:** Next.js 16, TypeScript, Vitest, `@google/genai` (`gemini-helium` interactive LLM, `gemini-decision-2` Decisions API, `gemini-3.8-flash` vision fallback), TMDB API, htmlparser2, Neon Postgres L2 cache, Agent Reach (research + real link collection).

---

## Evidence from live reproduction (Agent Reach YouTube links)

| Shared link (Agent Reach) | Expected movie | Current top prediction | Problem |
|---|---|---|---|
| `youtube.com/watch?v=xxscwO4JyFQ` ("Dada Trailer \| NBK \| Kajal Aggarwal…") | Dada (2026, TMDB 1494621) | Kathal (2023) at 0.64 → auto-added | Cast token "Kajal" phonetically matched title "Kathal" |
| `youtube.com/watch?v=4sqyWSNvxKs` ("KING \| Official Telugu Trailer \| Shah Rukh Khan \| Siddharth Anand…") | King (2026, TMDB 1145110) | Anand (2004) at 0.82 → auto-added | Director name "Anand" matched title "Anand" |
| `youtube.com/watch?v=HCosqvY9-pk` ("George Krish Official Teaser \| Sharwa…") | George Krish (2027, TMDB 1618208) | Krrish (2006) at 0.64 → auto-added | Fuzzy token match "Krish" → "Krrish" |
| `youtube.com/watch?v=zE9yQVobnp4` ("G2 THUNDER \| Adivi Sesh…") | Goodachari 2 / G2 (TMDB 811946) | rejected_non_movie | No catalog entry; sequel not resolved via TMDB |
| `youtube.com/watch?v=NacYvYkzUs0` ("MYSAA Trailer (Telugu) \| Rashmika…") | Mysaa (2026, catalog 1504630) | Mysaa (0.82) | Correct, but pipeline still sends noisy title to server |

Additional root causes found in code:
1. `web/app/page.tsx:1294-1296` auto-adds `topMatch || candidates[0]` **regardless of tier** (`confirm` and `pending` included). The `shareConfirm` modal exists but is never set from `handleProcessSocialShare`.
2. `resolveSharedLinkServer` sends the whole oEmbed/OG title (e.g. full YouTube title with cast) to TMDB, so `tmdbSuggestions` is empty for all 5 links.
3. `shareMatcher` matches title tokens against every token in the shared text, so cast/director names collide with unrelated movie titles.
4. `/api/share/match` candidate pool is the top 6 from the already-broken local matcher; correct movies never reach Gemini Decisions.
5. `/api/share/match` is only called when `isSignedIn`; guests get lower accuracy.
6. No sequel guard (`Goodachari 2` could match `Goodachari`), no score calibration/outlier filtering.

---

### Task 1: Title standardization + hypothesis extraction (`web/lib/shareIntelligence.ts`, `web/lib/shareMatcher.ts`)

**Files:**
- Create: `web/lib/shareIntelligence.ts`
- Modify: `web/lib/shareMatcher.ts`
- Test: `web/__tests__/shareIntelligence.test.ts`

**Step 1: Write failing tests for title extraction**
- `extractShareTitleHypotheses("Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj | Gopichandh Malineni | Thaman")` includes `"Dada"` and no `"Kajal"`-only candidate.
- `"KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand | In cinemas 24.12.26"` → `"KING"`.
- `"George Krish Official Teaser | Sharwa | Manasa Varanasi | Sreenu Vaitla | Anil Sunkaran"` → `"George Krish"`.
- `"MYSAA Trailer (Telugu) | Rashmika | Rawindra Pulle"` → `"MYSAA"`.
- `"G2 THUNDER | Adivi Sesh | Emraan Hashmi"` → `"G2 THUNDER"` + `"G2"`.
- `"Must watch Manjumel Boys thriller on Hotstar"` → `"Manjumel Boys"`.
- `sequelNumber("Goodachari 2") === 2`, `sequelNumber("Drishyam 2") === 2`, `sequelNumber("Kalki 2898 AD") === 0`, `sequelNumber("Salaar: Part 1 - Ceasefire") === 1`.

**Step 2: Implement in `shareIntelligence.ts`**
- `normalizeTitleForMatch(s)`, `tokenizeTitle(s)`, `sequelNumber(s)`, `isGenericCollisionTitle(s)`, `extractShareTitleHypotheses(clueText, overrideQuery?, extraHints?)`, `splitShareSegments`, `cleanHeadlineSegment`, `buildHashtagCandidates`, `selectBestTmdbSuggestion`, `extractPrimaryTitleHeuristically`.
- Descriptor stripping (trailing): `official|new|latest|full|hd|4k|1080p|720p|telugu|hindi|tamil|malayalam|kannada|english|movie|film|video|song|lyrical|lyrics|trailer|teaser|promo|clip|making|behind the scenes|first look|motion poster|glance|update|announcement|concept|reaction|review|explained|recap|scene|status|shorts?|reel|thriller|rom-com|blockbuster|on (netflix|prime|hotstar|...)` and leading `watch|must watch|check out|just watched|watching|movie recommendation|pov|this is|so good|best|new`.

**Step 3: Run tests** → expect new tests pass; existing `shareMatcherAndPwa.test.ts` still passes.

---

### Task 2: Fix catalog matcher scoring, sequential penalty, outlier detection (`web/lib/shareMatcher.ts`)

**Files:**
- Modify: `web/lib/shareMatcher.ts`
- Test: extend `web/__tests__/shareMatcherAndPwa.test.ts` with new regression cases

**Step 1: Add failing tests**
- With a catalog containing `Kathal`, `Anand`, `Krrish`, `Shankar Dada M.B.B.S.`, `Mysaa`, `Goodachari`:
  - Dada YouTube title must NOT have `Kathal` or `Anand` as top candidate; tier must not be `auto_add`.
  - King YouTube title must NOT return `Anand`.
  - George Krish title must NOT auto-add `Krrish`.
  - `"Mysaa Trailer (Telugu) | Rashmika…"` → top `Mysaa`, `auto_add`.
  - `"G2 THUNDER | Adivi Sesh…"` must not auto-add `Goodachari` (sequel mismatch) and must not be `auto_add`.
- `matchSharePayloadToCatalog` result includes `scoreStats` (`median`, `mad`, `topZ`, `margin`, `ambiguous`).

**Step 2: Implement scoring**
- New `matchSharePayloadToCatalog(payload, catalog, overrideQuery?, options?)` with `options?: { hintTitles?: string[]; tmdbHints?: CanonicalTmdbMatch[] }`.
- For each hypothesis (override + hints + headline + caption + hashtags) run `scoreTitleHypothesis`:
  - exact title/alias = 0.97; headline phrase = 0.93; caption phrase = 0.86–0.90; phonetic full phrase = 0.76–0.84; token F1 recall≥0.8 = 0.72–0.90; single-token fuzzy only when clean hint/≤2 tokens/non-generic and capped at 0.64.
  - `sequelNumber` mismatch (either direction) multiplies score by 0.55 and flags `sequel_mismatch`.
  - generic collision guard retained and tightened.
  - year match +0.07, mismatch −0.10.
  - people corroboration +0.05 only when title score ≥ 0.5.
  - TMDB hint exact/ID match +0.06; canonical title hint is treated as clean hypothesis.
- Remove the old `Close title match` rule that scans every caption token; single-token fuzzy matching requires clean title zone or ≤2 zone tokens and movie context.
- After sorting: robust median/MAD standardized stats; drop far-below candidates (z < −3.5 and score < 0.5); ambiguity if top1 − top2 < 0.06 → cap to 0.74 (confirm). Return `scoreStats`.

**Step 3: Run tests** → new + old share tests pass.

---

### Task 3: Gemini LLM extraction + TMDB canonicalization on the server (`web/lib/server/sharedLinkResolver.ts`, `web/app/api/share/match/route.ts`)

**Files:**
- Modify: `web/lib/server/sharedLinkResolver.ts`
- Modify: `web/app/api/share/match/route.ts`
- Test: `web/__tests__/shareServerAccuracy.test.ts`

**Step 1: Add types + functions**
- `LlmShareExtraction` type + `extractMovieSignalsWithGemini({ text, url, platform, note, aiClient? })` using `GEMINI_TEXT_MODEL` (`gemini-helium`, overridable via `GEMINI_SHARE_MODEL`), schema `{ isMovieReference, primaryTitle, alternativeTitles, year, language, castHints, confidence, evidence }`, few-shot examples for noisy YouTube titles and captions.
- `searchTmdbMovieSuggestion(title, year?, fetchImpl?)`: clean query via `extractPrimaryTitleHeuristically`, retry without year if empty, return up to 5 rich suggestions (`tmdbId, title, originalTitle, year, originalLanguage, posterPath, overview, genreIds, voteAverage, voteCount, popularity, releaseDate`).
- `selectBestTmdbCanonical(suggestions, title, year?)` using normalized exact/phonetic title + year + sequel mismatch + popularity; returns `CanonicalTmdbMatch | null` with `matchConfidence`.
- `resolveSharedLinkServer`:
  - Run LLM extraction only when strong text signals exist or note provided; skip when no key/aiClient (fallback heuristic).
  - Build `extractedTitles` from LLM primary + alternatives + heuristic headlines.
  - TMDB search on clean extracted title (not whole caption); attach `tmdbSuggestions`, `canonical`, `llmExtraction`, `extractedTitles`, `modelUsed`.
  - For weak text + thumbnail, use vision as before; also pass extracted text as context; compute agreement; attach canonical from vision title.
  - Extend response interface + L1/L2 cache serialization (store new fields in `tmdb_suggestions` JSON? Keep simple: include `extracted_titles`/`canonical` in the in-memory cache sanitization; for Neon L2, persist canonical inside `tmdb_suggestions` is not enough — add mapping fields in JSON? No schema migration: encode canonical as first suggestion? Better: add optional columns? Avoid DB migration. Instead, store `{ suggestions, canonical, extractedTitles }` in `tmdb_suggestions` JSONB? Read code expects array; handle both shapes in reader. Write object `{suggestions, canonical, extractedTitles, llmExtraction, modelUsed}` in JSONB, parse array or object defensively.)
- `/api/share/match`: use shared LLM extraction when no `hintTitles` provided; accept `hintTitles` + `tmdbSuggestions`; expand candidate input to 10 with original_title; return `extractedTitles` (primary + alternatives) and `tmdbSuggestions`/`canonical`; keep Decisions gate + `verifiedMatchId`.
- Do not break existing mocked tests: only run LLM extraction when text is strong or note present; tests with hashtag-only text skip LLM so vision mock call count stays 1.

**Step 2: Tests**
- Mocked LLM returns `primaryTitle: "Dada"` for "Dada Trailer | NBK | Kajal Aggarwal…"; mocked TMDB returns Dada 2026 + Dada 1999 + Dada 2024; response `canonical.tmdbId === 1494621`, `extractedTitles[0] === "Dada"`.
- Title cleaning test for "KING | Official Telugu Trailer | Shah Rukh Khan | Siddharth Anand" → query sent to TMDB is "KING".
- TMDB year fallback test: first call with year returns empty, second without year returns results.
- Existing `resolveSharedLink.test.ts` still passes.

---

### Task 4: Frontend pipeline + tier gating + external TMDB movie persistence

**Files:**
- Modify: `web/lib/shareMatcher.ts` (merge hints/canonical, external movie builder, decision helper)
- Modify: `web/lib/types.ts` (optional fields on `CustomMovieItem`)
- Modify: `web/lib/profileStore.ts` (`sanitizeCustomItems` preserves fields, `upsertCustomMovieItem`)
- Create: `web/lib/externalMovies.ts` (`externalMovieFromCanonical`, `customItemToMovie`)
- Modify: `web/app/page.tsx` (tier-gated auto-add, confirm modal, external movie My List add, moviesById includes external items)
- Modify: `web/app/api/share/match/route.ts` (already in Task 3)
- Test: `web/__tests__/sharePipelineAccuracy.test.ts`

**Step 1: Pipeline**
- `resolveShareViaPipeline`:
  - Skip server only when local result is already a safe exact match: `tier === "auto_add" && bestConfidence >= 0.9`. (Preserves existing high-confidence local tests.)
  - Always call `/api/resolve-shared-link/` otherwise (independent of `isSignedIn`).
  - Use server `extractedTitles`, `tmdbSuggestions`, `canonical` as `hintTitles` / `tmdbHints` to re-match catalog.
  - Merge candidates from local + rematched + vision by movie ID (max confidence); promote canonical catalog match.
  - If canonical TMDB movie is high-confidence (≥0.8) and not in catalog and no catalog candidate matches its canonical title/year → set `externalMovie` via `externalMovieFromCanonical` and `canonical`.
  - Call `/api/share/match` with top 10 candidates + `hintTitles` when candidates exist and confidence < 0.96; apply `verifiedMatchId` promotion or non-movie rejection. Remove `isSignedIn` gate for accuracy; keep the request only when there is actual clue/candidate data.
- Add `decideShareOutcome(result)` helper returning `{ action: "add_catalog" | "add_external" | "confirm" | "pending" | "reject", ... }`.
- Page uses `decideShareOutcome`:
  - `add_external`: upsert custom item, `ensureWatchlistContains`, history, sync, undo banner.
  - `add_catalog`: only when tier `auto_add` and confidence ≥ `AUTO_ADD_THRESHOLD`.
  - `confirm`: open existing `shareConfirm` modal with candidates, do NOT modify watchlist.
  - `pending`: save to Pending Share Inbox with best title candidate (`canonical.title` or `extractedQuery`), including note "Identified on TMDB: X (year) — not in catalog" if external low confidence.
- `moviesById` includes `customItemToMovie` for items with `source === "social_share_tmdb"` so My List renders external saved movies across reloads/sync.

**Step 2: Tests**
- `decideShareOutcome`:
  - confirm tier with candidates → `confirm`, never `add_catalog`.
  - auto_add tier → `add_catalog`.
  - external canonical high confidence → `add_external`.
  - pending → `pending`.
- Profile: `upsertCustomMovieItem` + `ensureWatchlistContains` keeps watchlist ID and builds a valid `Movie` with poster/overview/original language; sanitizer round-trip preserves fields.
- Pipeline mocks:
  - Dada link: server returns `canonical` Dada 2026 (not in catalog), catalog has Kathal/Shankar Dada → result externalMovie title "Dada", top catalog candidate not Kathal; no wrong auto-add.
  - Mysaa link: server canonical matches catalog `Mysaa` → topMatch Mysaa auto_add.
  - Ambiguous catalog match → tier confirm, decision confirm.

---

### Task 5: Verification, live Agent Reach regression harness, documentation

**Files:**
- Modify: `docs/SOCIAL_LINK_WATCHLIST_RESEARCH.md` (append §7 accuracy findings + model/outlier/standardization notes)
- Create temp harness: `scratch/eval_share_live.ts` (not committed)
- No changes to `.env`.

**Steps**
1. `cd web && npm run typecheck` → 0 errors.
2. `cd web && npx vitest run __tests__/shareIntelligence.test.ts __tests__/shareMatcherAndPwa.test.ts __tests__/shareServerAccuracy.test.ts __tests__/sharePipelineAccuracy.test.ts __tests__/resolveSharedLink.test.ts __tests__/uxMicAndShareFixes.test.ts` → all pass.
3. Full web unit suite: `cd web && npx vitest run` → all pass.
4. Python unaffected (optional): no Python files changed.
5. Live eval with Agent Reach links + real `.env` keys + real catalog:
   - Run `npx tsx scratch/eval_share_live.ts` for the 5 YouTube links; verify:
     * Mysaa → catalog Mysaa (auto_add).
     * Dada → canonical TMDB Dada 2026, externalMovie Dada; NOT Kathal/Anand/Shankar Dada.
     * King → canonical TMDB King 2026; NOT Anand.
     * George Krish → canonical TMDB George Krish 2027; NOT Krrish.
     * G2 → canonical TMDB Goodachari 2; NOT Goodachari 2018.
   - Verify watchlist update via `ensureWatchlistContains` / `upsertCustomMovieItem` on a profile fixture.
6. Record findings in `progress.txt`? Append a short dated entry.

---

## Verification commands

```powershell
cd C:\Users\anjan\Desktop\TV\home-theatre-ai\web
npm run typecheck
npx vitest run __tests__/shareIntelligence.test.ts __tests__/shareMatcherAndPwa.test.ts __tests__/shareServerAccuracy.test.ts __tests__/sharePipelineAccuracy.test.ts __tests__/resolveSharedLink.test.ts __tests__/uxMicAndShareFixes.test.ts
npx vitest run
cd ..
npx tsx scratch/eval_share_live.ts
```
