# Agent Reach Integration (shared structure)

`agent_reach_sources.py` is the single reusable layer for reading platform content with
[Agent Reach](https://github.com/Panniantong/Agent-Reach). Any script, tool, or future
project in this repo can import it instead of rebuilding CLI flags and JSON handling.

## Why this exists

Before, each caller hand-rolled an `agent-reach` call, parsed the last stdout line, and
duplicated channel knowledge. That drifted: some paths used RSS fallbacks, others only
worked when a browser session existed. This module gives one contract:

| Need | Call |
|---|---|
| What channels exist? | `CHANNELS`, `CHANNEL_INDEX`, `SOCIAL_CHANNELS` |
| Show status without network | `python agent_reach_sources.py --check` |
| Read a channel | `run_channel("reddit", "search", "telugu ott")` |
| Normalize a raw envelope | `normalize_items(payload)` |
| Count title mentions | `extract_mentions(items, titles)` |
| Merge cached signals | `merge_mentions(a, b)` / `load_snapshot()` |

## Failure model

Runtime failures never raise. They become a `ChannelResult`:

| `error_code` | Meaning | What the caller should do |
|---|---|---|
| `NEED_SETUP` | CLI or channel not installed | run `agent-reach add <channel>` |
| `NEED_LOGIN` | authenticated channel | ask the user to run `agent-reach login <channel>` |
| `UPSTREAM_BROKEN` | platform changed / bad JSON | surface the platform name, retry later |
| `TIMEOUT` | no answer in time | do not retry in a tight loop |
| `RATE_LIMITED` | throttled | wait `retry_after_seconds` |
| `PLATFORM_BLOCKED` | captcha / risk check | stop; let the user solve it in the real browser |
| `BAD_REQUEST` | unknown channel or action | fix the call |

## Recommendation use

`social_pulse.fetch_live_reddit_mentions()` merges a cached snapshot when
`HT_AGENT_REACH_SNAPSHOT` points at a JSON file:

```json
{"mentions": {"Evaru": 7, "Kshanam": 4}}
```

Build it from any channel without touching the build:

```bash
python agent_reach_sources.py --read reddit search "telugu ott" \
  --titles-file titles.json > snapshot.json
export HT_AGENT_REACH_SNAPSHOT=snapshot.json
HT_RENDER_ONLY=1 python generate_feed.py
```

The snapshot is additive and best-effort: a missing, empty, or malformed file is ignored,
so CI and TVs still rank from TMDB + curated seeds.

## Tests

`tests/test_agent_reach_sources.py` covers the catalog, command builder, normalization,
typed failures, mention extraction, and snapshot loading. No network is used.
