"""Strict CI/CD accuracy & daily 12:00 AM IST freshness gate for `New This Week · Telugu & Dubbed`.

Verifies that exported catalog artifacts (`web/public/data/*.json` + `data/ott_seen_dates.json`)
are fresh for today's IST calendar date, strictly OTT-verified, strictly Telugu or verified
Telugu-dubbed, free of unreleased/future/pre-2000/duplicate/unsafe-URL leaks, and above
minimum catalog integrity thresholds before any midnight commit or CD deploy.
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import re
import sys
from datetime import date
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from ott_freshness import is_telugu_or_dub, ist_today, parse_iso_day

REDIRECT_PARAMS = {"url", "redirect", "redirect_uri", "next", "target", "goto", "dest"}
_NORM_TITLE_RE = re.compile(r"[^a-z0-9]+")


def _norm_title(title: Any) -> str:
    return _NORM_TITLE_RE.sub("", str(title or "").lower())


def _is_safe_https_url(raw: str) -> tuple[bool, str]:
    url = str(raw or "").strip()
    if not url:
        return False, "empty-url"
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        return False, "control-char"
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host:
        return False, "non-https-or-no-host"
    if parsed.username is not None or parsed.password is not None:
        return False, "embedded-credentials"
    try:
        ipaddress.ip_address(host)
        return False, "ip-literal"
    except ValueError:
        pass
    qs = parse_qs(parsed.query)
    for key in REDIRECT_PARAMS:
        for val in qs.get(key, []):
            if val.lower().startswith(("http://", "https://", "//")):
                return False, f"open-redirect-param:{key}"
    return True, "ok"


def verify_daily_new_this_week(
    *,
    data_dir: Path = ROOT / "web" / "public" / "data",
    seen_path: Path = ROOT / "data" / "ott_seen_dates.json",
    expected_today: date | None = None,
    require_today_ist: bool = False,
    min_total_movies: int = 1000,
    min_telugu_movies: int = 200,
) -> dict[str, Any]:
    errors: list[str] = []

    meta_path = data_dir / "meta.json"
    catalog_path = data_dir / "catalog.json"
    te_path = data_dir / "catalog-te.json"
    dubs_path = data_dir / "catalog-dubs.json"

    for p in (meta_path, catalog_path, te_path):
        if not p.exists():
            errors.append(f"Missing required artifact: {p}")
    if errors:
        return {"ok": False, "errors": errors}

    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    te_items = json.loads(te_path.read_text(encoding="utf-8"))
    dub_items = json.loads(dubs_path.read_text(encoding="utf-8")) if dubs_path.exists() else []

    by_id = {int(m["id"]): m for m in catalog if isinstance(m, dict) and m.get("id")}
    te_or_dub_ids = {int(m["id"]) for m in (te_items + dub_items) if isinstance(m, dict) and m.get("id")}

    today_ist = expected_today or ist_today()
    today_iso = today_ist.isoformat()
    build_day_raw = str(meta.get("build_day") or "")[:10]
    build_day = parse_iso_day(build_day_raw)
    if build_day is None:
        errors.append(f"Invalid meta.build_day: {meta.get('build_day')!r}")
    elif require_today_ist and build_day != today_ist:
        errors.append(f"Stale meta.build_day={build_day_raw!r}; expected IST today={today_iso!r}")

    win = meta.get("new_this_week_window")
    if not isinstance(win, dict) or not win.get("today"):
        errors.append(f"Missing or malformed new_this_week_window: {win!r}")
    elif require_today_ist and str(win.get("today"))[:10] != today_iso:
        errors.append(
            f"Stale new_this_week_window.today={win.get('today')!r}; expected IST today={today_iso!r}"
        )

    total_movies = len(catalog)
    counts_by_lang = meta.get("counts_by_lang") or {}
    te_count = int(counts_by_lang.get("te") or 0)
    if total_movies < min_total_movies:
        errors.append(f"Catalog integrity drop: total_movies={total_movies} < {min_total_movies}")
    if te_count < min_telugu_movies:
        errors.append(f"Telugu catalog integrity drop: counts_by_lang.te={te_count} < {min_telugu_movies}")

    ntw_ids = [int(i) for i in (meta.get("new_this_week") or [])]
    today_ids = [int(i) for i in (meta.get("released_today") or [])]
    fallback_used = bool(meta.get("new_this_week_fallback"))

    if not ntw_ids:
        errors.append("meta.new_this_week is empty")
    if len(ntw_ids) != len(set(ntw_ids)):
        errors.append("Duplicate TMDB IDs detected in meta.new_this_week")
    if not set(today_ids).issubset(set(ntw_ids)):
        errors.append("meta.released_today contains IDs not present in meta.new_this_week")
    if fallback_used and len(today_ids) > 0:
        errors.append("Honesty violation: fallback_used=True while released_today is non-empty")

    seen_title_year: set[tuple[str, str]] = set()
    ref_day = build_day or today_ist

    for mid in ntw_ids:
        m = by_id.get(mid)
        if m is None:
            errors.append(f"new_this_week ID {mid} missing from catalog.json")
            continue
        if mid not in te_or_dub_ids:
            errors.append(f"new_this_week ID {mid} ({m.get('title')}) missing from Telugu/dub split JSON")
        if m.get("is_released") is not True:
            errors.append(f"Unreleased movie leaked into new_this_week: {mid} ({m.get('title')})")
        yr_raw = str(m.get("year") or m.get("release_date") or "")[:4]
        if not yr_raw.isdigit() or int(yr_raw) < 2000:
            errors.append(f"Pre-2000 movie leaked into new_this_week: {mid} ({yr_raw})")
        rel_day = parse_iso_day(m.get("release_date"))
        if rel_day is not None and rel_day > ref_day:
            errors.append(f"Future release_date leaked into new_this_week: {mid} ({m.get('release_date')})")
        if not is_telugu_or_dub(m):
            errors.append(
                f"Non-Telugu/non-dubbed movie leaked into new_this_week: {mid} ({m.get('original_language')})"
            )
        plats = [str(p).strip() for p in (m.get("platforms") or []) if str(p).strip()]
        if not plats:
            errors.append(f"Non-OTT movie leaked into new_this_week: {mid} ({m.get('title')})")
        for act in m.get("actions") or []:
            ok_url, reason = _is_safe_https_url(str(act.get("launch_url") or ""))
            if not ok_url:
                errors.append(f"Unsafe action launch_url for {mid}: {reason}")
        title_key = (_norm_title(m.get("title")), yr_raw)
        if title_key[0] and title_key in seen_title_year:
            errors.append(f"Duplicate (title, year) in new_this_week: {m.get('title')} ({yr_raw})")
        seen_title_year.add(title_key)

    if not seen_path.exists():
        errors.append(f"Missing OTT seen-dates tracker: {seen_path}")
    else:
        seen_data = json.loads(seen_path.read_text(encoding="utf-8"))
        seen_items = seen_data.get("items") if isinstance(seen_data, dict) else None
        if not isinstance(seen_items, dict) or not seen_items:
            errors.append("data/ott_seen_dates.json has empty items map")
        elif require_today_ist:
            seen_today = sum(
                1
                for entry in seen_items.values()
                if isinstance(entry, dict) and str(entry.get("last_seen") or "")[:10] == today_iso
            )
            if seen_today == 0:
                errors.append(f"data/ott_seen_dates.json has 0 entries updated for IST today {today_iso}")

    return {
        "ok": len(errors) == 0,
        "today_ist": today_iso,
        "build_day": build_day_raw,
        "total_movies": total_movies,
        "telugu_movies": te_count,
        "new_this_week_count": len(ntw_ids),
        "released_today_count": len(today_ids),
        "fallback_used": fallback_used,
        "errors": errors,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Verify daily 12 AM IST New This Week · Telugu & Dubbed accuracy and freshness."
    )
    parser.add_argument("--data-dir", type=Path, default=ROOT / "web" / "public" / "data")
    parser.add_argument("--seen-path", type=Path, default=ROOT / "data" / "ott_seen_dates.json")
    parser.add_argument(
        "--require-today-ist",
        action="store_true",
        help="Fail unless meta.build_day and new_this_week_window.today equal today's IST date.",
    )
    parser.add_argument("--min-total-movies", type=int, default=1000)
    parser.add_argument("--min-telugu-movies", type=int, default=200)
    args = parser.parse_args(argv)

    report = verify_daily_new_this_week(
        data_dir=args.data_dir,
        seen_path=args.seen_path,
        require_today_ist=bool(args.require_today_ist),
        min_total_movies=args.min_total_movies,
        min_telugu_movies=args.min_telugu_movies,
    )
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
