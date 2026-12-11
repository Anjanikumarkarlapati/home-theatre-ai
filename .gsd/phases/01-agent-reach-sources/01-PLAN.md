---
phase: 1
plan: 1
wave: 1
depends_on: []
files_modified:
  - agent_reach_sources.py
  - social_pulse.py
  - tests/test_agent_reach_sources.py
  - docs/AGENT_REACH_INTEGRATION.md
autonomous: true
must_haves:
  truths:
    - "Any agent can read a supported channel without knowing CLI flags"
    - "A missing CLI degrades to a typed error, never an exception"
    - "Social mention extraction is deterministic and offline-testable"
---

# Plan 1.1: Reusable Agent Reach source layer

<objective>
One importable structure that wraps the `agent-reach` CLI: channel catalog, command builder,
JSON normalization, typed errors, and mention extraction. `social_pulse.fetch_live_reddit_mentions`
optionally merges a cached Agent Reach snapshot so recommendation signals can come from the
same structure everywhere.
</objective>

<tasks>

<task type="auto">
  <name>Create agent_reach_sources.py</name>
  <files>agent_reach_sources.py</files>
  <action>
    Dataclasses ChannelSpec / ChannelResult, CHANNELS table, SOCIAL_CHANNELS, resolve_binary(),
    build_command(), normalize_items(), run_channel() with FileNotFoundError→NEED_SETUP,
    TimeoutExpired→TIMEOUT, bad JSON→UPSTREAM_BROKEN, extract_mentions(), load_snapshot(),
    CLI (--check / --signals). No network inside normalize/extract.
    AVOID raising on missing tools because CI and TVs may not have them.
  </action>
  <verify>python -c "import agent_reach_sources as a; print(len(a.CHANNELS))"</verify>
  <done>Module imports, CLI --help works, status table renders.</done>
</task>

<task type="auto">
  <name>Wire optional snapshot into social pulse</name>
  <files>social_pulse.py</files>
  <action>
    In fetch_live_reddit_mentions(), after live RSS corpus, merge load_snapshot() counts when
    HT_AGENT_REACH_SNAPSHOT points at a JSON file. Ignore all snapshot errors.
  </action>
  <verify>python -m pytest tests/test_agent_reach_sources.py -q</verify>
  <done>Merge is additive, never raises, and existing pulse tests stay green.</done>
</task>

</tasks>
