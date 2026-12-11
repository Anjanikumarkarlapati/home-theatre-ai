"""Reusable Agent Reach source layer.

One structure any agent (or script) can import instead of re-learning the CLI:

    from agent_reach_sources import CHANNELS, run_channel, extract_mentions

    result = run_channel("youtube", "search", "telugu ott 2026")
    if result.ok:
        for item in result.items:
            print(item["title"], item["url"])

Design rules
------------
* Never raise for a missing tool, a timeout, a captcha, or bad upstream JSON.
  Every failure becomes a ``ChannelResult`` with ``ok=False`` and a typed ``error_code``.
* Normalization is pure: it takes upstream JSON and returns the flat item shape
  ``title / url / author / published_at / text / raw``.
* Mention extraction is deterministic and offline-testable, so ranking tests never
  touch the network.
* Channels that need a logged-in session are still listed; the caller decides
  whether to ask the user to run ``agent-reach login <channel>``.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable

__all__ = [
    "CHANNELS",
    "CHANNEL_INDEX",
    "SOCIAL_CHANNELS",
    "ChannelSpec",
    "ChannelResult",
    "resolve_binary",
    "build_command",
    "normalize_items",
    "run_channel",
    "extract_mentions",
    "load_snapshot",
    "merge_mentions",
    "status_report",
]

_ITEM_FIELDS = ("title", "url", "author", "published_at", "text")


@dataclass(frozen=True)
class ChannelSpec:
    """Static description of one Agent Reach channel."""

    name: str
    status: str  # default | experimental | optional
    actions: tuple[str, ...]
    auth: str
    note: str = ""


# Mirrors ``agent-reach channels``. Kept as data so the hub, tools, and tests
# share one list instead of three drifting copies.
CHANNELS: tuple[ChannelSpec, ...] = (
    ChannelSpec("github", "default", ("search", "read"), "anonymous"),
    ChannelSpec("youtube", "default", ("read", "search", "subtitle", "transcribe"), "anonymous"),
    ChannelSpec("reddit", "optional", ("search", "read", "subreddit"), "public web or login"),
    ChannelSpec("twitter", "experimental", ("search", "profile", "tweets", "thread"), "login"),
    ChannelSpec("bilibili", "default", ("search", "read", "hot", "subtitle"), "public; login for subtitles"),
    ChannelSpec("xiaohongshu", "optional", ("search", "read", "comments"), "login"),
    ChannelSpec("v2ex", "default", ("hot", "node", "read", "user"), "anonymous"),
    ChannelSpec("xueqiu", "optional", ("quote", "search", "hot_posts", "hot_stocks"), "public quotes; login for community"),
    ChannelSpec("linkedin", "optional", ("jobs", "read"), "login"),
    ChannelSpec("boss", "optional", ("search", "read"), "login"),
    ChannelSpec("instagram", "experimental", ("search", "profile", "posts"), "login"),
    ChannelSpec("facebook", "experimental", ("search", "profile"), "login"),
    ChannelSpec("xiaoyuzhou", "optional", ("transcribe",), "anonymous"),
    ChannelSpec("web", "default", ("search", "read"), "clean web reader"),
)

CHANNEL_INDEX: dict[str, ChannelSpec] = {spec.name: spec for spec in CHANNELS}

# Channels that carry word-of-mouth signal for the recommendation engine.
SOCIAL_CHANNELS: tuple[str, ...] = ("twitter", "reddit", "instagram")


@dataclass
class ChannelResult:
    """Normalized result of one ``agent-reach <channel> <action>`` call."""

    ok: bool
    channel: str
    action: str
    items: list[dict[str, Any]] = field(default_factory=list)
    error_code: str | None = None
    hint: str | None = None
    raw: dict[str, Any] = field(default_factory=dict)

    def titles(self) -> list[str]:
        return [str(item.get("title") or "") for item in self.items if item.get("title")]


def resolve_binary(explicit: str | None = None) -> str | None:
    """Return the agent-reach executable path, or None when it is not installed."""
    candidate = explicit or os.getenv("AGENT_REACH_BIN") or "agent-reach"
    found = shutil.which(candidate)
    if found:
        return found
    # shutil.which is unreliable for bare .exe shims on some Windows PATHs.
    if candidate.lower().endswith(".exe"):
        return None
    for suffix in (".exe", ".cmd", ".bat", ""):
        found = shutil.which(candidate + suffix)
        if found:
            return found
    return None


def build_command(channel: str, action: str, *args: str, binary: str | None = None) -> list[str]:
    """Build the argv list. Raises ValueError only for unknown channel/action."""
    spec = CHANNEL_INDEX.get(channel)
    if spec is None:
        raise ValueError(f"unknown agent-reach channel: {channel!r}")
    if action not in spec.actions:
        raise ValueError(f"action {action!r} is not supported by {channel!r}; use one of {spec.actions}")
    exe = binary or resolve_binary() or "agent-reach"
    return [exe, channel, action, *[str(a) for a in args]]


def normalize_items(payload: Any) -> list[dict[str, Any]]:
    """Flatten an Agent Reach envelope (or a bare list) into the shared item shape."""
    raw_items: Iterable[Any]
    if isinstance(payload, dict):
        raw_items = payload.get("items") or []
    elif isinstance(payload, list):
        raw_items = payload
    else:
        raw_items = []

    items: list[dict[str, Any]] = []
    for raw in raw_items:
        if not isinstance(raw, dict):
            continue
        item: dict[str, Any] = {}
        for key in _ITEM_FIELDS:
            value = raw.get(key)
            item[key] = "" if value is None else str(value)
        item["raw"] = raw.get("raw") if isinstance(raw.get("raw"), dict) else raw
        items.append(item)
    return items


def _parse_payload(stdout: str) -> dict[str, Any]:
    text = (stdout or "").strip()
    if not text:
        raise ValueError("empty stdout")
    # agent-reach prints one JSON object, but a wrapper may add log lines first.
    for line in reversed(text.splitlines()):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            return parsed
    parsed = json.loads(text)
    if not isinstance(parsed, dict):
        raise ValueError("payload is not a JSON object")
    return parsed


def run_channel(
    channel: str,
    action: str,
    *args: str,
    timeout: float = 20.0,
    binary: str | None = None,
) -> ChannelResult:
    """Run one channel action and normalize the result. Never raises for runtime failures."""
    try:
        argv = build_command(channel, action, *args, binary=binary)
    except ValueError as exc:
        return ChannelResult(False, channel, action, error_code="BAD_REQUEST", hint=str(exc))

    exe = resolve_binary(binary)
    if not exe:
        return ChannelResult(
            False,
            channel,
            action,
            error_code="NEED_SETUP",
            hint=f"agent-reach is not installed; run `agent-reach add {channel}`",
        )

    try:
        proc = subprocess.run(
            [exe, *argv[1:]],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return ChannelResult(
            False, channel, action, error_code="TIMEOUT", hint="upstream did not answer in time"
        )
    except OSError as exc:
        return ChannelResult(False, channel, action, error_code="NEED_SETUP", hint=str(exc))

    if proc.returncode != 0 and not (proc.stdout or "").strip():
        stderr = (proc.stderr or "").strip()[:300]
        return ChannelResult(
            False,
            channel,
            action,
            error_code="UPSTREAM_BROKEN",
            hint=stderr or f"agent-reach exited {proc.returncode}",
        )

    try:
        payload = _parse_payload(proc.stdout)
    except (ValueError, json.JSONDecodeError) as exc:
        return ChannelResult(
            False,
            channel,
            action,
            error_code="UPSTREAM_BROKEN",
            hint=f"could not parse agent-reach output: {exc}",
        )

    if payload.get("ok") is False:
        error = payload.get("error") or {}
        return ChannelResult(
            False,
            channel,
            action,
            error_code=str(error.get("code") or "UPSTREAM_BROKEN"),
            hint=str(error.get("hint") or ""),
            raw=payload,
        )

    return ChannelResult(True, channel, action, items=normalize_items(payload), raw=payload)


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def extract_mentions(items: list[dict[str, Any]], titles: Iterable[str]) -> dict[str, int]:
    """Count how many items mention each title. Deterministic, offline, capped at 1/item."""
    normalized_titles = {title: _norm(title) for title in titles if _norm(title)}
    hits: dict[str, int] = {}
    for item in items:
        blob = _norm(" ".join(str(item.get(key) or "") for key in ("title", "text")))
        if not blob:
            continue
        for title, needle in normalized_titles.items():
            if len(needle) < 4:
                continue
            if re.search(rf"(?<![a-z0-9]){re.escape(needle)}(?![a-z0-9])", blob):
                hits[title] = hits.get(title, 0) + 1
    return hits


def merge_mentions(*maps: dict[str, int] | None) -> dict[str, int]:
    """Additive merge that ignores None/empty maps and keeps integer counts."""
    merged: dict[str, int] = {}
    for mapping in maps:
        for key, value in (mapping or {}).items():
            try:
                merged[str(key)] = merged.get(str(key), 0) + int(value)
            except (TypeError, ValueError):
                continue
    return merged


def load_snapshot(path: str | os.PathLike[str] | None = None) -> dict[str, int]:
    """Load a cached mention snapshot (``{"mentions": {...}}`` or a flat map).

    Everything is best-effort: a missing or malformed file returns ``{}``.
    """
    target = path or os.getenv("HT_AGENT_REACH_SNAPSHOT")
    if not target:
        return {}
    try:
        payload = json.loads(Path(target).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if isinstance(payload, dict) and isinstance(payload.get("mentions"), dict):
        payload = payload["mentions"]
    if not isinstance(payload, dict):
        return {}
    return merge_mentions(payload)


def status_report() -> dict[str, Any]:
    """Static channel summary plus binary availability — no network."""
    binary = resolve_binary()
    return {
        "binary": binary,
        "installed": bool(binary),
        "channels": [
            {
                "name": spec.name,
                "status": spec.status,
                "actions": list(spec.actions),
                "auth": spec.auth,
            }
            for spec in CHANNELS
        ],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Reusable Agent Reach source layer")
    parser.add_argument("--check", action="store_true", help="print channel status (no network)")
    parser.add_argument("--read", nargs="+", metavar="CHANNEL ACTION [ARGS...]")
    parser.add_argument("--titles-file", help="JSON list of titles for mention extraction")
    parser.add_argument("--timeout", type=float, default=20.0)
    args = parser.parse_args(argv)

    if args.check or not args.read:
        print(json.dumps(status_report(), indent=2))
        return 0

    if len(args.read) < 2:
        print("usage: --read CHANNEL ACTION [ARGS...]", file=sys.stderr)
        return 2

    channel, action, *rest = args.read
    result = run_channel(channel, action, *rest, timeout=args.timeout)
    payload: dict[str, Any] = {
        "ok": result.ok,
        "channel": result.channel,
        "action": result.action,
        "items": result.items,
        "error_code": result.error_code,
        "hint": result.hint,
    }
    if result.ok and args.titles_file:
        try:
            titles = json.loads(Path(args.titles_file).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            titles = []
        payload["mentions"] = extract_mentions(result.items, titles)
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if result.ok else 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
