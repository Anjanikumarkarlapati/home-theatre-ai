-- Migration 019: Row-Level Security (ENABLE + FORCE) across all public tables,
-- SECURITY DEFINER audit trigger for least-privilege ht_runtime compatibility,
-- safe NOT VALID constraint validation, and missing composite read indexes.
--
-- Forward-only, additive, and idempotent. Never drops/truncates tables or deletes user rows.
-- Tenant isolation model:
--   * Schema owner (`neondb_owner`) and explicitly authorized maintenance sessions
--     (`SET LOCAL app.bypass_rls = 'on'`) retain full access so existing serverless/FastAPI
--     connections keep working seamlessly during role cutover.
--   * Least-privilege `ht_runtime` enforces strict per-tenant isolation via
--     `current_setting('app.profile_id', true)` on all user-scoped tables.

BEGIN;

-- 1. Promote ht_archive_user_data() to SECURITY DEFINER so ht_runtime can UPDATE/DELETE
--    user tables without direct SELECT/INSERT/DELETE grants on owner-only profile_state_audit_log.
CREATE OR REPLACE FUNCTION public.ht_archive_user_data()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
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

-- 2. Enable and FORCE Row-Level Security on all 22 remaining public tables with explicit
--    USING + WITH CHECK policies (catalog_visual_embeddings already hardened in migration 017).
DO $$
DECLARE
  t TEXT;
  user_profile_tables TEXT[] := ARRAY[
    'profile_addons',
    'profile_movie_lists',
    'profile_in_progress',
    'profile_pending_shares',
    'profile_share_history',
    'profile_recommendations',
    'profile_ratings',
    'profile_sessions',
    'pairing_codes',
    'profile_model_state',
    'custom_items',
    'user_events',
    'impressions'
  ];
  catalog_tables TEXT[] := ARRAY[
    'catalog_movies',
    'catalog_embeddings',
    'model_registry'
  ];
  ephemeral_tables TEXT[] := ARRAY[
    'auth_rate_limits',
    'llm_distributed_state',
    'shared_link_cache'
  ];
  owner_only_tables TEXT[] := ARRAY[
    'profile_state_audit_log',
    'schema_migrations'
  ];
BEGIN
  -- 2a. public.profiles (tenant key = id)
  IF to_regclass('public.profiles') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS profiles_tenant_isolation ON public.profiles';
    EXECUTE $pol$
      CREATE POLICY profiles_tenant_isolation
        ON public.profiles
        FOR ALL
        USING (
          current_user = 'neondb_owner'
          OR current_setting('app.bypass_rls', true) = 'on'
          OR NULLIF(current_setting('app.profile_id', true), '') = id
        )
        WITH CHECK (
          current_user = 'neondb_owner'
          OR current_setting('app.bypass_rls', true) = 'on'
          OR NULLIF(current_setting('app.profile_id', true), '') = id
        )
    $pol$;
  END IF;

  -- 2b. User-owned child tables (tenant key = profile_id)
  FOREACH t IN ARRAY user_profile_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_tenant_isolation', t);
      EXECUTE format(
        $pol$
          CREATE POLICY %I
            ON public.%I
            FOR ALL
            USING (
              current_user = 'neondb_owner'
              OR current_setting('app.bypass_rls', true) = 'on'
              OR NULLIF(current_setting('app.profile_id', true), '') = profile_id
            )
            WITH CHECK (
              current_user = 'neondb_owner'
              OR current_setting('app.bypass_rls', true) = 'on'
              OR NULLIF(current_setting('app.profile_id', true), '') = profile_id
            )
        $pol$,
        t || '_tenant_isolation',
        t
      );
    END IF;
  END LOOP;

  -- 2c. Shared read-only catalog & model registry tables
  FOREACH t IN ARRAY catalog_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_public_read', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_writer_manage', t);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT USING (true)',
        t || '_public_read',
        t
      );
      EXECUTE format(
        $pol$
          CREATE POLICY %I
            ON public.%I
            FOR ALL
            USING (
              current_user IN ('neondb_owner', 'ht_catalog_writer')
              OR current_setting('app.bypass_rls', true) = 'on'
            )
            WITH CHECK (
              current_user IN ('neondb_owner', 'ht_catalog_writer')
              OR current_setting('app.bypass_rls', true) = 'on'
            )
        $pol$,
        t || '_writer_manage',
        t
      );
    END IF;
  END LOOP;

  -- 2d. Server-managed ephemeral rate-limit & shared cache tables
  FOREACH t IN ARRAY ephemeral_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_service_manage', t);
      EXECUTE format(
        $pol$
          CREATE POLICY %I
            ON public.%I
            FOR ALL
            USING (
              current_user IN ('neondb_owner', 'ht_runtime')
              OR current_setting('app.bypass_rls', true) = 'on'
            )
            WITH CHECK (
              current_user IN ('neondb_owner', 'ht_runtime')
              OR current_setting('app.bypass_rls', true) = 'on'
            )
        $pol$,
        t || '_service_manage',
        t
      );
    END IF;
  END LOOP;

  -- 2e. Owner-only audit archive & migration ledger tables
  FOREACH t IN ARRAY owner_only_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_owner_only', t);
      EXECUTE format(
        $pol$
          CREATE POLICY %I
            ON public.%I
            FOR ALL
            USING (
              current_user = 'neondb_owner'
              OR current_setting('app.bypass_rls', true) = 'on'
            )
            WITH CHECK (
              current_user = 'neondb_owner'
              OR current_setting('app.bypass_rls', true) = 'on'
            )
        $pol$,
        t || '_owner_only',
        t
      );
    END IF;
  END LOOP;
END $$;

-- 3. Missing composite indexes eliminating filesorts on hot profile & recommendation reads
CREATE INDEX IF NOT EXISTS idx_custom_items_profile_added
  ON public.custom_items (profile_id, added_at DESC);

CREATE INDEX IF NOT EXISTS idx_profile_recs_surface_rank
  ON public.profile_recommendations (profile_id, surface, is_stale, rank ASC, score DESC);

-- 4. Best-effort validation of historical NOT VALID CHECK constraints (migrations 005/014/016)
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('profiles', 'chk_profiles_token_version_pos'),
      ('profiles', 'chk_profiles_no_email_for_non_google'),
      ('profiles', 'chk_profiles_local_username_fmt'),
      ('auth_rate_limits', 'chk_auth_rate_limits_count_nonneg'),
      ('impressions', 'chk_impressions_dwell_nonneg'),
      ('impressions', 'chk_impressions_pos_nonneg'),
      ('catalog_embeddings', 'chk_catalog_embeddings_dims_768'),
      ('user_events', 'chk_user_events_event_type')
    ) AS v(tbl, con)
  LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_constraint c
      JOIN pg_class r ON r.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = 'public'
        AND r.relname = rec.tbl
        AND c.conname = rec.con
        AND NOT c.convalidated
    ) THEN
      BEGIN
        EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', rec.tbl, rec.con);
      EXCEPTION WHEN check_violation THEN
        RAISE NOTICE 'Skipped validating %.% due to legacy rows', rec.tbl, rec.con;
      END;
    END IF;
  END LOOP;
END $$;

COMMIT;
