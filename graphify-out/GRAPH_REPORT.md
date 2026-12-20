# Graph Report - home-theatre-ai  (2026-12-21)

## Corpus Check
- 134 files · ~762,439 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 9 file(s) not represented in the graph (top: .xml 4, (none) 2, .example 1)

## Summary
- 1967 nodes · 4426 edges · 114 communities (93 shown, 21 thin omitted)
- Extraction: 95% EXTRACTED · 5% INFERRED · 0% AMBIGUOUS · INFERRED: 243 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `ebbedb97`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- test_telugu_classifier.py
- json
- with
- steps
- generate_feed.py
- test_scroll_smoothness.py
- with
- fetch_agent_signals
- test_new_arrivals_and_recs.py
- OttBridge
- agent_reach_sources.py
- pathlib
- Override
- README.md
- profiles.py
- MainActivity
- .shouldOverrideUrlLoading
- Previous: v3.3 Every-Age One-Press (13:35 IST)
- re
- is_hidden_gem
- Security Policy — Home Theatre AI (Telugu Cinema TV)
- test_generate_feed.py
- index.ts
- build_apk.sh
- ui-tests.yml
- expand_genres
- pages-smoke.yml
- build_telugu_catalog
- test_genre_expansion.py
- ci.yml
- test_search.py
- re
- test_generate_feed.py
- audit_classifier.py
- test_ux_genre_and_scroll_lock.py
- test_taste_home.py
- gemini_enrich.py
- genre_expansion.py
- test_rating_alike.py
- test_ratings.py
- test_search_similar.py
- test_ott_redirects.py
- recommender.py
- _features.py
- test_catalog_integrity_fixes.py
- test_recommender.py
- fan_consensus_score
- SPEC — Agent Reach × Recommendation × Daily UI Refresh
- ensemble.py
- TV Screen Quality Audit — 2026-12-11
- 02-PLAN.md
- 03-PLAN.md
- 04-PLAN.md
- 05-PLAN.md
- schema.sql
- TeluguClassifier
- telugu_classifier.py
- finalize_catalog
- test_recsys_models.py
- render_html
- 5. 9-Pass `unslop-ui` Audit & Remediation Blueprint
- ._compute_all_signals
- test_recommendation_experience.py
- test_tv_nav_and_mobile_polish.py
- test_ott_platforms.py
- test_stage0_engine.py
- Agent Reach Research Plan & Recommendation System Upgrade Report
- Home Theatre AI — 2026-12-19 RecSys, Global 2000+ Hygiene, Mobbin UI/UX & CI/CD PRD
- is_released
- is_modern_release
- db.py
- temporal_cv
- SASRecModel
- Design Thesis & Cross-Device UX Architecture (2026-12-16)
- Home Theatre AI: RecSys Architecture & Cross-Device UI Redesign Plan (2026-12-19)
- AgenticRAGRecommender
- main.py
- _config.yml
- seed_catalog.py
- pytest
- Any
- test_recsys_api.py
- bayesian_quality
- embeddings.py
- AdversarialHardNegativeSampler
- build_item_text
- test_likes_picker.py
- test_fastapi_backend.py
- _FakeCursor
- TwoTowerNCF
- social_mood_gold.py
- test_gemini_enrich_cache.py
- 2. Observations (Verified Static Facts)
- 20261219_single_profile_recsys.sql
- LSTMSequenceModel
- test_ui_rating_and_animations.py
- Recommendation System Architecture
- click_audit.py
- test_recommendation_quality.py
- Movie Section Recommendations — Research Report & Upgrade Plan
- Single-Profile SQLite (`sqlite3`) Architecture Plan
- 10. 2026-12-21 Multi-Model RecSys & Developer Platform Research (Agent Reach + Context7)
- Recommendation Experience Upgrade — Agent Reach Research + Implementation Plan
- 2026-12-19 Agent Reach Architecture & Recsys Research
- 6. 2026-12-15 Agent Reach re-run — recommendation *experience* upgrade
- 1. What the developer blogs say

## God Nodes (most connected - your core abstractions)
1. `render_html()` - 64 edges
2. `finalize_catalog()` - 39 edges
3. `build_telugu_catalog()` - 29 edges
4. `TeluguClassifier` - 29 edges
5. `classify_catalog()` - 29 edges
6. `_ApiModel` - 28 edges
7. `expand_genres()` - 25 edges
8. `quality_score()` - 25 edges
9. `PersonalRecSysPipeline` - 25 edges
10. `MainActivity` - 24 edges

## Surprising Connections (you probably didn't know these)
- `Request Flow` --references--> `require_api_token()`  [INFERRED]
  docs/RECSYS_ARCHITECTURE.md → backend/main.py
- `5. India "Where to Watch" & Metadata UX Thesis (Agent Reach: JustWatch IN & Plex Discover)` --references--> `extract_india_provider_details()`  [INFERRED]
  docs/plans/2026-12-16-english-ux-design-thesis.md → generate_feed.py
- `Running it` --references--> `build_telugu_catalog()`  [INFERRED]
  docs/GENRE_EXPANSION.md → generate_feed.py
- `P1 — trend signals & trust` --references--> `quality_score()`  [INFERRED]
  docs/RECOMMENDATION_RESEARCH.md → recommender.py
- `Implementation Steps (Next PR / When Approved)` --references--> `rrf_fuse()`  [INFERRED]
  docs/superpowers/plans/2026-12-19-sqlite-single-profile-architecture.md → recommender.py

## Import Cycles
- None detected.

## Communities (114 total, 21 thin omitted)

### Community 0 - "test_telugu_classifier.py"
Cohesion: 0.12
Nodes (14): classify_catalog(), _movie(), test_audit_classifier_passes_on_multilang_catalog(), test_cross_language_keywords_te_hi_en(), test_duplicate_movie_copies_with_different_metadata_classify_identically(), test_finalize_catalog_builds_edge_and_november_spotlight_rails(), test_multi_rail_stamping_preserves_all_rails_without_clobbering(), test_multilang_mood_edge_language_and_ott_classification() (+6 more)

### Community 1 - "json"
Cohesion: 0.15
Nodes (7): load_tmdb_key(), main(), _collect(), main(), call(), main(), say()

### Community 2 - "with"
Cohesion: 0.05
Nodes (39): permissions, runs-on, steps, timeout-minutes, concurrency, cancel-in-progress, group, SIGNING_KEY_PASS (+31 more)

### Community 3 - "steps"
Cohesion: 0.06
Nodes (36): concurrency, cancel-in-progress, group, GEMINI_API_KEY, TMDB_API_KEY, jobs, update-feed, name (+28 more)

### Community 5 - "generate_feed.py"
Cohesion: 0.09
Nodes (18): build_platform_fallback_deeplink(), _build_urls_for_offer(), _choose_launch_url(), ensure_movie_deeplinks(), _fold_search_text(), _prime_title_matches(), _probe_live_ott_url(), _render_card() (+10 more)

### Community 6 - "test_scroll_smoothness.py"
Cohesion: 0.22
Nodes (16): browser(), _enter_first_rail_via_dpad(), _focus_first_rail_card(), html_uri(), _open_page(), _start_sampler(), _stop_sampler_and_count_reversals(), test_lr_global_search_arrow_right_escapes_to_controls() (+8 more)

### Community 7 - "with"
Cohesion: 0.04
Nodes (47): concurrency, cancel-in-progress, group, playwright, ref, suite, timeout, jobs (+39 more)

### Community 8 - "fetch_agent_signals"
Cohesion: 0.14
Nodes (11): Fan-consensus classifier (best based on rating), Genre Expansion: >50 fan-acclaimed titles per genre, Running it, Sources (Agent Reach first, TMDB always), Tests, The honest ceiling, _agent_fetch(), build_queries() (+3 more)

### Community 9 - "test_new_arrivals_and_recs.py"
Cohesion: 0.35
Nodes (8): browser(), html_uri(), _open(), test_daily_refresh_stamp_and_no_horizontal_overflow(), test_just_added_card_opens_modal_in_same_page(), test_just_added_rail_renders_with_new_badges(), test_just_added_respects_language_filter(), _visible_new_cards()

### Community 10 - "OttBridge"
Cohesion: 0.18
Nodes (4): Runnable, Runnable, Runnable, Runnable

### Community 11 - "agent_reach_sources.py"
Cohesion: 0.06
Nodes (32): build_command(), ChannelResult, ChannelSpec, _extract_item_year(), extract_mentions(), filter_modern_items(), load_snapshot(), main() (+24 more)

### Community 13 - "Override"
Cohesion: 0.18
Nodes (3): MainActivity, android.webkit.ValueCallback<String>, OttBridge

### Community 14 - "README.md"
Cohesion: 0.25
Nodes (4): Build, test & iterate, CI/CD, Home Theatre AI · Telugu Cinema TV Edition (v3.0), Key Capabilities

### Community 15 - "profiles.py"
Cohesion: 0.05
Nodes (67): ingest_events_batch(), ingest_impressions_batch(), list_events(), _mirror_event_to_state(), create_profile(), delete_addon(), delete_custom_item(), delete_list_item() (+59 more)

### Community 16 - "MainActivity"
Cohesion: 0.26
Nodes (3): 2.3 `HomeTheatreAI_v332.apk` Static Inspection, Security & Release Exposure (Prioritized), Security Audit (2026-12-01, security-auditor pass)

### Community 18 - "Previous: v3.3 Every-Age One-Press (13:35 IST)"
Cohesion: 0.14
Nodes (12): 7 defects → v3.3 fixes (all shipped in `generate_feed.py` + `MainActivity.java`), 2026-12-15 — Recommendation experience upgrade (Agent Reach + gstack), 2026-12-16 — Home "Movies for your taste" shelf (rating-driven, live), 2026-12-19b — Unslop pass + Matinee Charcoal & Vermilion palette system, 2026-12-19c — Hallmark + UI/UX Pro Max pass, GitHub Actions signing via secrets (2026-12-01 14:00 IST), GitHub Actions signing via secrets (2026-12-01 14:00 IST), Home Theatre AI — Working State (+4 more)

### Community 20 - "is_hidden_gem"
Cohesion: 0.15
Nodes (13): Out of scope (noted for later), Rating-Driven Alike Recommendations + Hidden Gems + Dice Implementation Plan, Task 1: Rating-driven alike strip + for-you anchor (the explicit ask), Task 2: Hidden Gems rail (build-time), Task 3: Roll for tonight (dice button), Task 4: Final gate, 4. How to achieve it — prioritized plan, P0 — biggest wins, smallest diffs (+5 more)

### Community 21 - "Security Policy — Home Theatre AI (Telugu Cinema TV)"
Cohesion: 0.29
Nodes (6): Accepted risks, Local release builds, Reporting, Security Policy — Home Theatre AI (Telugu Cinema TV), TV app threat model (WebView shell), What is stored where (and what is NOT)

### Community 22 - "test_generate_feed.py"
Cohesion: 0.08
Nodes (12): _is_host_allowed_for_platform(), _load_prior_direct_deeplinks(), _make_session(), test_ci_fetcher_hardening_and_token_scoping(), test_load_prior_direct_deeplinks_filters_fallbacks_and_bad_hosts(), test_render_html_escapes_xss_and_includes_profiles(), test_search_folds_diacritics_and_keeps_printable_keys(), test_search_overlay_motion_and_feedback() (+4 more)

### Community 26 - "ui-tests.yml"
Cohesion: 0.08
Nodes (24): concurrency, cancel-in-progress, group, jobs, playwright, name, on, pull_request (+16 more)

### Community 27 - "expand_genres"
Cohesion: 0.15
Nodes (12): count_by_genre_language(), expand_genres(), attach(), consider(), gated(), have_for(), recount_add(), _movie_lang() (+4 more)

### Community 28 - "pages-smoke.yml"
Cohesion: 0.06
Nodes (31): concurrency, cancel-in-progress, group, env, PAGES_URL, jobs, live, if (+23 more)

### Community 29 - "build_telugu_catalog"
Cohesion: 0.13
Nodes (11): Task 2: Harden `gemini_enrich.py` (Header Key, Context, Content-Hash Cache) & Backfill Missing Cast/Director, build_telugu_catalog(), _genre_discover(), CatalogEnricher, extract_india_provider_details(), extract_india_providers(), extract_movie_credits(), normalize_provider() (+3 more)

### Community 30 - "test_genre_expansion.py"
Cohesion: 0.16
Nodes (11): _built_catalog(), _fake_world(), _movie(), test_built_catalog_expansion_titles_carry_fan_consensus(), test_built_catalog_has_over_50_per_selectable_genre(), test_count_excludes_dubs_synthetics_and_pre_2000(), test_expand_genres_never_raises_on_fetch_failures(), test_expand_genres_tops_up_and_reports_ceiling() (+3 more)

### Community 31 - "ci.yml"
Cohesion: 0.11
Nodes (18): concurrency, cancel-in-progress, group, jobs, unit, name, on, pull_request (+10 more)

### Community 32 - "test_search.py"
Cohesion: 0.19
Nodes (14): browser(), html_uri(), _movie(), _results(), search_page(), test_diacritic_titles_match_ascii_typing(), test_mood_word_still_returns_the_mood_rail(), test_ott_chip_searches_the_platform_catalog() (+6 more)

### Community 33 - "re"
Cohesion: 0.24
Nodes (11): _clean_title(), collect_signals(), extract_imdb_ratings(), record(), extract_ranked_titles(), norm_key(), _title_ok(), test_collect_signals_merges_imdb_and_mentions() (+3 more)

### Community 34 - "test_generate_feed.py"
Cohesion: 0.11
Nodes (14): _normalize_legacy_feeds(), Plan 1.1: Reusable Agent Reach source layer, classify_telugu_moods(), _clean_wiki_text(), compute_social_pulse(), extract_social_mentions(), fetch_live_reddit_mentions(), parse_wikipedia_monthly_html() (+6 more)

### Community 35 - "audit_classifier.py"
Cohesion: 0.21
Nodes (10): _coherent_moods(), norm_key(), _seed_keys(), all_movies(), audit(), fresh_pipeline(), main(), rail_membership() (+2 more)

### Community 36 - "test_ux_genre_and_scroll_lock.py"
Cohesion: 0.28
Nodes (10): _assert_zero_shift(), browser(), html_uri(), _measure_layout_lock(), _open_page(), test_fixed_positions_across_ud_and_wheel_hover(), test_full_page_genre_showcase_and_reset(), test_in_page_view_all_and_modal() (+2 more)

### Community 37 - "test_taste_home.py"
Cohesion: 0.17
Nodes (23): browser(), _movie_ids(), _open(), _reload(), _seed(), _seed_mixed_profile(), _spot_state(), test_cold_start_then_first_rating_builds_personal_section() (+15 more)

### Community 38 - "gemini_enrich.py"
Cohesion: 0.20
Nodes (12): apply_gemini_enrichment(), _call_gemini(), _collect_movie_groups(), _collect_movies(), _diversify(), _item_cache_key(), _load_cache(), load_gemini_key() (+4 more)

### Community 39 - "genre_expansion.py"
Cohesion: 0.18
Nodes (6): curated_seed_titles(), render_prompt(), shortfalls(), _target(), test_curated_modern_seeds_strictly_2000_plus_and_cover_2024_2026(), test_query_templates_have_hierarchy_fewshot_and_verification()

### Community 40 - "test_rating_alike.py"
Cohesion: 0.32
Nodes (9): browser(), _open(), _open_first_card(), test_best_taste_anchor_matches_director_or_cast(), test_dice_button_opens_a_fresh_pick(), test_director_affinity_and_aversion_shift_for_you_and_taste_home(), test_find_similar_skips_rated_and_penalizes_negative_ratings(), test_rating_surfaces_alike_and_anchors_for_you() (+1 more)

### Community 41 - "test_ratings.py"
Cohesion: 0.29
Nodes (6): browser(), _open(), _open_first_card(), _open_mobile_mood_drawer(), _stored_rating(), test_rating_is_one_stop_bounded_and_compact()

### Community 42 - "test_search_similar.py"
Cohesion: 0.32
Nodes (6): browser(), _open(), _open_search(), test_search_similar_all_languages_spans_te_hi_en(), test_search_similar_stays_in_the_selected_language(), test_search_title_recommends_alike()

### Community 43 - "test_ott_redirects.py"
Cohesion: 0.33
Nodes (6): _act_desktop(), browser(), _catalog(), _open(), test_launch_button_redirects_to_the_allowlisted_platform_host(), test_pills_carry_brand_logos_and_never_filter_to_an_empty_grid()

### Community 44 - "recommender.py"
Cohesion: 0.14
Nodes (18): build_tfidf_idf(), _cosine_from_vectors(), _dcg(), detect_catalog_outliers(), evaluate_catalog_model(), _feature_weights(), filter_modern_releases(), _list_diversity() (+10 more)

### Community 45 - "_features.py"
Cohesion: 0.13
Nodes (21): _extract_max_runtime(), build_catalog_embeddings(), build_profile_vector(), _deterministic_project(), _deterministic_text_embeddings(), extract_director_cast_affinity(), extract_ott_match(), extract_runtime_fit() (+13 more)

### Community 46 - "test_catalog_integrity_fixes.py"
Cohesion: 0.19
Nodes (10): _is_publishable_movie(), _register_list(), _resolve_build_day(), _serialize_movie_for_modal(), test_build_day_ignores_future_unreleased_titles(), test_documentary_genre_survives_serialization(), test_missing_ott_access_is_not_inflated_to_stream(), test_quality_score_does_not_double_count_synthetic_social() (+2 more)

### Community 47 - "test_recommender.py"
Cohesion: 0.11
Nodes (28): 0.1 v3.4 Recommendation Upgrade — what Netflix, Prime Video & Amazon MX Player got wrong (2026-12-10), Data Pipeline Architecture (Outlier Detection → Segregation → Model Fitting), _decorate(), _coerce_soft_penalties(), diverse_pick(), freshness_score(), interleave_rail_by_language(), _primary_key() (+20 more)

### Community 48 - "fan_consensus_score"
Cohesion: 0.29
Nodes (5): bayesian_rating(), fan_consensus_score(), test_bayesian_quality_single_source_zero_votes(), test_bayesian_shrinks_low_vote_outliers(), test_fan_consensus_rewardss_multi_source_acclaim()

### Community 49 - "SPEC — Agent Reach × Recommendation × Daily UI Refresh"
Cohesion: 0.25
Nodes (6): _rank_score(), Coverage locked by the user, Definition of done, Non-goals, Research basis (Agent Reach, 2026-12-10), SPEC — Agent Reach × Recommendation × Daily UI Refresh

### Community 50 - "ensemble.py"
Cohesion: 0.11
Nodes (3): seed_everything(), HardNegativeDiscriminator, HardNegativeGenerator

### Community 51 - "TV Screen Quality Audit — 2026-12-11"
Cohesion: 0.50
Nodes (3): Not done on purpose, Recommendation defects found (and fixed), TV Screen Quality Audit — 2026-12-11

### Community 58 - "schema.sql"
Cohesion: 0.13
Nodes (32): idx_catalog_movies_lang, idx_catalog_movies_title_lower, idx_impressions_profile_time, idx_profile_addons_profile, idx_profile_movie_lists_type, idx_profile_ratings_profile_stars, idx_profile_recs_score, idx_profiles_order (+24 more)

### Community 59 - "TeluguClassifier"
Cohesion: 0.14
Nodes (9): genre_prior(), keyword_prior(), _student_tokens(), TeluguClassifier, test_client_model_export_is_small_and_shaped_for_the_tv(), test_comedy_and_thriller_baselines(), test_edge_score_is_high_for_verified_tension_picks(), test_saturated_student_cannot_promote_a_mood_without_evidence() (+1 more)

### Community 60 - "telugu_classifier.py"
Cohesion: 0.10
Nodes (13): Task 1: Fix Catalog Serialization, Quality Math, Social Decoupling & Article-Stripping Bugs, _all_catalog_movies(), classify_movie(), _iter_catalog_movies(), _merge_unique(), movie_text(), OTTRouter, _resolve_genres() (+5 more)

### Community 61 - "finalize_catalog"
Cohesion: 0.18
Nodes (13): finalize_catalog(), _edge_sort_key(), is_catalog_original(), is_telugu(), _just_added_bucket(), _just_added_subscore(), _lang_spotlight(), _pick_edge_lang() (+5 more)

### Community 62 - "test_recsys_models.py"
Cohesion: 0.13
Nodes (17): PersonalRecSysPipeline, flatten_catalog_cache(), _visit(), GBDTMetaRanker, LinUCBScorer, TwoTowerNCFModel, _make_events(), _make_synthetic_catalog() (+9 more)

### Community 63 - "render_html"
Cohesion: 0.13
Nodes (20): render_html(), plus_page(), _feeds(), test_dice_button_ships(), test_find_similar_rating_aware_and_anchor_director_cast_ship(), test_hidden_gems_rail_renders_or_absents(), test_rating_alike_feature_ships(), test_shared_scoring_helper_and_upgrades_ship() (+12 more)

### Community 64 - "5. 9-Pass `unslop-ui` Audit & Remediation Blueprint"
Cohesion: 0.07
Nodes (27): 1. Product Direction (`unslop-ui` 5-Line Frame), 2. Design Thesis, 3.1 Color Ramp & Verified WCAG 2.1 Contrast Ratios, 3.2 Typography Scale & Weights, 3.3 Spacing Grid (4 px Base), 3.4 Radii Nesting, 3.5 Motion Tokens, 3.6 Component Inventory (+19 more)

### Community 65 - "._compute_all_signals"
Cohesion: 0.15
Nodes (9): _find_anchor_id(), run_ablation(), multi_model_scorer(), stage0_baseline_scorer(), build_user_state(), filter_recommendable_catalog(), item_id(), build_feature_matrix() (+1 more)

### Community 66 - "test_recommendation_experience.py"
Cohesion: 0.33
Nodes (7): browser(), _open(), _section_order(), test_continue_watching_tracks_launch_and_clears_on_watched(), test_onboarding_prompt_routes_to_pick_three_and_anchors_every_pick(), test_onboarding_skip_remembers_choice(), test_taste_orders_discovery_rails_and_keeps_library_last()

### Community 67 - "test_tv_nav_and_mobile_polish.py"
Cohesion: 0.33
Nodes (8): browser(), _open(), test_mobile_390x844_zero_overflow_and_responsive_overlays(), test_remote_html_keyboard_accessibility_and_disconnect(), test_taste_home_paddles_and_empty_state_filter_resets(), test_tv_likes_overlay_dpad_trap_and_focus_restore(), test_tv_modal_dpad_reaches_rate_control_and_updates_helper_dock(), test_tv_pair_overlay_dpad_and_escape_close()

### Community 68 - "test_ott_platforms.py"
Cohesion: 0.10
Nodes (16): Build/verify commands (repo root `C:\Users\anjan\Desktop\TV\home-theatre-ai`), CI/CD Green Main + OTT Platform Redirects & Logo Refresh Implementation Plan, Conventions (match the repo), Out of scope, Task 1: Data-driven platform pills (kill the dead ETV Win pill), Task 2: Launch-URL allowlist gate over the built catalog, Task 3: Brand logo refresh (5 stale SVG marks), Task 4: Playwright proof — pills, logos and the redirect flow (+8 more)

### Community 69 - "test_stage0_engine.py"
Cohesion: 0.13
Nodes (13): compute_decay_weight(), FewShotLinearBandit, rrf_fuse(), score_stage0_features(), _mk_movie(), test_article_prefixed_titles_never_collide_in_js_and_disliked_hides_more_like_this(), test_calibrated_mmr_breaks_drama_monopoly_and_reduces_mean_popularity(), test_cold_te_zero_vote_missing_credits_produces_finite_score_and_explore_eligible() (+5 more)

### Community 70 - "Agent Reach Research Plan & Recommendation System Upgrade Report"
Cohesion: 0.25
Nodes (7): 0. v3.3 "Every-Age One-Press" Button & Navigation Upgrade (2026-12-01), 1. User-Benefit Plan (Agent Reach + Scrapling + Astryx Architecture), 2. Critical Shortcomings Identified & How We Solved Them, Agent Reach Research Plan & Recommendation System Upgrade Report, Core Goals for Living-Room TV Viewers, Mood-pill activation (approved UX decision), OTT logo sizing (user request)

### Community 71 - "Home Theatre AI — 2026-12-19 RecSys, Global 2000+ Hygiene, Mobbin UI/UX & CI/CD PRD"
Cohesion: 0.15
Nodes (12): 2026-12-19b — Single-Profile RecSys, Laptop UI Scaling, Design Thesis & Unslop (Ralph Loop + Swarm), 2026-12-21 — Multi-Model Personal Profile RecSys + Agent Reach + REA (Swarm + Ralph Loop), Completed Baseline (2026-12-16), Home Theatre AI — 2026-12-19 RecSys, Global 2000+ Hygiene, Mobbin UI/UX & CI/CD PRD, Phase 1: Research & Data Collection, Phase 2: Global `year >= 2000` Removal & Data Hygiene, Phase 3: Model, Diversity & Prediction Upgrade, Phase 4: New Movie Updates (Strictly `year >= 2000`) (+4 more)

### Community 72 - "is_released"
Cohesion: 0.15
Nodes (16): build_profile_context(), is_new(), is_recommendable(), is_released(), parse_date(), _today(), _movie(), test_build_profile_context_skips_unreleased_and_zeroes_future_freshness() (+8 more)

### Community 73 - "is_modern_release"
Cohesion: 0.38
Nodes (4): is_modern_release(), is_valid_english_year(), movie_release_year(), test_global_modern_year_floor_and_outlier_segregation()

### Community 74 - "db.py"
Cohesion: 0.11
Nodes (4): get_conn(), _require_database_url(), search_catalog(), health_check()

### Community 75 - "temporal_cv"
Cohesion: 0.17
Nodes (13): _genre_dist(), _ild(), _kl_divergence(), stage1_gate_ready(), temporal_cv(), _catalog_items(), _sample_events(), test_metrics_report_calibration_ild_coverage_and_pop_lift() (+5 more)

### Community 76 - "SASRecModel"
Cohesion: 0.17
Nodes (3): SASRecEncoder, SASRecModel, test_sasrec_causal_mask_prevents_future_leakage()

### Community 77 - "Design Thesis & Cross-Device UX Architecture (2026-12-16)"
Cohesion: 0.25
Nodes (7): 1. Core Thesis, 2. Cross-Device Interaction Matrix (TV-First, Universal Fit), 3. English Catalog, Feel-Good Romance & Data Hygiene Thesis, 4. CI/CD & Daily Refresh Alignment, 5. India "Where to Watch" & Metadata UX Thesis (Agent Reach: JustWatch IN & Plex Discover), Design Thesis & Cross-Device UX Architecture (2026-12-16), Problem Identified

### Community 78 - "Home Theatre AI: RecSys Architecture & Cross-Device UI Redesign Plan (2026-12-19)"
Cohesion: 0.25
Nodes (7): 1. End-to-End Architecture, 2. Stage 1: Data Collection & Global `year >= 2000` Hygiene, 3. Stage 2: Offline Model Scoring, Diversity & Validation (`recommender.py`), 4. Stage 3: Client-Side "Movies for You" Engine (`index.html` / `generate_feed.py`), 5. Stage 4: Cross-Device UI/UX Redesign & Stability Fixes, 6. Stage 5: CI/CD Quality Gates (`.github/workflows/*.yml`), Home Theatre AI: RecSys Architecture & Cross-Device UI Redesign Plan (2026-12-19)

### Community 79 - "AgenticRAGRecommender"
Cohesion: 0.19
Nodes (5): AgenticRAGRecommender, _extract_anchor_titles(), item_platforms(), item_runtime(), test_verifier_regressions_iso_ts_intent_boundaries_and_critique_passed()

### Community 80 - "main.py"
Cohesion: 0.13
Nodes (4): get_settings(), _parse_csv(), Settings, require_api_token()

### Community 82 - "seed_catalog.py"
Cohesion: 0.18
Nodes (9): build_metadata(), _clean_runtime(), _clean_str_list(), _collect_movies(), _format_pgvector(), main(), seed_embeddings_from_cache(), _text_hash() (+1 more)

### Community 84 - "pytest"
Cohesion: 0.15
Nodes (10): built_page(), _minimal_catalog(), test_export_import_json_and_csv_roundtrip(), test_migration_preserves_125_ratings_and_90_likes_across_devices(), test_sync_adapter_offline_queue_and_impression_dedupe(), _extract_catalog(), test_built_index_excludes_unreleased_and_pre2000_rereleases(), test_js_is_recommendable_gate_blocks_future_and_pre2000() (+2 more)

### Community 85 - "Any"
Cohesion: 0.22
Nodes (12): Task 5: Stage 0 Hybrid Engine (RRF + Few-Shot Max-Sim + Bayesian Ridge + Cholesky-LinUCB + Calibrated MMR), build_feature_vector(), _accum(), calibrated_mmr_select(), _item_genre_set(), _item_mood_set(), _item_year(), lead_word() (+4 more)

### Community 86 - "test_recsys_api.py"
Cohesion: 0.27
Nodes (9): _FakeConn, _make_client(), _sample_catalog_rows(), test_auth_and_pydantic_bounds(), test_concierge_happy_path_and_sql_injection_safety(), test_db_error_does_not_leak_dsn_or_sql(), test_generate_recommendations_404_when_profile_missing(), test_generate_recommendations_graceful_pgvector_fallback() (+1 more)

### Community 87 - "bayesian_quality"
Cohesion: 0.12
Nodes (15): Discovery Summary (Baseline Facts), Execution Order & Optional `/ralph-loop` Mapping, File Structure, Global Constraints, Optional Follow-Up (`/writing-skills`, Not Executed Yet), Review Focus, Security & Verification Sign-Off (Planning Stage), Single-Profile Personalized Recommendation System Implementation Plan (+7 more)

### Community 88 - "embeddings.py"
Cohesion: 0.26
Nodes (9): benchmark_retrieval(), compute_embeddings(), _embed_bge_m3(), _embed_gemini_batch(), _l2_normalize(), _load_cache(), _load_gemini_key(), load_quantized() (+1 more)

### Community 89 - "AdversarialHardNegativeSampler"
Cohesion: 0.15
Nodes (4): 10.2 Platform-by-Platform Technical Takeaways Mapped to `home-theatre-ai`, AdversarialHardNegativeSampler, LSTMSequenceEncoder, 2026-12-21 — Multi-Model Personal Profile RecSys + Agent Reach + REA (Tasks 31–36)

### Community 90 - "build_item_text"
Cohesion: 0.19
Nodes (8): build_item_text(), _clean_text(), export_quantized(), test_artifact_size_budget_1324_x_768(), test_benchmark_retrieval_reports_te_hi_en_separately(), test_build_item_text_handles_missing_director_cast_overview(), test_content_hash_cache_avoids_reembedding_unchanged_items(), test_quantized_roundtrip_cosine_error_below_0_01()

### Community 91 - "test_likes_picker.py"
Cohesion: 0.23
Nodes (7): browser(), _click_mobile(), _open(), _open_mobile_filters_drawer(), _open_mobile_mood_drawer(), test_likes_are_compact_and_drive_for_you(), test_likes_overlay_closes_on_escape_and_clears()

### Community 92 - "test_fastapi_backend.py"
Cohesion: 0.21
Nodes (6): create_app(), client(), test_full_profile_crud_events_overview_and_cleanup(), test_health_and_primary_anjani(), test_optional_bearer_auth_guard(), test_primary_profile_cannot_be_deleted()

### Community 94 - "TwoTowerNCF"
Cohesion: 0.19
Nodes (3): ItemTower, TwoTowerNCF, UserTower

### Community 95 - "social_mood_gold.py"
Cohesion: 0.21
Nodes (5): build(), catalog_index(), mood_for_source(), rating_band(), title_regex()

### Community 96 - "test_gemini_enrich_cache.py"
Cohesion: 0.24
Nodes (10): _mock_response(), test_api_key_sent_in_header_not_url(), fake_post(), test_classify_catalog_propagates_why_across_duplicates(), test_content_hash_cache_skips_unchanged_items_and_propagates_why(), fake_post(), test_missing_overview_regional_cold_item_safe(), fake_post() (+2 more)

### Community 97 - "2. Observations (Verified Static Facts)"
Cohesion: 0.17
Nodes (11): 1. Tooling Status (REA MCP & CLI Fallback), 2.1 Artifact Inventory & Integrity, 2.2 APK Signing & Certificates (Fallback Binary Parser), 2.4 `ProjectivyLauncher-4.74.apk` Static Metadata & Manifest Comparison, 2.5 `home-theatre-ai/index.html` Composition & Release-Exposure Audit, 2. Observations (Verified Static Facts), 3. Inferences (Architectural & UX Mapping), 4. Unknowns / Limitations (+3 more)

### Community 98 - "20261219_single_profile_recsys.sql"
Cohesion: 0.42
Nodes (8): idx_impressions_profile_time, idx_user_events_profile_time, public.catalog_embeddings, public.custom_items, public.impressions, public.profile_model_state, public.profiles, public.user_events

### Community 101 - "Recommendation System Architecture"
Cohesion: 0.22
Nodes (8): Catalog Seeding, Database Tables Touched, Model Families and Budgets, Recommendation System Architecture, Request Flow, Security Boundaries, System Data Flow, Unavailable Tooling Notes

### Community 102 - "click_audit.py"
Cohesion: 0.36
Nodes (6): classify(), close_overlays(), main(), run_viewport(), state_snapshot(), visible_buttons()

### Community 103 - "test_recommendation_quality.py"
Cohesion: 0.39
Nodes (5): browser(), _mark_first_card_watched(), _open(), test_for_you_excludes_watched_and_remembers_ignore(), test_most_recent_watch_leads_and_stays_out_of_for_you()

### Community 104 - "Movie Section Recommendations — Research Report & Upgrade Plan"
Cohesion: 0.25
Nodes (8): 2. What Reddit users really want (direct quotes), 3. Gap analysis vs the current build, 5. Sources, 7.1 Engineering & UX Findings (Netflix, JioHotstar/MX Player, Android TV), 7. 2026-12-16 English Feel-Good Romance, Cross-Device TV/Mobile/Tablet/Laptop & OTT Blog Research, 7.2 Reddit English Feel-Good Romance & 2000s+ Hidden Gems (`r/movies`, `r/MovieSuggestions`), 9. Embedding Benchmark Status (2026-12-19), Movie Section Recommendations — Research Report & Upgrade Plan

### Community 105 - "Single-Profile SQLite (`sqlite3`) Architecture Plan"
Cohesion: 0.25
Nodes (7): Architecture Flow, Core Indexes, Engine Configuration & Pragmas (`recsys_db.py`), Honest Trade-Offs & Upgrade Trigger, Implementation Steps (Next PR / When Approved), Schema (9 Tables + 1 FTS5 Virtual Index), Single-Profile SQLite (`sqlite3`) Architecture Plan

### Community 106 - "10. 2026-12-21 Multi-Model RecSys & Developer Platform Research (Agent Reach + Context7)"
Cohesion: 0.29
Nodes (7): 10.1 Tool & Channel Status (honest session report), 10. 2026-12-21 Multi-Model RecSys & Developer Platform Research (Agent Reach + Context7), 10.3 Verified Open-Source GitHub Repositories (`agent-reach github read`, 2026-12-21), 10.4 YouTube RecSys Talks Discovered & Verified, 10.5 User Wants & Complaints (Reddit / Community Signals -> Product Requirements), 10.6 Verified API Notes (Official Docs; `context7` MCP Unavailable in Session), 10.7 Sources (2026-12-21 pass — verified URLs only)

### Community 107 - "Recommendation Experience Upgrade — Agent Reach Research + Implementation Plan"
Cohesion: 0.33
Nodes (6): Recommendation Experience Upgrade — Agent Reach Research + Implementation Plan, Task 1: Continue Watching shelf ("titles you opened in an OTT app, not yet marked watched"), Task 2: Pick 3 cold-start onboarding prompt, Task 3: Personalized discovery-rail ordering, Task 4: Per-card evidence anchors on the For You rail, Task 5: CI wiring, rebuild, final gates, record work

### Community 108 - "2026-12-19 Agent Reach Architecture & Recsys Research"
Cohesion: 0.33
Nodes (6): 2026-12-19 Agent Reach Architecture & Recsys Research, 8.1 Hybrid Movie Recommendation Pipelines (Candidate Generation -> Feature Scoring -> MMR -> Calibrated Explanations), 8.2 Implicit + Explicit Feedback Fusion (Recency Half-Life, Negative Suppression, Cold Start), 8.3 Cross-Device Streaming UI/UX, Mobbin Patterns & Animation Stability, 8.4 Catalog Audit & Missing Acclaimed 2000+ Movies (Telugu, Hindi, English), 8.5 Sources (2026-12-19 pass)

### Community 109 - "6. 2026-12-15 Agent Reach re-run — recommendation *experience* upgrade"
Cohesion: 0.40
Nodes (5): 6.1 What newer platform work adds, 6. 2026-12-15 Agent Reach re-run — recommendation *experience* upgrade, 6.2 Implementation mapping (this pass), 6.3 Still open after this pass, 6.4 Sources (2026-12-15 pass)

### Community 110 - "1. What the developer blogs say"
Cohesion: 0.50
Nodes (4): 1. What the developer blogs say, IMDb (help docs, community forums, AWS ML blog, MovieBrain RecSys 2014 paper), JustWatch × Enjins engineering case study (Feb 2026), Netflix Tech Blog + ACM "The Netflix Recommender System"

## Knowledge Gaps
- **21 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `render_html()` connect `render_html` to `test_search.py`, `json`, `test_generate_feed.py`, `test_ott_platforms.py`, `generate_feed.py`, `gemini_enrich.py`, `test_scroll_smoothness.py`, `is_released`, `test_stage0_engine.py`, `Recommendation Experience Upgrade — Agent Reach Research + Implementation Plan`, `test_catalog_integrity_fixes.py`, `test_recommender.py`, `is_hidden_gem`, `pytest`, `test_generate_feed.py`, `build_telugu_catalog`?**
  _High betweenness centrality (0.050) - this node is a cross-community bridge._
- **Are the 5 inferred relationships involving `render_html()` (e.g. with `CI/CD Green Main + OTT Platform Redirects & Logo Refresh Implementation Plan` and `Conventions (match the repo)`) actually correct?**
  _`render_html()` has 5 INFERRED edges - model-reasoned connections that need verification._
- **Should `test_telugu_classifier.py` be split into smaller, more focused modules?**
  _Cohesion score 0.1225071225071225 - nodes in this community are weakly interconnected._
- **Why does `finalize_catalog()` connect `finalize_catalog` to `test_telugu_classifier.py`, `json`, `test_generate_feed.py`, `generate_feed.py`, `Home Theatre AI — 2026-12-19 RecSys, Global 2000+ Hygiene, Mobbin UI/UX & CI/CD PRD`, `is_released`, `TeluguClassifier`, `recommender.py`, `test_catalog_integrity_fixes.py`, `test_recommender.py`, `fan_consensus_score`, `test_generate_feed.py`, `expand_genres`, `telugu_classifier.py`, `build_telugu_catalog`, `render_html`?**
  _High betweenness centrality (0.045) - this node is a cross-community bridge._
- **Should `with` be split into smaller, more focused modules?**
  _Cohesion score 0.05128205128205128 - nodes in this community are weakly interconnected._
- **Why does `test_v33_every_age_one_press_features_rendered()` connect `test_generate_feed.py` to `Previous: v3.3 Every-Age One-Press (13:35 IST)`, `render_html`?**
  _High betweenness centrality (0.042) - this node is a cross-community bridge._
- **Should `steps` be split into smaller, more focused modules?**
  _Cohesion score 0.05555555555555555 - nodes in this community are weakly interconnected._