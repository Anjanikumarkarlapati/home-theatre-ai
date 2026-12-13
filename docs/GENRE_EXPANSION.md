# Genre Expansion: >50 fan-acclaimed titles per genre

When a viewer selects a genre pill (Action, Comedy, Thriller, Crime, Mystery,
Sci-Fi, Romance, Drama, Family, Horror, Adventure) the TV opens the full-page
Genre Showcase. The showcase can only show titles already embedded in
`index.html`, so this feature guarantees depth **at build time**: every
selectable genre is topped up to `HT_GENRE_TARGET` (default **55**, i.e. >50
with buffer) titles — overall, and per language (Telugu/Hindi/English) where
supply allows.

## The honest ceiling

Some per-language combinations cannot reach 50 with acclaimed originals no
matter how hard we search. TMDB supply probe (vote_count >= 5):

| Combination | TMDB total (>=5 votes) | Catalog final |
|---|---|---|
| Telugu Sci-Fi | 9 (20 at >=1 vote) | 9 |
| Telugu Adventure | 19 | 26 |
| Telugu Mystery | 19 | 33 |
| Telugu Horror | 34 | 45 |
| Hindi Sci-Fi | 25 | 22 |

Final counts after the fan-vouched tier (>=1 vote + IMDb/Reddit evidence):
every other genre×language combination is at or above the 55 target.

\* classifier mood/genre inference can exceed the raw genre_id count.

Those combinations are filled to their rated ceiling and the shortfall is
reported in `genre_expansion_report.shortfalls_remaining`, the build log
(`genre counts` line), and the showcase subtitle (actual count). We never pad
with dubs under a Telugu label, other-language titles, or 2-vote filler to
hit a round number.

## Sources (Agent Reach first, TMDB always)

For each shortfall genre+language, `genre_expansion.fetch_agent_signals`
runs, best-effort and never raising:

1. `agent-reach web search` — IMDb lists and roundups (`Title / 7.2 (1.6K)`,
   `IMDb rating: 7.2/10` are parsed deterministically).
2. `agent-reach reddit search` — fan threads in r/tollywood, r/MoviesTelugu,
   r/bollywood, r/movies; mention counts become Reddit word-of-mouth.
3. `agent-reach web search` — ranked fan polls / all-time lists.

Then TMDB discover tiers fill the rest: top-rated streaming in India, then
popular streaming, then top-rated (any availability). Fan titles that TMDB
barely rates (e.g. old Telugu horror) can enter through IMDb/Reddit evidence.

Queries are structured prompt templates (`QUERY_TEMPLATES` in
`genre_expansion.py`): system instruction → task with variables → few-shot
examples → output format → self-verification checklist. The deterministic
parsers implement that contract today; an LLM extractor can be dropped in
later without changing the gates below.

## Fan-consensus classifier (best based on rating)

Every expanded title gets a `fan_consensus` score shown/ranked in the
showcase (`scoreGenreCandidate` in the TV script):

| Signal | Weight | Notes |
|---|---|---|
| TMDB Bayesian | 0.40 | vote_average shrunk to 6.6 prior, m=55 (same as social pulse) |
| IMDb | 0.30 | only when parsed from a real list/roundup |
| Reddit WOM | 0.20 | distinct mentions, capped at 10 |
| Streaming now | 0.10 | IN providers / JustWatch deep link resolved |

Hard gates run regardless of score: TMDB `genre_ids` must contain the genre
(kills Reddit joke picks), `original_language` must match the bucket,
`is_dub` Telugu titles are excluded, and the rating gate requires
Bayesian >= 6.2 with >= 10 votes (strict) or IMDb >= 6.8; the relaxed pass
(Bayesian >= 6.0 with >= 5 votes, IMDb >= 6.5, or TMDB >= 6.5 with >= 1 vote
plus >= 3 fan mentions) only runs when strict supply is exhausted. A final
fan-vouched discover tier (vote_count >= 1, by popularity) exists for scarce
combinations: titles there enter **only** with IMDb >= 6.5 or >= 3 fan
mentions behind a >= 6.5 TMDB average, so one random 10/10 vote never ships.

Streaming titles are enriched first (`require_ott=True`); theatrical titles
only fill remaining slots and show as trailer cards, with the streaming
count in the showcase subtitle.

## Running it

Daily CI build: automatic inside `build_telugu_catalog` (step 6). Agent
Reach is optional — CI without the CLI still expands from TMDB.

Manual cache top-up (no full rebuild):

```powershell
python tools/genre_topup.py            # uses Agent Reach when installed
python tools/genre_topup.py --no-agent # TMDB only
$env:HT_RENDER_ONLY="1"; python generate_feed.py
```

Env controls: `HT_GENRE_EXPAND=0` disables in the full build,
`HT_GENRE_TARGET=55`, `HT_GENRE_AGENT_REACH=0`, `HT_GENRE_AGENT_TIMEOUT=30`.

## Tests

`tests/test_genre_expansion.py` covers offline extraction, gates, consensus
scoring, ceiling reporting, and (against the built page) >50 per selectable
genre overall plus `fan_consensus` on expanded titles.
`tests/test_ux_genre_and_scroll_lock.py` asserts >50 cards in the live
showcase for Comedy/Thriller/Action in each language.
