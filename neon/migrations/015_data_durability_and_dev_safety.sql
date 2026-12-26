-- Migration 015: Permanent zero-data-loss durability, migration ledger,
-- append-only user-data recovery audit log, and Google profile cascade delete guard.
-- Forward-only, additive, and idempotent.

BEGIN;

-- 1. Forward-only migration ledger (prevents re-running or silently mutating applied migrations)
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version    TEXT PRIMARY KEY,
  filename   TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Append-only user-data archive / recovery table (NO foreign-key cascade to public.profiles!)
--    Survives accidental DELETE/UPDATE bugs and outlives Neon Free-plan 6-hour PITR window.
CREATE TABLE IF NOT EXISTS public.profile_state_audit_log (
  audit_id   BIGSERIAL PRIMARY KEY,
  table_name TEXT NOT NULL,
  profile_id TEXT,
  operation  TEXT NOT NULL CHECK (operation IN ('UPDATE', 'DELETE')),
  old_row    JSONB NOT NULL,
  new_row    JSONB,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profile_state_audit_profile_time
  ON public.profile_state_audit_log (profile_id, table_name, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_profile_state_audit_changed_at
  ON public.profile_state_audit_log (changed_at DESC);

-- 3. Trigger function archiving every UPDATE/DELETE of user-owned rows
CREATE OR REPLACE FUNCTION public.ht_archive_user_data()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_old JSONB := to_jsonb(OLD);
  v_new JSONB := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(NEW) ELSE NULL END;
  v_pid TEXT  := COALESCE(v_old ->> 'profile_id', v_old ->> 'id');
BEGIN
  -- Skip no-op timestamp bumps on unchanged values to keep audit storage lean.
  IF TG_OP = 'UPDATE' AND (v_old - 'updated_at' - 'last_synced_at') = (v_new - 'updated_at' - 'last_synced_at') THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.profile_state_audit_log (table_name, profile_id, operation, old_row, new_row)
  VALUES (TG_TABLE_NAME, v_pid, TG_OP, v_old, v_new);

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_profile_ratings ON public.profile_ratings;
CREATE TRIGGER trg_audit_profile_ratings
  BEFORE UPDATE OR DELETE ON public.profile_ratings
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

DROP TRIGGER IF EXISTS trg_audit_profile_movie_lists ON public.profile_movie_lists;
CREATE TRIGGER trg_audit_profile_movie_lists
  BEFORE UPDATE OR DELETE ON public.profile_movie_lists
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

DROP TRIGGER IF EXISTS trg_audit_custom_items ON public.custom_items;
CREATE TRIGGER trg_audit_custom_items
  BEFORE UPDATE OR DELETE ON public.custom_items
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

DROP TRIGGER IF EXISTS trg_audit_profile_pending_shares ON public.profile_pending_shares;
CREATE TRIGGER trg_audit_profile_pending_shares
  BEFORE UPDATE OR DELETE ON public.profile_pending_shares
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

DROP TRIGGER IF EXISTS trg_audit_profile_in_progress ON public.profile_in_progress;
CREATE TRIGGER trg_audit_profile_in_progress
  BEFORE UPDATE OR DELETE ON public.profile_in_progress
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

DROP TRIGGER IF EXISTS trg_audit_profile_share_history ON public.profile_share_history;
CREATE TRIGGER trg_audit_profile_share_history
  BEFORE UPDATE OR DELETE ON public.profile_share_history
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

DROP TRIGGER IF EXISTS trg_audit_profile_addons ON public.profile_addons;
CREATE TRIGGER trg_audit_profile_addons
  BEFORE UPDATE OR DELETE ON public.profile_addons
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

DROP TRIGGER IF EXISTS trg_audit_profiles ON public.profiles;
CREATE TRIGGER trg_audit_profiles
  BEFORE UPDATE OR DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.ht_archive_user_data();

-- 4. Guard Google accounts against accidental ON DELETE CASCADE wipe across all 13 child tables
CREATE OR REPLACE FUNCTION public.ht_guard_google_profile_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF COALESCE(OLD.account_type, 'household') = 'google'
     AND current_setting('ht.allow_google_profile_delete', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Refusing to delete Google profile % without SET LOCAL ht.allow_google_profile_delete = ''true''', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_google_profile_delete ON public.profiles;
CREATE TRIGGER trg_guard_google_profile_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.ht_guard_google_profile_delete();

COMMIT;
