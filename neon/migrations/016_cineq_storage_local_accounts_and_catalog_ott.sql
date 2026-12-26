-- Migration 016: Cross-browser local accounts (@username), custom username preservation,
-- catalog OTT freshness & TMDB franchise columns, and ephemeral L2 cache janitor.
-- Strictly additive, forward-only, and idempotent.

BEGIN;

-- 1. Cross-browser @username local accounts on public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS local_username TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_profiles_local_username_fmt'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_local_username_fmt
      CHECK (
        local_username IS NULL
        OR (
          account_type = 'household'
          AND auth_provider = 'local'
          AND local_username ~ '^[a-z0-9_.-]{3,32}$'
          AND id = ('local_' || local_username)
        )
      )
      NOT VALID;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_local_username
  ON public.profiles (local_username)
  WHERE local_username IS NOT NULL;

-- 2. Catalog franchise & OTT arrival tracking on public.catalog_movies
ALTER TABLE public.catalog_movies
  ADD COLUMN IF NOT EXISTS collection_id INTEGER,
  ADD COLUMN IF NOT EXISTS collection_name TEXT,
  ADD COLUMN IF NOT EXISTS ott_first_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_ott_available BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_collection_id
  ON public.catalog_movies (collection_id)
  WHERE collection_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_ott_freshness
  ON public.catalog_movies (lang_code, is_ott_available, ott_first_seen_at DESC NULLS LAST);

-- 3. Daily TTL janitor keeping Neon L2 ephemeral state tables compact (<5 MB)
CREATE OR REPLACE FUNCTION public.ht_prune_expired_ephemeral_state()
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  v_llm BIGINT := 0;
  v_link BIGINT := 0;
  v_pair BIGINT := 0;
  v_rate BIGINT := 0;
BEGIN
  DELETE FROM public.llm_distributed_state WHERE expires_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_llm = ROW_COUNT;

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
