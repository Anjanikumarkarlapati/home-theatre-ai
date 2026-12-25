"""Schema and backend contract tests for Google (central Neon) vs Guest (device-local) storage."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_neon_schema_and_migration_007_enforce_google_central_and_block_guest() -> None:
    schema = (ROOT / "neon" / "schema.sql").read_text("utf-8")
    mig_007 = (ROOT / "neon" / "migrations" / "007_google_central_vs_local_guest.sql").read_text("utf-8")

    for content in (schema, mig_007):
        assert "account_type" in content
        assert "CHECK (account_type IN ('google', 'household'))" in content
        assert "chk_profiles_no_guest_id" in content
        assert "id !~* '^guest[-_]'" in content
        assert "chk_profiles_google_identity" in content
        assert "uq_profiles_google_user_id" in content
        assert "uq_profiles_google_email_lower" in content
        assert "last_synced_at" in content
        assert "'ignored'" in content
        assert "public.profile_in_progress" in content
        assert "public.profile_pending_shares" in content
        assert "idx_profile_in_progress_recent" in content
        assert "idx_profile_pending_shares_recent" in content
        assert "trg_profile_in_progress_updated_at" in content
        assert "trg_profile_pending_shares_updated_at" in content

        # Verify v_profile_summary exposes Google central metadata and never exposes password_hash
        view_block = content.split("CREATE OR REPLACE VIEW public.v_profile_summary AS", 1)[1].split(";", 1)[0]
        assert "p.password_hash," not in view_block
        assert "password_hash AS" not in view_block
        assert view_block.index("p.password_updated_at") < view_block.index("AS has_password")
        assert "p.account_type" in view_block
        assert "p.google_email" in view_block
        assert "p.last_synced_at" in view_block
        assert "in_progress_count" in view_block
        assert "pending_shares_count" in view_block


def test_backend_guest_guards_and_google_state_routes_exist() -> None:
    auth_deps_src = (ROOT / "backend" / "auth_deps.py").read_text("utf-8")
    auth_router_src = (ROOT / "backend" / "routers" / "auth.py").read_text("utf-8")
    profiles_router_src = (ROOT / "backend" / "routers" / "profiles.py").read_text("utf-8")
    events_router_src = (ROOT / "backend" / "routers" / "events.py").read_text("utf-8")

    assert "def is_guest_profile_id(" in auth_deps_src
    assert "def require_central_profile(" in auth_deps_src
    assert "Guest accounts are device-local only" in auth_deps_src

    assert '@router.post("/google"' in auth_router_src
    assert "verify_neon_auth_jwt" in auth_router_src
    assert 'auth_level="google"' in auth_router_src
    assert "account_type == \"google\"" in auth_router_src

    assert '@router.get("/{profile_id}/state"' in profiles_router_src
    assert '@router.put("/{profile_id}/state"' in profiles_router_src
    assert "require_central_profile(profile_id, principal)" in profiles_router_src
    assert "public.profile_in_progress" in profiles_router_src
    assert "public.profile_pending_shares" in profiles_router_src

    assert "require_central_profile(owner_id, principal)" in events_router_src
    assert '"ignore": "ignored"' in events_router_src


def test_migration_013_enforces_immutable_google_email_primary_key() -> None:
    schema = (ROOT / "neon" / "schema.sql").read_text("utf-8")
    mig_013 = (ROOT / "neon" / "migrations" / "013_google_email_pk_and_immutability.sql").read_text("utf-8")
    for content in (schema, mig_013):
        assert "chk_profiles_google_email_pk" in content
        assert "idx_profiles_google_email_lower_uniq" in content
        assert "enforce_immutable_google_identity" in content
        assert "trg_profiles_immutable_google_identity" in content
        assert "ON UPDATE CASCADE ON DELETE CASCADE" in content

