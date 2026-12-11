---
phase: 2
plan: 1
wave: 2
depends_on: [1.1]
files_modified:
  - recommender.py
  - generate_feed.py
  - tests/test_recommender.py
autonomous: true
must_haves:
  truths:
    - "New releases get a bounded freshness boost with decay, not an unbounded bump"
    - "No rail shows three near-identical genre/mood picks in a row"
    - "Every card can explain why it is recommended"
    - "Language gates still hold after re-ranking"
---

# Plan 2.1: Freshness + diversity recommendation engine

<objective>
Add pure ranking helpers and wire them into the build so rails blend Bayesian quality, social
word-of-mouth, recency, and diversity. Emit `new_arrivals` for the daily section and attach
human-readable reasons to every title.
</objective>

<tasks>

<task type="auto">
  <name>Create recommender.py</name>
  <files>recommender.py</files>
  <action>
    parse_date, freshness_score(half_life_days=30), is_new(window_days=21),
    similarity(a,b) over genre_ids+moods, diverse_pick() (MMR-lite with a hard run-cap of 2),
    why_text(), rank_rail(). Pure functions, injectable today=.
    AVOID using wall-clock directly inside helpers; pass today in for determinism.
  </action>
  <verify>python -m pytest tests/test_recommender.py -q</verify>
  <done>Freshness is monotonic, bounded 0..1; diverse_pick breaks 3-in-a-row runs.</done>
</task>

<task type="auto">
  <name>Wire into catalog finalize + render</name>
  <files>generate_feed.py</files>
  <action>
    _rank_score adds freshness_score*1.6. finalize_catalog:
    - build new_arrivals (release_date within 21 days of build day, streaming-first, deduped, cap 24)
    - diversify each mood rail with diverse_pick (limit = current length)
    - set m["freshness"], m["is_new"], m["why"] when absent
    render_html: register new_arrivals, add "Just Added · New This Week" rail first,
    render data-is-new + NEW badge, and a visible "Refreshed <date> · 00:00 IST" stamp.
    AVOID changing rail ids used by tests; new rail id is new_arrivals.
  </action>
  <verify>HT_RENDER_ONLY=1 python generate_feed.py</verify>
  <done>index.html contains section-new_arrivals, data-is-new cards, and the refresh stamp.</done>
</task>

</tasks>
