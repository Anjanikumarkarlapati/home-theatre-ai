# Home Theatre AI · Multi-Device Indian OTT Hub

Ad-free, Apple TV-inspired Indian OTT discovery hub (**Telugu, Hindi, English, Tamil, Malayalam**) powered by **Next.js 16** (`web/`), **Vercel Production**, **GitHub Pages** (`build_type: "workflow"`), **Neon Postgres 17**, and a standalone **Android TV app** (`android-tv-app/`).

- **Live Web App (Vercel):** https://home-theatre-ai.vercel.app (`dpl_5hukjCAtPYBBRd7jD9TRZ6JMJiDU`)
- **Live Static Mirror (GitHub Pages):** https://anjanikumarkarlapati.github.io/home-theatre-ai/
- **System Design:** [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) · **Reel Detection:** [docs/REEL_DETECTION_SCALE_RESEARCH.md](docs/REEL_DETECTION_SCALE_RESEARCH.md) · **Cross-Device:** [docs/CROSS_PLATFORM_DEVICE_RESEARCH.md](docs/CROSS_PLATFORM_DEVICE_RESEARCH.md)

## Production Highlights (2026-12-25)
- **Universal Devices & Ecosystems (`5673503`)**: Android TV, Google TV, Fire TV, Samsung Tizen, LG webOS, Apple TV, Roku TV, Hisense VIDAA, PlayStation/Xbox, iOS/iPadOS (incl. desktop-mode UAs), Android/HarmonyOS phones & foldables, and Windows/macOS/Linux/ChromeOS (incl. 2-in-1 touch laptops). Includes `.ht-tv-mode` zero-blur overscan, O(1) D-pad navigation, multi-vendor Back keys, landscape notch safe-areas, `touch-action: manipulation`, and native dark `colorScheme`.
- **7-Platform Reel & Social Link → My List (`1a02d8f`)**: Instagram, Threads, Facebook, X/Twitter, YouTube/Shorts, TikTok, and Reddit via `htmlparser2` v12 streaming SAX (`0` high/moderate npm audit vulns), JSON-LD `VideoObject`, hydration JSON, allowlisted oEmbed discovery, 2-pass link-preview UA, dual-key Gemini Vision fallback, per-hop DNS/IP SSRF guards, and Neon L2 `public.shared_link_cache` (migration `012`).
- **Strict Cross-Origin Bridge (`69af201`)**: GitHub Pages bridges `/api/profile/state/`, `/api/nlp/*/`, `/api/resolve-shared-link/`, `/api/share/match/`, and `/api/recs/decision-rerank/` (trailing slashes, `OPTIONS 204`) to Vercel with strict Origin allowlisting (`403` bad Origin, no wildcards) and per-IP `429` rate limiting.
- **Live Neon Postgres 17**: `catalog_movies=1,350` (`year<2000=0`, `is_dubbed=45`), `catalog_embeddings=1,213/1,350` (`89.9%`), `profiles=3`, `shared_link_cache` live; active sync via `/api/profile/state` + `hlcSync.ts` + `BroadcastChannel` (Neon Realtime requires PG 18/19).

## Key Capabilities
- **Daily 00:00 IST Refresh + "Just Added" Rail**: GitHub Actions rebuilds the catalog at
  18:00 UTC (00:00 IST) every day. The hub gains a **Just Added · New This Week** rail that
  interleaves Telugu, Hindi, and English titles (Telugu first), badges new cards with a
  gold **NEW** chip, and shows a **Refreshed … · Daily 00:00 IST** stamp. Every language,
  device, OTT filter, Family profile, and Easy Mode is covered.
- **Shared Agent Reach Source Layer (`agent_reach_sources.py`)**: one importable structure
  for channel discovery, command building, JSON normalization, typed failures
  (`NEED_SETUP`, `NEED_LOGIN`, `RATE_LIMITED`, …), and mention extraction. See
  [docs/AGENT_REACH_INTEGRATION.md](docs/AGENT_REACH_INTEGRATION.md).
- **Freshness + Diversity Recommender (`recommender.py`)**: bounded recency decay, MMR-style
  rail de-duplication (no three near-identical picks in a row), quality × social × freshness
  scoring shared by the build and the TV's "Recommended for your taste" row, plus a
  plain-language reason on every card.
- **Recommendation Experience Upgrade (2026-12-15)**: a **Pick 3** cold-start prompt seeds taste on
  first run, a **Continue Watching** shelf tracks OTT launches (and clears on Mark Watched / Not
  for me), discovery mood rails reorder by taste affinity while editorial rows stay pinned, and
  every For You card cites a concrete anchor title (`Like …` / `More like …`). Research and plan:
  [docs/RECOMMENDATION_RESEARCH.md](docs/RECOMMENDATION_RESEARCH.md) §6 and
  [docs/plans/2026-12-15-recommendation-experience-upgrade.md](docs/plans/2026-12-15-recommendation-experience-upgrade.md).
- **Home "Movies for your taste" Shelf (2026-12-16)**: a live, rating-driven section sits between
  the hero and the rails once the viewer has any taste signal. Its **Taste DNA** strip shows top
  mood, genre, era, home OTT and what to see less of; the top unseen pick gets a spotlight with a
  personal match %, a "Because you rated …" / "Less like …" reason, Play/Details/Not for me, and
  the next 12 matches fill a compact rail. Five stars pulls the shelf toward that film, one or two
  stars steers it away (and cancels a watched/liked title's positive weight), and languages, OTT,
  Family profile and mood filters re-rank it instantly. Titles already rated, liked, watched,
  ignored or launched never come back as fresh picks. At IST midnight the shelf becomes a new
  **Daily edit**: a bounded deterministic rotation reshuffles near-equal matches (never overriding
  a 5★ affinity or a steer-away), so recommendations stay fresh every day even between catalog
  refreshes.
- **Butter-Smooth 60fps TV Navigation (`index.html`)**: Custom velocity-preserving `requestAnimationFrame` glide scroller (`glideScroll`), deterministic 2D D-pad spatial navigation across horizontal rails, GPU-composited card elevation, and a focus-trapped **Movie Detail Modal** (`OK` to inspect any title, `Back` to close).
- **Netflix-Style Telugu Moods**: Dedicated mood filter bar and rails for **Comedy**, **Thriller**, **Edge of Seat**, **Adventure & Action**, **Feel-Good & Romance**, **Family & Drama**, **Horror & Chills**, and **2000s Golden Telugu Classics (2000–2009)**.
- **Free Classifier Ensemble (`telugu_classifier.py`)**: every title is scored by a three-tier, no-cost classifier — **HuggingFace zero-shot NLI** (`MoritzLaurer/deberta-v3-base-zeroshot-v1.1-all-33`, the strongest free zero-shot classifier, used as a teacher on the most ambiguous titles) blended with a **supervised TF-IDF + Bernoulli-NB student** trained at build time on TMDB genres, curated Telugu seeds and Gemini labels (validated on a deterministic hold-out split), plus a genre/lexicon rules tier that always works offline. It answers three questions per movie: which **mood** bucket it belongs to, whether it is a genuine **Telugu original** (not a dubbed Tamil/Hindi release), and **which OTT the TV should open it in** (platform affinity learned from the catalog × deep-link availability). `HT_CLASSIFIER=auto|nli|embed|rules`, `HT_NLI_MAX=<n>`.
- **Animated Genre & Mood Menu (CSS springs + `react-three-fiber`)**: the mood bar is a 10-foot-safe animated menu — per-genre accent colours, an aurora wash that morphs on every switch, spring-scaled pills with glyph icons, staggered rail re-entry animations, and a **react-three-fiber row of 3D mood crystals** rendered on a WebGL canvas behind the pills (the active genre swells, glows and spins faster). Import-map/WebGL capability is detected at runtime; older TV WebViews, offline use and `prefers-reduced-motion` all fall back to the CSS-only animation, so the menu never breaks the D-pad.
- **Edge-of-Seat Rail + November 2026 Spotlight**: a dedicated **Edge-of-Seat** genre (classifier `edge_score` ≥ 80, verified OTT thrillers — Kshanam, Evaru, HIT, Goodachari, Virupaksha…) with its own menu entry, and a **{Month} {Year} Spotlight** rail that puts streaming-now titles first. The monthly explorer now shows live stats (titles indexed / streaming now / with an OTT home / Telugu-original verified), a pulsing current-month tab, and the search box classifies free-text queries ("thriller", "funny family") through the model exported into the page.
- **Monthly Telugu Releases Explorer (`Scrapling` + `TMDB`)**: Scrapes all 12 months of current-year Telugu releases (highlighting the current month) and merges with TMDB & JustWatch India so users can browse every month and select any title.
- **X, Instagram & Reddit Social Pulse (`Agent Reach` + `social_pulse.py`)**: Combines Bayesian vote shrinkage (preventing Day-1 PR/fan-brigading distortion) with X (`#TeluguOTT`) buzz, Instagram Reels rewatchability, and Reddit (`r/tollywood`, `r/MoviesTelugu`) word-of-mouth. See [docs/AGENT_REACH_INSIGHTS.md](docs/AGENT_REACH_INSIGHTS.md).
- **Standalone Android TV App (`android-tv-app/`)**: Hardware-accelerated WebView TV app that launches movies directly in **Netflix, Amazon Prime Video, JioHotstar, aha, SonyLIV, ZEE5, Sun NXT, ETV Win, and YouTube TV**.
- **Phone-as-Mic Voice & Keyboard (v3.3.2)**: On TVs whose microphone hardware is dead (broken remote mic, no far-field array), any phone becomes the TV's mic + keyboard — scan the QR on the TV's **Phone** button, push-to-talk (`te-IN`/`en-IN`) or type, and the text lands in the hub search via the same `htOnVoiceResult` path. Relay: ephemeral Supabase Realtime broadcast channel (push-to-talk only, nothing stored, 4-digit pairing code generated via Web Crypto CSPRNG rotates per session). Setup: fill `voice-config.js` with your Supabase URL + anon key; page: `remote.html`.
- **"Call the TV" Hotline (AgentPhone-ready)**: household members without the companion page can just **dial the TV's phone number and speak** — AgentPhone streams STT → the `agentphone-webhook` Supabase Edge Function relays the transcript onto the same channel → TV search. The webhook replies with spoken confirmation ("Searching thriller on the TV"). Setup: `python tools/setup_agentphone.py` (dry-run by default; `--execute --buy-number` after confirming), then `supabase secrets set AGENTPHONE_WEBHOOK_SECRET=... HT_PAIRING_CODE=...` + `supabase functions deploy agentphone-webhook`, and set `hotlineNumber`/`fixedCode` in `voice-config.js`.
- **Multi-Model Personal Profile RecSys (`recsys_models/`)**: Personal AI taste ensemble supporting Telugu (`te`), Hindi (`hi`), and English (`en`) across cold-start gates (`<3` priors+MMR, `3–14` warm Two-Tower/NCF + LinUCB + hard negatives, `>=15` full ensemble + LSTM/RNN + SASRec Transformer + GAN hard negatives + XGBoost/HistGBDT meta-ranker + Agentic RAG concierge with optional `gemini-3.8-flash` via `x-goog-api-key`). See [docs/RECSYS_ARCHITECTURE.md](docs/RECSYS_ARCHITECTURE.md) and [docs/RECOMMENDATION_RESEARCH.md](docs/RECOMMENDATION_RESEARCH.md).
- **Canonical Next.js Web & TV Frontend (`web/`)**: Primary production frontend (`npm run dev` from repo root) with an explicit offline-first sync state machine (`LOCAL_ONLY | ONLINE_DEGRADED | ONLINE_SYNCED`, Neon cloud sync opt-in and OFF by default), in-memory RFC 8725 JWT auth client, dwell/impression telemetry, canonical dubbed-vs-original entity deduplication, inline undoable dismiss, and 6 personalized surfaces (`Continue Watching`, `Because You Watched`, `Weeknight Under 2h`, `Trending Now`, `For You`, `Muse Discoveries`). The legacy Vite prototype in `frontend/` is deprecated — see [frontend/DEPRECATED.md](frontend/DEPRECATED.md).
- **FastAPI + Neon Lakebase Postgres 17 Backend (`backend/`, `neon/`)**: Hardened REST API under `/health` and `/api/v1/*` with RFC 8725 JWT (`HS256`, `at+jwt` / `rmt+jwt`), Argon2id password hashing (`pwdlib[argon2]`) with transparent PBKDF2 upgrade-on-verify, rotating `HttpOnly; Secure; SameSite=None` refresh cookies, single-use 6-char CSPRNG Phone Remote pairing codes, strict profile ownership checks, parameterized `%s` SQL, `SAVEPOINT`-guarded `halfvec(768)` exact scans, safe JSONB `profile_model_state` hydration (zero `pickle`), and optional catalog seeding (`python -m backend.seed_catalog`).
- **Cross-Device Design Thesis & Button Manual**: Single visual language (`Matinee Charcoal & Vermilion`) across `16:9` (720p/1080p/4K), `21:9` ultrawide, `32:9`, `16:10` laptop, `4:3` legacy TV/tablet, `3:2` foldable, `9:16` mobile, and `remote.html`. Verified with automated multi-ratio, WCAG 2.2 target-size, and Virtual Smart TV D-pad Playwright suites. See [docs/DESIGN_THESIS.md](docs/DESIGN_THESIS.md), [docs/BUTTON_PLACEMENT_MANUAL.md](docs/BUTTON_PLACEMENT_MANUAL.md), and [docs/REA_APP_ANALYSIS.md](docs/REA_APP_ANALYSIS.md).

## Build, test & iterate

```bash
npm run dev                               # run canonical Next.js frontend (`web/`) on port 3000
npm run test                              # run web Vitest suites
python -m pytest tests -q                 # feed renderer + backend + classifier unit tests
python generate_feed.py                   # full rebuild of index.html (TMDB + JustWatch + Wikipedia + Gemini + NLI teacher)
HT_RENDER_ONLY=1 python generate_feed.py # re-render from .catalog_cache.json in seconds (UI iteration)
HT_CLASSIFIER=rules HT_NLI_MAX=0 python generate_feed.py  # cold CI build: no model downloads
```

## CI/CD

Architecture (one reusable test worker, thin callers, separate live gate):

- **Reusable worker** - [`_python-tests.yml`](.github/workflows/_python-tests.yml) installs Python 3.12, caches pip and Chromium, runs either `unit` or `ui`, and uploads a JUnit report artifact (kept 7 days).
- **CI (unit)** - [`ci.yml`](.github/workflows/ci.yml) calls the worker for every push to `main` and every pull request; browser suites are excluded.
- **UI tests** - [`ui-tests.yml`](.github/workflows/ui-tests.yml) calls the worker with Chromium for TV, desktop and mobile suites, including likes, ratings and search-similar coverage. It also chains to every successful catalog refresh.
- **Catalog refresh** - [`weekly-update.yml`](.github/workflows/weekly-update.yml) rebuilds at 00:00 IST daily, does the full Gemini + link-verification rebuild twice a week, and commits `index.html` to `main`. Scheduled runs are never cancelled by pushes.
- **CD live smoke** - [`pages-smoke.yml`](.github/workflows/pages-smoke.yml) runs after a successful refresh, polls the live Pages URL, asserts the rating, likes and Just Added surfaces, and checks the build stamp is under 6 hours old.
- **Android TV APK** - [`build-apk.yml`](.github/workflows/build-apk.yml) builds and signs the shell when `android-tv-app/` changes, verifies `classes.dex`, uploads the artifact and publishes the release asset.

Links: [Actions](https://github.com/Anjanikumarkarlapati/home-theatre-ai/actions) ·
[CI](https://github.com/Anjanikumarkarlapati/home-theatre-ai/actions/workflows/ci.yml) ·
[UI tests](https://github.com/Anjanikumarkarlapati/home-theatre-ai/actions/workflows/ui-tests.yml) ·
[Catalog refresh](https://github.com/Anjanikumarkarlapati/home-theatre-ai/actions/workflows/weekly-update.yml) ·
[Live smoke](https://github.com/Anjanikumarkarlapati/home-theatre-ai/actions/workflows/pages-smoke.yml) ·
[APK](https://github.com/Anjanikumarkarlapati/home-theatre-ai/actions/workflows/build-apk.yml) ·
[Live hub](https://anjanikumarkarlapati.github.io/home-theatre-ai/).

Classifier knobs: `HT_CLASSIFIER` (`auto` default — picks the NLI tier only when its weights are already cached), `HT_NLI_MAX` (titles the zero-shot teacher scores, default 80), `HT_OUTPUT_PATH`, `HT_VERIFY_LINKS`.

Build-time metrics are printed with every run: classifier engine, Telugu-verified count, edge-of-seat rail size, month-spotlight size, NLI teacher titles and the student's hold-out precision/recall/F1.
