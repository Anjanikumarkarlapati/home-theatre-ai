"""Read-only aggregate report for the proposed single-household backfill.

Prints counts only. It never selects or emits profile IDs, names, or personal row values.
"""
from __future__ import annotations

import json
import sys

import psycopg

from backend.config import get_settings

PROFILE_OWNED_TABLES = (
    "profile_addons",
    "profile_movie_lists",
    "profile_recommendations",
    "user_events",
    "impressions",
    "profile_sessions",
    "pairing_codes",
    "profile_model_state",
    "custom_items",
    "profile_ratings",
)


def main() -> int:
    conninfo = get_settings().database_url
    if not conninfo:
        print("BACKFILL_REPORT=blocked DATABASE_URL is not configured")
        return 2

    report: dict[str, object] = {"mode": "read_only_aggregate", "household_mapping": "single_household"}
    try:
        with psycopg.connect(conninfo, connect_timeout=10) as conn:
            with conn.cursor() as cur:
                cur.execute("SET TRANSACTION READ ONLY")
                cur.execute("SELECT count(*) FROM public.profiles")
                report["profiles"] = int(cur.fetchone()[0])
                tables: dict[str, dict[str, int]] = {}
                for table in PROFILE_OWNED_TABLES:
                    # Table names come only from the fixed allowlist above.
                    cur.execute(
                        f"""SELECT count(*) AS total,
                                   count(*) FILTER (WHERE p.id IS NULL) AS orphan_profile_refs
                            FROM public.{table} AS child
                            LEFT JOIN public.profiles AS p USING (profile_id)"""
                    )
                    row = cur.fetchone()
                    tables[table] = {"rows": int(row[0]), "orphan_profile_refs": int(row[1])}
                report["tables"] = tables
    except Exception as exc:
        # Exception strings can contain connection details; log only the class.
        print(f"BACKFILL_REPORT=error exception={type(exc).__name__}")
        return 1

    print(json.dumps(report, sort_keys=True))
    if any(counts["orphan_profile_refs"] for counts in report["tables"].values()):
        print("BACKFILL_REPORT=blocked orphan profile references found")
        return 1
    print("BACKFILL_REPORT=ready review aggregate counts before migration design approval")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
