---
phase: 4
plan: 1
wave: 4
depends_on: [3.1]
files_modified:
  - tests/test_new_arrivals_and_recs.py
autonomous: true
must_haves:
  truths:
    - "New rail renders on TV, desktop, and mobile"
    - "NEW badges exist and cards open the in-page modal"
    - "Language switch filters the new rail without leaking other languages"
    - "No horizontal page overflow at any viewport"
---

# Plan 4.1: Playwright proof

<objective>
Codify the new experience in Playwright so the daily catalog can never ship a broken
"Just Added" rail.
</objective>

<tasks>

<task type="auto">
  <name>Add Playwright suite</name>
  <files>tests/test_new_arrivals_and_recs.py</files>
  <action>
    Reuse the TV/desktop/mobile UA + viewport pattern. Assert:
    section-new_arrivals visible, ≥1 card, NEW badge present, card click opens #ht-modal in one tab,
    language filter hi/en keeps only matching data-lang, refresh stamp contains "Refreshed",
    document.scrollWidth <= innerWidth + 1.
    AVOID network calls; load index.html via file:// URI.
  </action>
  <verify>python -m pytest tests/test_new_arrivals_and_recs.py -q</verify>
  <done>All viewport parametrizations pass.</done>
</task>

</tasks>
