-- Home Theatre AI: Neon (Lakebase Postgres 17+) Multi-Profile Schema
-- Project: home-theatre-ai (winter-scene-97280118)
-- Replaces Supabase completely — zero auth.users / auth.uid() / Supabase role dependencies.
-- Kept in parity with forward-only migrations 002–018 (017 & 018 pending prod apply).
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
  account_type TEXT NOT NULL DEFAULT 'household' CHECK (account_type IN ('google', 'household')),
  auth_provider TEXT NOT NULL DEFAULT 'local' CHECK (auth_provider IN ('google', 'local')),
  google_user_id TEXT UNIQUE,
  google_email TEXT,
  avatar_url TEXT,
  google_linked_at TIMESTAMPTZ,
  last_synced_at TIMESTAMPTZ,
  local_username TEXT,
  is_primary BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 100,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_profiles_no_guest_id CHECK (id !~* '^guest[-_]'),
  CONSTRAINT chk_profiles_no_email_for_non_google CHECK (
    COALESCE(account_type, 'household') = 'google' OR position('@' in id) = 0
  ),
  CONSTRAINT chk_profiles_local_username_fmt CHECK (
    local_username IS NULL
    OR (
      account_type = 'household'
      AND auth_provider = 'local'
      AND local_username ~ '^[a-z0-9_.-]{3,32}$'
      AND id = ('local_' || local_username)
    )
  ),
  CONSTRAINT chk_profiles_google_identity CHECK (
    account_type <> 'google'
    OR (
      google_user_id IS NOT NULL
      AND char_length(trim(google_user_id)) > 0
      AND auth_provider = 'google'
    )
  ),
  CONSTRAINT chk_profiles_google_email_pk CHECK (
    account_type <> 'google'
    OR (
      google_email IS NOT NULL
      AND google_email = lower(btrim(google_email))
      AND position('@' in google_email) > 1
      AND id = google_email
      AND auth_provider = 'google'
    )
  )
);

-- Ensure existing databases gain password_hash, token_version, and Google central account columns without destructive changes
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS password_updated_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 1;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'household';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS google_user_id TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS google_email TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS google_linked_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS local_username TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_token_version_pos') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_token_version_pos CHECK (token_version >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_account_type') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_account_type CHECK (account_type IN ('google', 'household'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_auth_provider') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_auth_provider CHECK (auth_provider IN ('google', 'local'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_no_guest_id') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_no_guest_id CHECK (id !~* '^guest[-_]');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_google_identity') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_google_identity CHECK (
      account_type <> 'google'
      OR (
        google_user_id IS NOT NULL
        AND char_length(trim(google_user_id)) > 0
        AND auth_provider = 'google'
      )
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_google_email_pk') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT chk_profiles_google_email_pk CHECK (
      account_type <> 'google'
      OR (
        google_email IS NOT NULL
        AND google_email = lower(btrim(google_email))
        AND position('@' in google_email) > 1
        AND id = google_email
        AND auth_provider = 'google'
      )
    );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_google_email_lower_uniq
  ON public.profiles (lower(google_email))
  WHERE google_email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_google_user_id
  ON public.profiles (google_user_id)
  WHERE google_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_google_email_lower
  ON public.profiles (lower(google_email))
  WHERE account_type = 'google' AND google_email IS NOT NULL AND char_length(trim(google_email)) > 0;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_local_username
  ON public.profiles (local_username)
  WHERE local_username IS NOT NULL;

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

-- Guardrail: enforce normalized lowercase Google email as immutable primary key
CREATE OR REPLACE FUNCTION public.enforce_immutable_google_identity()
RETURNS TRIGGER AS $$
DECLARE
  norm_email TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.account_type = 'google' OR NEW.auth_provider = 'google' OR NEW.google_email IS NOT NULL THEN
      norm_email := lower(btrim(COALESCE(NEW.google_email, '')));
      IF norm_email = '' OR position('@' in norm_email) <= 1 THEN
        RAISE EXCEPTION 'Google accounts require a valid normalized google_email as primary key'
          USING ERRCODE = '23514';
      END IF;
      NEW.google_email := norm_email;
      NEW.id := norm_email;
      NEW.account_type := 'google';
      NEW.auth_provider := 'google';
      NEW.password_hash := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.account_type = 'google' THEN
    norm_email := lower(btrim(COALESCE(OLD.google_email, '')));
    IF OLD.id <> norm_email AND norm_email <> '' AND NEW.id = norm_email THEN
      NEW.google_email := norm_email;
      NEW.account_type := 'google';
      NEW.auth_provider := 'google';
      NEW.password_hash := NULL;
      RETURN NEW;
    END IF;

    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.google_email IS DISTINCT FROM OLD.google_email
      OR NEW.account_type IS DISTINCT FROM 'google'
      OR NEW.auth_provider IS DISTINCT FROM 'google'
      OR NEW.password_hash IS NOT NULL THEN
      RAISE EXCEPTION 'Google account primary key (id) and email are immutable'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_profiles_immutable_google_identity ON public.profiles;
CREATE TRIGGER trg_profiles_immutable_google_identity
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_immutable_google_identity();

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
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  addon_key TEXT NOT NULL CHECK (char_length(trim(addon_key)) BETWEEN 1 AND 64),
  addon_label TEXT NOT NULL DEFAULT '',
  addon_value TEXT NOT NULL DEFAULT '',
  addon_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (profile_id, addon_key)
);

-- 3. Structured per-profile movie lists (likes, dislikes, ignored, watchlist, watched, recommendation notes)
CREATE TABLE IF NOT EXISTS public.profile_movie_lists (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  tmdb_id INT NOT NULL,
  media_type TEXT NOT NULL DEFAULT 'movie',
  list_type TEXT NOT NULL CHECK (list_type IN ('like', 'dislike', 'ignored', 'watchlist', 'watched', 'recommendation')),
  title TEXT NOT NULL DEFAULT '',
  rating SMALLINT CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  reason TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id, list_type)
);

-- 3b. Continue Watching (in-progress OTT launches synced centrally for Google accounts)
CREATE TABLE IF NOT EXISTS public.profile_in_progress (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  tmdb_id INT NOT NULL CHECK (tmdb_id > 0),
  platform TEXT NOT NULL DEFAULT 'OTT' CHECK (char_length(trim(platform)) BETWEEN 1 AND 64),
  launched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

-- 3c. Pending Share Inbox (unresolved social links saved centrally for Google accounts)
CREATE TABLE IF NOT EXISTS public.profile_pending_shares (
  id TEXT NOT NULL CHECK (char_length(trim(id)) BETWEEN 1 AND 64),
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  url TEXT NOT NULL CHECK (char_length(trim(url)) BETWEEN 1 AND 500),
  source_host TEXT NOT NULL DEFAULT 'social' CHECK (char_length(trim(source_host)) BETWEEN 1 AND 80),
  raw_text TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  extracted_candidate TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, id),
  UNIQUE (profile_id, url)
);

-- 3d. Central social-share history (migration 008; Google accounts only)
CREATE TABLE IF NOT EXISTS public.profile_share_history (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  url TEXT NOT NULL CHECK (char_length(trim(url)) BETWEEN 1 AND 500),
  source_host TEXT NOT NULL DEFAULT 'social' CHECK (char_length(trim(source_host)) BETWEEN 1 AND 80),
  tmdb_id INT NULL CHECK (tmdb_id IS NULL OR tmdb_id > 0),
  resolved_title TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT 'auto_added' CHECK (action IN ('auto_added', 'pending', 'removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profile_share_history_recent
  ON public.profile_share_history (profile_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_profile_share_history_tmdb
  ON public.profile_share_history (profile_id, tmdb_id)
  WHERE tmdb_id IS NOT NULL;

-- 4. Ranked per-profile recommendations snapshot (surface-scoped precomputed cache; migration 014 PK)
CREATE TABLE IF NOT EXISTS public.profile_recommendations (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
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
  rank INTEGER NOT NULL DEFAULT 0,
  is_stale BOOLEAN NOT NULL DEFAULT FALSE,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, surface, tmdb_id)
);

-- Non-destructive column additions for existing Neon databases
ALTER TABLE public.profile_recommendations ADD COLUMN IF NOT EXISTS surface TEXT NOT NULL DEFAULT 'home';
ALTER TABLE public.profile_recommendations ADD COLUMN IF NOT EXISTS model_scores JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.profile_recommendations ADD COLUMN IF NOT EXISTS rank INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.profile_recommendations ADD COLUMN IF NOT EXISTS is_stale BOOLEAN NOT NULL DEFAULT FALSE;

-- 5. Append-only event stream (ratings, likes, dislikes, watched, watchlist, launches, searches)
-- Per-profile client_event_id uniqueness (migration 014) prevents cross-tenant suppression oracles.
CREATE TABLE IF NOT EXISTS public.user_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'rate', 'like', 'unlike', 'dislike', 'undislike', 'watch', 'unwatch',
    'ignore', 'unignore', 'dismiss', 'watchlist_add', 'watchlist_remove', 'ott_launch',
    'search', 'skip', 'movie_open', 'profile_info_update'
  )),
  tmdb_id INT NOT NULL DEFAULT 0,
  media_type TEXT NOT NULL DEFAULT 'movie',
  value NUMERIC,
  meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  device_class TEXT NOT NULL DEFAULT 'web',
  client_event_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_user_events_profile_client_event
  ON public.user_events (profile_id, client_event_id)
  WHERE client_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_events_profile_type
  ON public.user_events (profile_id, event_type);

-- 6. Impressions log for recommendation evaluation (dwell-gated + idempotent)
CREATE TABLE IF NOT EXISTS public.impressions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  surface TEXT NOT NULL,
  position INT NOT NULL CHECK (position >= 0),
  tmdb_id INT NOT NULL,
  score NUMERIC,
  model_version TEXT NOT NULL DEFAULT 'stage0-v1',
  is_explore BOOLEAN NOT NULL DEFAULT FALSE,
  clicked BOOLEAN NOT NULL DEFAULT FALSE,
  dwell_ms INT NOT NULL DEFAULT 0 CHECK (dwell_ms >= 0),
  propensity DOUBLE PRECISION CHECK (propensity IS NULL OR (propensity > 0 AND propensity <= 1)),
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
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  previous_token_hash TEXT,
  rotated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'web',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_profile_sessions_profile
  ON public.profile_sessions (profile_id, revoked_at, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_profile_sessions_family
  ON public.profile_sessions (family_id);

CREATE INDEX IF NOT EXISTS idx_profile_sessions_prev_hash
  ON public.profile_sessions (previous_token_hash)
  WHERE previous_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_profile_sessions_expires
  ON public.profile_sessions (expires_at);

-- 6c. Single-use CSPRNG pairing codes for phone remote -> rmt+jwt
CREATE TABLE IF NOT EXISTS public.pairing_codes (
  code_hash TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  created_by_jti TEXT NOT NULL DEFAULT '',
  consumed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_profile_expires
  ON public.pairing_codes (profile_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_pairing_codes_expires
  ON public.pairing_codes (expires_at);

-- 7. Per-profile personalization model state (versioned JSONB, zero pickle)
CREATE TABLE IF NOT EXISTS public.profile_model_state (
  profile_id TEXT PRIMARY KEY REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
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
  dims INT NOT NULL DEFAULT 768 CHECK (dims = 768),
  content_hash TEXT NOT NULL,
  embedding halfvec(768) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9. Custom user-added movie items per profile
CREATE TABLE IF NOT EXISTS public.custom_items (
  tmdb_id INT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT 'primary' REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

-- 10. Normalized ratings table (fast CRUD + reviews, kept in sync with user_events by FastAPI)
CREATE TABLE IF NOT EXISTS public.profile_ratings (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE CASCADE,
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
  year SMALLINT CHECK (year IS NULL OR (year BETWEEN 1880 AND 2100)),
  original_language TEXT NOT NULL DEFAULT '',
  lang_code TEXT NOT NULL DEFAULT '',
  genres TEXT[] NOT NULL DEFAULT '{}'::text[],
  moods TEXT[] NOT NULL DEFAULT '{}'::text[],
  platforms TEXT[] NOT NULL DEFAULT '{}'::text[],
  director TEXT NOT NULL DEFAULT '',
  vote_average NUMERIC(4,2),
  vote_count INT NOT NULL DEFAULT 0 CHECK (vote_count >= 0),
  poster_path TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_dubbed BOOLEAN NOT NULL DEFAULT FALSE,
  audio_languages TEXT[] NOT NULL DEFAULT '{}'::text[],
  collection_id INTEGER,
  collection_name TEXT,
  ott_first_seen_at TIMESTAMPTZ,
  is_ott_available BOOLEAN NOT NULL DEFAULT TRUE,
  search_tsv tsvector,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.catalog_movies_search_tsv_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_tsv :=
    setweight(to_tsvector('simple', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.metadata->>'original_title', '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.director, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(array_to_string(NEW.genres, ' '), '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(array_to_string(NEW.moods, ' '), '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.metadata->>'cast', '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.metadata->>'keywords', '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.metadata->>'overview', '')), 'C');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_catalog_movies_search_tsv ON public.catalog_movies;
CREATE TRIGGER trg_catalog_movies_search_tsv
  BEFORE INSERT OR UPDATE ON public.catalog_movies
  FOR EACH ROW EXECUTE FUNCTION public.catalog_movies_search_tsv_update();

CREATE INDEX IF NOT EXISTS idx_catalog_movies_search_tsv
  ON public.catalog_movies USING gin (search_tsv);

CREATE INDEX IF NOT EXISTS idx_catalog_movies_year_lang
  ON public.catalog_movies (lang_code, year DESC, vote_average DESC)
  WHERE year >= 2000;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_collection_id
  ON public.catalog_movies (collection_id)
  WHERE collection_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_ott_freshness
  ON public.catalog_movies (lang_code, is_ott_available, ott_first_seen_at DESC NULLS LAST);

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

DROP TRIGGER IF EXISTS trg_profile_in_progress_updated_at ON public.profile_in_progress;
CREATE TRIGGER trg_profile_in_progress_updated_at
  BEFORE UPDATE ON public.profile_in_progress
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_profile_pending_shares_updated_at ON public.profile_pending_shares;
CREATE TRIGGER trg_profile_pending_shares_updated_at
  BEFORE UPDATE ON public.profile_pending_shares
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

-- Summary & ratings views (always ordered with Anjani first; never exposes password_hash)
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
  p.password_updated_at,
  (p.password_hash IS NOT NULL AND p.password_hash <> '') AS has_password,
  p.account_type,
  p.auth_provider,
  p.google_user_id,
  p.google_email,
  p.avatar_url,
  p.google_linked_at,
  p.last_synced_at,
  (SELECT count(*) FROM public.profile_in_progress ip WHERE ip.profile_id = p.id) AS in_progress_count,
  (SELECT count(*) FROM public.profile_pending_shares ps WHERE ps.profile_id = p.id) AS pending_shares_count
FROM public.profiles p
ORDER BY p.is_primary DESC, p.sort_order ASC, p.created_at ASC;

-- Indexes for fast profile lookups, rating sorts, and catalog search
CREATE INDEX IF NOT EXISTS idx_profiles_order ON public.profiles (is_primary DESC, sort_order ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_profiles_account_type ON public.profiles (account_type, last_synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_ratings_profile_stars ON public.profile_ratings (profile_id, stars DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_movie_lists_type ON public.profile_movie_lists (profile_id, list_type, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_in_progress_recent ON public.profile_in_progress (profile_id, launched_at DESC);
CREATE INDEX IF NOT EXISTS idx_profile_pending_shares_recent ON public.profile_pending_shares (profile_id, created_at DESC);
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
  attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_window
  ON public.auth_rate_limits (window_start);

-- Recommended least-privilege & RLS hardening (run manually after provisioning a dedicated app role):
--   CREATE ROLE ht_app LOGIN PASSWORD '<generated-secret>' NOINHERIT;
--   REVOKE ALL ON SCHEMA public FROM PUBLIC;
--   REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
--   GRANT USAGE ON SCHEMA public TO ht_app;
--   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ht_app;
--   ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ht_app;
--   -- Periodic cleanup job (daily cron):
--   DELETE FROM public.profile_sessions WHERE expires_at < now() OR (revoked_at IS NOT NULL AND revoked_at < now() - INTERVAL '7 days');
--   DELETE FROM public.pairing_codes WHERE expires_at < now() - INTERVAL '1 hour' OR consumed_at IS NOT NULL;
--   DELETE FROM public.auth_rate_limits WHERE window_start < now() - INTERVAL '1 day';

-- Shared L2 metadata cache for cross-platform social Reel/post resolution (metadata only, zero PII/images)
CREATE TABLE IF NOT EXISTS public.shared_link_cache (
  canonical_key TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  mode TEXT NOT NULL,
  source TEXT NOT NULL,
  extracted_text TEXT NOT NULL DEFAULT '',
  og_json JSONB,
  oembed_json JSONB,
  vision_json JSONB,
  tmdb_suggestions JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason TEXT NOT NULL DEFAULT '',
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shared_link_cache_expires_at
  ON public.shared_link_cache (expires_at);

-- 13. Distributed LLM quota/cooldown state (Tier 2 behind Redis/Upstash; migration 014)
CREATE TABLE IF NOT EXISTS public.llm_distributed_state (
  state_key   TEXT PRIMARY KEY,
  counter_val BIGINT NOT NULL DEFAULT 0,
  meta_json   JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at  TIMESTAMPTZ NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_llm_distributed_state_expires_at
  ON public.llm_distributed_state (expires_at);

-- 14. Forward-only migration ledger (owner-only; migration 015)
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version    TEXT PRIMARY KEY,
  filename   TEXT NOT NULL,
  sha256     TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 15. Append-only user-data recovery audit log (owner-only, NO FK cascade; migrations 015 + 018)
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

-- Guard Google accounts against accidental ON DELETE CASCADE wipe (migrations 015 + 018)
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

DROP TRIGGER IF EXISTS trg_guard_google_profile_delete ON public.profiles;
CREATE TRIGGER trg_guard_google_profile_delete
  BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.ht_guard_google_profile_delete();

-- 16. Daily TTL janitor for L2 ephemeral state tables (migrations 016 + 018)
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

-- 17. Multimodal visual embedding index (pgvector halfvec(768), RLS enforced; migration 017)
CREATE TABLE IF NOT EXISTS public.catalog_visual_embeddings (
  id BIGSERIAL PRIMARY KEY,
  tmdb_id INTEGER NOT NULL,
  asset_kind TEXT NOT NULL CHECK (asset_kind IN ('poster', 'backdrop', 'still')),
  asset_hash TEXT NOT NULL UNIQUE,
  image_url TEXT NOT NULL,
  embedding halfvec(768) NOT NULL,
  model_version TEXT NOT NULL DEFAULT 'gemini-embedding-2',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_catalog_visual_embeddings_tmdb_id
  ON public.catalog_visual_embeddings (tmdb_id);

CREATE INDEX IF NOT EXISTS idx_catalog_visual_embeddings_model
  ON public.catalog_visual_embeddings (model_version, asset_kind);

ALTER TABLE public.catalog_visual_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.catalog_visual_embeddings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS catalog_visual_embeddings_read ON public.catalog_visual_embeddings;
CREATE POLICY catalog_visual_embeddings_read
  ON public.catalog_visual_embeddings
  FOR SELECT
  USING (true);

DROP POLICY IF EXISTS catalog_visual_embeddings_write_owner ON public.catalog_visual_embeddings;
CREATE POLICY catalog_visual_embeddings_write_owner
  ON public.catalog_visual_embeddings
  FOR ALL
  TO CURRENT_USER
  USING (true)
  WITH CHECK (true);
