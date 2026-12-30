"""Daily 00:00 IST taste-pick refresh, automatic te/hi festival & devotional calendar,
and optional Neon catalog + ephemeral-cache maintenance for CineQ CI/CD.
"""

from __future__ import annotations

import hashlib
import json
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

DAILY_TASTE_PICKS_LIMIT = 20
IST_OFFSET = timedelta(hours=5, minutes=30)
ELIGIBLE_FESTIVAL_LANGS = ["te", "hi"]

# Fixed & lunar-approximated major festive + devotional windows (Asia/Kolkata).
FESTIVAL_WINDOWS_2026_2030: list[dict[str, Any]] = [
    {"key": "sankranti", "label": "Sankranti & Pongal Family Picks", "is_devotional": False, "fixed": ((1, 11), (1, 17))},
    {"key": "maha_shivaratri", "label": "Maha Shivaratri Devotional Specials", "is_devotional": True, "dates": {"2026": ("2026-02-13", "2026-02-16"), "2027": ("2027-03-04", "2027-03-07"), "2028": ("2028-02-21", "2028-02-24")}},
    {"key": "holi", "label": "Holi Colors & Joy", "is_devotional": False, "dates": {"2026": ("2026-03-02", "2026-03-05"), "2027": ("2027-03-20", "2027-03-23")}},
    {"key": "ugadi", "label": "Ugadi & Gudi Padwa Celebrations", "is_devotional": False, "dates": {"2026": ("2026-03-17", "2026-03-21"), "2027": ("2027-04-05", "2027-04-09")}},
    {"key": "rama_navami", "label": "Sri Rama Navami Devotional Cinema", "is_devotional": True, "dates": {"2026": ("2026-03-25", "2026-03-28"), "2027": ("2027-04-13", "2027-04-16")}},
    {"key": "eid", "label": "Eid Festive Favorites", "is_devotional": False, "dates": {"2026": ("2026-03-19", "2026-03-22"), "2027": ("2027-03-08", "2027-03-11")}},
    {"key": "ganesh_chaturthi", "label": "Vinayaka Chavithi & Ganesh Chaturthi", "is_devotional": True, "dates": {"2026": ("2026-09-12", "2026-09-18"), "2027": ("2027-09-02", "2027-09-08")}},
    {"key": "dussehra", "label": "Navratri & Dussehra Mythological & Family", "is_devotional": True, "dates": {"2026": ("2026-10-14", "2026-10-22"), "2027": ("2027-10-04", "2027-10-12")}},
    {"key": "diwali", "label": "Diwali Blockbusters & Family Picks", "is_devotional": True, "dates": {"2026": ("2026-11-05", "2026-11-11"), "2027": ("2027-10-26", "2027-11-01")}},
    {"key": "christmas", "label": "Christmas & Holiday Movies", "is_devotional": False, "fixed": ((12, 18), (12, 26))},
]


def get_ist_today() -> date:
    return (datetime.now(timezone.utc) + IST_OFFSET).date()


def compute_active_ist_festival(today: date) -> dict[str, Any] | None:
    md = (today.month, today.day)
    yr = str(today.year)
    iso = today.isoformat()
    for entry in FESTIVAL_WINDOWS_2026_2030:
        matched = False
        if "dates" in entry and yr in entry["dates"]:
            start, end = entry["dates"][yr]
            matched = start <= iso <= end
        elif "fixed" in entry:
            start_md, end_md = entry["fixed"]
            matched = start_md <= md <= end_md
        if matched:
            return {
                "key": entry["key"],
                "label": entry["label"],
                "is_devotional": bool(entry["is_devotional"]),
                "eligible_langs": list(ELIGIBLE_FESTIVAL_LANGS),
            }
    return None


def _daily_jitter(movie_id: int, day_iso: str) -> float:
    digest = hashlib.sha256(f"{day_iso}:{movie_id}".encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big") / 0xFFFFFFFF


def rank_daily_picks_for_profile(
    catalog: list[dict[str, Any]],
    *,
    liked_genres: dict[str, float] | None = None,
    liked_moods: dict[str, float] | None = None,
    excluded_ids: set[int] | None = None,
    build_day: date | None = None,
    limit: int = DAILY_TASTE_PICKS_LIMIT,
) -> list[int]:
    today = build_day or get_ist_today()
    day_iso = today.isoformat()
    genres_w = {k.lower(): float(v) for k, v in (liked_genres or {}).items()}
    moods_w = {k.lower(): float(v) for k, v in (liked_moods or {}).items()}
    excluded = excluded_ids or set()
    fresh_cutoff = (today - timedelta(days=21)).isoformat()

    scored: list[tuple[float, int]] = []
    for mv in catalog:
        mid = int(mv.get("id") or 0)
        if mid <= 0 or mid in excluded:
            continue
        if mv.get("is_released") is not True:
            continue
        yr_raw = str(mv.get("year") or mv.get("release_date") or "")[:4]
        if not yr_raw.isdigit() or int(yr_raw) < 2000:
            continue
        rel_date = str(mv.get("release_date") or "")[:10]
        if rel_date and len(rel_date) == 10 and rel_date > day_iso:
            continue
        if len(mv.get("platforms") or []) == 0:
            continue
        score = float(mv.get("bayesian_quality") or 0.5) * 2.0
        for g in mv.get("genres") or []:
            score += genres_w.get(str(g).lower(), 0.0) * 0.45
        for m in mv.get("moods") or []:
            score += moods_w.get(str(m).lower(), 0.0) * 0.50
        ott_seen = str(mv.get("ott_first_seen_at") or "")
        if mv.get("is_new") or (ott_seen and ott_seen >= fresh_cutoff):
            score += 0.95
        score += _daily_jitter(mid, day_iso) * 0.16
        scored.append((score, mid))

    scored.sort(key=lambda pair: (-pair[0], pair[1]))
    return [mid for _, mid in scored[: max(1, int(limit))]]


def update_meta_json(meta_path: Path, today: date | None = None) -> dict[str, Any]:
    day = today or get_ist_today()
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    meta["daily_picks_count"] = DAILY_TASTE_PICKS_LIMIT
    meta["daily_picks_seed"] = day.isoformat()
    meta["active_ist_festival"] = compute_active_ist_festival(day)
    meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return meta


def sync_daily_picks_to_neon(catalog: list[dict[str, Any]], today: date) -> int:
    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        return 0
    import psycopg
    from psycopg.rows import dict_row

    updated_profiles = 0
    by_id = {int(m["id"]): m for m in catalog if m.get("id")}
    with psycopg.connect(db_url, row_factory=dict_row, prepare_threshold=None, connect_timeout=10) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM public.profiles")
            profiles = cur.fetchall()
            for prof in profiles:
                pid = str(prof["id"])
                cur.execute(
                    "SELECT tmdb_id, stars FROM public.profile_ratings WHERE profile_id = %s",
                    (pid,),
                )
                ratings = cur.fetchall()
                cur.execute(
                    "SELECT tmdb_id FROM public.profile_movie_lists WHERE profile_id = %s AND list_type IN ('dislike', 'ignored', 'watched')",
                    (pid,),
                )
                list_excluded = {int(r["tmdb_id"]) for r in cur.fetchall()}
                excluded = {int(r["tmdb_id"]) for r in ratings} | list_excluded
                liked_genres: dict[str, float] = {}
                liked_moods: dict[str, float] = {}
                for r in ratings:
                    stars = int(r["stars"])
                    mv = by_id.get(int(r["tmdb_id"]))
                    if not mv:
                        continue
                    w = 1.5 if stars >= 5 else 1.0 if stars == 4 else -1.0 if stars <= 2 else 0.0
                    for g in mv.get("genres") or []:
                        liked_genres[str(g).lower()] = liked_genres.get(str(g).lower(), 0.0) + w
                    for m in mv.get("moods") or []:
                        liked_moods[str(m).lower()] = liked_moods.get(str(m).lower(), 0.0) + w
                picks = rank_daily_picks_for_profile(
                    catalog,
                    liked_genres=liked_genres,
                    liked_moods=liked_moods,
                    excluded_ids=excluded,
                    build_day=today,
                    limit=DAILY_TASTE_PICKS_LIMIT,
                )
                if not picks:
                    continue
                cur.execute(
                    "DELETE FROM public.profile_recommendations WHERE profile_id = %s AND surface = 'home'",
                    (pid,),
                )
                rec_rows = []
                for rank_idx, mid in enumerate(picks, start=1):
                    mv = by_id.get(int(mid)) or {}
                    title = str(mv.get("title") or f"Movie {mid}")[:200]
                    media_type = "tv" if str(mv.get("media_type") or "movie").lower() == "tv" else "movie"
                    score_val = round(max(0.0, 1.0 - rank_idx * 0.01), 4)
                    match_pct = max(50, min(99, int(round(score_val * 100))))
                    rec_rows.append(
                        (
                            pid,
                            mid,
                            media_type,
                            title,
                            score_val,
                            match_pct,
                            "Daily taste pick (new OTT releases boosted)",
                            "daily-cicd-v4",
                            rank_idx,
                        )
                    )
                cur.executemany(
                    """
                    INSERT INTO public.profile_recommendations (
                      profile_id, surface, tmdb_id, media_type, title,
                      score, match_pct, reason, model_version, rank, is_stale, generated_at
                    )
                    VALUES (%s, 'home', %s, %s, %s, %s, %s, %s, %s, %s, false, now())
                    ON CONFLICT (profile_id, surface, tmdb_id)
                    DO UPDATE SET
                      media_type = EXCLUDED.media_type,
                      title = EXCLUDED.title,
                      score = EXCLUDED.score,
                      match_pct = EXCLUDED.match_pct,
                      reason = EXCLUDED.reason,
                      model_version = EXCLUDED.model_version,
                      rank = EXCLUDED.rank,
                      is_stale = false,
                      generated_at = now()
                    """,
                    rec_rows,
                )
                updated_profiles += 1
            cur.execute(
                """
                SELECT 1 FROM pg_proc WHERE proname = 'ht_prune_expired_ephemeral_state'
                """
            )
            if cur.fetchone():
                cur.execute("SELECT public.ht_prune_expired_ephemeral_state()")
        conn.commit()
    return updated_profiles


def main() -> int:
    root = Path(__file__).resolve().parents[1]
    meta_path = root / "web" / "public" / "data" / "meta.json"
    catalog_path = root / "web" / "public" / "data" / "catalog.json"
    today = get_ist_today()
    if meta_path.exists():
        try:
            meta = update_meta_json(meta_path, today)
            print(f"Updated meta.json daily_picks_count={meta['daily_picks_count']} festival={meta['active_ist_festival']}")
        except OSError as exc:
            # Expected inside hardened K8s CronJobs running with readOnlyRootFilesystem: true
            print(f"Skipped local meta.json write ({exc.strerror or type(exc).__name__}); continuing DB sync.")
    if catalog_path.exists() and os.getenv("DATABASE_URL", "").strip():
        catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
        count = sync_daily_picks_to_neon(catalog, today)
        print(f"Refreshed 20 daily picks for {count} Neon profiles.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
