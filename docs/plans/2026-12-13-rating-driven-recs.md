# Rating-Driven Alike Recommendations + Hidden Gems + Dice Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** When the viewer rates a title in the modal, immediately surface alike/genre-specific picks anchored to that rating, plus add the research-backed Hidden Gems rail and a "Roll for tonight" decision-paralysis killer.

**Architecture:** All three features live in `home-theatre-ai/generate_feed.py` (single-file app: Python build + embedded client script). Task 1 is client-script surgical edits (modal alike strip re-render on rating + a "last signal" anchor so the for-you rail names the just-rated title). Task 2 is build-time (a pure `is_hidden_gem` in `recommender.py` + one new rail in the build). Task 3 is one header chip calling the existing `openMovieModal`. The build re-renders from `.catalog_cache.json` via `HT_RENDER_ONLY=1` (no TMDB/network needed).

**Tech Stack:** Python 3 (pytest), embedded vanilla-JS client script, Playwright (Chromium, 3 viewports), git.

**Conventions (match existing code):**
- Client script lives inside `render_html()` in `generate_feed.py` with `{{`/`}}` escaping (f-string braces).
- Unit tests call `render_html(feeds, updated_utc=...)` and assert on markup strings.
- Playwright tests run against the built `index.html` with TV/desktop/mobile viewports.
- Toast copy and rail titles must pass `hallmark/scripts/sloplint.mjs --genre editorial` (no AI-slop words).
- Commit style: `feat(tv): ...` lowercase, one commit per task.

**Build/verify commands:**
- Rebuild HTML: `cd C:\Users\anjan\Desktop\TV\home-theatre-ai && HT_RENDER_ONLY=1 python generate_feed.py` (needs `.catalog_cache.json`, present, 4 MB)
- Unit: `python -m pytest tests/test_recommender.py tests/test_rating_alike_build.py -q`
- Playwright: `python -m pytest tests/test_rating_alike.py -q` (slow, run after rebuild)
- Full gate at the end: `python -m pytest tests -q`
- Sloplint gate: `node C:\Users\anjan\.agents\skills\hallmark\scripts\sloplint.mjs index.html --genre editorial` (baseline: 1 FAIL waived — a real title)

**Key existing functions (do not re-invent):**
- `openMovieModal(movieId, pushHash = true)` — generate_feed.py:6627
- `showToast(message)` — generate_feed.py:5740
- `findSimilar(movieId, maxResults)` — generate_feed.py:7980 (genre-overlap + director + cast + mood + token similarity, language-matched, already excludes hidden)
- Modal "More like this" strip render — generate_feed.py:6740-6777 (inside `openMovieModal`, appends `.ht-similar-head` + `.ht-similar-btn` into `#ht-modal-actions`)
- `setRating(value)` — generate_feed.py:8746 (saves map, `paintRating`, `renderLibrary`, `applyFilters`, toast)
- `renderLibrary()` for-you anchor text — generate_feed.py:8524-8546 (lead = last watched, then liked, then highest rating)
- `tasteProfile()` — generate_feed.py:8379 (ratings ≥4 positive weight, 1–2 negative weight — ranking already reacts to ratings)
- `getLikes()` / `getRatings()` / `allHidden()` / `matchesActiveFilters(cand, hiddenIds, ignoreHidden)` — storage helpers
- `rank_rail`, `is_new`, `freshness_score` — recommender.py

---

### Task 1: Rating-driven alike strip + for-you anchor (the explicit ask)

Rate 4–5★ → the modal's "More like this" row re-renders as "Because you rated {title} N/5 — more like this" with 8 genre/mood-alike picks; the for-you rail sub re-anchors to the just-rated title (most recent signal wins over older watched/liked). Rate 1–2★ → "Noted — fewer like {title}". Watched keeps recency too.

**Files:**
- Modify: `home-theatre-ai/generate_feed.py` (client script: ~6740-6777 modal strip, ~8746-8757 `setRating`, ~8524-8546 `renderLibrary` anchor, storage helpers near ~5560)
- Create test: `home-theatre-ai/tests/test_rating_alike_build.py` (unit, render_html)
- Create test: `home-theatre-ai/tests/test_rating_alike.py` (Playwright)

**Step 1: Write the failing unit test** — `tests/test_rating_alike_build.py`:

```python
"""Build-level assertions for rating-driven alike recommendations."""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from generate_feed import render_html  # noqa: E402


def _feeds() -> dict:
    return {
        "family_telugu": {
            "fresh": [
                {
                    "id": 1,
                    "title": "Hi Nanna",
                    "original_language": "te",
                    "release_date": "2023-12-07",
                    "vote_average": 8.0,
                    "genre_ids": [18],
                    "overview": "Family drama.",
                    "platforms": ["Netflix"],
                    "poster_url": "",
                }
            ],
            "picks": [],
        },
        "my_taste": {"fresh": [], "picks": []},
    }


def test_rating_alike_feature_ships() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-13 12:00 UTC")
    # Shared strip renderer exists and is used by the modal open flow.
    assert "function renderModalAlike" in out
    assert 'renderModalAlike(modalActions, data, "More like this' in out
    # Rating >= 4 re-renders the strip anchored to the rated title.
    assert "Because you rated" in out
    assert "more like this" in out
    # Most-recent-signal storage so the for-you rail names the just-rated title.
    assert "ht_last_signal_v1" in out
    assert "function saveLastSignal" in out
    assert "function getLastSignal" in out
    # Low rating steers away.
    assert "fewer like" in out
```

**Step 2: Run it, verify FAIL** — `python -m pytest tests/test_rating_alike_build.py -q`
Expected: 1 failed (`assert "function renderModalAlike" in out`).

**Step 3: Implement (surgical edits in `generate_feed.py` client script):**

3a. Near the storage helpers (after `allHidden()`, ~line 5588) add:

```js
      // Most-recent taste signal: rating or watch, so the for-you rail can name
      // the title the viewer JUST acted on instead of an older one.
      const SIGNAL_KEY = "ht_last_signal_v1";
      function saveLastSignal(sig) {{
        try {{ localStorage.setItem(SIGNAL_KEY, JSON.stringify(sig)); }} catch (_) {{}}
      }}
      function getLastSignal() {{
        try {{ return JSON.parse(localStorage.getItem(SIGNAL_KEY) || "null"); }} catch (_) {{ return null; }}
      }}
```

3b. Replace the inline strip rendering in `openMovieModal` (lines ~6740-6777) with a call, and add the shared `renderModalAlike` function right after `findSimilar`'s definition block (it closes ~line 8060; place after it — both are in the same IIFE scope, and the modal open flow calls it later at runtime, so declaration order is safe):

In `openMovieModal`, replace from `modalActions.innerHTML = "";` through the `if (similar.length >= 3) {{ ... }}` block with:

```js
        modalActions.innerHTML = "";
        // "More like this": classifier similarity over the catalog the TV already has
        renderModalAlike(modalActions, data, "More like this · classifier match", 6);
```

New function (uses the exact same button-building code as the removed block):

```js
      function renderModalAlike(modalActions, data, headerText, count) {{
        const similar = findSimilar(data.id, count || 6);
        if (similar.length < 3) return false;
        const head = document.createElement("div");
        head.className = "ht-similar-head";
        head.textContent = headerText || "More like this · classifier match";
        modalActions.appendChild(head);
        similar.forEach((cand) => {{
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ht-similar-btn";
          btn.setAttribute("data-open-movie", String(cand.id));
          const img = document.createElement("img");
          img.src = cand.poster_url || cand.backdrop_url || "";
          img.alt = "";
          img.loading = "lazy";
          img.decoding = "async";
          img.hidden = !(cand.poster_url || cand.backdrop_url);
          const meta = document.createElement("span");
          meta.className = "ht-similar-meta";
          const name = document.createElement("b");
          name.textContent = cand.title || "Untitled";
          const plat = document.createElement("span");
          plat.className = "ht-similar-plat";
          const picks = (cand.actions || []).map((a) => a.platform);
          plat.textContent = [
            picks.length ? "▶ " + picks[0] : "Theatrical / OTT soon",
            cand.score || "",
            cand.genres && cand.genres.length ? cand.genres.slice(0, 2).join(", ") : "",
          ].filter(Boolean).join("  ·  ");
          meta.appendChild(name);
          meta.appendChild(plat);
          btn.appendChild(img);
          btn.appendChild(meta);
          modalActions.appendChild(btn);
        }});
        return true;
      }}
```

3c. In `setRating` (~line 8746), after `saveRatings(map); paintRating(currentRatingId, true);` keep `renderLibrary(); applyFilters();` and add signal + alike re-render, replacing the final `showToast(...)` line:

```js
        saveRatings(map);
        saveLastSignal({{ type: "rated", id: currentRatingId, value: next }});
        paintRating(currentRatingId, true);
        renderLibrary();
        applyFilters();
        if (next >= 4) {{
          const data = CATALOG[String(currentRatingId)];
          const shown = renderModalAlike(
            document.getElementById("ht-modal-actions"), data,
            "Because you rated " + (data.title || "this") + " " + next + "/5 — more like this", 8);
          showToast(shown
            ? "Saved — more like " + (data.title || "this") + " below"
            : "Saved " + next + "/5");
        }} else if (next >= 1) {{
          const title = (CATALOG[String(currentRatingId)] || {{}}).title || "this";
          showToast(next <= 2 ? "Noted — fewer like " + title : "Saved " + next + "/5");
        }} else {{
          showToast("Rating cleared");
        }}
```

3d. In the modal "✓ Mark Watched" handler (~line 6708), after `saveHidden(set);` add:

```js
          saveLastSignal({{ type: "watched", id: Number(data.id), value: 0 }});
```

3e. In `renderLibrary()` (~line 8533), anchor the most-recent rated signal ahead of the existing chain. Replace the `if (foryouSub) {{ ... }}` block's head with:

```js
        const sig = getLastSignal();
        const sigCand = sig && sig.type === "rated" && CATALOG[String(sig.id)] ? CATALOG[String(sig.id)] : null;
        if (foryouSub) {{
          if (sigCand && sig.value >= 4) {{
            foryouSub.textContent = "Because you rated " + sigCand.title + " " + sig.value + " stars. New picks, no repeats.";
          }} else if (sigCand && sig.value <= 2) {{
            foryouSub.textContent = "Because you rated " + sigCand.title + " low — steering away from it.";
          }} else if (lead) {{
            ... (existing watched/liked/rated chain unchanged)
```

Also give the first for-you card the same prefix: in the `picked.forEach` block (~line 8584), compute `leadPrefix` with the sig-based text first when `sigCand && sig.value >= 4`.

**Step 4: Run unit test, verify PASS** — `python -m pytest tests/test_rating_alike_build.py -q` → 1 passed.

**Step 5: Write the Playwright test** — `tests/test_rating_alike.py` (copy header/fixture style from `tests/test_ratings.py`: browser fixture, `_open`, `_open_first_card`), one test:

```python
@pytest.mark.parametrize("width,height,tv,mobile", VIEWPORTS)
def test_rating_surfaces_alike_and_anchors_for_you(browser, width, height, tv, mobile):
    ctx, page = _open(browser, width, height, tv=tv, mobile=mobile)
    try:
        _open_first_card(page)
        page.locator("#ht-rate-stars .ht-rate-star[data-value='5']").click()
        page.wait_for_timeout(300)
        head = page.locator(".ht-similar-head")
        assert head.count() == 1
        assert head.inner_text().startswith("Because you rated")
        assert head.inner_text().endswith("5/5 — more like this")
        assert page.locator(".ht-similar-btn").count() >= 3
        sub = page.evaluate("() => document.getElementById('ht-foryou-sub').textContent")
        assert "Because you rated" in sub and "5 stars" in sub
        sig = page.evaluate("() => JSON.parse(localStorage.getItem('ht_last_signal_v1'))")
        assert sig["type"] == "rated" and int(sig["value"]) == 5
        # Low rating steers away and rewrites the sub.
        page.locator("#ht-rate-stars .ht-rate-star[data-value='2']").click()
        page.wait_for_timeout(300)
        sub = page.evaluate("() => document.getElementById('ht-foryou-sub').textContent")
        assert "low" in sub
        sig = page.evaluate("() => JSON.parse(localStorage.getItem('ht_last_signal_v1'))")
        assert int(sig["value"]) == 2
    finally:
        ctx.close()
```

**Step 6: Rebuild + run** — `HT_RENDER_ONLY=1 python generate_feed.py` then `python -m pytest tests/test_rating_alike.py -q`
Expected: 6 passed (3 viewports × parametrize count as configured; watch for flaky rail counts and relax `>= 3` only if the fixture catalog is thin).

**Step 7: Commit** — `git add tests/test_rating_alike_build.py tests/test_rating_alike.py generate_feed.py index.html && git commit -m "feat(tv): rating 4-5 stars surfaces alike picks and anchors for-you rail"`

---

### Task 2: Hidden Gems rail (build-time)

A JustWatch/Reddit-style lane for quality titles the hype passed by: Bayesian ≥ 7.0, popularity at or below the pool's 40th percentile, outside the 21-day new window. Rendered between the mood rails and the 2000s classics, only when ≥ 8 qualify.

**Files:**
- Modify: `home-theatre-ai/recommender.py` (new `is_hidden_gem`; export in `__all__`)
- Modify: `home-theatre-ai/generate_feed.py` (import + rail assembly near line ~2667, after the mood-rail loop, before the classics rail)
- Modify test: `home-theatre-ai/tests/test_recommender.py`

**Step 1: Failing unit test** — append to `tests/test_recommender.py`:

```python
from recommender import is_hidden_gem


def test_is_hidden_gem_gates() -> None:
    gem = {"vote_average": 8.1, "popularity": 3.0, "release_date": "2019-05-01"}
    assert is_hidden_gem(gem, popularity_cap=10.0, today="2026-12-13")
    # Too popular to be a gem.
    loud = {"vote_average": 7.2, "popularity": 120.0, "release_date": "2019-05-01"}
    assert not is_hidden_gem(loud, 10.0, today="2026-12-13")
    # Quality gate.
    weak = {"vote_average": 6.4, "popularity": 2.0, "release_date": "2019-05-01"}
    assert not is_hidden_gem(weak, 10.0, today="2026-12-13")
    # Fresh titles belong to the Just Added lane, not here.
    fresh = {"vote_average": 8.5, "popularity": 2.0, "release_date": "2026-12-10"}
    assert not is_hidden_gem(fresh, 10.0, today="2026-12-13")
    # Bayesian social score wins over raw vote_average.
    social = {"vote_average": 0.0, "popularity": 1.0, "release_date": "2018-02-02",
              "social": {"bayesian": 7.4}}
    assert is_hidden_gem(social, popularity_cap=5.0, today="2026-12-13")
```

**Step 2: Verify FAIL** — `python -m pytest tests/test_recommender.py -q` → ImportError/`is_hidden_gem` missing.

**Step 3: Implement in `recommender.py`** (after `is_new`):

```python
def is_hidden_gem(
    movie: dict[str, Any],
    popularity_cap: float,
    today: date | str | None = None,
    *,
    min_bayesian: float = 7.0,
) -> bool:
    """High quality, low noise: strong Bayesian score, modest popularity, past
    the new-release window. The cap comes from the caller (a pool percentile) so
    the gate stays a pure, offline-testable function."""
    social = movie.get("social") or {}
    bayesian = float(social.get("bayesian") or movie.get("vote_average") or 0.0)
    if bayesian < min_bayesian:
        return False
    if float(movie.get("popularity") or 0.0) > max(0.0, float(popularity_cap)):
        return False
    return not is_new(movie.get("release_date"), today)
```

Add `"is_hidden_gem"` to `__all__`.

**Step 4: Verify PASS** — `python -m pytest tests/test_recommender.py -q`.

**Step 5: Wire the rail in `generate_feed.py`:** extend the existing `from recommender import ...` with `is_hidden_gem`, then after the mood-rail loop (before the classics rail, ~line 2667):

```python
    gem_pool: list[dict[str, Any]] = []
    gem_seen: set[int] = set()
    for source in ("fresh_ott", "classics_2000s"):
        for m in catalog.get(source) or []:
            mid = int(m.get("id") or 0)
            if mid and mid not in gem_seen:
                gem_seen.add(mid)
                gem_pool.append(m)
    pop_values = sorted(float(m.get("popularity") or 0.0) for m in gem_pool)
    gem_cap = pop_values[int(len(pop_values) * 0.4)] if pop_values else 0.0
    hidden_gems = rank_rail(
        [m for m in gem_pool if is_hidden_gem(m, gem_cap)], 18
    )
    if len(hidden_gems) >= 8:
        rails_parts.append(
            _render_rail_section(
                "hidden_gems",
                "Hidden Gems — Big Quality, Little Noise",
                "Top-rated titles the hype passed by",
                hidden_gems,
                mood_tag="ALL",
            )
        )
```

**Step 6: Build-level assertion** — add to `tests/test_rating_alike_build.py`:

```python
def test_hidden_gems_rail_renders_or_absents() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-13 12:00 UTC")
    # Thin fixture: fewer than 8 qualifying gems, so the rail must NOT render.
    assert 'id="section-hidden_gems"' not in out
```

(The live 4 MB catalog has enough qualifying titles; the Playwright sanity in Task 3's file covers presence on the real build.)

**Step 7: Rebuild + unit gate** — `HT_RENDER_ONLY=1 python generate_feed.py` → console line must show the rail populated; then `python -m pytest tests/test_recommender.py tests/test_rating_alike_build.py -q` → all pass.

**Step 8: Commit** — `git add recommender.py generate_feed.py tests/test_recommender.py tests/test_rating_alike_build.py index.html && git commit -m "feat(tv): hidden gems rail for high-quality low-noise titles"`

---

### Task 3: Roll for tonight (dice button)

Reddit's own top-voted decision-paralysis hack: one press picks a high-quality unseen title and opens its modal.

**Files:**
- Modify: `home-theatre-ai/generate_feed.py` (header chip markup ~line 4683 next to `ht-scroll-top`; client function near the rating section)
- Modify test: `home-theatre-ai/tests/test_rating_alike_build.py` (+2 assertions)
- Modify test: `home-theatre-ai/tests/test_rating_alike.py` (+1 test)

**Step 1: Failing build assertions** — add to `tests/test_rating_alike_build.py`:

```python
def test_dice_button_ships() -> None:
    out = render_html(_feeds(), updated_utc="2026-12-13 12:00 UTC")
    assert 'id="ht-dice-btn"' in out
    assert "function rollForTonight" in out
    assert "Tonight's pick" in out
```

**Step 2: Verify FAIL.**

**Step 3: Implement.** Header markup (next to the Top chip):

```html
      <button type="button" class="ht-chip" id="ht-dice-btn" title="Can't decide? Roll one quality pick for tonight">Roll for tonight</button>
```

Client function (near `setRating`):

```js
      function rollForTonight() {{
        const skip = allHidden();
        getLikes().forEach((id) => skip.add(id));
        Object.keys(getRatings()).forEach((id) => skip.add(Number(id)));
        const pool = CATALOG_LIST
          .filter((cand) => matchesActiveFilters(cand, skip, false))
          .sort((a, b) => (Number(b.is_new || 0) - Number(a.is_new || 0))
            || (Number(b.freshness || 0) - Number(a.freshness || 0))
            || (Number((b.social || {{}}).match_pct || 0) - Number((a.social || {{}}).match_pct || 0)))
          .slice(0, 30);
        if (!pool.length) {{
          showToast("Nothing left to roll — restore watched titles first");
          return;
        }}
        const pick = pool[Math.floor(Math.random() * pool.length)];
        showToast("Tonight's pick: " + (pick.title || "Untitled"));
        openMovieModal(String(pick.id));
      }}
      const diceBtn = document.getElementById("ht-dice-btn");
      if (diceBtn) diceBtn.addEventListener("click", rollForTonight);
```

**Step 4: Failing Playwright test** — add to `tests/test_rating_alike.py`:

```python
def test_dice_button_opens_a_fresh_pick(browser):
    ctx, page = _open(browser, 1280, 800, tv=False, mobile=False)
    try:
        page.locator("#ht-dice-btn").click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        first_title = page.locator("#ht-modal-title").inner_text()
        assert first_title.strip()
        page.keyboard.press("Escape")
        page.wait_for_function("() => document.getElementById('ht-modal-backdrop').hidden")
        page.locator("#ht-dice-btn").click()
        page.wait_for_function("() => !document.getElementById('ht-modal-backdrop').hidden")
        assert page.locator("#ht-modal-title").inner_text().strip()
    finally:
        ctx.close()
```

**Step 5: Rebuild + run all new tests** — `HT_RENDER_ONLY=1 python generate_feed.py && python -m pytest tests/test_rating_alike.py tests/test_rating_alike_build.py -q` → pass.

**Step 6: Commit** — `git add generate_feed.py tests/test_rating_alike.py tests/test_rating_alike_build.py index.html && git commit -m "feat(tv): roll-for-tonight dice picks one quality unseen title"`

---

### Task 4: Final gate

1. `HT_RENDER_ONLY=1 python generate_feed.py` (final rebuild)
2. `node C:\Users\anjan\.agents\skills\hallmark\scripts\sloplint.mjs index.html --genre editorial` → stay at baseline (1 waived FAIL).
3. `python -m pytest tests -q` → full suite green (baseline ~104 passed; expect 104 + ~10 new).
4. Append progress.txt entry + update PRD.md checkboxes if this becomes PRD Task 17.
5. Commit: `chore: rebuild index.html and record rating-driven recs progress`

## Out of scope (noted for later)
- Tonight's Mood selector — already covered by the existing mood pills (`ht-mood-pill` + `[1]-[9]` hotkeys) and genre pills.
- Global watched exclusion — already enforced by `allHidden()` in discovery filters.
- Trending velocity + ▲ badges (needs social_pulse snapshot deltas), taste onboarding overlay, IMDb/Letterboxd import, JustWatch partner API.
