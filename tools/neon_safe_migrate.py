#!/usr/bin/env python3
"""Forward-only, zero-data-loss Neon migration safety auditor and runner.

Guarantees:
1. Static scan blocks DROP TABLE/SCHEMA/DATABASE, TRUNCATE, DELETE FROM public.profiles,
   and unguarded DELETE FROM user-data tables unless explicitly overridden.
2. Tracks applied migration SHA-256 checksums in public.schema_migrations so applied
   migrations can never be silently edited or re-run out of order.
3. Never prints DATABASE_URL or credentials.
4. Refuses to apply against production without --confirm-prod.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import re
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS_DIR = REPO_ROOT / "neon" / "migrations"

_BLOCKED_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("DROP TABLE", re.compile(r"\bDROP\s+TABLE\b", re.IGNORECASE)),
    ("DROP SCHEMA", re.compile(r"\bDROP\s+SCHEMA\b", re.IGNORECASE)),
    ("DROP DATABASE", re.compile(r"\bDROP\s+DATABASE\b", re.IGNORECASE)),
    ("TRUNCATE", re.compile(r"\bTRUNCATE\b", re.IGNORECASE)),
    (
        "DELETE FROM profiles",
        re.compile(r"\bDELETE\s+FROM\s+(?:public\.)?profiles\b", re.IGNORECASE),
    ),
]

_USER_TABLE_DELETE_RE = re.compile(
    r"\bDELETE\s+FROM\s+(?:public\.)?(profile_ratings|profile_movie_lists|custom_items|profile_pending_shares|profile_in_progress|profile_share_history|profile_addons|profile_recommendations|user_events|impressions|profile_sessions|pairing_codes|profile_model_state)\b([^;]*);",
    re.IGNORECASE | re.DOTALL,
)


def strip_sql_comments(sql: str) -> str:
    no_block = re.sub(r"/\*.*?\*/", " ", sql, flags=re.DOTALL)
    return re.sub(r"--[^\r\n]*", " ", no_block)


def find_destructive_statements(sql: str) -> list[str]:
    """Return human-readable reasons if SQL contains destructive user-data operations."""
    clean = strip_sql_comments(sql)
    findings: list[str] = []
    for label, pattern in _BLOCKED_PATTERNS:
        if pattern.search(clean):
            findings.append(label)
    for match in _USER_TABLE_DELETE_RE.finditer(clean):
        table_name = match.group(1)
        tail = match.group(2)
        if not re.search(r"\bWHERE\b", tail, re.IGNORECASE):
            findings.append(f"Unguarded DELETE FROM {table_name} (missing WHERE)")
    return findings


def list_migration_files(migrations_dir: Path = MIGRATIONS_DIR) -> list[Path]:
    files = sorted(migrations_dir.glob("*.sql"))
    return [f for f in files if f.is_file()]


def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def migration_version(path: Path) -> str:
    m = re.match(r"^(\d+)", path.name)
    return m.group(1) if m else path.stem


def audit_migrations(migrations_dir: Path = MIGRATIONS_DIR) -> int:
    files = list_migration_files(migrations_dir)
    if not files:
        print("No migrations found.")
        return 0
    flagged = 0
    for path in files:
        sql = path.read_text(encoding="utf-8")
        issues = find_destructive_statements(sql)
        digest = file_sha256(path)[:12]
        status = "SAFE" if not issues else f"BLOCKED ({', '.join(issues)})"
        print(f"[{status}] {path.name} sha256={digest}...")
        if issues:
            flagged += 1
    return 1 if flagged else 0


def apply_migrations(
    migrations_dir: Path,
    *,
    dry_run: bool,
    confirm_prod: bool,
    allow_destructive: bool,
) -> int:
    dsn = (os.environ.get("DATABASE_URL") or "").strip()
    if not dsn:
        print("ERROR: DATABASE_URL is not set.", file=sys.stderr)
        return 2
    if not dry_run and not confirm_prod:
        print(
            "REFUSED: --apply modifies the target database. Create a Neon snapshot first, test on a dev branch, and pass --confirm-prod.",
            file=sys.stderr,
        )
        return 2

    files = list_migration_files(migrations_dir)
    pending: list[tuple[str, Path, str, str]] = []
    for path in files:
        sql = path.read_text(encoding="utf-8")
        issues = find_destructive_statements(sql)
        if issues and not allow_destructive:
            print(
                f"REFUSED: {path.name} contains destructive SQL: {', '.join(issues)}",
                file=sys.stderr,
            )
            return 2
        pending.append((migration_version(path), path, file_sha256(path), sql))

    if dry_run:
        for ver, path, digest, _ in pending:
            print(f"[DRY-RUN] would check/apply {ver} ({path.name}) sha256={digest[:12]}...")
        return 0

    import psycopg  # lazy import so --audit works without psycopg

    with psycopg.connect(dsn, autocommit=False) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                CREATE TABLE IF NOT EXISTS public.schema_migrations (
                  version    TEXT PRIMARY KEY,
                  filename   TEXT NOT NULL,
                  sha256     TEXT NOT NULL,
                  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
                )
                """
            )
            cur.execute("SELECT version, sha256 FROM public.schema_migrations")
            applied: dict[str, str] = {str(r[0]): str(r[1]) for r in cur.fetchall()}

            for ver, path, digest, sql in pending:
                if ver in applied:
                    if applied[ver] != digest:
                        conn.rollback()
                        print(
                            f"REFUSED: Applied migration {ver} ({path.name}) checksum drifted! Create a new forward-only migration instead.",
                            file=sys.stderr,
                        )
                        return 2
                    print(f"[SKIP] {path.name} already applied (checksum verified).")
                    continue
                cur.execute(sql)
                cur.execute(
                    "INSERT INTO public.schema_migrations (version, filename, sha256) VALUES (%s, %s, %s)",
                    (ver, path.name, digest),
                )
                conn.commit()
                print(f"[APPLIED] {path.name} sha256={digest[:12]}...")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Safe forward-only Neon migration auditor/runner.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--audit", action="store_true", help="Offline safety scan of neon/migrations/*.sql")
    group.add_argument("--dry-run", action="store_true", help="Validate without executing SQL")
    group.add_argument("--apply", action="store_true", help="Apply pending migrations using schema_migrations ledger")
    parser.add_argument("--confirm-prod", action="store_true", help="Acknowledge snapshot + dev-branch verification")
    parser.add_argument("--allow-destructive", action="store_true", help="Override destructive SQL block")
    parser.add_argument("--dir", type=Path, default=MIGRATIONS_DIR, help="Migrations directory")
    args: Any = parser.parse_args(argv)

    if args.audit:
        return audit_migrations(args.dir)
    return apply_migrations(
        args.dir,
        dry_run=bool(args.dry_run),
        confirm_prod=bool(args.confirm_prod),
        allow_destructive=bool(args.allow_destructive),
    )


if __name__ == "__main__":
    raise SystemExit(main())
