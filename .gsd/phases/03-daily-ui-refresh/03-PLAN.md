---
phase: 3
plan: 1
wave: 3
depends_on: [2.1]
files_modified:
  - generate_feed.py
  - .github/workflows/weekly-update.yml
  - README.md
autonomous: true
must_haves:
  truths:
    - "Catalog refreshes at 00:00 IST every day"
    - "Just Added respects language, platform, family, and Easy Mode"
    - "Client taste picks reward freshness and avoid duplicate moods"
---

# Plan 3.1: Daily 00:00 refresh + client UI/UX

<objective>
Move the daily cron to midnight IST, include new modules in CI triggers, and upgrade the
client-side taste picks so the "Recommended for your taste" row uses recency and diversity
with a plain-language explanation.
</objective>

<tasks>

<task type="auto">
  <name>Daily midnight workflow</name>
  <files>.github/workflows/weekly-update.yml</files>
  <action>
    Change daily cron to "0 18 * * *" (00:00 IST), keep weekly/monthly jobs, add
    agent_reach_sources.py and recommender.py to push paths, and document the schedule.
    AVOID removing the accuracy gate.
  </action>
  <verify>Select-String -Path .github/workflows/weekly-update.yml -Pattern "0 18 \* \* \*"</verify>
  <done>Daily cron is 18:00 UTC and new modules trigger CI.</done>
</task>

<task type="auto">
  <name>Client taste + new-badge UX</name>
  <files>generate_feed.py</files>
  <action>
    tasteProfile adds recency weight; renderLibrary boosts freshness, skips >2 same-mood
    picks in a row, and sets the subhead to "Because you watched …". Add focus-visible and
    aria-live polish for the new rail. Keep all existing template braces escaped.
  </action>
  <verify>HT_RENDER_ONLY=1 python generate_feed.py</verify>
  <done>Rendered JS parses, subhead explains the profile, timestamps visible.</done>
</task>

</tasks>
