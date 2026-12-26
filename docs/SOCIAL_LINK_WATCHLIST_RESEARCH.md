# Social Media Link to Watchlist Resolution Research

> Grounded against `Anjanikumarkarlapati/home-theatre-ai` (`c978b42`) and sources ingested into the **Research** NotebookLM workspace (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`).

## 1. Executive Summary

Home Theatre AI already ships a strong SSRF-hardened server resolver in `web/lib/server/sharedLinkResolver.ts` (`1,082` lines) supporting YouTube and X oEmbed, Open Graph parsing, Gemini vision fallback on thumbnails/screenshots, strict host allowlists, manual redirect hop checks, byte caps (`300 KB` HTML/JSON, `4 MB` images), and graceful degradation when `GEMINI_API_KEY` is absent.

Two major 2026 platform shifts unlock **much higher accuracy** across Instagram, Threads, Facebook, X, YouTube, and TikTok without violating Terms of Service or using credentialed scraping:

1. **Meta reinstated tokenless oEmbed endpoints** for public single posts on **Instagram**, **Facebook**, and **Threads**. Adding these exact hosts to `ALLOWED_OEMBED_HOSTS` eliminates a huge share of Instagram login-wall blind spots.
2. **TikTok also exposes an open, tokenless oEmbed endpoint** (`https://www.tiktok.com/oembed?url=...`), expanding coverage beyond YouTube and X.

---

## 2. Platform Metadata & oEmbed Landscape (2026)

| Platform | Official Tokenless oEmbed Endpoint | Auth Needed? | Login Wall Risk (Direct HTML) | Notes & Limits |
| --- | --- | --- | --- | --- |
| **Instagram** (Post / Reel) | `https://graph.facebook.com/v25.0/instagram_oembed?url={URL}` | **No** (public single posts) | High | Reinstated in 2026 for single public posts; no bulk/timeline/stories/private posts. |
| **Threads** | `https://graph.threads.net/oembed?url={URL}` | **No** (public single posts) | Medium | Returns embed HTML & basic metadata; Graph API publishing/search still requires App Review. |
| **Facebook** (Post / Video) | `https://graph.facebook.com/v25.0/oembed_post?url={URL}` / `oembed_video?url={URL}` | **No** (public single posts) | High | Same public single-post scope as Instagram. |
| **YouTube** (Video / Shorts) | `https://www.youtube.com/oembed?url={URL}&format=json` | **No** | Low | Returns reliable `title`, `author_name`, and `thumbnail_url`. |
| **X (Twitter)** | `https://publish.twitter.com/oembed?url={URL}` | **No** | **Very High** | Returns minimal HTML/author text; no high-res media arrays or thread replies. Deep metadata requires paid X API v2. |
| **TikTok** | `https://www.tiktok.com/oembed?url={URL}` | **No** | High | Returns title/caption, author, and thumbnail for public videos. |
| **Reddit** | Public JSON / Open Graph only (no official tokenless oEmbed) | Often rate-limited | Medium | Rely on user-shared text, OG tags, or screenshot fallback; avoid scraping. |

> **Policy & Compliance Invariant**: Never store or replay user session cookies (`credentials: "omit"`), never bypass login walls or CAPTCHAs, and never attempt bulk scraping. When a post is private, deleted, or behind a hard login wall, fall back gracefully to user-supplied screenshot OCR/VLM or the **Pending Shares Inbox** (`public.profile_pending_shares`).

---

## 3. Recommended Multi-Signal Resolution Pipeline

```mermaid
flowchart TD
    A["Incoming Share (URL / text / screenshot)"] --> B["Validate & Canonicalize URL\n(HTTPS allowlist, strip tracking params)"]
    B --> C{"Shortcode Cache Hit?"}
    C -->|Yes| G["Entity Match vs Catalog + TMDB"]
    C -->|No| D["Parallel Public Signal Fetch\n(Tokenless oEmbed + OG Tags, zero cookies)"]
    D --> E{"Strong Title Signal?"}
    E -->|Yes| G
    E -->|No| F["Thumbnail or Uploaded Screenshot\n-> Gemini Multimodal Extraction"]
    F --> G
    G --> H{"Confidence Score"}
    H -->|High >= 0.85| I["Auto-Suggest One-Tap Add to Watchlist\n(or Pending Queue if batch)"]
    H -->|Medium 0.50 - 0.84| J["Confirm Card (Top 3 Candidates)"]
    H -->|Low / No Signal| K["Save to profile_pending_shares Inbox"]
```

### Signal Fusion Rules
1. **Normalize shared payloads first**: Android share sheets frequently put the URL inside `text` instead of `url` (already handled by `web/app/share/page.tsx`). Strip tracking query params (`igsh`, `s`, `t`, `si`, `utm_*`) before computing the cache key so identical reels hit the same cache entry.
2. **Parallel oEmbed + Open Graph**: Race tokenless oEmbed against direct OG tag extraction with strict timeouts (`<= 4.5s`), byte caps (`300 KB`), and manual redirect hop re-validation against the HTTPS host allowlist.
3. **Multimodal Vision Fallback (Gemini)**: Only invoke when text signals are generic (e.g., `"Login • Instagram"`, `"X"`). Request strict JSON schema output (`title`, `year`, `language`, `mediaType`, `confidence`, `evidenceText`) and never cache raw image bytes.
4. **Canonical Entity Resolution**: Match extracted candidates against the local catalog first (fast, zero external quota), then TMDB search with exact/fuzzy title + year + original language boosting. Disambiguate Telugu/Tamil/Malayalam/Hindi dubs and remakes by year and cast hints.
5. **Deduplication & Idempotency**: Key watchlist additions on `(profile_id, tmdb_id)` and pending shares on `(profile_id, canonical_url)` (matching `neon/migrations/007_google_central_vs_local_guest.sql`).

---

## 4. Security & Privacy Hardening Checklist

- **SSRF Protection**: Exact HTTPS host allowlists for page targets, oEmbed endpoints, and CDN thumbnail hosts. Reject IP literals (`10.x`, `127.x`, `169.254.x`, `192.168.x`, IPv6), non-`443` ports, credentials in URLs, and validate **every** redirect hop manually.
- **Rate Limiting & Cost Caps**: Enforce per-IP/profile rate limits on `/api/resolve-shared-link`, especially before invoking Gemini vision. Return graceful `tier: "pending"` instead of HTTP `500` when `GEMINI_API_KEY` is missing or rate-limited.
- **Prompt Injection Defense**: Treat all fetched captions, OG descriptions, oEmbed HTML, and OCR text strictly as untrusted data. Never render raw oEmbed `html` unsanitized in the DOM (avoid XSS).
- **Minimal Retention**: Cache only resolved metadata (`title`, `year`, `tmdbId`, `source`, `confidence`) — never store user-uploaded screenshots or signed CDN thumbnail URLs long-term.

---

## 5. Specific Code Deltas for `home-theatre-ai` (Updated 2026-12-25 — Implemented)

> Full 2026 library comparison (`open-graph-scraper-lite`), 6-tier extraction ladder, and Neon L2 cache architecture are documented in [REEL_DETECTION_SCALE_RESEARCH.md](REEL_DETECTION_SCALE_RESEARCH.md).

| File | Current State (`c978b42`) | Implemented Upgrade (`2026-12-25`) |
| --- | --- | --- |
| `web/lib/server/sharedLinkResolver.ts` | `ALLOWED_OEMBED_HOSTS` only contains `www.youtube.com` and `publish.twitter.com`. | Added `graph.facebook.com`, `graph.threads.net`, `www.tiktok.com`, `www.reddit.com`, `open-graph-scraper-lite`, JSON-LD `VideoObject`, TikTok hydration JSON, oEmbed `thumbnailUrl`, 2-pass link-preview UA retry, per-hop DNS/private-IP SSRF guard, and Neon L2 `shared_link_cache`. |
| `web/lib/shareMatcher.ts` | Classifies Instagram, X, and YouTube hosts. | Expanded to **7 platforms** (Instagram/`instagr.am`, Threads, Facebook/`fb.watch`/`fb.com`, X/Twitter, YouTube/`music.youtube.com`/`youtube-nocookie.com`, TikTok, Reddit/`redd.it`), broader Reel short-form detection, and tracking-param stripping. |
| `neon/migrations/012_shared_link_cache.sql` | L1 in-memory cache only. | Added persistent Neon L2 `public.shared_link_cache` (24h TTL, metadata-only, zero PII/images). |
| `web/app/manifest.ts` + `web/public/sw.js` | `GET` text/url `share_target` only. | Future enhancement: `POST` `multipart/form-data` image sharing into `/share/`. |

---

## 6. Primary Sources & References

- [Meta Developers — Instagram oEmbed Documentation](https://developers.facebook.com/docs/instagram-platform/oembed/)
- [Meta Threads oEmbed Endpoint Overview (SpotlightWP 2026 summary)](https://spotlightwp.com/)
- [YouTube oEmbed Endpoint Reference](https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=dQw4w9WgXcQ&format=json)
- [X (Twitter) oEmbed Documentation (`publish.twitter.com`)](https://developer.x.com/en/docs/x-for-websites/embedded-tweets/overview)
- [TikTok oEmbed Endpoint Reference](https://www.tiktok.com/oembed)
- [MDN Web Docs — `share_target` Manifest Member](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target)
- [Apple Developer — Share Extensions](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/Share.html)

---

## 7. Accuracy Hardening — Live Agent Reach Reproduction & Fixes (2026-12-25)

### 7.1 Reproduction with real Agent Reach links

Agent Reach `youtube` channel was used to collect real public links; `twitter` returned `NEED_LOGIN`, `reddit` returned `UPSTREAM_BROKEN` (HTTP 403), and `web` hit its Exa rate limit, so the live regression corpus uses the YouTube links below. `agent-reach github search "instagram reel movie identifier"` also surfaced `abbos-khamidov/movie-bot` (a Telegram bot for identifying movies from TikTok/Instagram Reels/YouTube Shorts), confirming the common architecture: extract clean title text from the shared payload first, then canonicalize against a movie database.

| Shared link | Ground truth (TMDB) | Before fix | Root cause |
| --- | --- | --- | --- |
| `youtube.com/watch?v=xxscwO4JyFQ` — "Dada Trailer \| NBK \| Kajal Aggarwal \| Manchu Manoj \| Gopichandh Malineni \| Thaman" | **Dada (2026)** — TMDB 1494621 | **Kathal (2023)** at 0.64 → auto-added | Cast token "Kajal" phonetically matched title "Kathal"; page auto-added confirm-tier matches |
| `youtube.com/watch?v=4sqyWSNvxKs` — "KING \| Official Telugu Trailer \| Shah Rukh Khan \| Siddharth Anand \| In cinemas 24.12.26" | **King (2026)** — TMDB 1145110 | **Anand (2004)** at 0.82 → auto-added | Director name "Anand" matched the title "Anand"; whole title was sent to TMDB |
| `youtube.com/watch?v=HCosqvY9-pk` — "George Krish Official Teaser \| Sharwa \| Manasa Varanasi \| Sreenu Vaitla \| Anil Sunkara" | **George Krish (2027)** — TMDB 1618208 | **Krrish (2006)** at 0.64 → auto-added | Fuzzy token "Krish" matched "Krrish"; confirm-tier auto-add |
| `youtube.com/watch?v=zE9yQVobnp4` — "G2 THUNDER \| Adivi Sesh \| Emraan Hashmi \| Wamiqa Gabbi \| Vinay Sirigineedi" | **Goodachari 2** — TMDB 811946 | `rejected_non_movie` | No catalog entry; short-form `watch` URL pre-filter rejected before LLM/TMDB could run |
| `youtube.com/watch?v=NacYvYkzUs0` — "MYSAA Trailer (Telugu) \| Rashmika \| Rawindra Pulle \| Jakes Bejoy \| UnFormula Films" | **Mysaa (2026)** — catalog/TMDB 1504630 | Mysaa at 0.82 (correct) | Still sent the raw cast-laden title to TMDB |

### 7.2 Implemented architecture

1. **Deterministic title standardization (`web/lib/shareIntelligence.ts`)**
   - Splits social text on `|`, `•`, `·`, newlines and spaced dashes; treats the leading segment before the first `|` as the only title zone (cast/crew after the pipe can never become title candidates).
   - Strips leading watch/recommendation filler and trailing marketing/genre/language/platform descriptors (`Official`, `Trailer`, `Teaser`, `Telugu`, `In Cinemas`, `Thriller`, `on Hotstar`, …).
   - Extracts quoted titles, hashtag aliases (`#Goodachari2` → `Goodachari 2`), glued-digit aliases, showcase suffix aliases (`G2 THUNDER` → `G2`), and sequel numbers (`Goodachari 2`, `Drishyam 2`, `Salaar: Part 1`), while never treating a four-digit year (`Kalki 2898 AD`) as a sequel.
   - `selectBestTmdbSuggestion` applies the same sequel/year/popularity tie-break to TMDB results.
2. **Calibrated catalog matching + robust outlier detection (`web/lib/shareMatcher.ts`)**
   - Matches against title zones and clean hints rather than every token in the caption.
   - **Cast-name collision guard:** single-token fuzzy matches require the whole zone, or a caption token of ≥6 characters matched to a title token of ≥6 characters inside the first few tokens with movie context; exact single-token caption matches require a clean hint, a short zone, year corroboration, or early mention.
   - **Sequel guard:** a title/zone sequel-number mismatch (`Goodachari 2` vs `Goodachari`) drops the candidate entirely (cast/director corroboration cannot revive it).
   - **Standardization / outlier detection:** candidate pool gets median + MAD statistics and a robust z-score (`0.6745 × (top − median) / MAD`). Auto-add is blocked and confidence capped to 0.74 (confirm) when top-1 vs top-2 margin `< 0.06`, or when the pool is tightly clustered (`topZ < 1.2` and `margin < 0.12`). `scoreStats` is returned for diagnostics.
   - **Canonical TMDB verification:** a matching TMDB id/title+year promotes the catalog movie to 0.95+; a TMDB movie absent from the catalog becomes a persisted external My List entry instead of matching a lookalike.
3. **LLM + TMDB server pipeline (`web/lib/server/sharedLinkResolver.ts`, `web/app/api/share/match/route.ts`)**
   - `extractMovieSignalsWithGemini` uses `gemini-helium` (overridable via `GEMINI_SHARE_MODEL`) with strict JSON schema and few-shot examples for noisy YouTube/caption formats; it returns `primaryTitle`, `alternativeTitles`, `year`, `language`, `castHints`, `confidence`, `evidence` and explicitly strips actor/director/production names. `GEMINI_SHARE_VISION_MODEL` overrides the vision model.
   - TMDB search now receives the clean extracted title and retries without the year filter if the year-scoped query is empty. `resolveTmdbCanonicalForTitles` orders short acronyms behind their expanded alternatives (`G2` → `Goodachari 2`) and returns rich suggestions (`posterPath`, `overview`, `genreIds`, `voteAverage`, `releaseDate`) plus `canonical`.
   - `/api/share/match` accepts `hintTitles` (to avoid duplicate LLM extraction), passes up to 10 candidates to `gemini-decision-2` Decisions, reconciles the Decisions pick with the canonical TMDB match, and returns the canonical suggestion + `extractedTitles`.
   - Vision prompt now prioritizes literal poster title text over an actor's filmography; dual-signal disagreement (`signalConflict`) blocks external auto-add.
   - L1/L2 cache sanitization carries `extractedTitles`, `llmExtraction`, `canonical`, and `modelUsed`; Neon L2 stores these inside the existing `tmdb_suggestions` JSONB (no schema migration).
4. **Client pipeline + safe My List updates (`web/lib/shareMatcher.ts`, `web/lib/shareOutcome.ts`, `web/app/page.tsx`)**
   - Local exact matches ≥0.90 skip the network; every other share calls `/api/resolve-shared-link/` (regardless of guest/signed-in), merges local + LLM/TMDB + vision candidates, and then asks `/api/share/match/` to verify when still below 0.96.
   - `decideShareOutcome` only returns `add_catalog` for `auto_add` with both `bestConfidence` and `topMatch.confidence` ≥0.80; `confirm` opens the existing confirmation modal (never mutates watchlist); `pending` saves clues to the Pending Share Inbox.
   - `add_external` persists TMDB movie metadata in `profile.customItems` (`source: "social_share_tmdb"`, poster/overview/genres/year/score) and adds its TMDB id to `watchlist`; `customItemToMovie` renders it in My List across reloads and cloud sync.
   - Local short-form rejection no longer blocks a server LLM/TMDB rescue when the share text contains a real title (fixes `G2 THUNDER`).

### 7.3 Live verification after fixes (Agent Reach links, real Gemini + TMDB keys, real catalog)

`scratch/eval_share_live.ts` ran the real client pipeline against a local Next server (`/api/resolve-shared-link`, `/api/share/match`), real `gemini-helium` + `gemini-decision-2`, and the live TMDB API:

| Link | Final action | Identified | Confidence | My List id |
| --- | --- | --- | --- | --- |
| Dada Trailer \| NBK \| … | `add_external` | Dada (2026) | 0.99 | 1494621 |
| KING \| Official Telugu Trailer \| … | `add_external` | King (2026) | 0.99 | 1145110 |
| George Krish Official Teaser \| … | `add_external` | George Krish (2027) | 0.962 | 1618208 |
| G2 THUNDER \| Adivi Sesh \| … | `add_external` | Goodachari 2 | 0.962 | 811946 |
| MYSAA Trailer (Telugu) \| … | `add_catalog` | Mysaa (2026) | 0.96 | 1504630 |

Result: **0 failures / 5 links**, watchlist contained the five correct ids, and zero wrong lookalikes (`Kathal`, `Anand`, `Krrish`, prequel `Goodachari`) appeared in candidates. Unit suite: `web/__tests__/shareIntelligence.test.ts`, `shareServerAccuracy.test.ts`, `sharePipelineAccuracy.test.ts`, `resolveSharedLink.test.ts`, `shareMatcherAndPwa.test.ts`, `uxMicAndShareFixes.test.ts` (all pass); full web Vitest suite pass; `tsc --noEmit` + `next build` pass.

**Model choice note:** the task called for any suitable model (LSTM, GRU, LLM, transformer, etc.). Because each share is an isolated text/image sample with no per-user sequence history, an LLM transformer extractor (`gemini-helium`) + LLM classifier/ranker (`gemini-decision-2`) + vision fallback + deterministic calibrated scorer with robust statistics is the right fit; an LSTM/GRU would add training cost and cold-start risk without new signal. LLM calls are cached via L1/L2 keyed by shortcode, and exact local catalog matches bypass all network/model calls. Observed model latency can reach tens of seconds during API congestion, so exact local matches (Mysaa) stay at ~0.25 s while LLM/TMDB resolutions trade latency for accuracy.

### 7.4 Bare-link-only mode (no caption, no clue) — 2026-12-25 hardening

When only the URL is shared (`userText === ""`), the resolver now runs a three-stage fallback before giving up:

1. **TMDB retry/backoff** — `searchTmdbMovieSuggestion` retries 429/5xx/network failures up to 3 attempts (250 ms / 600 ms backoff, honoring `Retry-After`), so a transient TMDB hiccup no longer produces a sticky `canonical: null`.
2. **Alias-resolution LLM** — `expandMovieAliasWithGemini` (temperature 0, cast/crew-grounded, strict schema) expands banner/acronym titles to the official TMDB title ("G2 THUNDER" + Adivi Sesh → "Goodachari 2"); the expanded title is then verified on TMDB (≥0.7 alias confidence + exact TMDB title match required). Returns "" when unsure — no guessing.
3. **Computer-vision cross-check** — when text + alias both fail, Gemini Vision reads the literal poster/thumbnail title, its title is merged into the candidate set, TMDB is retried, and a text-vs-vision disagreement sets `signalConflict` (blocks auto-add).

**Pipeline invariant (regression-tested):** `/api/resolve-shared-link` returning `canonical: null` with raw `tmdbSuggestions` (lookalikes such as "The Truth About G2") must NEVER be promoted to a canonical/external match by the client. Unverified suggestions are hints only; without a verified canonical the share routes to Pending Share Inbox — the wrong movie is never added.

**Quota note (live run 2026-12-25 ~22:00 IST):** the configured Gemini keys are Free Tier (`20 requests/day` for `gemini-helium`). After the day's verification runs exhausted the quota, extraction/alias calls returned 429 after ~67 s of dual-key failover. Under quota exhaustion the flow degrades safely (pending inbox, never a wrong add), but correct identification requires available quota (paid tier or fresh keys). Live bare-link results before quota exhaustion: Dada → 1494621, King → 1145110, George Krish → 1618208, Mysaa → 1504630 (4/4 verified); G2 was the one link that needed the alias/vision stages and hit the exhausted quota mid-run.

### 7.6 7-platform bare-link benchmark (2026-12-25)

`web/__tests__/sharePlatformBenchmark.test.ts` runs the **real** resolver + matcher + pipeline + `applyShareDecision` state transition for all 7 platforms with realistic fixtures (oEmbed blockquote text for X/Reddit, OG description for Threads/Facebook, `__UNIVERSAL_DATA_FOR_REHYDRATION__` hydration for TikTok, login-shell + og:image → Gemini Vision for Instagram, oEmbed title for YouTube) — bare link, no caption, no clue. Assertions per platform: correct movie id in My List, zero forbidden lookalikes. Bonus case: YouTube bare link resolves with the **LLM completely unavailable** (deterministic headline heuristics + TMDB). 8/8 pass. Full evidence report: [SHARE_LINK_VERIFICATION.md](SHARE_LINK_VERIFICATION.md).

**Residual known limits:** Instagram/Facebook identification without `META_OEMBED_TOKEN` depends on Gemini Vision (quota-gated); real-device share-sheet flows need manual verification; live spot-checks require available Gemini quota.

### 7.7 Wrong user clue protection (2026-12-25)

A user-typed clue ("note") is now an **untrusted hint ranked after the link's own content**, so a wrong clue can never flip the prediction:

- `extractShareTitleHypotheses(..., userNote)` produces a `user_note` hypothesis at weight 0.8, ordered **after** the link's headline (before: the note ranked first and led TMDB resolution — a bare Mysaa link + clue "Dada" with the LLM down resolved TMDB to Dada).
- The resolver (`resolveSharedLinkServer`) excludes the note title from TMDB resolution whenever link-content titles exist; the note is only resolved when the link produced no titles at all (bare link, no signals — where the note IS the user's content).
- The matcher caps a **note-only** catalog match at the confirm tier (0.74, reason "user clue only") unless link content corroborates the same movie; on a bare link the note is treated as the user's content (unchanged auto-add).
- The extraction prompt now labels the note "(may be wrong — the shared text is authoritative; prefer it when they conflict)" instead of "trusted".
- Regression tests: wrong clue + LLM down (429 quota) → link movie wins, wrong movie never added; note-only match capped at confirm; corroborated note keeps full confidence; note ranks after headline in hypothesis order.

### 7.8 NVIDIA NIM round-robin provider failover (2026-12-25/26)

When both Gemini keys hit their Free-Tier daily limits (the exact live outage on 2026-12-25), the share pipeline now continues on NVIDIA NIM keys:

- **3-tier chain:** Gemini K1 → Gemini K2 → **NIM round-robin** → safe Pending-Inbox degradation (never a wrong add). Wrapper: `web/lib/server/llmFailover.ts` (`runWithProviderFailover`); NIM client: `web/lib/server/nimServer.ts` (OpenAI-compatible `/v1/chat/completions`, guided JSON via `nvext.guided_json` with plain-JSON fallback, vision via data-URL `image_url` parts).
- **Live key diagnostics (2026-12-26):** the user's NIM account exposes a **restricted 33-model catalog** (`GET /v1/models`) — no meta/llama chat models (410/404). Working picks discovered empirically: text `nvidia/nemotron-3.5-lightning-30b-a3b` (~0.9–2s with thinking disabled via `chat_template_kwargs: {thinking: false}`), vision `nvidia/nemotron-3.5-super-vl-120b-a12b`. Client timeouts no longer cool keys (only real 429s do); NIM timeout raised to 30s.
- **Hallucination guard (grounding):** extracted/canonical titles must appear in the shared text they claim to come from (`titleGroundedInText`, token-level). Live proof: a Threads post about *Perusu* where NIM hallucinated "Hyderabad Blues" was demoted to a suggestion; heuristics led to the correct "Perusu" → TMDB 1416889 → correct external add. Alias truncations ("G2 THUNDER" → "G2") are rejected as no-ops.
- **Round-robin + cooldowns:** `NVIDIA_NIM_API_KEYS` (comma-separated) rotates per call; only a real 429 cools a key (60s). All NIM keys failing → original Gemini error surfaced (route-level 429/503 formatting preserved).
- **Gemini circuit breaker:** a daily-limit 429 puts the failing key into a 30-min in-memory cooldown (`GEMINI_KEY_COOLDOWN_MS`) — subsequent calls skip it instead of paying the SDK's ~60s retry bleed. Transient 503s never cool keys.
- **Scope:** the 3 share-pipeline call sites only; Decisions API (`gemini-decision-2`) has no NIM equivalent and is skipped when Gemini is down (pipeline tolerates it). Voice/NLU unchanged.
- **Live verification (real links, 2026-12-26):** 7/7 PASS — Dada/King/George Krish → correct TMDB external adds; Mysaa/Srimathi (real Threads post) → catalog adds; Perusu (real Threads post) → correct external add after the hallucination guard; Goodachari 2 → safe confirm on NIM (gemini-helium handles the alias at quota reset). Latency 0.4–6.3s. Tests: `web/__tests__/nimFailover.test.ts` (16) + suite 28 files / 202 tests.
- Known limits: Goodachari 2 acronym expansion needs gemini-helium knowledge (quota-gated) — degrades to confirm-tier on NIM; IG/X/TikTok/Reddit raw post URLs were not discoverable via search indexes (news pages only) — production fixtures + the verified ladder cover them; the ladder routes weak real-world signals to Pending Inbox, never a wrong add.

### 7.9 Remaining limits

- TMDB-only movies depend on TMDB availability/metadata; if TMDB is down they route to Pending Share Inbox with the LLM-extracted title instead of guessing a catalog title.
- Private/login-walled Reels or pure hashtag-only Shorts with no title still need the thumbnail/screenshot Vision fallback or a user clue.
- Optional knobs: `GEMINI_SHARE_MODEL`, `GEMINI_SHARE_VISION_MODEL`; `TMDB_API_KEY` enables canonicalization; `GEMINI_API_KEY_1` (interactive) and `GEMINI_API_KEY_2` (ranking/decisions) preserve task-divided failover.
