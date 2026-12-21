"""Schema verification tests for neon/migrations/002_jwt_auth.sql and neon/schema.sql."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_jwt_auth_migration_and_schema_contain_required_tables_and_no_default_hash() -> None:
    migration = (ROOT / "neon" / "migrations" / "002_jwt_auth.sql").read_text("utf-8")
    schema = (ROOT / "neon" / "schema.sql").read_text("utf-8")

    for content in (migration, schema):
        assert "profile_sessions" in content
        assert "refresh_token_hash" in content
        assert "pairing_codes" in content
        assert "token_version" in content
        assert "client_impression_id" in content
        assert "dwell_ms" in content
        assert "PRIMARY_DEFAULT_HASH" not in content
        assert "a73f5b2f8e4d" not in content  # old leaked default salt must never appear

    mig_005 = (ROOT / "neon" / "migrations" / "005_security_hardening.sql").read_text("utf-8")
    for content in (mig_005, schema):
        assert "idx_profile_sessions_prev_hash" in content
        assert "idx_profile_sessions_expires" in content
        assert "idx_pairing_codes_expires" in content
        assert "chk_profiles_token_version_pos" in content
        assert "AS has_password" in content
        assert "PRIMARY_DEFAULT_HASH" not in content
        assert "a73f5b2f8e4d" not in content
        # Ensure v_profile_summary never returns raw password_hash column
        view_block = content.split("CREATE OR REPLACE VIEW public.v_profile_summary AS", 1)[1].split(";", 1)[0]
        assert "p.password_hash," not in view_block
        assert "password_hash AS" not in view_block
        assert view_block.index("p.password_updated_at") < view_block.index("AS has_password")
