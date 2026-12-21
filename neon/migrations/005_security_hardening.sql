-- Migration 005: Security hardening, missing auth/cleanup indexes, CHECK constraints & v_profile_summary.has_password
-- Safe, idempotent migration for Neon Lakebase Postgres 17.
-- Never exposes password_hash in views or API responses.

-- 1. Missing indexes for refresh rotation (previous_token_hash), session cleanup, and pairing code cleanup
CREATE INDEX IF NOT EXISTS idx_profile_sessions_profile
  ON public.profile_sessions (profile_id, revoked_at, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_profile_sessions_family
  ON public.profile_sessions (family_id);

CREATE INDEX IF NOT EXISTS idx_profile_sessions_prev_hash
  ON public.profile_sessions (previous_token_hash)
  WHERE previous_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profile_sessions_expires
  ON public.profile_sessions (expires_at);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_profile_expires
  ON public.pairing_codes (profile_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_expires
  ON public.pairing_codes (expires_at);

-- 2. Non-destructive CHECK constraints (NOT VALID skips locking/failing legacy rows; validate after audit)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_token_version_pos') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_token_version_pos CHECK (token_version >= 1) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_auth_rate_limits_count_nonneg') THEN
    ALTER TABLE public.auth_rate_limits
      ADD CONSTRAINT chk_auth_rate_limits_count_nonneg CHECK (attempt_count >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_impressions_dwell_nonneg') THEN
    ALTER TABLE public.impressions
      ADD CONSTRAINT chk_impressions_dwell_nonneg CHECK (dwell_ms >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_impressions_pos_nonneg') THEN
    ALTER TABLE public.impressions
      ADD CONSTRAINT chk_impressions_pos_nonneg CHECK (position >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_catalog_embeddings_dims_768') THEN
    ALTER TABLE public.catalog_embeddings
      ADD CONSTRAINT chk_catalog_embeddings_dims_768 CHECK (dims = 768) NOT VALID;
  END IF;
END $$;

-- 3. Ensure v_profile_summary returns has_password boolean (never password_hash)
CREATE OR REPLACE VIEW public.v_profile_summary AS
SELECT
  p.id,
  p.display_name,
  p.avatar_initials,
  p.avatar_color,
  p.bio,
  p.favorite_genres,
  p.preferred_languages,
  p.preferred_platforms,
  p.notes,
  p.custom_data,
  p.is_primary,
  p.sort_order,
  p.created_at,
  p.updated_at,
  (SELECT count(*) FROM public.profile_ratings r WHERE r.profile_id = p.id) AS ratings_count,
  (SELECT count(*) FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'like') AS likes_count,
  (
    SELECT count(*) FROM (
      SELECT l.tmdb_id FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'dislike'
      UNION
      SELECT r.tmdb_id FROM public.profile_ratings r WHERE r.profile_id = p.id AND r.stars <= 2
    ) d
  ) AS dislikes_count,
  (SELECT count(*) FROM public.profile_recommendations rec WHERE rec.profile_id = p.id) AS recommendations_count,
  (SELECT count(*) FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'watchlist') AS watchlist_count,
  (SELECT count(*) FROM public.profile_movie_lists l WHERE l.profile_id = p.id AND l.list_type = 'watched') AS watched_count,
  (SELECT count(*) FROM public.profile_addons a WHERE a.profile_id = p.id) AS addons_count,
  p.password_updated_at,
  (p.password_hash IS NOT NULL AND p.password_hash <> '') AS has_password
FROM public.profiles p
ORDER BY p.is_primary DESC, p.sort_order ASC, p.created_at ASC;

-- Recommended manual follow-ups:
--   ALTER TABLE public.profiles VALIDATE CONSTRAINT chk_profiles_token_version_pos;
--   ALTER TABLE public.auth_rate_limits VALIDATE CONSTRAINT chk_auth_rate_limits_count_nonneg;
--   ALTER TABLE public.impressions VALIDATE CONSTRAINT chk_impressions_dwell_nonneg;
--   ALTER TABLE public.impressions VALIDATE CONSTRAINT chk_impressions_pos_nonneg;
--   ALTER TABLE public.catalog_embeddings VALIDATE CONSTRAINT chk_catalog_embeddings_dims_768;
--   -- Periodic cleanup:
--   DELETE FROM public.profile_sessions WHERE expires_at < now() OR (revoked_at IS NOT NULL AND revoked_at < now() - INTERVAL '7 days');
--   DELETE FROM public.pairing_codes WHERE expires_at < now() - INTERVAL '1 hour' OR consumed_at IS NOT NULL;
--   DELETE FROM public.auth_rate_limits WHERE window_start < now() - INTERVAL '1 day';
--   -- Least-privilege app role: see bottom of neon/schema.sql.
