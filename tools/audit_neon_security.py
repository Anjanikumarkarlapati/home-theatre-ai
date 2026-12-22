"""Read-only Neon role, RLS, privilege, and client TLS audit.

Loads DATABASE_URL through backend.config but never prints or persists it. All
database statements run in a transaction explicitly marked READ ONLY.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import psycopg
from psycopg.conninfo import conninfo_to_dict

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.config import get_settings


def _tls_in_use(conn: psycopg.Connection[Any]) -> str:
    try:
        return "yes" if bool(conn.pgconn.ssl_in_use) else "no"
    except (AttributeError, NotImplementedError):
        return "unknown"


def audit() -> int:
    database_url = get_settings().database_url
    if not database_url:
        print("AUDIT=blocked DATABASE_URL is not configured")
        return 2

    parameters = conninfo_to_dict(database_url)
    sslmode = str(parameters.get("sslmode") or "libpq-default").lower()
    channel_binding = str(parameters.get("channel_binding") or "not-set").lower()

    with psycopg.connect(database_url, connect_timeout=8, prepare_threshold=None) as conn:
        conn.execute("BEGIN READ ONLY")
        role = conn.execute(
            """
            SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb
            FROM pg_roles WHERE rolname = current_user
            """
        ).fetchone()
        if role is None:
            print("AUDIT=failed current database role could not be inspected")
            return 1

        rls = conn.execute(
            """
            SELECT count(*)::int,
                   count(*) FILTER (WHERE relrowsecurity)::int,
                   count(*) FILTER (WHERE relforcerowsecurity)::int
            FROM pg_class AS c
            JOIN pg_namespace AS n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r'
            """
        ).fetchone()
        policies = conn.execute(
            "SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public'"
        ).fetchone()[0]
        privileges = conn.execute(
            """
            SELECT count(*) FILTER (WHERE has_table_privilege(current_user, c.oid, 'SELECT'))::int,
                   count(*) FILTER (WHERE has_table_privilege(current_user, c.oid, 'INSERT'))::int,
                   count(*) FILTER (WHERE has_table_privilege(current_user, c.oid, 'UPDATE'))::int,
                   count(*) FILTER (WHERE has_table_privilege(current_user, c.oid, 'DELETE'))::int
            FROM pg_class AS c
            JOIN pg_namespace AS n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r'
            """
        ).fetchone()

        print("AUDIT=success mode=read-only")
        print(f"CLIENT_TLS_IN_USE={_tls_in_use(conn)}")
        print(f"CONFIG_SSLMODE={sslmode}")
        print(f"CONFIG_CHANNEL_BINDING={channel_binding}")
        print(f"ROLE_SUPERUSER={bool(role[0])}")
        print(f"ROLE_BYPASS_RLS={bool(role[1])}")
        print(f"ROLE_CREATE_ROLE={bool(role[2])}")
        print(f"ROLE_CREATE_DATABASE={bool(role[3])}")
        print(f"PUBLIC_TABLES={rls[0]}")
        print(f"RLS_ENABLED_TABLES={rls[1]}")
        print(f"RLS_FORCED_TABLES={rls[2]}")
        print(f"PUBLIC_RLS_POLICIES={policies}")
        print(f"PUBLIC_TABLES_SELECTABLE={privileges[0]}")
        print(f"PUBLIC_TABLES_INSERTABLE={privileges[1]}")
        print(f"PUBLIC_TABLES_UPDATABLE={privileges[2]}")
        print(f"PUBLIC_TABLES_DELETABLE={privileges[3]}")
        conn.rollback()
    return 0


if __name__ == "__main__":
    raise SystemExit(audit())
