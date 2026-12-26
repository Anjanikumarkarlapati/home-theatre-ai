"""Tests for zero-data-loss migration safety scanner and FastAPI mass-wipe guard."""

from pathlib import Path

from backend.routers.profiles import detect_suspicious_mass_wipe
from tools.neon_safe_migrate import find_destructive_statements


def test_find_destructive_statements_blocks_dangerous_sql():
    assert find_destructive_statements("DROP TABLE public.profile_ratings;")
    assert find_destructive_statements("DROP SCHEMA public CASCADE;")
    assert find_destructive_statements("DROP DATABASE neondb;")
    assert find_destructive_statements("TRUNCATE public.profiles;")
    assert find_destructive_statements("DELETE FROM public.profiles WHERE id = 'x';")
    assert find_destructive_statements("DELETE FROM public.profile_ratings;")
    assert find_destructive_statements("DELETE FROM public.profile_movie_lists;")
    assert find_destructive_statements("DELETE FROM public.profile_in_progress;")


def test_find_destructive_statements_ignores_comments_and_allows_safe_additive_sql():
    safe_sql = """
    -- Never run DROP TABLE public.profiles or TRUNCATE
    /* DELETE FROM public.profile_ratings; */
    CREATE TABLE IF NOT EXISTS public.schema_migrations (version TEXT PRIMARY KEY);
    DELETE FROM public.profile_ratings WHERE profile_id = 'x' AND tmdb_id = 1;
    """
    assert find_destructive_statements(sql=safe_sql) == []


def test_migration_015_is_additive_and_safe():
    path = Path(__file__).resolve().parents[1] / "neon" / "migrations" / "015_data_durability_and_dev_safety.sql"
    sql = path.read_text(encoding="utf-8")
    assert find_destructive_statements(sql) == []
    assert "schema_migrations" in sql
    assert "profile_state_audit_log" in sql
    assert "ht_guard_google_profile_delete" in sql
    for trigger_name in (
        "trg_audit_profile_ratings",
        "trg_audit_profile_movie_lists",
        "trg_audit_custom_items",
        "trg_audit_profile_pending_shares",
        "trg_audit_profile_in_progress",
        "trg_audit_profile_share_history",
        "trg_audit_profile_addons",
        "trg_audit_profiles",
    ):
        assert trigger_name in sql


def test_backend_mass_wipe_guard():
    assert detect_suspicious_mass_wipe({"ratings": 8, "watchlist": 1, "watched": 6}, {"ratings": 0, "watchlist": 1, "watched": 6}, False)
    assert detect_suspicious_mass_wipe({"ratings": 1, "watchlist": 3, "watched": 0}, {"ratings": 1, "watchlist": 0, "watched": 0}, False)
    assert detect_suspicious_mass_wipe({"ratings": 8, "watchlist": 18, "watched": 6}, {"ratings": 7, "watchlist": 17, "watched": 5}, False) is None
    assert detect_suspicious_mass_wipe({"ratings": 2, "watchlist": 2, "watched": 2}, {"ratings": 0, "watchlist": 0, "watched": 0}, False) is None
    assert detect_suspicious_mass_wipe({"ratings": 16, "watchlist": 18, "watched": 8}, {"ratings": 0, "watchlist": 0, "watched": 0}, True) is None
