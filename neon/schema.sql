-- Home Theatre AI: Neon (Lakebase Postgres 17) Multi-Profile Schema
-- Project: home-theatre-ai (winter-scene-97280118)
-- Replaces Supabase completely — zero auth.users / auth.uid() / Supabase role dependencies.
--
-- Exact scan only while K < 10,000 movies: intentionally NO HNSW index.

CREATE EXTENSION IF NOT EXISTS vector;

-- Shared trigger helper for updated_at timestamps
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. Profiles (Netflix-style multi-user accounts; "Anjani" is always seeded first as 'primary')
CREATE TABLE IF NOT EXISTS public.profiles (
  id TEXT PRIMARY KEY DEFAULT ('prof_' || replace(gen_random_uuid()::text, '-', '')),
  display_name TEXT NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 60),
  avatar_initials TEXT NOT NULL DEFAULT 'U' CHECK (char_length(avatar_initials) BETWEEN 1 AND 4),
  avatar_color TEXT NOT NULL DEFAULT '#e66c49',
  bio TEXT NOT NULL DEFAULT '',
  favorite_genres TEXT[] NOT NULL DEFAULT '{}'::text[],
  preferred_languages TEXT[] NOT NULL DEFAULT ARRAY['te', 'hi', 'en']::text[],
  preferred_platforms TEXT[] NOT NULL DEFAULT '{}'::text[],
  notes TEXT NOT NULL DEFAULT '',
  custom_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  password_hash TEXT,
  password_updated_at TIMESTAMPTZ,
  token_version INT NOT NULL DEFAULT 1,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ensure existing databases gain password_hash and token_version without destructive changes
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;

-- Guardrail: enforce unique primary profile at the database level
CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_single_primary
  ON public.profiles (is_primary)
  WHERE is_primary = TRUE;

-- Guardrail: block deleting the primary profile ("Anjani") even via direct SQL
CREATE OR REPLACE FUNCTION public.prevent_primary_delete()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.is_primary = TRUE THEN
    RAISE EXCEPTION 'Cannot delete primary profile (%)', OLD.display_name
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_profiles_prevent_primary_delete ON public.profiles;
CREATE TRIGGER trg_profiles_prevent_primary_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_primary_delete();

-- Seed first profile: Anjani (always kept first with sort_order = 0, is_primary = true)
-- Zero default password hashes are committed in source; set via PUT /api/v1/profiles/primary/password.
INSERT INTO public.profiles (id, display_name, avatar_initials, avatar_color, password_hash, is_primary, sort_order)
VALUES (
  'primary',
  'Anjani',
  'A',
  '#e66c49',
  NULL,
  TRUE,
  0
)
ON CONFLICT (id) DO UPDATE
SET display_name = EXCLUDED.display_name,
    avatar_initials = EXCLUDED.avatar_initials,
    is_primary = TRUE,
    sort_order = 0,
    updated_at = now();

-- 2. User-stored add-on information (flexible key/value store per profile)
CREATE TABLE IF NOT EXISTS public.profile_addons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  addon_key TEXT NOT NULL CHECK (char_length(trim(addon_key)) BETWEEN 1 AND 64),
  addon_label TEXT NOT NULL DEFAULT '',
  addon_value TEXT NOT NULL DEFAULT '',
  addon_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (profile_id, addon_key)
);

-- 3. Structured per-profile movie lists (likes, dislikes, watchlist, watched, recommendation notes)
CREATE TABLE IF NOT EXISTS public.profile_movie_lists (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tmdb_id INT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'movie',
  list_type TEXT NOT NULL CHECK (list_type IN ('like', 'dislike', 'watchlist', 'watched', 'recommendation')),
  title TEXT NOT NULL DEFAULT '',
  rating SMALLINT CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id, list_type)
);

-- 4. Ranked per-profile recommendations snapshot (surface-scoped precomputed cache)
CREATE TABLE IF NOT EXISTS public.profile_recommendations (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tmdb_id INT NOT NULL,
  surface TEXT NOT NULL DEFAULT 'home',
  media_type TEXT NOT NULL DEFAULT 'movie',
  title TEXT NOT NULL DEFAULT '',
  score NUMERIC NOT NULL DEFAULT 0,
  match_pct SMALLINT CHECK (match_pct IS NULL OR (match_pct BETWEEN 0 AND 100)),
  reason TEXT NOT NULL DEFAULT '',
  anchor_tmdb_id INT,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  model_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_stale BOOLEAN NOT NULL DEFAULT FALSE,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

-- Non-destructive column additions for existing Neon databases
ALTER TABLE public.profile_recommendations ADD COLUMN IF NOT EXISTS surface TEXT NOT NULL DEFAULT 'home';
ALTER TABLE public.profile_recommendations ADD COLUMN IF NOT EXISTS model_scores JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.profile_recommendations ADD COLUMN IF NOT EXISTS is_stale BOOLEAN NOT NULL DEFAULT FALSE;

-- 5. Append-only event stream (ratings, likes, dislikes, watched, watchlist, launches, searches)
CREATE TABLE IF NOT EXISTS public.user_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'rate', 'like', 'unlike', 'dislike', 'undislike', 'watch', 'unwatch',
    'ignore', 'unignore', 'dismiss', 'watchlist_add', 'watchlist_remove', 'ott_launch',
    'search', 'skip', 'profile_info_update'
  )),
  tmdb_id INT NOT NULL DEFAULT 0,
  media_type TEXT NOT NULL DEFAULT 'movie',
  value NUMERIC,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  device_class TEXT NOT NULL DEFAULT 'web',
  client_event_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. Impressions log for recommendation evaluation (dwell-gated + idempotent)
CREATE TABLE IF NOT EXISTS public.impressions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON DELETE CASCADE,
  surface TEXT NOT NULL,
  position INT NOT NULL,
  tmdb_id INT NOT NULL,
  score NUMERIC,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  is_explore BOOLEAN NOT NULL DEFAULT FALSE,
  clicked BOOLEAN NOT NULL DEFAULT FALSE,
  dwell_ms INT NOT NULL DEFAULT 0,
  client_impression_id TEXT,
  shown_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_impressions_profile_client_id
  ON public.impressions (profile_id, client_impression_id)
  WHERE client_impression_id IS NOT NULL;

-- 6b. Refresh token sessions (family-based rotation + replay revocation)
CREATE TABLE IF NOT EXISTS public.profile_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id UUID NOT NULL,
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  previous_token_hash TEXT,
  rotated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'web',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6c. Single-use CSPRNG pairing codes for phone remote -> rmt+jwt
CREATE TABLE IF NOT EXISTS public.pairing_codes (
  code_hash TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_by_jti TEXT NOT NULL DEFAULT '',
  consumed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Per-profile personalization model state (versioned JSONB, zero pickle)
CREATE TABLE IF NOT EXISTS public.profile_model_state (
  profile_id TEXT PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  ridge_w JSONB NOT NULL DEFAULT '[]'::jsonb,
  linucb_a JSONB NOT NULL DEFAULT '[]'::jsonb,
  linucb_b JSONB NOT NULL DEFAULT '[]'::jsonb,
  event_count INT NOT NULL DEFAULT 0,
  state_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  trained_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.profile_model_state ADD COLUMN IF NOT EXISTS event_count INT NOT NULL DEFAULT 0;
ALTER TABLE public.profile_model_state ADD COLUMN IF NOT EXISTS state_meta JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.profile_model_state ADD COLUMN IF NOT EXISTS trained_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 7b. Model registry for champion/challenger versioning and offline metric rollback
CREATE TABLE IF NOT EXISTS public.model_registry (
  model_version TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'challenger' CHECK (status IN ('champion', 'challenger', 'archived', 'rolled_back')),
  ctr NUMERIC,
  ndcg_at_10 NUMERIC,
  impressions_count INT NOT NULL DEFAULT 0,
  promoted_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enforce strictly one active champion model version at the database level
CREATE UNIQUE INDEX IF NOT EXISTS uq_model_registry_single_champion
  ON public.model_registry (status)
  WHERE status = 'champion';

INSERT INTO public.model_registry (model_version, status, notes, promoted_at)
VALUES
  ('recsys-v2-multi', 'champion', 'Default multi-model CPU ensemble champion', now()),
  ('stage0-v1', 'archived', 'Fast Stage 0 fallback baseline', NULL)
ON CONFLICT (model_version) DO NOTHING;

-- 8. Shared catalog embeddings (exact scan only while K < 10,000)
CREATE TABLE IF NOT EXISTS public.catalog_embeddings (
  tmdb_id INT PRIMARY KEY,
  provider TEXT NOT NULL,
  dims INT NOT NULL DEFAULT 768,
  content_hash TEXT NOT NULL,
  embedding halfvec(768) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9. Custom user-added movie items per profile
CREATE TABLE IF NOT EXISTS public.custom_items (
  tmdb_id INT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON DELETE CASCADE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

-- 10. Normalized ratings table (fast CRUD + reviews, kept in sync with user_events by FastAPI)
CREATE TABLE IF NOT EXISTS public.profile_ratings (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tmdb_id INT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'movie',
  title TEXT NOT NULL DEFAULT '',
  stars SMALLINT NOT NULL CHECK (stars BETWEEN 1 AND 5),
  review TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'app',
  rated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

-- 11. Server-side catalog metadata table (optional enrichment & /catalog/search)
CREATE TABLE IF NOT EXISTS public.catalog_movies (
  tmdb_id INT PRIMARY KEY,
  title TEXT NOT NULL,
  year SMALLINT,
  original_language TEXT NOT NULL DEFAULT '',
  lang_code TEXT NOT NULL DEFAULT '',
  genres TEXT[] NOT NULL DEFAULT '{}'::text[],
  moods TEXT[] NOT NULL DEFAULT '{}'::text[],
  platforms TEXT[] NOT NULL DEFAULT '{}'::text[],
  director TEXT NOT NULL DEFAULT '',
  vote_average NUMERIC(4,2),
  vote_count INT NOT NULL DEFAULT 0,
  poster_path TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Triggers for updated_at maintenance
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profile_addons_updated_at ON public.profile_addons;
CREATE TRIGGER trg_profile_addons_updated_at
  BEFORE UPDATE ON public.profile_addons
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profile_movie_lists_updated_at ON public.profile_movie_lists;
CREATE TRIGGER trg_profile_movie_lists_updated_at
  BEFORE UPDATE ON public.profile_movie_lists
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profile_model_state_updated_at ON public.profile_model_state;
CREATE TRIGGER trg_profile_model_state_updated_at
  BEFORE UPDATE ON public.profile_model_state
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profile_ratings_updated_at ON public.profile_ratings;
CREATE TRIGGER trg_profile_ratings_updated_at
  BEFORE UPDATE ON public.profile_ratings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_catalog_movies_updated_at ON public.catalog_movies;
CREATE TRIGGER trg_catalog_movies_updated_at
  BEFORE UPDATE ON public.catalog_movies
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Summary & ratings views (always ordered with Anjani first)
CREATE OR REPLACE VIEW public.v_profile_ratings AS
SELECT
  profile_id,
  tmdb_id,
  media_type,
  title,
  stars,
  review,
  source,
  rated_at,
  updated_at
FROM public.profile_ratings
ORDER BY profile_id, stars DESC, updated_at DESC;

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
  p.password_updated_at
FROM public.profiles p
ORDER BY p.is_primary DESC, p.sort_order ASC, p.created_at ASC;

-- Indexes for fast profile lookups, rating sorts, and catalog search
CREATE INDEX IF NOT EXISTS idx_profiles_order ON public.profiles (is_primary DESC, sort_order ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_profile_ratings_profile_stars ON public.profile_ratings (profile_id, stars DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_movie_lists_type ON public.profile_movie_lists (profile_id, list_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_recs_score ON public.profile_recommendations (profile_id, score DESC);
CREATE INDEX IF NOT EXISTS idx_profile_recs_surface_fresh ON public.profile_recommendations (profile_id, surface, is_stale, score DESC);
CREATE INDEX IF NOT EXISTS idx_profile_addons_profile ON public.profile_addons (profile_id, addon_key);
CREATE INDEX IF NOT EXISTS idx_user_events_profile_time ON public.user_events (profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_impressions_profile_time ON public.impressions (profile_id, shown_at DESC);
CREATE INDEX IF NOT EXISTS idx_impressions_model_version ON public.impressions (model_version, surface, shown_at DESC);
CREATE INDEX IF NOT EXISTS idx_catalog_movies_lang ON public.catalog_movies (lang_code, vote_average DESC);
CREATE INDEX IF NOT EXISTS idx_catalog_movies_title_lower ON public.catalog_movies (lower(title));

-- 12. Persistent auth rate-limit buckets (for multi-worker deployments)
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  attempt_count INT NOT NULL DEFAULT 0,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_window
  ON public.auth_rate_limits (window_start);
