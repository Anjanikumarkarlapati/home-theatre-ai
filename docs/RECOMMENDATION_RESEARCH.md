# Movie Section Recommendations — Research Report & Upgrade Plan

Date: 2026-12-13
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
