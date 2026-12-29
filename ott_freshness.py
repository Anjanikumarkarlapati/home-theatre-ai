"""Pure stdlib helpers for OTT first-seen tracking and ``New This Week · Telugu & Dubbed``.

Shared by ``generate_feed.py`` (live daily pipeline) and ``tools/export_web_catalog.py``
(static Next.js split-JSON exporter) so neither path can drift and minimal Python
environments (without ``feedparser`` / ``scrapling`` / ``requests``) get identical behavior.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Iterable

OTT_SEEN_DATES_PATH = Path(__file__).resolve().parent / "data" / "ott_seen_dates.json"

_NORM_TITLE_RE = re.compile(r"[^a-z0-9]+")
_YEAR_PREFIX_RE = re.compile(r"^(1[89]\d{2}|20\d{2}|2100)(?:\D|$)")


def ist_today(now_utc: datetime | None = None) -> date:
    """Return current calendar date in IST (Asia/Kolkata, UTC+05:30)."""
    base = now_utc or datetime.now(timezone.utc)
    if base.tzinfo is None:
        base = base.replace(tzinfo=timezone.utc)
    return (base + timedelta(hours=5, minutes=30)).date()


def parse_iso_day(raw: Any) -> date | None:
    text = str(raw or "").strip()[:10]
    if len(text) != 10:
        return None
    try:
        return date.fromisoformat(text)
    except ValueError:
        return None


def _norm_title(title: Any) -> str:
    return _NORM_TITLE_RE.sub("", str(title or "").lower())


def _release_year(movie: dict[str, Any]) -> int | None:
    for field in ("release_date", "year"):
        text = str(movie.get(field) or "").strip()
        m = _YEAR_PREFIX_RE.match(text)
        if m:
            return int(m.group(1))
    return None


def load_ott_seen_dates(path: Path = OTT_SEEN_DATES_PATH) -> dict[str, Any]:
    """Load persisted TMDB ID -> OTT first-seen date map."""
    if not path.exists():
        return {"initialized_on": "", "items": {}}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("items"), dict):
            return {
                "initialized_on": str(raw.get("initialized_on") or "")[:10],
                "items": dict(raw["items"]),
            }
    except (OSError, ValueError):
        pass
    return {"initialized_on": "", "items": {}}


def save_ott_seen_dates(path: Path, state: dict[str, Any]) -> None:
    """Atomically persist OTT first-seen date state with deterministic key ordering."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(state, ensure_ascii=False, sort_keys=True, indent=2) + "\n"
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp:
            tmp_path = Path(tmp.name)
            tmp.write(text)
        os.replace(tmp_path, path)
    finally:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def stamp_ott_first_seen(
    movies: Iterable[dict[str, Any]],
    state: dict[str, Any],
    build_day: date,
    *,
    allow_new_today: bool = True,
) -> dict[str, Any]:
    """Stamp ``ott_first_seen_at`` and ``ott_verified_at`` on every OTT-verified movie.

    On normal daily runs (``state["initialized_on"]`` already populated), newly appearing
    OTT titles get ``first_seen = build_day`` so theatrical-to-OTT drops surface on the exact
    day they arrive. On initial bootstrap, ``first_seen`` is anchored conservatively to
    ``min(build_day, release_date)`` so older catalog titles never masquerade as today's drops.
    """
    items = state.setdefault("items", {})
    is_initialized = bool(str(state.get("initialized_on") or "").strip())
    today_iso = build_day.isoformat()

    for m in movies:
        if not isinstance(m, dict):
            continue
        try:
            mid = int(m.get("id") or 0)
        except (TypeError, ValueError):
            continue
        plats = sorted({str(p).strip() for p in (m.get("platforms") or []) if str(p).strip()})
        if mid <= 0 or not plats:
            continue

        key = str(mid)
        existing = items.get(key) if isinstance(items.get(key), dict) else None
        rel_day = parse_iso_day(m.get("release_date"))
        existing_first = parse_iso_day((existing or {}).get("first_seen")) or parse_iso_day(m.get("ott_first_seen_at"))
        prev_plats = sorted({str(p).strip() for p in ((existing or {}).get("platforms") or []) if str(p).strip()})

        if existing_first is not None and existing_first <= build_day:
            first_seen_day = existing_first
        elif is_initialized and allow_new_today:
            first_seen_day = build_day
        elif rel_day is not None and rel_day <= build_day:
            first_seen_day = rel_day
        else:
            first_seen_day = build_day

        first_seen_iso = first_seen_day.isoformat()
        m["ott_first_seen_at"] = first_seen_iso
        m["ott_verified_at"] = today_iso

        entry: dict[str, Any] = {
            "first_seen": first_seen_iso,
            "last_seen": today_iso,
            "platforms": plats,
        }
        if prev_plats and set(plats) - set(prev_plats):
            entry["platform_added_at"] = today_iso
            m["ott_platform_added_at"] = today_iso
        elif (existing or {}).get("platform_added_at"):
            entry["platform_added_at"] = str(existing["platform_added_at"])[:10]
            m["ott_platform_added_at"] = entry["platform_added_at"]
        items[key] = entry

    if not is_initialized:
        state["initialized_on"] = today_iso
    return state


def has_verified_telugu_dub(movie: dict[str, Any]) -> bool:
    """Return True iff a non-Telugu movie carries verified Telugu-dubbed evidence."""
    if not isinstance(movie, dict):
        return False
    orig = str(movie.get("original_language") or movie.get("lang_code") or "").strip().lower()
    if not orig or orig == "te":
        return False
    dub_lang = str(movie.get("dub_lang") or "").strip().lower()
    cats = set(movie.get("categories") or [])
    audio_langs = {
        str(x).strip().lower()
        for x in list(movie.get("audio_langs") or []) + list(movie.get("audio_languages") or [])
        if x
    }
    has_te_tag = (dub_lang == "te" or "telugu_dubbed" in cats or "te" in audio_langs) and dub_lang in ("", "te")
    if bool(movie.get("is_dub")) and dub_lang in ("", "te") and (has_te_tag or orig in ("ml", "ta", "kn")):
        return True
    if bool(movie.get("is_dubbed")) and has_te_tag:
        return True
    if "te" in audio_langs and dub_lang in ("", "te"):
        return True
    if "telugu_dubbed" in cats and dub_lang in ("", "te"):
        return True
    return False


def is_telugu_or_dub(movie: dict[str, Any]) -> bool:
    """Return True for original Telugu movies or verified Telugu-dubbed releases."""
    if not isinstance(movie, dict):
        return False
    orig = str(movie.get("original_language") or movie.get("lang_code") or "").strip().lower()
    if orig == "te" and not movie.get("is_dub"):
        return True
    if int(movie.get("telugu_conf") or 0) >= 50 and orig in ("te", "") and not movie.get("is_dub"):
        return True
    return has_verified_telugu_dub(movie)


def _is_basic_publishable(movie: dict[str, Any], build_day: date, min_year: int = 2000) -> bool:
    if not isinstance(movie, dict):
        return False
    if not movie.get("id") or not str(movie.get("title") or "").strip():
        return False
    if movie.get("adult") is True:
        return False
    yr = _release_year(movie)
    if yr is None or yr < min_year:
        return False
    rel = parse_iso_day(movie.get("release_date"))
    if rel is None or rel > build_day:
        return False
    return True


def _has_valid_action_mapping(movie: dict[str, Any]) -> bool:
    plats = [str(p).strip() for p in (movie.get("platforms") or []) if str(p).strip()]
    if not plats:
        return False
    actions = movie.get("actions")
    if isinstance(actions, list) and actions:
        covered = {
            str(a.get("platform") or "").strip().lower()
            for a in actions
            if isinstance(a, dict) and str(a.get("launch_url") or "").strip().startswith("https://")
        }
        return all(p.lower() in covered or ("amazon" in p.lower() and any("prime" in c or "amazon" in c for c in covered)) for p in plats)
    dls = movie.get("deeplinks")
    if isinstance(dls, dict) and dls:
        for p in plats:
            info = dls.get(p)
            if not isinstance(info, dict):
                return False
            url = str(info.get("web_url") or info.get("launch_url") or "").strip()
            if not url.startswith("https://"):
                return False
        return True
    return False


def build_new_this_week_ott(
    movies: Iterable[dict[str, Any]],
    build_day: date,
    *,
    window_days: int = 7,
    fallback_days: int = 30,
    limit: int = 30,
    validate_movie: Callable[[dict[str, Any]], bool] | None = None,
    validate_ott: Callable[[dict[str, Any]], bool] | None = None,
) -> tuple[list[dict[str, Any]], list[int], bool, dict[str, Any]]:
    """Build the strictly OTT-verified ``New This Week · Telugu & Dubbed`` shelf.

    Returns ``(items, released_today_ids, fallback_used, window_meta)``.
    Deduplicates by TMDB ID and normalized ``(title, year)`` (preferring real TMDB IDs
    ``< 9_000_000`` over synthetic Wikipedia IDs ``>= 9_000_000``).
    """
    candidates_by_id: dict[int, dict[str, Any]] = {}
    for m in movies:
        if not isinstance(m, dict):
            continue
        if validate_movie is not None:
            if not validate_movie(m):
                continue
        elif not _is_basic_publishable(m, build_day):
            continue
        try:
            mid = int(m.get("id") or 0)
        except (TypeError, ValueError):
            continue
        if mid <= 0 or mid in candidates_by_id:
            continue
        if not is_telugu_or_dub(m):
            continue
        if validate_ott is not None:
            if not validate_ott(m):
                continue
        elif not _has_valid_action_mapping(m):
            continue
        candidates_by_id[mid] = m

    # Deduplicate same (title, year) — keep real TMDB IDs ahead of synthetic 9_000_000+ entries.
    # Also collapse truncated synthetic titles whose prefix matches a real TMDB title in the same year.
    ordered_ids = sorted(candidates_by_id.keys(), key=lambda i: (1 if i >= 9_000_000 else 0, i))
    deduped: dict[int, dict[str, Any]] = {}
    seen_title_keys: list[tuple[str, int]] = []
    for mid in ordered_ids:
        m = candidates_by_id[mid]
        nt = _norm_title(m.get("title"))
        yr = _release_year(m) or 0
        is_dup_title = False
        if nt and yr:
            for existing_nt, existing_yr in seen_title_keys:
                if existing_yr != yr:
                    continue
                if nt == existing_nt:
                    is_dup_title = True
                    break
                if mid >= 9_000_000 and len(nt) >= 12 and (existing_nt.startswith(nt[:18]) or nt.startswith(existing_nt[:18])):
                    is_dup_title = True
                    break
        if is_dup_title:
            continue
        deduped[mid] = m
        if nt and yr:
            seen_title_keys.append((nt, yr))

    strict_week: list[tuple[tuple, dict[str, Any]]] = []
    fallback_month: list[tuple[tuple, dict[str, Any]]] = []
    all_eligible: list[tuple[tuple, dict[str, Any]]] = []
    released_today_ids: list[int] = []

    for mid, m in deduped.items():
        rel_day = parse_iso_day(m.get("release_date"))
        ott_day = parse_iso_day(m.get("ott_first_seen_at"))
        plat_added_day = parse_iso_day(m.get("ott_platform_added_at"))

        rel_age = (build_day - rel_day).days if (rel_day is not None and rel_day <= build_day) else None
        ott_age = (build_day - ott_day).days if (ott_day is not None and ott_day <= build_day) else None
        plat_age = (build_day - plat_added_day).days if (plat_added_day is not None and plat_added_day <= build_day) else None

        is_rel_today = rel_age == 0
        is_ott_today = ott_age == 0 or plat_age == 0
        is_rel_week = rel_age is not None and 0 <= rel_age < window_days
        is_ott_week = (
            (ott_age is not None and 0 <= ott_age < window_days)
            or (plat_age is not None and 0 <= plat_age < window_days)
        )
        is_recent_30 = (
            (rel_age is not None and 0 <= rel_age < fallback_days)
            or (ott_age is not None and 0 <= ott_age < fallback_days)
        )

        valid_dates = [d for d in (rel_day, ott_day, plat_added_day) if d is not None and d <= build_day]
        best_date = max(valid_dates) if valid_dates else date(2000, 1, 1)
        is_today = is_rel_today or is_ott_today

        has_direct = False
        actions = m.get("actions")
        dls = m.get("deeplinks")
        if isinstance(actions, list):
            has_direct = any(isinstance(a, dict) and bool(a.get("is_direct")) for a in actions)
        elif isinstance(dls, dict):
            has_direct = any(isinstance(info, dict) and bool(info.get("is_direct")) for info in dls.values())

        m["is_released_today"] = bool(is_rel_today)
        m["ott_added_today"] = bool(is_ott_today)
        m["is_released_this_week"] = bool(is_rel_week)
        m["ott_added_this_week"] = bool(is_ott_week)
        m["release_freshness_date"] = best_date.isoformat()
        m["is_ott_available"] = True
        m.setdefault("ott_verified_at", build_day.isoformat())
        plats = [str(p).strip() for p in (m.get("platforms") or []) if str(p).strip()]
        if plats and (not (m.get("ott_pick") or {}).get("platform") or m["ott_pick"]["platform"] not in plats):
            m["ott_pick"] = {"platform": plats[0]}

        sort_key = (
            1 if is_today else 0,
            1 if (is_rel_week or is_ott_week) else 0,
            best_date.isoformat(),
            1 if has_direct else 0,
            round(float(m.get("vote_average") or m.get("score_num") or 0.0), 2),
            int(m.get("vote_count") or 0),
            -mid,
        )
        if is_today:
            released_today_ids.append(mid)
        if is_rel_week or is_ott_week:
            strict_week.append((sort_key, m))
        elif is_recent_30:
            fallback_month.append((sort_key, m))
        all_eligible.append((sort_key, m))

    fallback_used = False
    if strict_week:
        chosen = sorted(strict_week, key=lambda pair: pair[0], reverse=True)
    elif len(fallback_month) >= min(limit, 12):
        fallback_used = True
        chosen = sorted(fallback_month, key=lambda pair: pair[0], reverse=True)
    else:
        fallback_used = True
        chosen = sorted(all_eligible, key=lambda pair: pair[0], reverse=True)[: min(limit, 12)]

    items = [pair[1] for pair in chosen[:limit]]
    chosen_ids = {int(m["id"]) for m in items}
    today_set = set(released_today_ids)
    today_ids_ordered = [int(m["id"]) for m in items if int(m["id"]) in today_set and int(m["id"]) in chosen_ids]
    dubbed_count = sum(1 for m in items if has_verified_telugu_dub(m))
    week_start = (build_day - timedelta(days=max(0, window_days - 1))).isoformat()
    meta = {
        "today": build_day.isoformat(),
        "week_start": week_start,
        "window_days": window_days,
        "ott_verified_count": len(items),
        "today_count": len(today_ids_ordered),
        "dubbed_count": dubbed_count,
        "fallback_used": fallback_used,
    }
    return items, today_ids_ordered, fallback_used, meta
