# Movie Section Recommendations — Research Report & Upgrade Plan

Date: 2026-12-13 · updated 2026-12-15 (see §6 for the Agent Reach re-run and shipped recommendation-experience upgrade)
Method: agent-reach channels `web` (Exa) + `reddit` (public-web) + local code audit of
`generate_feed.py`, `recommender.py`, `agent_reach_sources.py`, `social_pulse.py`, `telugu_classifier.py`.

---

## 1. What the developer blogs say

### Netflix Tech Blog + ACM "The Netflix Recommender System"
- **One ranker per row type.** Netflix does not use one algorithm: PVR drives genre rows,
  Top-N drives Top Picks, a *Trending Now* ranker uses short windows (minutes → days),
  a *Continue Watching* ranker uses time-elapsed / stop-point / what-was-viewed-since,
  and *sims* drives "Because You Watched" rows.
- **The page is ranked too.** Row selection + row ordering is personalized for
  relevance AND page diversity — tens of thousands of candidate rows, no fixed template.
- **Trending ≠ popular.** Short-term temporal spikes with "the right dose of personalization"
  beat all-time popularity for nightly decisions.
- **Never rank on predicted-rating alone** (too niche) or popularity alone (too generic) — blend.
- **Evidence builds trust**: every row title explains the connection ("Because you watched …").

### JustWatch × Enjins engineering case study (Feb 2026)
- **Two-tower model**: learns from user–title interactions *plus* metadata — genres, themes,
  actors, release dates, plot text, even poster visuals.
- **Cold start solved with metadata**: brand-new titles are recommendable on release day,
  exactly when discoverability matters — never wait for interaction data.
- **Popularity bias vs taste relevance**: they explicitly tuned the balance so power users
  see niche "hidden gems", not just mainstream hits.
- **Streaming Charts**: daily / weekly / monthly popularity rank per country **plus rank-change
  (▲▼)** — the trend signal they expose to partners. Also "WhyToWatch" — short human blurbs
  for why a title deserves your evening, more persuasive than a % match.

### IMDb (help docs, community forums, AWS ML blog, MovieBrain RecSys 2014 paper)
- **Top Picks** = item-item collaborative over your ratings + watchlist, and **every card shows
  the titles the recommendation was based on**. Anonymous users get recs from recently
  visited titles.
- **More Like This** uses genres, country, actors, keywords; deliberately *holds back* brand-new
  titles until enough signal exists; different devices get different slices for variety.
- **Fan Favorites** = titles receiving the most positive ratings *right now* (fresh quality signal).
- Forum-confirmed pain points: recs full of already-watched titles; no per-card
  "Not interested" (they shipped the (i) icon after complaints); fake-feeling match scores.
- **MovieBrain finding**: user-controllable recommendations (include/exclude filters, weight
  sliders, hide-per-card) measurably increase satisfaction vs black-box recs.
- **IMDb × AWS blog**: they personalize *inside search* — search results re-ranked per user.

## 2. What Reddit users really want (direct quotes)

| Want | Evidence |
|---|---|
| **Mood-based picks** | "If it could recommend something based on how I'm currently feeling, and it really hits. Then I'll be damned." — top comment, r/AskReddit |
| **Hidden gems for heavy watchers** | "Hidden gems, very specific matches, recommendations based on mood" — r/movies dream-engine thread |
| **Filter out what I've seen** | "We mostly get recommended stuff we've already watched. How hard is it to screen out what we've already seen?" — r/netflix |
| **Include + exclude filters** | "Fully searchable with both inclusion and exclusion" — r/AskReddit |
| **Don't start me from scratch** | "Import from another site; imdb, trakt, letterboxd" — r/MovieSuggestions |
| **Rich sortable tags** | "Tags for everything — year, country, director, runtime, rating, awards, cast" |
| **Quality-first, honest labels** | "Show me good stuff! I don't care what it is!" + anger at fake "95% match" |
| **Kill decision paralysis** | "We spend 30 minutes every night trying to pick… end up rewatching something we've already seen" (39 pts); "popcorn is cold" (14 pts, 59 comments); top-voted self-hacks: **randomizer dice** and **runtime-aware picks** |
| **Rate-to-onboard taste** | "Show a large selection of popular movies so I can quickly rate everything and build my taste profile" |
| **Better keyword search** | "Search 'crocodile' → fetch all movies with the creature, not just Crocodile Dundee" |
| **Couples matching** | "Swipe separately, it only shows what you agree on — worked surprisingly well" |

**Top complaints to avoid:** same titles pushed for weeks; wrong-genre "More like this"
(funny+heartwarming → Peaky Blinders/horror); % match that always says 95%; zero manual
genre control; discovery rows ignoring the watched list.

## 3. Gap analysis vs the current build

Already strong (keep): daily 00:00 IST refresh, MMR-lite diversity with run caps,
honest `why_text` reasons, genre/language coherence gates, watched/liked/rated/hidden
/"Not for me" controls, OTT platform filters, social pulse with fan-hype damping.

Gaps ranked by user value:

1. **No top-level mood control** — mood rails exist but the user cannot say "I'm in the
   mood for X tonight"; they must scroll to find the rail.
2. **Popularity term actively suppresses hidden gems** — `quality_score` caps popularity
   contribution but has no niche-boost lane; Reddit's heavy watchers never see gems.
3. **Watched titles can still appear in discovery rails** — exclusion is claimed for
   for-you only ("New picks, no repeats"), not for Just Added / Spotlight / mood rails.
4. **No trending velocity** — social mentions count volume, not *spikes*; no ▲ rank-change
   badges (JustWatch's most persuasive signal).
5. **No decision-paralysis killer** — no dice/roll button, no runtime filter, no
   "tonight's pick".
6. **Cold-start taste profile** — new TV shows generic rails; no 60-second rate-onboarding,
   no import from IMDb/Letterboxd.
7. **Rails are in fixed order** — Netflix ranks the rows themselves; we don't.
8. **Search is title/mood only** — no keyword (TMDB keywords), no include/exclude,
   no min-rating/max-runtime, no personalized result ranking.
9. **No per-card evidence** — for-you says "Because you watched X" for the rail, but
   individual cards don't cite the anchor title (IMDb Top Picks does).

## 4. How to achieve it — prioritized plan

### P0 — biggest wins, smallest diffs

**P0.1 "Tonight's Mood" selector in the header** (Reddit #1 ask)
- Add a `ht-chip` row in the header dock: `Feel like: Light · Tense · Emotional · Fun · Epic · Scary`.
- On select, re-order rails via existing `rank_rail` + `MOOD_CONFIG` and scroll the matching
  mood rail to top; hero re-picks from that mood's best `quality_score`.
- Files: `generate_feed.py` (header + client script), reuse `recommender.rank_rail`.

**P0.2 Hidden Gems rail** (JustWatch power-user lane)
- Gate: `bayesian ≥ 7.0`, `popularity ≤ P40 of catalog`, `social mentions ≥ 1`, not watched.
- Render after mood rails: "Hidden Gems — big quality, little noise".
- Files: `recommender.py` (new `is_hidden_gem`), `generate_feed.py` (one `_render_rail_section`).

**P0.3 Watched exclusion everywhere**
- One shared `exclude_seen(movies, watched_ids)` applied to every discovery rail build;
  watched titles remain visible in Your Library and modal "More like this" only.
- Directly answers the 50-point r/netflix complaint.

**P0.4 Dice button** (Reddit's own top-voted hack)
- Header chip "Roll for tonight" → picks one high-quality, runtime-fitting, unwatched title
  and opens its modal. Zero new infrastructure; pure `quality_score` + RNG seeded by date.

### P1 — trend signals & trust

**P1.1 Trending velocity + rank-change badges**
- In `social_pulse.py`, compute mention deltas (24h vs trailing 7d mean); titles with
  velocity > threshold get `trend: rising` and a "▲ trending" chip on the card.
- Rename rail subtitle to quantify: "Spiking on X & Instagram in the last 3 days".

**P1.2 Per-card evidence anchors** (IMDb Top Picks pattern)
- For-you cards render "Like *{anchor.title}*" (the watched/liked title that produced the
  match) under the title, capped at one line. Pure client-side from existing lead logic.

**P1.3 Personalized rail ordering**
- Score each rail = max/mean `quality_score` of its items *after* user taste adjustment
  (liked-genre boost already exists in classifier); sort rails by that score, keep
  Just Added and Trending pinned top. One function in the client script.

**P1.4 Search upgrades**
- Add filter chips in the overlay: min rating, max runtime, include/exclude genres,
  platform. Wire to existing client catalog. Add TMDB `/search/keyword` fallback for
  "crocodile"-style queries at build time.

### P2 — taste onboarding & ecosystem

**P2.1 60-second taste onboarding**
- First-run overlay: 16 popular Telugu classics, thumbs up/down each → seeds liked/disliked
  sets → immediate personalized rails instead of generic ones.

**P2.2 Import taste**
- Accept pasted IMDb/Letterboxd CSV in the Library section; fuzzy-match titles to catalog;
  pre-seed watched/liked sets. One parser module + modal.

**P2.3 JustWatch partner API (optional, paid)**
- If adopted: daily Streaming Charts ranks + ▲▼ badges, upcoming release dates for titles
  without offers, and their WhyToWatch blurbs. Requires partner token; the current
  OTT-pick layer can stay as the free fallback.

**P2.4 Continue Watching row** — last 5 opened-but-unwatched modals, "resume where you left"
  (Netflix's ranker-lite: recency + platform match).

### Suggested PRD tasks (drop-in)
- [ ] Task A: Tonight's Mood selector + hero re-pick → verify pytest tests + Playwright
- [ ] Task B: Hidden Gems rail + `is_hidden_gem` unit tests
- [ ] Task C: Global watched-exclusion + regression test that Just Added drops seen titles
- [ ] Task D: Dice button (deterministic seed) + modal opens in-page
- [ ] Task E: Trending velocity + ▲ badge in social_pulse + card markup
- [ ] Task F: Per-card evidence anchor text in for-you rail
- [ ] Task G: Search filters (rating / runtime / include-exclude genre)
- [ ] Task H: Taste onboarding overlay + import parser

## 5. Sources
- Netflix Tech Blog — "Beyond the 5 stars", "System Architectures for Personalization", Page Simulator; ACM CSUR "The Netflix Recommender System" (Gomez-Uribe & Hunt)
- JustWatch × Enjins case study (enjins.com/case/justwatch) — two-tower, cold-start metadata, hidden-gem balance
- JustWatch Content Partner API docs — Streaming Charts (daily/weekly/monthly rank + change), WhyToWatch
- IMDb Help — "What to Watch FAQ" (Top Picks evidence, Fan Favorites, More Like This), community forum threads on already-watched recs and the (i) not-interested control
- Dooms et al., RecSys 2014 — "MovieBrain: interactive settings and filters" (user control ↑ satisfaction)
- r/AskReddit, r/MovieSuggestions, r/movies, r/MovieRecommendations, r/netflix, r/androidapps, r/Letterboxd — feature-want threads and decision-paralysis threads, 2021–2026

---

## 6. 2026-12-15 Agent Reach re-run — recommendation *experience* upgrade

Method: Agent Reach 1.6.1 `web` channel (Exa search + Jina/Exa reader) across developer/design blogs, streaming UX playbooks, 2025–2026 product case studies, recommender-systems papers, and oss recommendation plugins. `reddit` and `twitter` channels returned `NEED_SETUP` (the OpenCLI browser extension was not installed in the Agent Reach browser), so community threads were sampled through Exa `site:reddit.com` queries; GitHub search returned no matches for the narrow query, and the Jellyfin Reco+ plugin was read directly. Verified against the shipped build on 2026-12-15: Hidden Gems, rating-driven alike, Roll for tonight, Pick Likes, 1–5 ratings, Not for me, and Just Added are already live; the four gaps below are what this pass implements.

### 6.1 What newer platform work adds

| Platform / source | Published finding | What this upgrade does |
|---|---|---|
| **Netflix Tech Blog — Foundation Model for Personalized Recommendation** (Mar 2025) & **FM-Intent** (May 2025) | Netflix runs specialized models per job, including a distinct **Continue Watching** ranker. FM-Intent predicts session intent across action type (discover vs continue), genre preference shift per session, movie/show type, and time-since-release. | Adds a dedicated **Continue Watching** shelf backed by local OTT-launch signals (honestly labelled; no fabricated resume position), keeping it separate from taste ranking. |
| **JustWatch × Enjins** (Feb 2026) & **JustWatch Streaming Charts** | Two-tower metadata model fixes cold start and popularity bias; streaming charts expose daily/weekly/monthly rank **plus rank-change** (▲▼). | Cold start is already served by Hidden Gems + freshness; this pass closes the *user-side* cold start with a pick-three onboarding prompt (rank-change badges need a committed history snapshot — noted as next). |
| **Tubi personalization foundation** (Sriram PK) | New users saw generic rows and spent 7+ minutes browsing; compact genre-preference **pills** collected preferences fastest, and personalization was treated as a continuous capability, not just an onboarding feature. | Pick-three prompt routes into the existing compact Pick Likes list; taste signals continue to update rails through likes, ratings, watched and launches. |
| **HBO Max personalised onboarding** (Christina Eland, 2025–2026) | Across a 12-week, ~1.6M-profile-per-arm experiment, 35% started onboarding; genre-and-brands-first flows lifted My List adds after day one ~50% with no viewing loss. | Non-blocking first-run card asks for three titles before any watch history exists; copy states it is device-local and can be skipped with one button. |
| **Accedo — streaming UX layout** (Nov 2025) | Row order dictates the journey: 83% of users choose from the first three homepage rows; mood/occasion themes increase discovery. | Pins editorial rows first, then orders mood/genre/Hidden Gems/Classics rails by computed taste affinity; reorders cheaply in DOM. |
| **Fora Soft — streaming UX 2026** (Nov 2026) | Persistent **Continue Watching** shelf is the highest-value navigation element (48% say pinned Continue Watching would make them keep a subscription; 43% pinched watch list); recipe: Continue Watching → Trending/New → 6–10 personalized rows → themed rows; explain rows; give new users a pick-three card. | Continue Watching shelf goes first when non-empty; pinned Just Added/New/Spotlight/Trending stay next; mood rails become personalized; onboarding prompt is a pick-three card. |
| **Cine.pick decision-energy rebuild** (Jul 2026) | Two entry modes — "decide for me" randomizer/mood test vs "analyze my DNA" swipe flow; 10-film like/skip works because recognition beats recall; "Why this film?" is the trust layer. | Roll for tonight already covers decide-for-me; configurable rails let viewers control how much work tonight takes; explanation anchors are added to every For You card. |
| **Jellyfin Reco+ plugin** (crocodile13) | Taste profile weights watched, abandoned, rated, favourited, hidden and requested titles; **every recommendation states its reason**; freshness/popularity/ratings only break ties between taste matches; diversity and no row-to-row duplicates. | For You reasons now cite a concrete liked/rated/watched anchor per card; low ratings still subtract; list capped and deduped. |
| **ACM 2025 explanation studies** — "Tell Me the Good Stuff" (Jun 2025), "When Recommendations are Explainable" (Dec 2025), "Contextualizing Recommendation Explanations with LLMs" (NUS, 2025) | Concrete per-item reasons (e.g., "because you watched X") improve understanding and trust more than generic labels or fake precision; overly long/global explanations do not. | Reasons stay two short bits max naming an actual anchor title ("Like Athadu, same mood" / "Because you liked X"), rather than adding more % scores. |

### 6.2 Implementation mapping (this pass)

1. **Continue Watching shelf** — local `ht_in_progress_v1` records OTT launches (id, timestamp, platform); rail renders above Just Added only when qualifying unseen-by-hidden titles exist; Mark Watched / Not for me clears the record; respects language, OTT, profile, and mood filters.
2. **Pick 3 onboarding prompt** — first-run card only when no watched/liked/rated/in-progress signals exist; "Pick 3" opens the existing likes picker in onboarding copy; "Not now" persists dismissal; no overlay is auto-opened and TV focus stays on Hero Play.
3. **Taste-ordered discovery rails** — first five editorial rows stay pinned; remaining mood rails plus Hidden Gems and 2000s Classics sort by taste affinity; Library always last; no-signal state restores the original order.
4. **Per-card evidence anchors** — every For You card cites its strongest taste anchor (`Like X` / `More like X`) plus at most one secondary reason; first card keeps the existing lead phrase; empty fallback is "matches your taste".

### 6.3 Still open after this pass

- Trending **rank-change badges (▲▼)** need a committed day-over-day mention/rank snapshot; JustWatch's chart model is the reference.
- Runtime-aware filtering / search filters need a `runtime` field in the catalog (not present in `.catalog_cache.json` today).
- IMDb/Letterboxd paste-import and true playback progress need either user-supplied data or a player/telemetry integration; the current Continue Watching shelf is deliberately launch-based.
- JustWatch Content Partner API remains an optional paid track for WhyToWatch blurbs and official chart ranks.

### 6.4 Sources (2026-12-15 pass)
- Netflix Tech Blog — Foundation Model for Personalized Recommendation (2025-03-21): https://netflixtechblog.com/foundation-model-for-personalized-recommendation-1a0bd8e02d39
- Netflix Tech Blog — FM-Intent: Predicting User Session Intent (2025-05-21): https://netflixtechblog.com/fm-intent-predicting-user-session-intent-with-hierarchical-multi-task-learning-94c75e18f4b8
- Netflix Tech Blog — Page Simulator (2019): https://netflixtechblog.com/page-simulator-fa02069fb269
- JustWatch × Enjins case study (2026-02-07): https://enjins.com/case/justwatch/
- JustWatch Streaming Charts (daily rank + position change): https://www.justwatch.com/us/streaming-charts
- Tubi personalization foundation — Sriram PK: https://www.srirampk.com/personalization
- HBO Max personalised onboarding — Christina Eland (2025–2026): https://www.christinaeland.co.uk/design-portfolio/hbo-max-personalised-onboarding
- Accedo — Best streaming UX practices (2025-11-18): https://www.accedo.one/knowledge/user-experience-principles-for-ott-layout-design
- Fora Soft — Best Streaming App UX in 2026 (2026-11-15): https://www.forasoft.com/blog/article/streaming-app-ux-best-practices
- Cine.pick decision-energy rebuild — DesignGrounds (2026-07-08): https://design-grounds.com/blog/cinepick-decision-energy/
- Jellyfin Reco+ plugin: https://github.com/crocodile13/jellyfin-plugin-recoplus
- Movie Rails: Building a Streaming Recommendation Engine from Scratch (2026-03-27): https://lewiswcampbell.com/blog/movie-rails-capstone.html
- ACM — "Tell Me the Good Stuff: User Preferences in Movie Recommendation Explanations" (2025-06-12): https://dl.acm.org/doi/10.1145/3708319.3733676
- "When Recommendations are Explainable: an Eye-Tracking Study" (2025-12-27): https://dl.acm.org/doi/10.1007/s10796-025-10670-7
- "Contextualizing Recommendation Explanations with LLMs: A User Study" (2025-08-19): https://arxiv.org/html/2501.12152


## 7. 2026-12-16 English Feel-Good Romance, Cross-Device TV/Mobile/Tablet/Laptop & OTT Blog Research

Method: `agent-reach` (`web` channel) + web search across Netflix Tech Blog, JioHotstar Design/Engineering, MX Player Blog, Android TV 10-foot UI guidelines, and Reddit (`r/movies`, `r/MovieSuggestions`). Full design thesis: `docs/plans/2026-12-16-english-ux-design-thesis.md`.

### 7.1 Engineering & UX Findings (Netflix, JioHotstar/MX Player, Android TV)
- **Netflix Tech Blog — *Bringing Rich Experiences to Memory-Constrained TV Devices*** (`netflixtechblog.com`): Smart TVs span high-end consoles to low-memory embedded panels; UI features must degrade gracefully (no heavy GPU blurs on TV cards, deterministic key responsiveness, fallback experiences designed upfront).
- **Netflix Tech Blog — *Decision Making at Netflix*** & ***System Architectures for Personalization and Recommendation*** (`netflixtechblog.com`): Decompose recommendation stages (offline/nearline/online) and validate layout changes empirically.
- **JioHotstar Design — *From "Not For Me" to "Hotstar Knows Me": Designing Content Reactions*** (`jiohotstar.design/stories/content-rating`, Nov 2025): Watch time alone is a false positive ("finished a show just to see how badly it ended"). Explicit reactions (love / not-for-me) paired with immediate visible re-ranking ("Because You Loved") build a Trust-Engagement Loop.
- **MX Player Engineering & Design** (`blog.mxplayer.in`) & **Android TV 10-Foot UI Guidelines**: Keep critical controls inside a 5% overscan safe zone, enforce a single visible D-pad focus ring (`4px` + inner rim), avoid hover-only actions, and provide voice / phone-mic (`remote.html`) alternatives to D-pad typing.

### 7.2 Reddit English Feel-Good Romance & 2000s+ Hidden Gems (`r/movies`, `r/MovieSuggestions`)
Anchor vibe: *Definitely, Maybe* (2008) & *The Girl Next Door* (2004) — warm, nostalgic, energetic 2000s+ rom-coms and hidden gems:
- *Definitely, Maybe* (2008), *The Girl Next Door* (2004), *A Lot Like Love* (2005), *Just Like Heaven* (2005), *Music and Lyrics* (2007), *Chasing Liberty* (2004), *First Daughter* (2004), *Win a Date with Tad Hamilton!* (2004), *It's a Boy Girl Thing* (2006), *Nick and Norah's Infinite Playlist* (2008), *She's Out of My League* (2010), *Take Me Home Tonight* (2011).
- All English recommendations and category pools must enforce `release_year >= 2000` (pre-2000 English outliers excluded).

---

## 2026-12-19 Agent Reach Architecture & Recsys Research

Using the agent-reach skill (channel `web` / Exa backend + channel `github` / `gh` backend; channel `reddit` hung on OpenCLI browser fallback and was substituted with `agent-reach web search` `site:reddit.com` queries and `search_web`).

### 8.1 Hybrid Movie Recommendation Pipelines (Candidate Generation -> Feature Scoring -> MMR -> Calibrated Explanations)

| Source | Concrete Takeaway | Action for Home Theatre AI |
|---|---|---|
| [`aryanchougule/youtube_video_recommender_system` — `rerank.py`](https://github.com/aryanchougule/youtube_video_recommender_system/blob/main/src/recsys/policy/rerank.py) | Pointwise rankers score items independently and stack near-duplicates. Stage 3 policy reranking applies a bounded multiplicative freshness lift (`1 + w * 0.5^(age/halflife)`, e.g. `w=0.08`, breaking ties without overriding relevance), then greedy MMR (`lambda=0.72`) where redundancy blends text cosine with a coarse category indicator (`sim = (1 - w) * cos + w * 1[cat_a == cat_b]`, `w=0.25`) plus a hard per-source cap (relaxing only if all remaining items are capped) and reserved exploration slots. | Adopt `mmr_rerank(candidates, lambda_param=0.72, limit=...)` with genre/franchise redundancy penalty and hard run caps so rails avoid clustering sequels or identical genres. |
| [`sonicx161/aiomanager` — `recommendation-engine.ts`](https://github.com/sonicx161/aiomanager/blob/main/src/lib/recommendation-engine.ts) | Production JS engine uses `RECENCY_HALF_LIFE_DAYS = 180`, `TRUST_THRESHOLD_M = 500` (Bayesian shrinkage), `DEFAULT_MAX_SEEDS = 15`, `DEFAULT_RAIL_SIZE = 20`, and `MMR_LAMBDA = 0.7` with genre-Jaccard penalty in `mmrRerank`. Seed weight is `engagement * exp(-daysSince / RECENCY_HALF_LIFE_DAYS)`. | Mirror this compact, dependency-free MMR + recency-decay formula in the client-side **Movies for You** engine. |
| [`meet7364/movie-rec-system`](https://github.com/meet7364/movie-rec-system) | Normalizes heterogeneous candidate scores (CF/popularity vs content cosine) to `[0, 1]` before linear blending, tracks `S_recent` (`recently_shown`) in the MMR penalty to stop cross-session repetition, and evaluates offline with per-user chronological 80/20 split (`r >= 4.0` relevant) on Precision@10, Recall@10, NDCG@10, and Catalog Coverage. | Add min-max / rank normalization before blending Bayesian quality, freshness, and content similarity; include `evaluate_catalog_model(movies)` offline harness measuring `ndcg_at_10`, `genre_coverage`, `language_balance`, `diversity_score`, `pre_2000_count`, and `outlier_count`. |
| [`mohammmad-ishaq-rizvi/CineMatch-Hybrid-Movie-Recommendation-System`](https://github.com/mohammmad-ishaq-rizvi/CineMatch-Hybrid-Movie-Recommendation-System), [`Khoa15032004/CineMatch-Movie-Recommendation-System`](https://github.com/Khoa15032004/CineMatch-Movie-Recommendation-System), [`kaushiks2026/Hybrid-Recommendation-Engine`](https://github.com/kaushiks2026/Hybrid-Recommendation-Engine), [`Suyogkamath01/smartrec-ai`](https://github.com/Suyogkamath01/smartrec-ai), [`nelyviradiya1234/smartrec-movie-recommender`](https://github.com/nelyviradiya1234/smartrec-movie-recommender) | Convergent 2026 open-source architecture: TF-IDF / embedding content similarity + Bayesian rating prior + adaptive cold-start weighting + MMR reranking + calibrated human-readable explanations. | Standardize on this exact 4-stage pipeline in `recommender.py` with backward-compatible exports and honest anchor-based explanations ("Like X, same mood"). |

### 8.2 Implicit + Explicit Feedback Fusion (Recency Half-Life, Negative Suppression, Cold Start)

| Source | Concrete Takeaway | Action for Home Theatre AI |
|---|---|---|
| [`dolesh123/Cinematch-AI`](https://github.com/dolesh123/Cinematch-AI) | Exponential interaction decay `W_i(t) = W_base * exp(-lambda * delta_t)` with `lambda = 0.05` (`t_1/2 ~ 14 days`) for short-term mood shifts (contrast with 180-day profile decay for long-term taste). | Separate fast-decay session intent (~14-day half-life on recent OTT launches/clicks) from slow-decay explicit ratings (~180-day half-life on 1-5 star ratings and likes). |
| [Recency augmented hybrid collaborative movie recommendation system (`doi:10.1007/s41870-021-00769-w`)](https://doi.org/10.1007/s41870-021-00769-w) | Weighting historical ratings by recency improves top-N relevance over static rating averages when user taste drifts over time. | Timestamp local ratings/likes/launches so newer explicit ratings dominate anchor selection. |
| [Negative Feedback for Music Personalization (`arXiv:2406.04488`, Jun 2024)](https://arxiv.org/html/2406.04488) | Ablation on Spotify/Pandora datasets: adding real negative feedback raised test accuracy by ~6%; removing hard negatives dropped accuracy by **-5.4% (Spotify) and -6.3% (Pandora)**, far larger than positive-input tweaks (-0.5% to -0.6%). Too many random negatives degrade accuracy via false negatives; explicit negatives outperform random sampling. | Treat 1-2 star ratings and "Not for me" dismissals as **hard negative anchors** that subtract similarity from matching genres/directors/themes and suppress near-duplicates without hiding unrelated films. |
| [Explicit Feedbacks Meet with Implicit Feedbacks (`arXiv:1810.12770`)](https://arxiv.org/html/1810.12770v1) | Combining explicit ratings (reliability/preference signal) with implicit views (broad coverage) substantially reduces cold-start MSE on Movies and TV (1.177 vs 1.533 ItemCF for cold-start items; 1.113 vs 1.567 ItemCF for cold-start users, <4 ratings threshold). | Keep Pick-3 onboarding + metadata cold-start scoring active whenever `<4` explicit ratings exist; fuse implicit OTT launches and modal views with lower weight than explicit 1-5 star ratings. |
| [Springer JAIHC (2023) `s12652-023-04714-6`](https://link.springer.com/article/10.1007/s12652-023-04714-6) & [ESWA (2023) `120855`](https://dlnext.acm.org/doi/10.1016/j.eswa.2023.120855) | Refining noisy implicit feedback against explicit ratings prevents accidental clicks or abandoned plays from dominating the taste vector. | Cap implicit-signal contribution so explicit low ratings override OTT launch signals immediately. |

### 8.3 Cross-Device Streaming UI/UX, Mobbin Patterns & Animation Stability

| Source | Concrete Takeaway | Action for Home Theatre AI |
|---|---|---|
| [Smashing Magazine: Designing For TV (Part 2, Sep 2025)](https://www.smashingmagazine.com/2025/09/designing-tv-principles-patterns-practical-guidance/) | Horizontal content shelves remain the TV standard; deep navigation increases keypress distance back to the top/side menu (Back shortcut must jump straight back). Typing "hey there" takes ~9 taps on mobile vs ~38 D-pad presses on TV, making voice / phone-remote entry essential. | Keep Back-button shortcut behavior deterministic so returning from a modal or rating action restores exact rail/card focus and scroll offset instead of jumping to top or trapping focus. |
| [LukeW: Multi-Device Design at Netflix](https://www.lukew.com/ff/1339/web-app-masters-multi-device-design-at-netflix) & [Netflix WebKit TV UI Slides](https://www.slideshare.net/slideshow/netflix-webkitbased-ui-for-tv-devices-9168822/9168822) | Adapt layout/interaction to posture and input (lean-back LRUD vs lean-forward mouse vs one-thumb touch); minimum **44px** targets on mobile/tablet/TV; "user settles" debounce (**200-300ms**) before triggering heavy backdrop/metadata updates; avoid running animations concurrently with key input to prevent dropped frames; preserve continuity across overlays to avoid change blindness. | Debounce hero/preview updates on rapid D-pad movement; replace layout-thrashing animations on home rails with GPU-composited `transform`/`opacity` only, guard against animation replay on re-render, and respect `prefers-reduced-motion`. |
| [Mobbin: Netflix Web Show Detail Flow](https://mobbin.com/explore/flows/41d7c0ed-71de-4f39-a88a-bcc64ea4dad0), [Web TV Show & Movie Detail](https://mobbin.com/explore/web/screens/tv-show-movie-detail), [Netflix iOS Flow](https://mobbin.com/explore/flows/04a034f6-1404-45f2-a05f-0b911473f427), [Apple TV iOS Flow](https://mobbin.com/explore/flows/3d9ba6b2-394a-4c0f-b97d-2bc111b1ecb1), [Mobile Movie Detail](https://mobbin.com/explore/mobile/screens/tv-show-movie-detail) | Shared streaming modal anatomy: clear hero/backdrop header, primary Watch/Stream CTA, compact inline rating + watchlist controls, metadata strip (year/genre/director/cast), "More Like This" tab/grid, and predictable dismiss returning to the exact scrolled shelf. Mobile uses bottom sheets / stacked full-width CTAs; tablet uses split/two-pane hero + metadata; desktop uses centered dialog modal. | Align modal layout per breakpoint (TV `1280x720`, desktop `1280x800+`, tablet `768x1024`, mobile `390x844`) and decouple rating state updates from modal teardown/scroll position so closing a modal after rating returns cleanly to the caller card with inline feedback. |
| [`ThreeTPOTDev/TVStore`](https://github.com/ThreeTPOTDev/TVStore) | Open-source Android TV 10-foot UI pattern: high-contrast focus states, simple grid hierarchy, zero hover-dependent controls. | Maintain single visible focus ring and 5% overscan safe margins on TV. |

### 8.4 Catalog Audit & Missing Acclaimed 2000+ Movies (Telugu, Hindi, English)

Audit of `C:\Users\anjan\Desktop\TV\home-theatre-ai\.catalog_cache.json` on 2026-12-19:
- **Total unique cached movies**: `1,315` (`te`: 441, `hi`: 440, `en`: 349, `ta`: 85)
- **Pre-2000 movies still present in cache**: **63** (`hi`: 47, `te`: 16, `en`: 0, `ta`: 0). Examples include `A Throw of Dice` (1929), `Mahal` (1949), `Sholay` (1975), `Don` (1978), `Teesri Manzil` (1966), `Woh Kaun Thi` (1964). A global `MIN_RELEASE_YEAR = 2000` filter across ALL languages is required in Python, client JS, and CI gates.

Verified **missing** acclaimed 2000+ candidates (exact-normalized title check against `.catalog_cache.json`; strictly `year >= 2000`):

- **Telugu (`te`, 15 missing)**:
  - 2024-2025: *Guntur Kaaram* (2024), *Tillu Square* (2024), *Aay* (2024), *Committee Kurrollu* (2024), *They Call Him OG* (2025), *Kingdom* (2025), *Single* (2025)
  - 2000-2022 acclaimed: *Bommarillu* (2006), *Vedam* (2010), *Leader* (2010), *Colour Photo* (2020), *Middle Class Melodies* (2020), *Shyam Singha Roy* (2021), *Republic* (2021), *Major* (2022)
  - *(Already present in cache: Kalki 2898-AD, Pushpa 2 - The Rule, Lucky Baskhar, Devara: Part 1, Hanu-Man, Saripodhaa Sanivaaram, 35 - Chinna Katha Kaadu, Mathu Vadalara 2, KA, Gaami, Sankranthiki Vasthunam, Daaku Maharaaj, Court: State vs. A Nobody, HIT: The Third Case, Kuberaa, Thandel, Mirai, Little Hearts, Subham, Ante... Sundaraniki!)*
- **Hindi (`hi`, 27 missing)**:
  - 2024-2026: *Laapataa Ladies* (2024), *Maidaan* (2024), *All We Imagine as Light* (2024), *Article 370* (2024), *Chandu Champion* (2024), *I Want to Talk* (2024), *Jigra* (2024), *Maharaj* (2024), *Raid 2* (2025), *Sitaare Zameen Par* (2025), *Superboys of Malegaon* (2025), *Homebound* (2025), *Sky Force* (2025), *The Diplomat* (2025), *Kennedy* (2026)
  - 2000-2023 acclaimed: *Taare Zameen Par* (2007), *3 Idiots* (2009), *Udaan* (2010), *Gangs of Wasseypur* (2012), *Masaan* (2015), *Pink* (2016), *Article 15* (2019), *Super 30* (2019), *Sardar Udham* (2021), *Three of Us* (2023), *Kathal* (2023), *Sirf Ek Bandaa Kaafi Hai* (2023)
  - *(Already present in cache: Amar Singh Chamkila, Stree 2, Kill, Munjya, Bhool Bhulaiyaa 3, Sector 36, Shaitaan, Madgaon Express, Chhaava, Kesari Chapter 2, Saiyaara, Ikkis, Border 2)*
- **English (`en`, 40 missing)**:
  - 2024-2025 awards & critics picks: *The Brutalist* (2024), *The Substance* (2024), *Challengers* (2024), *Civil War* (2024), *A Real Pain* (2024), *Nickel Boys* (2024), *I Saw the TV Glow* (2024), *Didi* (2024), *Sing Sing* (2024), *We Live in Time* (2024), *My Old Ass* (2024), *Twisters* (2024), *One Battle After Another* (2025), *Marty Supreme* (2025), *Hamnet* (2025), *Train Dreams* (2025), *F1* (2025), *Mickey 17* (2025), *Materialists* (2025), *The Phoenician Scheme* (2025), *Black Bag* (2025), *Sentimental Value* (2025), *Frankenstein* (2025), *Bugonia* (2025), *The Secret Agent* (2025), *Sorry, Baby* (2025)
  - 2000-2023 acclaimed: *Almost Famous* (2000), *Eternal Sunshine of the Spotless Mind* (2004), *Children of Men* (2006), *The Social Network* (2010), *The Secret Life of Walter Mitty* (2013), *Whiplash* (2014), *Arrival* (2016), *Ford v Ferrari* (2019), *Everything Everywhere All at Once* (2022), *Aftersun* (2022), *The Holdovers* (2023), *Poor Things* (2023), *American Fiction* (2023), *Anatomy of a Fall* (2023)
  - *(Note: `(500) Days of Summer` exists in cache but tagged with year `2025` instead of `2009`; verify release metadata during refresh.)*

### 8.5 Sources (2026-12-19 pass)
- `aryanchougule/youtube_video_recommender_system` (`rerank.py`): https://github.com/aryanchougule/youtube_video_recommender_system/blob/main/src/recsys/policy/rerank.py
- `sonicx161/aiomanager` (`recommendation-engine.ts`): https://github.com/sonicx161/aiomanager/blob/main/src/lib/recommendation-engine.ts
- `meet7364/movie-rec-system`: https://github.com/meet7364/movie-rec-system
- `dolesh123/Cinematch-AI`: https://github.com/dolesh123/Cinematch-AI
- `Khoa15032004/CineMatch-Movie-Recommendation-System`: https://github.com/Khoa15032004/CineMatch-Movie-Recommendation-System
- `kaushiks2026/Hybrid-Recommendation-Engine`: https://github.com/kaushiks2026/Hybrid-Recommendation-Engine
- `mohammmad-ishaq-rizvi/CineMatch-Hybrid-Movie-Recommendation-System`: https://github.com/mohammmad-ishaq-rizvi/CineMatch-Hybrid-Movie-Recommendation-System
- `Suyogkamath01/smartrec-ai`: https://github.com/Suyogkamath01/smartrec-ai
- `nelyviradiya1234/smartrec-movie-recommender`: https://github.com/nelyviradiya1234/smartrec-movie-recommender
- Sujithra, *Recency augmented hybrid collaborative movie recommendation system* (2021): https://doi.org/10.1007/s41870-021-00769-w
- *Explicit Feedbacks Meet with Implicit Feedbacks* (`arXiv:1810.12770`): https://arxiv.org/html/1810.12770v1
- *Negative Feedback for Music Personalization* (`arXiv:2406.04488`, 2024): https://arxiv.org/html/2406.04488
- Springer JAIHC (2023), *An integration method for optimizing explicit and implicit feedback*: https://link.springer.com/article/10.1007/s12652-023-04714-6
- Expert Systems with Applications (2023), *Personalized recommendation with hybrid feedback*: https://dlnext.acm.org/doi/10.1016/j.eswa.2023.120855
- Smashing Magazine, *Designing For TV: Principles, Patterns And Practical Guidance (Part 2)* (2025): https://www.smashingmagazine.com/2025/09/designing-tv-principles-patterns-practical-guidance/
- LukeW, *Multi-Device Design at Netflix*: https://www.lukew.com/ff/1339/web-app-masters-multi-device-design-at-netflix
- Netflix WebKit-Based UI for TV Devices: https://www.slideshare.net/slideshow/netflix-webkitbased-ui-for-tv-devices-9168822/9168822
- Mobbin streaming detail flows: https://mobbin.com/explore/flows/41d7c0ed-71de-4f39-a88a-bcc64ea4dad0 , https://mobbin.com/explore/web/screens/tv-show-movie-detail , https://mobbin.com/explore/flows/04a034f6-1404-45f2-a05f-0b911473f427 , https://mobbin.com/explore/flows/3d9ba6b2-394a-4c0f-b97d-2bc111b1ecb1 , https://mobbin.com/explore/mobile/screens/tv-show-movie-detail
- `ThreeTPOTDev/TVStore`: https://github.com/ThreeTPOTDev/TVStore
- OTTplay, *Top 10 best Telugu films of 2025*: https://www.ottplay.com/news/from-sankranthiki-vasthunnam-to-og-and-mirai-top-10-best-telugu-films-of-2025/7bf699d9ea699
- Movieshala, *Best Telugu Films 2025*: https://movieshala.com/10-best-telugu-films-of-2025-so-far/
- Filmy Focus, *Best Movies Of 2025 Telugu*: https://filmyfocus.com/best-movies-of-2025-telugu
- Sakshi, *Best Telugu Movies of 2025*: https://www.sakshi.com/telugu-news/movies/best-telugu-movies-2025-tollywood-2665510
- Rediff, *10 Best Hindi Films Of 2026*: https://www.rediff.com/movies/special/ikkis-to-satluj-my-10-best-hindi-films-of-2026/20261216.htm
- Rotten Tomatoes, *Awards Leaderboard: Best Movies of 2025*: https://editorial.rottentomatoes.com/article/awards-leaderboard-best-movies-of-2025/
- Rotten Tomatoes, *Oscars 2026 Best Picture Nominees*: https://editorial.rottentomatoes.com/guide/oscars-2026-best-picture-nominees/
- Rotten Tomatoes, *2026 Academy Awards Winners*: https://editorial.rottentomatoes.com/article/oscars-2026-full-list-of-nominees-winners/
- Rotten Tomatoes, *Golden Tomato Awards 2025*: https://editorial.rottentomatoes.com/article/rotten-tomatoes-awards-2025-golden-tomato-awards-winners/

## 9. Embedding Benchmark Status (2026-12-19)

- Golden retrieval fixture created at `data/golden_retrieval_te_hi_en.json` (30 curated `te`/`hi`/`en` queries, 34 real TMDB IDs including low-vote cold regional titles `418`, `Garividi Lakshmi`, `Hanuman Ansh`, `Dilwali Diwali`, `The Gallerist`).
- Unit tests (`tests/test_embeddings.py`) verified: missing-field text builder, content-hash cache hit skip, `int8` round-trip max cosine error `< 0.01`, `1,324 × 768` quantized slice `<= 1.2 MB`, and per-language `Recall@5`/`Recall@10`/`MRR`.
- **Live benchmark result (honest block):** `gemini-embedding-001` (MRL 768 via `x-goog-api-key` header) returned `HTTP 429 Too Many Requests` at `batch_size=64` with the current local Gemini key; `BAAI/bge-m3` is not cached locally (~2.3 GB download deferred). Run `embeddings.compute_embeddings` + `embeddings.benchmark_retrieval` against both providers once quota/CI runner allows before locking the default production slice.
- Default client behavior stays safe: missing/offline `embeddings.q8.bin` degrades gracefully to structured metadata + multi-modal anchor matching in Stage 0.
