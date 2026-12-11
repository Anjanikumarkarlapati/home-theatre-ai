---
phase: 5
plan: 1
wave: 1
depends_on: [2.1, 3.1]
files_modified:
  - generate_feed.py
  - tests/test_recommendation_quality.py
  - .github/workflows/ui-tests.yml
autonomous: true
must_haves:
  truths:
    - "The newest watch drives the taste profile, not the oldest"
    - "A watched title never appears in Recommended for your taste"
    - "A title marked Not for me disappears from every rail and can be restored"
    - "Scoring is similarity-based, not breadth-based"
    - "The household's most-used OTT nudges recommendations"
---

# Plan 5.1: Recommendation quality pass

<objective>
Fix the two defects viewers actually complain about — watched titles resurfacing and no
ignore control — then replace the additive taste score with a normalized similarity score
that uses mood, genre, era, freshness and the OTT the household launches.

Purpose: the rail should feel personal and stop showing the same broad titles.
Output: updated client recommender, an ignore affordance with reset, and Playwright proof.
</objective>

<context>
Load for context:
- .gsd/AUDIT.md
- generate_feed.py (client script: tasteProfile, renderLibrary, cardFromCatalog, modal)
- tests/test_recommendation_quality.py
</context>

<tasks>

<task type="auto">
  <name>Separate ignored from watched and fix recency order</name>
  <files>generate_feed.py</files>
  <action>
    Add IGNORE_KEY + getIgnored/saveIgnored/allHidden. Iterate watched newest-first in
    tasteProfile. Name the most recent watch in the subhead. Filter every rail with allHidden.
    AVOID merging ignored into the watched set: My Library must keep watched only.
  </action>
  <verify>python -m pytest tests/test_recommendation_quality.py -q</verify>
  <done>Watched never returns in For You; ignored is excluded globally.</done>
</task>

<task type="auto">
  <name>Similarity scoring + launch affinity</name>
  <files>generate_feed.py</files>
  <action>
    Add cosine(profile, candidate) over mood scores and genres, decade affinity, freshness,
    and a small boost for the most-launched OTT. Record launches in launchMovieAction.
    Use one forYouScore() from renderLibrary and getViewAllMovies.
    AVOID additive sums that reward titles with more genre tags.
  </action>
  <verify>python -m pytest tests/test_recommendation_quality.py -q</verify>
  <done>One shared scorer; reasons show mood/era/platform.</done>
</task>

<task type="auto">
  <name>Ignore UI + reset + CI coverage</name>
  <files>generate_feed.py, tests/test_recommendation_quality.py, .github/workflows/ui-tests.yml</files>
  <action>
    Add "Not for me" to the modal primary row, a Reset Hidden chip beside Restore Watched,
    and include the new Playwright file in ui-tests.yml. Add the file to the unit ignores.
  </action>
  <verify>python -m pytest tests/test_recommendation_quality.py -q</verify>
  <done>Ignore persists, hides every card, and Reset restores the pool.</done>
</task>

</tasks>

<verification>
- [ ] No watched title appears in For You
- [ ] Not for me hides the title everywhere and persists
- [ ] Reset Hidden clears the ignore list
- [ ] Playwright passes on a fresh browser context
</verification>
