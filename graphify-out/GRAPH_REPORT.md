# Graph Report - home-theatre-ai  (2026-12-13)

## Corpus Check
- 63 files · ~593,627 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 7 file(s) not represented in the graph (top: .xml 4, (none) 2, .keystore 1)

## Summary
- 931 nodes · 1787 edges · 60 communities (41 shown, 19 thin omitted)
- Extraction: 95% EXTRACTED · 5% INFERRED · 0% AMBIGUOUS · INFERRED: 82 edges (avg confidence: 0.89)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `31a19c11`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- telugu_classifier.py
- social_mood_gold.py
- with
- steps
- generate_feed.py
- test_scroll_smoothness.py
- with
- os
- OttBridge
- agent_reach_sources.py
- Override
- social_pulse.py
- test_generate_feed.py
- MainActivity
- .onCreate
- Previous: v3.3 Every-Age One-Press (13:35 IST)
- _load_prior_direct_deeplinks
- finalize_catalog
- Security Policy — Home Theatre AI (Telugu Cinema TV)
- verify_and_prune_live_links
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
- compute_social_pulse
- audit_classifier.py
- test_ux_genre_and_scroll_lock.py
- test_new_arrivals_and_recs.py
- gemini_enrich.py
- json
- test_rating_alike.py
- test_ratings.py
- test_likes_picker.py
- test_recommendation_quality.py
- test_search_similar.py
- Genre Expansion: >50 fan-acclaimed titles per genre
- ensure_movie_deeplinks
- fetch_agent_signals
- passes_rating_gate
- SPEC — Agent Reach × Recommendation × Daily UI Refresh
- render_prompt
- TV Screen Quality Audit — 2026-12-11
- 02-PLAN.md
- 03-PLAN.md
- 04-PLAN.md
- 05-PLAN.md

## God Nodes (most connected - your core abstractions)
1. `render_html()` - 35 edges
2. `finalize_catalog()` - 33 edges
3. `build_telugu_catalog()` - 29 edges
4. `TeluguClassifier` - 29 edges
5. `classify_catalog()` - 28 edges
6. `MainActivity` - 23 edges
7. `expand_genres()` - 21 edges
8. `is_new()` - 16 edges
9. `quality_score()` - 16 edges
10. `_movie()` - 16 edges

## Surprising Connections (you probably didn't know these)
- `Definition of done` --references--> `_rank_score()`  [INFERRED]
  .gsd/SPEC.md → generate_feed.py
- `Running it` --references--> `build_telugu_catalog()`  [INFERRED]
  docs/GENRE_EXPANSION.md → generate_feed.py
- `Sources (Agent Reach first, TMDB always)` --references--> `fetch_agent_signals()`  [INFERRED]
  docs/GENRE_EXPANSION.md → genre_expansion.py
- `Failure model` --references--> `ChannelResult`  [INFERRED]
  docs/AGENT_REACH_INTEGRATION.md → agent_reach_sources.py
- `Why this exists` --references--> `load_snapshot()`  [INFERRED]
  docs/AGENT_REACH_INTEGRATION.md → agent_reach_sources.py

## Import Cycles
- None detected.

## Communities (60 total, 19 thin omitted)

### Community 0 - "telugu_classifier.py"
Cohesion: 0.05
Nodes (36): _all_catalog_movies(), classify_catalog(), classify_movie(), genre_prior(), _iter_catalog_movies(), keyword_prior(), _merge_unique(), movie_text() (+28 more)

### Community 1 - "social_mood_gold.py"
Cohesion: 0.18
Nodes (5): build(), catalog_index(), mood_for_source(), rating_band(), title_regex()

### Community 2 - "with"
Cohesion: 0.05
Nodes (38): runs-on, steps, timeout-minutes, concurrency, cancel-in-progress, group, SIGNING_KEY_PASS, SIGNING_KEYSTORE_B64 (+30 more)

### Community 3 - "steps"
Cohesion: 0.07
Nodes (28): concurrency, cancel-in-progress, group, GEMINI_API_KEY, TMDB_API_KEY, jobs, update-feed, name (+20 more)

### Community 5 - "generate_feed.py"
Cohesion: 0.11
Nodes (14): _build_urls_for_offer(), _choose_launch_url(), extract_india_providers(), _fold_search_text(), normalize_provider(), _prime_title_matches(), resolve_deeplinks(), _score_justwatch_offer() (+6 more)

### Community 6 - "test_scroll_smoothness.py"
Cohesion: 0.22
Nodes (16): browser(), _enter_first_rail_via_dpad(), _focus_first_rail_card(), html_uri(), _open_page(), _start_sampler(), _stop_sampler_and_count_reversals(), test_lr_global_search_arrow_right_escapes_to_controls() (+8 more)

### Community 7 - "with"
Cohesion: 0.05
Nodes (42): playwright, ref, suite, timeout, jobs, test, name, on (+34 more)

### Community 10 - "OttBridge"
Cohesion: 0.21
Nodes (6): Runnable, OttBridge, Runnable, Runnable, Runnable, Security Audit (2026-12-01, security-auditor pass)

### Community 11 - "agent_reach_sources.py"
Cohesion: 0.10
Nodes (19): build_command(), ChannelSpec, extract_mentions(), main(), _norm(), normalize_items(), _parse_payload(), resolve_binary() (+11 more)

### Community 14 - "social_pulse.py"
Cohesion: 0.06
Nodes (23): ChannelResult, load_snapshot(), merge_mentions(), 0. v3.3 "Every-Age One-Press" Button & Navigation Upgrade (2026-12-01), 1. User-Benefit Plan (Agent Reach + Scrapling + Astryx Architecture), 2. Critical Shortcomings Identified & How We Solved Them, Agent Reach Research Plan & Recommendation System Upgrade Report, Core Goals for Living-Room TV Viewers (+15 more)

### Community 15 - "test_generate_feed.py"
Cohesion: 0.13
Nodes (15): _render_card(), render_html(), _render_rail_section(), test_gemini_enrichment_corrects_language_and_falls_back(), test_render_html_escapes_xss_and_includes_profiles(), test_search_folds_diacritics_and_keeps_printable_keys(), test_search_overlay_motion_and_feedback(), test_tv_lite_gpu_profile_and_lower_ram_images() (+7 more)

### Community 18 - "Previous: v3.3 Every-Age One-Press (13:35 IST)"
Cohesion: 0.20
Nodes (8): 7 defects → v3.3 fixes (all shipped in `generate_feed.py` + `MainActivity.java`), GitHub Actions signing via secrets (2026-12-01 14:00 IST), GitHub Actions signing via secrets (2026-12-01 14:00 IST), Home Theatre AI — Working State, Live Test Suite (2026-12-01, real TV 192.168.1.12, evidence in docs/shots/LT*.png + FIN*.png), Previous: v3.3 Every-Age One-Press (13:35 IST), v3.3.2 — Phone-as-mic voice search (TV mic hardware is dead), v3.3.2b — AgentPhone call-the-TV hotline (wired, awaiting credentials)

### Community 19 - "_load_prior_direct_deeplinks"
Cohesion: 0.29
Nodes (3): _is_host_allowed_for_platform(), _load_prior_direct_deeplinks(), test_load_prior_direct_deeplinks_filters_fallbacks_and_bad_hosts()

### Community 20 - "finalize_catalog"
Cohesion: 0.05
Nodes (54): 0.1 v3.4 Recommendation Upgrade — what Netflix, Prime Video & Amazon MX Player got wrong (2026-12-10), Out of scope (noted for later), Rating-Driven Alike Recommendations + Hidden Gems + Dice Implementation Plan, Task 1: Rating-driven alike strip + for-you anchor (the explicit ask), Task 2: Hidden Gems rail (build-time), Task 3: Roll for tonight (dice button), Task 4: Final gate, 1. What the developer blogs say (+46 more)

### Community 21 - "Security Policy — Home Theatre AI (Telugu Cinema TV)"
Cohesion: 0.29
Nodes (6): Accepted risks, Local release builds, Reporting, Security Policy — Home Theatre AI (Telugu Cinema TV), TV app threat model (WebView shell), What is stored where (and what is NOT)

### Community 22 - "verify_and_prune_live_links"
Cohesion: 0.14
Nodes (6): load_tmdb_key(), main(), _make_session(), _probe_live_ott_url(), verify_and_prune_live_links(), test_ci_fetcher_hardening_and_token_scoping()

### Community 26 - "ui-tests.yml"
Cohesion: 0.08
Nodes (24): concurrency, cancel-in-progress, group, jobs, playwright, name, on, pull_request (+16 more)

### Community 27 - "expand_genres"
Cohesion: 0.13
Nodes (14): expand_genres(), attach(), consider(), gated(), have_for(), recount_add(), fan_consensus_score(), _movie_lang() (+6 more)

### Community 28 - "pages-smoke.yml"
Cohesion: 0.09
Nodes (22): concurrency, cancel-in-progress, group, env, PAGES_URL, jobs, live, if (+14 more)

### Community 29 - "build_telugu_catalog"
Cohesion: 0.16
Nodes (6): build_telugu_catalog(), _genre_discover(), CatalogEnricher, _rank_score(), _tmdb_get(), _tmdb_get_via_curl()

### Community 30 - "test_genre_expansion.py"
Cohesion: 0.16
Nodes (12): count_by_genre_language(), _built_catalog(), _fake_world(), _movie(), test_built_catalog_expansion_titles_carry_fan_consensus(), test_built_catalog_has_over_50_per_selectable_genre(), test_count_excludes_dubs_and_synthetics(), test_expand_genres_tops_up_and_reports_ceiling() (+4 more)

### Community 31 - "ci.yml"
Cohesion: 0.11
Nodes (18): concurrency, cancel-in-progress, group, jobs, unit, name, on, pull_request (+10 more)

### Community 32 - "test_search.py"
Cohesion: 0.19
Nodes (13): browser(), html_uri(), _movie(), _results(), search_page(), test_diacritic_titles_match_ascii_typing(), test_mood_word_still_returns_the_mood_rail(), test_ott_chip_searches_the_platform_catalog() (+5 more)

### Community 33 - "re"
Cohesion: 0.28
Nodes (10): _clean_title(), collect_signals(), extract_imdb_ratings(), record(), extract_ranked_titles(), norm_key(), _title_ok(), test_collect_signals_merges_imdb_and_mentions() (+2 more)

### Community 34 - "compute_social_pulse"
Cohesion: 0.18
Nodes (9): _normalize_legacy_feeds(), classify_telugu_moods(), compute_social_pulse(), parse_wikipedia_monthly_html(), scrape_monthly_telugu_releases(), test_multilang_justwatch_scoring_finalize_and_card_rendering(), _mk(), test_scrapling_wikipedia_monthly_parser_and_bayesian_anti_hype() (+1 more)

### Community 35 - "audit_classifier.py"
Cohesion: 0.24
Nodes (9): _coherent_moods(), all_movies(), push(), audit(), fresh_pipeline(), main(), rail_membership(), rating_band() (+1 more)

### Community 36 - "test_ux_genre_and_scroll_lock.py"
Cohesion: 0.28
Nodes (10): _assert_zero_shift(), browser(), html_uri(), _measure_layout_lock(), _open_page(), test_fixed_positions_across_ud_and_wheel_hover(), test_full_page_genre_showcase_and_reset(), test_in_page_view_all_and_modal() (+2 more)

### Community 37 - "test_new_arrivals_and_recs.py"
Cohesion: 0.35
Nodes (8): browser(), html_uri(), _open(), test_daily_refresh_stamp_and_no_horizontal_overflow(), test_just_added_card_opens_modal_in_same_page(), test_just_added_rail_renders_with_new_badges(), test_just_added_respects_language_filter(), _visible_new_cards()

### Community 38 - "gemini_enrich.py"
Cohesion: 0.27
Nodes (6): apply_gemini_enrichment(), _call_gemini(), _collect_movies(), _diversify(), load_gemini_key(), test_gemini_diversity_demotes_third_franchise_entry()

### Community 39 - "json"
Cohesion: 0.33
Nodes (3): call(), main(), say()

### Community 40 - "test_rating_alike.py"
Cohesion: 0.33
Nodes (5): browser(), _open(), _open_first_card(), test_dice_button_opens_a_fresh_pick(), test_rating_surfaces_alike_and_anchors_for_you()

### Community 41 - "test_ratings.py"
Cohesion: 0.33
Nodes (5): browser(), _open(), _open_first_card(), _stored_rating(), test_rating_is_one_stop_bounded_and_compact()

### Community 42 - "test_likes_picker.py"
Cohesion: 0.33
Nodes (4): browser(), _open(), test_likes_are_compact_and_drive_for_you(), test_likes_overlay_closes_on_escape_and_clears()

### Community 43 - "test_recommendation_quality.py"
Cohesion: 0.39
Nodes (5): browser(), _mark_first_card_watched(), _open(), test_for_you_excludes_watched_and_remembers_ignore(), test_most_recent_watch_leads_and_stays_out_of_for_you()

### Community 44 - "test_search_similar.py"
Cohesion: 0.32
Nodes (3): browser(), _open(), test_search_title_recommends_alike()

### Community 45 - "Genre Expansion: >50 fan-acclaimed titles per genre"
Cohesion: 0.29
Nodes (6): Fan-consensus classifier (best based on rating), Genre Expansion: >50 fan-acclaimed titles per genre, Running it, Sources (Agent Reach first, TMDB always), Tests, The honest ceiling

### Community 46 - "ensure_movie_deeplinks"
Cohesion: 0.33
Nodes (5): build_platform_fallback_deeplink(), ensure_movie_deeplinks(), _register_list(), _serialize_movie_for_modal(), test_telugu_offer_scoring_and_guaranteed_platform_fallbacks()

### Community 47 - "fetch_agent_signals"
Cohesion: 0.29
Nodes (5): _agent_fetch(), build_queries(), fetch_agent_signals(), test_build_queries_order_and_channels(), test_fetch_agent_signals_maps_upstream_errors()

### Community 48 - "passes_rating_gate"
Cohesion: 0.33
Nodes (4): bayesian_rating(), passes_rating_gate(), test_bayesian_shrinks_low_vote_outliers(), test_rating_gate_strict_and_relaxed()

### Community 49 - "SPEC — Agent Reach × Recommendation × Daily UI Refresh"
Cohesion: 0.33
Nodes (5): Coverage locked by the user, Definition of done, Non-goals, Research basis (Agent Reach, 2026-12-10), SPEC — Agent Reach × Recommendation × Daily UI Refresh

### Community 51 - "TV Screen Quality Audit — 2026-12-11"
Cohesion: 0.50
Nodes (3): Not done on purpose, Recommendation defects found (and fixed), TV Screen Quality Audit — 2026-12-11

## Knowledge Gaps
- **19 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `test_v33_every_age_one_press_features_rendered()` connect `test_generate_feed.py` to `Previous: v3.3 Every-Age One-Press (13:35 IST)`?**
  _High betweenness centrality (0.116) - this node is a cross-community bridge._
- **Are the 7 inferred relationships involving `finalize_catalog()` (e.g. with `_edge_sort_key()` and `_just_added_subscore()`) actually correct?**
  _`finalize_catalog()` has 7 INFERRED edges - model-reasoned connections that need verification._
- **Should `telugu_classifier.py` be split into smaller, more focused modules?**
  _Cohesion score 0.05107252298263534 - nodes in this community are weakly interconnected._
- **Why does `Previous: v3.3 Every-Age One-Press (13:35 IST)` connect `Previous: v3.3 Every-Age One-Press (13:35 IST)` to `OttBridge`, `test_generate_feed.py`?**
  _High betweenness centrality (0.114) - this node is a cross-community bridge._
- **Are the 8 inferred relationships involving `build_telugu_catalog()` (e.g. with `Running it` and `_genre_discover()`) actually correct?**
  _`build_telugu_catalog()` has 8 INFERRED edges - model-reasoned connections that need verification._
- **Should `with` be split into smaller, more focused modules?**
  _Cohesion score 0.05128205128205128 - nodes in this community are weakly interconnected._
- **Why does `render_html()` connect `test_generate_feed.py` to `test_search.py`, `compute_social_pulse`, `generate_feed.py`, `test_scroll_smoothness.py`, `json`, `ensure_movie_deeplinks`, `finalize_catalog`, `verify_and_prune_live_links`, `build_telugu_catalog`?**
  _High betweenness centrality (0.078) - this node is a cross-community bridge._