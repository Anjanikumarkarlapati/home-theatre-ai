# Home Theatre AI: RecSys Architecture & Cross-Device UI Redesign Plan (2026-12-19)

> Grounded in `docs/RECOMMENDATION_RESEARCH.md` (§1-§8, 2026-12-19 Agent Reach pass), `docs/plans/2026-12-16-english-ux-design-thesis.md`, and live audit of `.catalog_cache.json`.

## 1. End-to-End Architecture

```mermaid
flowchart LR
    A["Data Collection<br/>(TMDB + Agent Reach + Curated 2000+ Seeds)"] --> B["Hygiene & Segregation<br/>(Global year >= 2000, lang/dub isolation, outliers)"]
    B --> C["Offline Model & Eval<br/>(Bayesian prior, TF-IDF cosine, MMR, evaluate_catalog_model)"]
    C --> D["Static Bundle<br/>(index.html + embedded CATALOG)"]
    D --> E["Client Movies for You<br/>(explicit+implicit fusion, recency half-life, hard negatives)"]
    E --> F["Cross-Device UI<br/>(TV D-pad, Desktop, Tablet Split, Mobile Sheet)"]
    F --> G["CI/CD Gates<br/>(year >= 2000, model quality, Playwright, deploy)"]
```

## 2. Stage 1: Data Collection & Global `year >= 2000` Hygiene

- **Sources**: TMDB discover/search/credits/India watch-providers (`IN`), `agent_reach_sources.py` social/editorial signals, and curated seed lists in `genre_expansion.py`.
- **Global Release-Year Floor (`MIN_RELEASE_YEAR = 2000`)**:
  - Live cache audit on 2026-12-19 found `63` pre-2000 movies still present (`hi`: 47, `te`: 16) out of `1,315` unique entries.
  - Enforce `is_modern_release(movie, min_year=2000)` and `filter_modern_releases(movies, min_year=2000)` across **all languages** (`te`, `hi`, `en`, `ta`) in `recommender.py`, `genre_expansion.py`, `agent_reach_sources.py`, `telugu_classifier.py`, and `generate_feed.py`.
  - Handle missing or malformed `year` / `release_date` safely without crashing (fail-closed for discovery rails).
- **Language & Dub Segregation**: Keep original `te`, `hi`, and `en` pools partitioned by `original_language` and `is_dub` checks so dubbed titles never leak into Telugu originals.
- **Missing Acclaimed 2000+ Updates** (full verified list in `docs/RECOMMENDATION_RESEARCH.md` §8.4):
  - **Telugu**: *Guntur Kaaram* (2024), *Tillu Square* (2024), *Aay* (2024), *Committee Kurrollu* (2024), *They Call Him OG* (2025), *Kingdom* (2025), *Single* (2025), *Bommarillu* (2006), *Vedam* (2010), *Leader* (2010), *Colour Photo* (2020), *Middle Class Melodies* (2020), *Shyam Singha Roy* (2021), *Republic* (2021), *Major* (2022).
  - **Hindi**: *Laapataa Ladies* (2024), *Maidaan* (2024), *All We Imagine as Light* (2024), *Article 370* (2024), *Chandu Champion* (2024), *I Want to Talk* (2024), *Jigra* (2024), *Maharaj* (2024), *Raid 2* (2025), *Sitaare Zameen Par* (2025), *Superboys of Malegaon* (2025), *Homebound* (2025), *Sky Force* (2025), *The Diplomat* (2025), *Kennedy* (2026), *Taare Zameen Par* (2007), *3 Idiots* (2009), *Udaan* (2010), *Gangs of Wasseypur* (2012), *Masaan* (2015), *Pink* (2016), *Article 15* (2019), *Super 30* (2019), *Sardar Udham* (2021), *Three of Us* (2023), *Kathal* (2023), *Sirf Ek Bandaa Kaafi Hai* (2023).
  - **English**: *The Brutalist* (2024), *The Substance* (2024), *Challengers* (2024), *Civil War* (2024), *A Real Pain* (2024), *Nickel Boys* (2024), *I Saw the TV Glow* (2024), *Didi* (2024), *Sing Sing* (2024), *We Live in Time* (2024), *My Old Ass* (2024), *Twisters* (2024), *One Battle After Another* (2025), *Marty Supreme* (2025), *Hamnet* (2025), *Train Dreams* (2025), *F1* (2025), *Mickey 17* (2025), *Materialists* (2025), *The Phoenician Scheme* (2025), *Black Bag* (2025), *Sentimental Value* (2025), *Frankenstein* (2025), *Bugonia* (2025), *The Secret Agent* (2025), *Sorry, Baby* (2025), plus 2000-2023 essentials (*Almost Famous*, *Eternal Sunshine of the Spotless Mind*, *Children of Men*, *The Social Network*, *Whiplash*, *Arrival*, *Everything Everywhere All at Once*, *Aftersun*, *The Holdovers*, *Poor Things*, *Anatomy of a Fall*).
  - Audit mis-tagged release dates in cache (e.g., `(500) Days of Summer` currently marked `2025` instead of `2009`).

## 3. Stage 2: Offline Model Scoring, Diversity & Validation (`recommender.py`)

1. **Candidate Generation**: Filter by `is_modern_release(m, 2000)`, language partition, OTT availability, and valid metadata.
2. **Feature Scoring**:
   - Calibrated Bayesian quality: `(v / (v + m)) * R + (m / (v + m)) * C`.
   - Bounded multiplicative freshness decay (tie-breaker only; cannot lift irrelevant titles over strong matches).
   - TF-IDF-style cosine similarity across genre, mood, director, cast, and keywords.
   - Min-max / rank normalization before combining heterogeneous scores.
3. **MMR Diversity Reranking (`mmr_rerank(candidates, lambda_param=0.72, limit=...)`)**:
   - Greedy selection balancing `lambda * relevance - (1 - lambda) * max_sim(candidate, selected)`.
   - Redundancy blends content similarity with coarse genre/franchise match to prevent sequel or single-genre clustering.
   - Hard per-franchise/genre run cap (relaxed only if remaining pool is exhausted).
4. **Offline Evaluation (`evaluate_catalog_model(movies)`)**:
   - Returns: `ndcg_at_10` (leave-one-out / proxy relevance), `genre_coverage`, `language_balance`, `diversity_score`, `pre_2000_count` (must be `0`), and `outlier_count`.
   - Backward-compatible with all existing exported functions.

## 4. Stage 3: Client-Side "Movies for You" Engine (`index.html` / `generate_feed.py`)

- **Explicit + Implicit Feedback Fusion**:
  - Explicit 1-5 star ratings and likes anchor taste vectors with slow recency decay (`t_1/2 ~ 180 days`, per `aiomanager`).
  - Implicit OTT launches / modal opens capture session intent with fast recency decay (`t_1/2 ~ 14 days`, per `Cinematch-AI`) and lower weight cap so explicit ratings always dominate.
- **Hard Negative Suppression**:
  - Following `arXiv:2406.04488`, 1-2 star ratings and "Not for me" dismissals act as hard negative anchors subtracting similarity from matching genres/directors/themes rather than relying on random negative sampling.
- **Cold-Start Onboarding**:
  - When explicit signals `< 4`, lean on metadata similarity + Pick-3 onboarding card (non-blocking, device-local).
- **Calibrated Explanations**:
  - Keep per-card reasons concise (max two cues): concrete anchor title (`Like X`) plus at most one secondary reason (`same mood` / `same director`). No fake precision percentages.
- **Global Watched Exclusion**:
  - Exclude watched titles from discovery rails; retain in Library and modal "More Like This" only.

## 5. Stage 4: Cross-Device UI/UX Redesign & Stability Fixes

Grounded in Mobbin Netflix/Apple TV/HBO Max flows and Smashing Magazine TV guidance:

| Breakpoint | Layout & Interaction | Modal & Back-After-Rating Contract |
|---|---|---|
| **Smart TV (`1280x720`)** | 10-foot horizontal rails, 5% overscan safe zone, single active focus ring (`4px` gold + inner rim), zero `backdrop-filter` blur on cards, 200-300ms settle debounce on rapid D-pad travel. | Rating inside modal updates local state in-place **without closing or re-rendering the scroll container**; Back/Esc restores exact caller card focus and horizontal/vertical scroll offset. |
| **Desktop / Laptop (`1280x800+`)** | Dense multi-card rails, hover + keyboard focus parity, full filter chips. | Centered dialog modal (Mobbin Netflix Web pattern) with hero, CTA, inline 1-5 rating, credits, and "More Like This" grid. |
| **Tablet (`768x1024`)** | Split/two-pane detail layout, touch-scrollable rails, >=44px targets. | Inline rating updates state without losing scroll; dismiss returns to exact rail position. |
| **Mobile (`390x844`)** | Vertical stack + horizontal swipe rails, bottom-sheet detail modal, >=44-48px targets, zero horizontal page overflow. | Stacked full-width CTAs, smooth dismiss restoring shelf offset. |

**Animation & Navigation Bug Fixes**:
- **Back-after-rating bug**: Track `{ lastFocusedCardId, lastScrollY, railScrollLeft }` on modal open; ensure rating clicks mutate state without tearing down DOM nodes prematurely or dropping focus; restore focus/scroll deterministically on close/Back.
- **Home animation stability**: Replace layout-thrashing animations with GPU-composited `transform`/`opacity` only; prevent repeated entrance animations when rails re-rank after rating/filtering; honor `prefers-reduced-motion: reduce`.

## 6. Stage 5: CI/CD Quality Gates (`.github/workflows/*.yml`)

1. **Concurrency**: `cancel-in-progress: true` on PR/push CI (`ci.yml`, `_python-tests.yml`, `ui-tests.yml`, `build-apk.yml`); `cancel-in-progress: false` on deploy/scheduled (`weekly-update.yml`, `pages-smoke.yml`).
2. **Caching**: pip + Playwright browser caching where missing.
3. **Global Year-Floor Gate**: Fail `_python-tests.yml`, `weekly-update.yml`, and `pages-smoke.yml` if **any** movie across **any** language in `index.html` embedded `CATALOG` or `.catalog_cache.json` has `year < 2000`.
4. **Model-Quality Gate**: Run `recommender.evaluate_catalog_model(movies)` in `_python-tests.yml` and `weekly-update.yml` (assert `pre_2000_count == 0`, healthy coverage/diversity).
5. **Playwright E2E**: `ui-tests.yml` runs `tests/test_ui_rating_and_animations.py`, `tests/test_taste_home.py`, `tests/test_rating_alike.py`, and `tests/test_tv_nav_and_mobile_polish.py` with `if: failure()` artifact uploads.
6. **Least Privilege**: `contents: read` wherever write is not required; zero hardcoded secrets.
