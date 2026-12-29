-- Additive migration 018:
-- 1. Redact password_hash inside public.profile_state_audit_log and pin search_path
--    (preserves 015 table schema & SHA-256 immutability, restores no-op timestamp skip).
-- 2. Pin search_path on ht_guard_google_profile_delete() and guard
--    ht_prune_expired_ephemeral_state() with to_regclass('public.llm_distributed_state')
--    so migrations 014-016 stay SHA-256 immutable.
BEGIN;

CREATE OR REPLACE FUNCTION public.ht_archive_user_data()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_old JSONB := to_jsonb(OLD);
  v_new JSONB := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(NEW) ELSE NULL END;
  v_pid TEXT;
BEGIN
  -- Skip no-op timestamp bumps on unchanged values to keep audit storage lean.
  IF TG_OP = 'UPDATE' AND (v_old - 'updated_at' - 'last_synced_at') = (v_new - 'updated_at' - 'last_synced_at') THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'profiles' THEN
    v_old := v_old - 'password_hash';
    IF v_new IS NOT NULL THEN
      v_new := v_new - 'password_hash';
    END IF;
    v_pid := COALESCE(v_old ->> 'id', v_new ->> 'id');
  ELSE
    v_pid := COALESCE(v_old ->> 'profile_id', v_new ->> 'profile_id');
  END IF;

  INSERT INTO public.profile_state_audit_log (table_name, profile_id, operation, old_row, new_row)
  VALUES (TG_TABLE_NAME, v_pid, TG_OP, v_old, v_new);

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.ht_guard_google_profile_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF COALESCE(OLD.account_type, 'household') = 'google'
     AND current_setting('ht.allow_google_profile_delete', true) IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Refusing to delete Google profile % without SET LOCAL ht.allow_google_profile_delete = ''true''', OLD.id;
  END IF;
  RETURN OLD;
END;
$$;

CREATE OR REPLACE FUNCTION public.ht_prune_expired_ephemeral_state()
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_llm BIGINT := 0;
  v_link BIGINT := 0;
  v_pair BIGINT := 0;
  v_rate BIGINT := 0;
BEGIN
  IF to_regclass('public.llm_distributed_state') IS NOT NULL THEN
    DELETE FROM public.llm_distributed_state WHERE expires_at < now() - interval '1 hour';
    GET DIAGNOSTICS v_llm = ROW_COUNT;
  END IF;

  IF to_regclass('public.shared_link_cache') IS NOT NULL THEN
    DELETE FROM public.shared_link_cache WHERE expires_at < now() - interval '1 hour';
    GET DIAGNOSTICS v_link = ROW_COUNT;
  END IF;

  IF to_regclass('public.pairing_codes') IS NOT NULL THEN
    DELETE FROM public.pairing_codes WHERE expires_at < now() - interval '1 hour';
    GET DIAGNOSTICS v_pair = ROW_COUNT;
  END IF;

  IF to_regclass('public.auth_rate_limits') IS NOT NULL THEN
    DELETE FROM public.auth_rate_limits WHERE window_start < now() - interval '24 hours';
    GET DIAGNOSTICS v_rate = ROW_COUNT;
  END IF;

  RETURN jsonb_build_object(
    'pruned_llm_state', v_llm,
    'pruned_shared_link_cache', v_link,
    'pruned_pairing_codes', v_pair,
    'pruned_auth_rate_limits', v_rate
  );
END;
$$;

COMMIT;
