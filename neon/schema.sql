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
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ensure existing databases gain password_hash without destructive changes
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS password_hash TEXT;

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
INSERT INTO public.profiles (id, display_name, avatar_initials, avatar_color, password_hash, is_primary, sort_order)
VALUES (
  'primary',
  'Anjani',
  'A',
  '#e66c49',
  'pbkdf2_sha256$100000$c3a7efc3cc471d914b693d79554ef2a0$1c0cd65a52d2b5d1c50d006bcbdff6e49584d5e090cf0cdda358294f793918ec',
  TRUE,
  0
)
ON CONFLICT (id) DO UPDATE
SET display_name = EXCLUDED.display_name,
    avatar_initials = EXCLUDED.avatar_initials,
    password_hash = COALESCE(public.profiles.password_hash, EXCLUDED.password_hash),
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

-- 4. Ranked per-profile recommendations snapshot
CREATE TABLE IF NOT EXISTS public.profile_recommendations (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tmdb_id INT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'movie',
  title TEXT NOT NULL DEFAULT '',
  score NUMERIC NOT NULL DEFAULT 0,
  match_pct SMALLINT CHECK (match_pct IS NULL OR (match_pct BETWEEN 0 AND 100)),
  reason TEXT NOT NULL DEFAULT '',
  anchor_tmdb_id INT,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

-- 5. Append-only event stream (ratings, likes, dislikes, watched, watchlist, launches, searches)
CREATE TABLE IF NOT EXISTS public.user_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'rate', 'like', 'unlike', 'dislike', 'undislike', 'watch', 'unwatch',
    'ignore', 'unignore', 'watchlist_add', 'watchlist_remove', 'ott_launch',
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

-- 6. Impressions log for recommendation evaluation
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
  shown_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 7. Per-profile personalization model state
CREATE TABLE IF NOT EXISTS public.profile_model_state (
  profile_id TEXT PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  ridge_w JSONB NOT NULL DEFAULT '[]'::jsonb,
  linucb_a JSONB NOT NULL DEFAULT '[]'::jsonb,
  linucb_b JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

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
  (SELECT count(*) FROM public.profile_addons a WHERE a.profile_id = p.id) AS addons_count
FROM public.profiles p
ORDER BY p.is_primary DESC, p.sort_order ASC, p.created_at ASC;

-- Indexes for fast profile lookups, rating sorts, and catalog search
CREATE INDEX IF NOT EXISTS idx_profiles_order ON public.profiles (is_primary DESC, sort_order ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_profile_ratings_profile_stars ON public.profile_ratings (profile_id, stars DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_movie_lists_type ON public.profile_movie_lists (profile_id, list_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_recs_score ON public.profile_recommendations (profile_id, score DESC);
CREATE INDEX IF NOT EXISTS idx_profile_addons_profile ON public.profile_addons (profile_id, addon_key);
CREATE INDEX IF NOT EXISTS idx_user_events_profile_time ON public.user_events (profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_impressions_profile_time ON public.impressions (profile_id, shown_at DESC);
CREATE INDEX IF NOT EXISTS idx_catalog_movies_lang ON public.catalog_movies (lang_code, vote_average DESC);
CREATE INDEX IF NOT EXISTS idx_catalog_movies_title_lower ON public.catalog_movies (lower(title));
