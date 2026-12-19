-- Home Theatre AI: Single-Profile Personalized RecSys Schema (pgvector exact scan)
-- Apply ONLY to a dedicated Home Theatre AI Supabase project.
-- Do NOT run against unrelated projects.
--
-- Exact scan only while K < 10,000 movies: intentionally NO HNSW index.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS public.profiles (
  id TEXT PRIMARY KEY DEFAULT 'primary',
  owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL DEFAULT 'My Profile',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'rate', 'like', 'unlike', 'watch', 'unwatch', 'ignore', 'unignore',
    'watchlist_add', 'watchlist_remove', 'ott_launch', 'search', 'skip'
  )),
  tmdb_id INT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'movie',
  value NUMERIC,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  device_class TEXT NOT NULL DEFAULT 'web',
  client_event_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.impressions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  surface TEXT NOT NULL,
  position INT NOT NULL,
  tmdb_id INT NOT NULL,
  score NUMERIC,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  is_explore BOOLEAN NOT NULL DEFAULT FALSE,
  clicked BOOLEAN NOT NULL DEFAULT FALSE,
  shown_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.profile_model_state (
  profile_id TEXT PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  ridge_w JSONB NOT NULL DEFAULT '[]'::jsonb,
  linucb_a JSONB NOT NULL DEFAULT '[]'::jsonb,
  linucb_b JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.catalog_embeddings (
  tmdb_id INT PRIMARY KEY,
  provider TEXT NOT NULL,
  dims INT NOT NULL DEFAULT 768,
  content_hash TEXT NOT NULL,
  embedding halfvec(768) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.custom_items (
  tmdb_id INT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

-- Seed the single active profile (owner_id attached by authenticated client on first sign-in).
INSERT INTO public.profiles (id, display_name)
VALUES ('primary', 'My Profile')
ON CONFLICT (id) DO NOTHING;

-- Owner-scoped Row Level Security on ALL 6 tables (zero open write-all policies).
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.impressions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profile_model_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY profiles_owner_select ON public.profiles
  FOR SELECT USING (auth.uid() = owner_id);
CREATE POLICY profiles_owner_update ON public.profiles
  FOR UPDATE USING (auth.uid() = owner_id) WITH CHECK (auth.uid() = owner_id);
CREATE POLICY profiles_owner_insert ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = owner_id);

CREATE POLICY user_events_owner_all ON public.user_events
  FOR ALL USING (auth.uid() = owner_id) WITH CHECK (auth.uid() = owner_id);

CREATE POLICY impressions_owner_all ON public.impressions
  FOR ALL USING (auth.uid() = owner_id) WITH CHECK (auth.uid() = owner_id);

CREATE POLICY profile_model_state_owner_all ON public.profile_model_state
  FOR ALL USING (auth.uid() = owner_id) WITH CHECK (auth.uid() = owner_id);

CREATE POLICY catalog_embeddings_read_auth ON public.catalog_embeddings
  FOR SELECT USING (auth.role() IN ('authenticated', 'service_role'));

CREATE POLICY custom_items_owner_all ON public.custom_items
  FOR ALL USING (auth.uid() = owner_id) WITH CHECK (auth.uid() = owner_id);

CREATE INDEX IF NOT EXISTS idx_user_events_profile_time ON public.user_events (profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_impressions_profile_time ON public.impressions (profile_id, shown_at DESC);
