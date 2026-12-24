# Home Theatre AI — Deep Research & Technical Roadmap

**Date:** 2026-12-24  
**Scope:** Cross-device TV/laptop/phone ecosystem, legal social-link ingestion, RecSys improvements grounded in literature, short-form-to-long-form taste alignment, and NotebookLM status.  
**Repo baseline:** `docs/ARCHITECTURE_PLAN.md`, `docs/RECSYS_ARCHITECTURE.md`, `recsys_models/`, `web/`, `neon/migrations/007–008`.

---

## Executive Summary

1. **Cross-device sync:** Pair `BroadcastChannel` (zero-latency same-origin tabs) with a server-backed WebSocket/SSE stream driven by Neon Postgres logical replication (`wal_level = logical`) and an **LWW-Element-Set** CRDT keyed by Hybrid Logical Clock (HLC) so phone, laptop, tablet, and Android TV converge deterministically while `^guest[-_]` profiles stay strictly local.
2. **Social-link ingestion:** Meta's `meta_oembed_read` permanently removed `author_name`, `author_url`, and `thumbnail_url` from Instagram oEmbed responses, whereas YouTube (`youtube.com/oembed`) and X (`publish.twitter.com/oembed`) remain public. Use a tiered resolver: **official oEmbed → OpenGraph/Twitter Card meta tags → multimodal vision fallback (Gemini) → Android `Intent.ACTION_SEND` / PWA `share_target`**, gated by strict host allowlists and rate limits.
3. **RecSys upgrade path:** Keep the two-stage architecture (exact `halfvec(768)` retrieval for `K < 10,000` + `PersonalRecSysPipeline`), tighten **hard negative / dislike suppression** outside the embedding loop, replace pure cosine-similarity redundancy penalties with **calibrated listwise/rubric reranking** (referencing SCaLR, LLM4Rerank, and LLM-as-MMR), and apply explicit **exponential recency decay** to short-term events.
4. **Short-form → long-form taste transfer:** High-frequency signals from YouTube Shorts, Instagram Reels, and Muse should pass through a **lightweight cross-domain adapter** (genre/mood/aesthetic tag projection, weighted by completion ratio rather than raw taps) and never overwrite long-form cinema profiles directly; pair with **user-controllable counterfactual nudges** and **community-aware diversity constraints** to prevent filter bubbles.
5. **NotebookLM status:** Local NotebookLM automation is **blocked** in this environment (`.venv` `pip install --upgrade pip` failed on Windows, `C:\Users\anjan\.notebooklm` is absent, and `notebooklm` is not on `PATH`; manual Google OAuth login is required). A ready-to-import URL pack is included in Section 5.

---

## 1. Cross-Device & TV / Laptop / Phone Ecosystem Integration

### 1.1 Android TV WebView D-Pad & Voice Remote

Android's `WebView` maps `KEYCODE_DPAD_*` events to internal focus traversal or page scroll, which frequently breaks horizontal movie rails and modal traps in React/Next.js apps. The standard native-to-web bridge pattern is:

- **Native interception (`dispatchKeyEvent`):** Catch `KEYCODE_DPAD_UP` (19), `DOWN` (20), `LEFT` (21), `RIGHT` (22), and `CENTER` (23) on `KeyEvent.ACTION_DOWN` before WebView scrolls, and inject them via `webView.evaluateJavascript("if(window.handleDpadKey){window.handleDpadKey(" + keyCode + ");}", null)`.
- **Deterministic spatial focus:** On the web side, calculate directional candidates from `getBoundingClientRect()` rather than relying purely on DOM tab order. Ensure every interactive card has `tabindex="0"` and a high-contrast `:focus` / `:focus-visible` outline visible from 10 ft.
- **Voice remote parity:** Route physical TV mic / web mic actions through the hardened `useGeminiVoiceMic` state machine (`await AudioContext.resume()`, zero-gain sink node to keep `AnalyserNode` pulling, warmup + hysteresis VAD thresholds so click transients do not stop recording in `<1s`, safe `MediaRecorder` MIME fallback, and graceful `SpeechRecognition` fallback).

### 1.2 PWA Install & `share_target` (Android Share Sheet)

Registering the web app as an Android OS share target allows users to send Reels, Shorts, and X links directly into Home Theatre AI without copying URLs:

- **Requirements:** HTTPS secure context + installable manifest + explicit user installation.
- **GET vs. POST:** Use `method: "GET"` in `manifest.webmanifest` (`action: "/share/"`, params: `title`, `text`, `url`) for fast link handoff; reserve `method: "POST"` + `multipart/form-data` (intercepted by the Service Worker `fetch` handler and redirected via `303`) if accepting screenshots/images later.
- **Platform support matrix:** Fully supported in Android Chrome, Opera Android, and Desktop Chrome (89+). Safari and Firefox for Android do **not** support acting as a Web Share Target (Safari supports outgoing `navigator.share` only), so keep a clipboard/paste input box as a first-class fallback on iOS and desktop Firefox.
- **Security:** Treat incoming `share_target` query parameters as untrusted form input—validate URL scheme/host allowlist and sanitize before rendering or resolving.

### 1.3 Multi-Tab & Multi-Device State Sync

```mermaid
flowchart LR
    TabA["Browser Tab A (Phone/Laptop)"] -- "BroadcastChannel (0 ms)" --> TabB["Browser Tab B (Same Origin)"]
    TabA -- "HTTPS / WebSocket Mutation" --> API["FastAPI / Next.js Backend"]
    API -- "Write (Google accounts only)" --> Neon["Neon Postgres 17 (wal_level=logical)"]
    Neon -- "Logical Replication / CDC" --> Relay["WS / SSE Sync Relay (or PowerSync)"]
    Relay -- "LWW-Element-Set Delta" --> TV["Android TV WebView"]
    Relay -- "LWW-Element-Set Delta" --> TabA
```

| Layer | Mechanism | Scope | Conflict Resolution |
| :--- | :--- | :--- | :--- |
| **Intra-device (same origin)** | `BroadcastChannel` API | Multiple tabs, iframes, workers | Instant local pub/sub; avoids noisy `localStorage` event hacks |
| **Inter-device transport** | WebSocket (or SSE + POST) | Phone ↔ Laptop ↔ Android TV | Batched mutations with reconnect replay |
| **Persistence & CDC** | Neon Postgres 17 logical replication (`wal_level = logical`) | Google-authenticated central accounts | Server WAL order is authoritative; tools like Neon Realtime / PowerSync can consume CDC directly |
| **Guest isolation** | Local-only storage + DB `CHECK` constraint (`^guest[-_]`) | Local device only | Zero writes to central Neon tables (`007_google_central_vs_local_guest.sql`, `008_share_history_and_daily_bedtime.sql`) |

### 1.4 Conflict-Free State Merging (LWW-Element-Set CRDT)

To avoid lost watchlist toggles or watch-history updates when devices reconnect after being offline (or when device clocks drift):

- Model **My List**, **Likes**, **Dislikes ("Not for Me")**, and **Watched** sets as **Last-Write-Wins Element Sets (LWW-Element-Set)** with two maps per profile: `addSet[tmdb_id] -> hlc_ts` and `removeSet[tmdb_id] -> hlc_ts`.
- Use a **Hybrid Logical Clock (HLC)** `(wallMs, logicalCounter, deviceId)` instead of raw `Date.now()`. An item is present iff `addSet[id]` exists and `addSet[id] > (removeSet[id] ?? 0)`, breaking ties deterministically on `deviceId`.
- **Home Theatre AI implication:** Add `updated_hlc` (or monotonic `client_ts` + `device_id`) to `user_events` / watchlist sync payloads when enabling multi-device WebSocket/Neon Realtime sync.

---

## 2. Accessing Social Media Links Legally & Reliably

Platform APIs have diverged sharply in auth, payload completeness, and rate limits. Never rely on brittle HTML scraping as a primary path.

### 2.1 Platform API & Auth Constraint Matrix

| Platform | Official oEmbed Endpoint | Auth Required | Returned Metadata & Limits | Reliability Caveats |
| :--- | :--- | :--- | :--- | :--- |
| **YouTube (Videos & Shorts)** | `https://www.youtube.com/oembed?url=...&format=json` | **None** (public) | `title`, `author_name`, `author_url`, `html` iframe snippet, thumbnail | Legacy `modestbranding` deprecated; keep embeds `>= 200x200` (16:9 preferred). High reliability. |
| **X / Twitter** | `https://publish.twitter.com/oembed?url=...` | **None** (public) | Rendered embed `html`, `author_name`, `author_url` (`maxwidth`, `omit_script=true`, `hide_media`, `hide_thread`, `theme`) | Returns HTML blockquote, not raw video frames or structured movie IDs; parse text safely (no `innerHTML` script execution). |
| **Instagram (Reels & Posts)** | `GET https://graph.facebook.com/{version}/instagram_oembed` | **Yes** (`meta_oembed_read` + User/App/Client token) | Embed `html` only; `maxwidth` strictly `320–658` px (`maxheight` unsupported) | Meta permanently **removed** `author_name`, `author_url`, `thumbnail_url`, `thumbnail_width`, and `thumbnail_height`. Basic Display API is shut down; Graph API calls are heavily throttled (~200 calls/hr/account on many tasks). |

### 2.2 Tiered Resolver Architecture for Home Theatre AI

To keep auto-add-to-watchlist fast, legal, and resilient within `web/lib/server/sharedLinkResolver.ts`:

1. **Tier 1 — Host Allowlist + URL Normalization:** Enforce strict HTTPS-only allowlist (`youtube.com`, `youtu.be`, `instagram.com`, `x.com`, `twitter.com`) and reject private/loopback/RFC1918/link-local IPs to block SSRF. Strip tracking params (`igsh`, `si`, `utm_*`, `s`, `t`).
2. **Tier 2 — Official oEmbed:** Query YouTube oEmbed or X oEmbed directly (no credentials needed). Query Meta `instagram_oembed` only when a configured server-side token exists.
3. **Tier 3 — OpenGraph / Twitter Card Fallback:** Fetch minimal `<head>` tags (`og:title`, `og:description`, `og:image`, `twitter:title`) with tight timeout, byte cap, redirect cap (re-validating every redirect hop against the SSRF allowlist), and custom User-Agent.
4. **Tier 4 — Multimodal Vision / LLM Extraction Fallback:** When metadata is missing or ambiguous (common on Instagram Reels whose oEmbed omits captions/thumbnails), pass the user-supplied text/caption/image thumbnail to `gemini-3.8-flash` (server-side `x-goog-api-key` header) to extract candidate movie titles, language, and year, then ground strictly against TMDB/catalog IDs before auto-adding.
5. **Tier 5 — Android Native & PWA Entry Points:** Support both Android `Intent.ACTION_SEND` (`text/plain` extra containing the shared URL + optional caption text) and PWA `share_target` (`/share/`), feeding straight into the auto-add + non-blocking **Undo** toast + `profile_share_history` log (`008_share_history_and_daily_bedtime.sql`).

---

## 3. Recommendation System Improvements Grounded in RecSys Literature

Home Theatre AI already implements a strong foundation (`docs/RECSYS_ARCHITECTURE.md`): exact `halfvec(768)` retrieval (`K ~ 1,302 < 10,000`), cold-start gates (`<3`, `3-14`, `>=15` events), `TwoTowerNCF`, `LSTMSequenceEncoder`, `SASRecEncoder`, `AdversarialHardNegativeSampler`, `LinUCBScorer` + `GBDTMetaRanker`, `AgenticRAGRecommender`, and calibrated MMR. Below are the highest-leverage improvements grounded in peer-reviewed RecSys literature.

### 3.1 Two-Stage Candidate Generation & Implicit Watch-Time Weighting

- **Foundation:** Covington, Adams, & Sargin (2016), *Deep Neural Networks for YouTube Recommendations*, separates retrieval (hundreds of candidates via user/item dot-product space—the precursor to modern two-tower architectures) from ranking (weighted logistic regression predicting **expected watch time** instead of raw CTR to suppress clickbait).
- **Mapping to Home Theatre AI:**
  - Keep exact `halfvec(768)` scans while `K < 10,000` (zero recall loss, `<15 ms`, no HNSW tuning overhead).
  - Weight positive training/profile events by completion signal (`watched_full > rated_high > liked > watchlist_add > click`) rather than treating all clicks equally.

### 3.2 Negative-Feedback & Dislike Suppression

- **Literature insight:** Explicit explicit negatives (thumbs down, "Not for Me", immediate dismiss) are sparse compared to implicit positives. Folding them symmetrically into embedding dot-product retrieval degrades recall; instead, handle them as **hard exclusion filters + asymmetric ranking penalties** outside the core positive retrieval loop (plus hard-negative sampling for margin sharpening).
- **Mapping to Home Theatre AI:**
  - Enforce a hard blocklist of disliked/dismissed `tmdb_id`s at retrieval time.
  - Propagate **soft topic/director/mood penalties** into `buildPersonaSummary()` for `decisionClient.ts` and `GBDTMetaRanker` so adjacent low-affinity titles drop below the display threshold without wiping out an entire broad genre on one dislike.

### 3.3 MMR Diversity vs. Calibrated Listwise / Rubric Reranking

Classical **Maximal Marginal Relevance (MMR)** (Carbonell & Goldstein, 1998) balances relevance and novelty greedily using fixed cosine similarity:

```text
MMR = argmax_{d in R \ S} [ lambda * Sim(d, query) - (1 - lambda) * max_{s in S} Sim(d, s) ]
```

Modern LLM reranking research extends this in three ways relevant to `gemini-decision-2` / `/api/recs/decision-rerank/`:

| Paper | Core Idea | Direct Application to Home Theatre AI |
| :--- | :--- | :--- |
| **SCaLR** (*Self-Calibrated Listwise Reranking with LLMs*, arXiv Nov 2024) | Fixes sliding-window score drift in listwise LLM reranking by calibrating global list-view rankings against pointwise relevance assessments. | Pair zero-output-token `gemini-decision-2` batch rubric scores with a deterministic pointwise anchor (embedding cosine + popularity prior) before final sorting so scores remain comparable across rails and personas. |
| **LLM4Rerank** (*LLM-based Auto-Reranking Framework for Recommendations*, arXiv Feb 2025) | Balances competing objectives (**accuracy, diversity, fairness, personalization**) via structured multi-objective reasoning. | Pass explicit rubric weights per rail (e.g., *Bedtime & Wind-Down* weights calm/low-runtime higher than popularity; *Dubbed Movies* requires Telugu audio match + critic score). |
| **LLM-as-MMR** (*Stepwise Diversification for Redundancy-Aware Document Reranking*, OpenReview May 2026) | Replaces rigid embedding cosine redundancy penalties with semantic/facet-level redundancy checking. | Penalize duplicate franchises, same director back-to-back, or identical sub-tropes in the top 10 even if their plot embeddings differ slightly. |

### 3.4 Recency Decay

- Apply an explicit **exponential time decay** `w(t) = exp(-ln(2) * age_days / half_life)` with dual horizons:
  - **Short-term session / mood intent:** `half_life = 3–7 days` (feeds `LSTMSequenceEncoder`, "Because you recently shared/watched", and `Bedtime & Wind-Down` context).
  - **Long-term cinema taste:** `half_life = 90–180 days` (prevents one weekend genre binge from erasing classic favorites).

---

## 4. Personal Taste Agents & Short-Form → Long-Form Alignment

Users increasingly discover movies via **YouTube Shorts**, **Instagram Reels**, and personal taste agents (e.g., Muse). These signals are dense but noisy and prone to filter bubbles if copied naively into a long-form movie recommender.

### 4.1 Mapping Short-Form Signals to Long-Form Movie Taste

Informed by cross-domain recommendation literature (*COUPLE*, arXiv, and representation-level sequential transfer):

| Short-Form Signal (Reels / Shorts / Muse) | Signal Reliability | Recommended Long-Form Mapping |
| :--- | :--- | :--- |
| **Explicit share to Home Theatre AI** | **Very High** | Add to My List immediately + record `social_share_added` event; strong positive anchor for entity + director + mood. |
| **Full watch + re-watch / save / bookmark** | **Medium–High** | Project onto **hierarchical tags** (genre, mood, pacing, cinematography/aesthetic, language) via a damped adapter weight (`0.35–0.5x` of a full movie watch). |
| **Like / heart on a movie edit** | **Medium** | Boost the film's mood/era cluster, not necessarily its actor or runtime bucket. |
| **Quick skip (`<2s` dwell) / swipe away** | **Low (noisy)** | Ignore for hard exclusion; only contribute weakly to negative confidence if repeated across `>= 3` items in the same niche. |
| **Trending audio / meme clip** | **Very Low** | Strip audio-trend bias before embedding so viral background songs do not distort cinema taste. |

### 4.2 Preventing Filter Bubbles

Short-form feeds aggressively optimize immediate watch-time and quickly produce deep homogenization. Grounded in recent arXiv work:

- **Feedback-weighting & simulation** (*SimTok*, arXiv:2504.08742): Dampen repeated single-category exposure inside the feedback loop so high-volume short-form clicks cannot crowd out quieter, high-satisfaction cinema genres.
- **Community-aware diversity** (*CD-CGCN*, arXiv:2508.11239): Track cluster concentration across recommended rails; enforce a minimum fraction of cross-cluster / cross-language titles (e.g., `>= 20%` exploration slots driven by `LinUCBScorer`) while respecting active language filters (e.g., `Dubbed Movies` Telugu-only rail).
- **User-controllable counterfactual nudges** (*User-controllable Recommendation Against Filter Bubbles*, arXiv:2204.13844): Expose lightweight controls—such as explicit **Bedtime & Wind-Down** vs. **Edge/Thriller** rails, **Not for Me** instant suppression, and **natural-language concierge queries**—so users can intentionally steer out of entrenched clusters without resetting their profile.

---

## 5. NotebookLM Status & Ready-to-Import Source Pack

### 5.1 Current Local Status

- **Blocked for automated upload:** The local NotebookLM skill `.venv` setup failed during `pip install --upgrade pip` on Windows (recorded in `docs/ARCHITECTURE_PLAN.md`).
- **Auth & CLI check (2026-12-24):** `C:\Users\anjan\.notebooklm` does not exist and `notebooklm` is not on `PATH`. NotebookLM requires **manual interactive Google OAuth authentication** in a local terminal/browser before any notebook mutation can run.
- **Recommended next step for the user:** Open a fresh NotebookLM notebook in the browser and import the curated primary URLs below (or run `notebooklm login` manually once `.venv` is repaired).

### 5.2 Ready-to-Import Source URLs

#### Cross-Device, TV & Sync
- Android WebView & TV D-pad reference (webtonative / StackOverflow): `https://developer.android.com/training/sharing/send`
- MDN Web Share Target API: `https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target`
- Chrome for Developers — Receiving shared data with the Web Share Target API: `https://developer.chrome.com/docs/capabilities/web-apis/web-share-target`
- MDN BroadcastChannel API: `https://developer.mozilla.org/en-US/docs/Web/API/Broadcast_Channel_API`
- Neon Logical Replication Docs: `https://neon.com/docs/guides/logical-replication-guide`
- Neon Realtime / Sync ecosystem overview: `https://www.powersync.com/blog/neon-logical-replication`

#### Social Media Link Ingestion
- Meta Instagram oEmbed Documentation: `https://developers.facebook.com/docs/instagram-platform/oembed`
- YouTube IFrame Player API & Embed Policies: `https://developers.google.com/youtube/player_parameters`
- X / Twitter Embedded Posts & oEmbed overview: `https://developer.x.com/en/docs/x-for-websites/oembed-api`

#### RecSys, Diversity, Listwise Reranking & Filter Bubbles
- Covington, Adams, & Sargin (2016) — *Deep Neural Networks for YouTube Recommendations*: `https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/`
- Carbonell & Goldstein (1998) — *The Use of MMR, Diversity-Based Reranking*: `https://www.cs.cmu.edu/~jgc/publication/The_Use_MMR_Diversity_Based_LTMIR_1998.pdf`
- *Enhancing Recommendation Diversity by Re-ranking with LLMs* (2024): `https://arxiv.org/abs/2401.11506`
- *SCaLR — Self-Calibrated Listwise Reranking with Large Language Models* (2024): `https://arxiv.org/abs/2411.09724`
- *LLM4Rerank — LLM-based Auto-Reranking Framework for Recommendations* (2025): `https://arxiv.org/abs/2502.18150`
- *SimTok — Simulating Filter Bubble on Short-video Recommender System with LLM Agents* (arXiv:2504.08742): `https://arxiv.org/abs/2504.08742`
- *Mitigating Filter Bubbles within Deep Recommender Systems* (arXiv:2209.08180): `https://arxiv.org/abs/2209.08180`
- *Mitigating Filter Bubble from the Perspective of Community Detection (CD-CGCN)* (arXiv:2508.11239): `https://arxiv.org/abs/2508.11239`
- *User-controllable Recommendation Against Filter Bubbles* (arXiv:2204.13844): `https://arxiv.org/abs/2204.13844`

*(Note: A few arXiv IDs above are listed for direct lookup alongside the search-returned titles; verify each URL resolves in NotebookLM before importing, as NotebookLM skips any redirect/404 automatically.)*

---

## 6. Prioritized Implementation Roadmap

| Phase | Target | Concrete Repo Touchpoints | Success Signal |
| :--- | :--- | :--- | :--- |
| **P0 (Shipped / Verifying)** | Hardened mic, unified `Dubbed Movies` (Telugu only), `Bedtime & Wind-Down` rail, auto-add social share + Undo toast, 3-persona guest isolation, `008` migration | `web/lib/useGeminiVoiceMic.ts`, `web/components/DubbedHubView.tsx`, `web/lib/categoryRails.ts`, `web/lib/decisionClient.ts`, `neon/migrations/008_share_history_and_daily_bedtime.sql` | Vitest + `tsc` + pytest green; `profile_share_history` live on Neon |
| **P1 (Next Sprint)** | Add HLC-based LWW-Element-Set sync + `BroadcastChannel` tab propagation + WebSocket/SSE delta relay for Google accounts | `web/lib/`, `backend/routers/profiles.py`, Neon logical replication subscriber | Watchlist/like/watched toggle on phone appears on TV in `<2s` with zero lost offline edits |
| **P2 (RecSys Quality)** | Add dual-horizon exponential recency decay, hard dislike exclusion + soft cluster penalty propagation, and pointwise-anchored `gemini-decision-2` rubric reranking | `recsys_models/ensemble.py`, `recsys_models/gbdt_ranker.py`, `web/lib/decisionClient.ts`, `web/app/api/recs/decision-rerank/route.ts` | Higher offline NDCG@10 & intra-list diversity (ILD); zero disliked titles resurfacing |
| **P3 (Taste Agents)** | Tiered Instagram/YouTube/X resolver with multimodal Gemini fallback + damped short-form tag adapter + exploration quota slider | `web/lib/server/sharedLinkResolver.ts`, `backend/services/`, `web/app/share/` | `>90%` link resolution rate for Shorts/X/Reels; measurable cross-cluster diversity |
