-- 007_google_central_vs_local_guest.sql
-- Central Neon persistence for Google-authenticated accounts vs. device-local-only Guest accounts.
--
-- Design guarantees:
-- 1. Google accounts are first-class rows in public.profiles anchored to `google_user_id`
--    with `account_type = 'google'` and `auth_provider = 'google'`.
-- 2. Guest accounts are strictly device-local (browser localStorage) and are blocked at the
--    database level via CHECK constraints (`account_type IN ('google', 'household')` and
--    `id !~* '^guest[-_]'`).
-- 3. Full cross-device Google state is normalized across:
--      - public.profiles (identity, preferences, last_synced_at)
--      - public.profile_ratings (1-5 star ratings & timestamps)
--      - public.profile_movie_lists (like, dislike, ignored, watchlist, watched, recommendation)
--      - public.profile_in_progress (Continue Watching OTT launches)
--      - public.profile_pending_shares (Unresolved social share inbox links)
--      - public.custom_items & public.profile_addons
--      - public.user_events & public.impressions

-- 1. Extend public.profiles with Google identity & central storage guardrails
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS google_user_id TEXT,
  ADD COLUMN IF NOT EXISTS google_email TEXT,
  ADD COLUMN IF NOT EXISTS google_linked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS account_type TEXT NOT NULL DEFAULT 'household',
  ADD COLUMN IF NOT EXISTS auth_provider TEXT NOT NULL DEFAULT 'local',
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMPTZ;

-- Backfill existing Google-linked profiles safely before adding constraints
UPDATE public.profiles
SET account_type = 'google',
    auth_provider = 'google'
WHERE google_user_id IS NOT NULL
  AND char_length(trim(google_user_id)) > 0
  AND (account_type <> 'google' OR auth_provider <> 'google');

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_account_type') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_account_type
      CHECK (account_type IN ('google', 'household'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_auth_provider') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_auth_provider
      CHECK (auth_provider IN ('google', 'local'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_no_guest_id') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_no_guest_id
      CHECK (id !~* '^guest[-_]');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_profiles_google_identity') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT chk_profiles_google_identity
      CHECK (
        account_type <> 'google'
        OR (
          google_user_id IS NOT NULL
          AND char_length(trim(google_user_id)) > 0
          AND auth_provider = 'google'
        )
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_google_user_id
  ON public.profiles (google_user_id)
  WHERE google_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_profiles_google_email_lower
  ON public.profiles (lower(google_email))
  WHERE account_type = 'google' AND google_email IS NOT NULL AND char_length(trim(google_email)) > 0;

CREATE INDEX IF NOT EXISTS idx_profiles_account_type
  ON public.profiles (account_type, last_synced_at DESC);

-- 2. Extend public.profile_movie_lists to support 'ignored' alongside like/dislike/watchlist/watched/recommendation
DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  FOR constraint_rec IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.profile_movie_lists'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%list_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.profile_movie_lists DROP CONSTRAINT IF EXISTS %I', constraint_rec.conname);
  END LOOP;

  ALTER TABLE public.profile_movie_lists
    ADD CONSTRAINT chk_profile_movie_lists_list_type
    CHECK (list_type IN ('like', 'dislike', 'ignored', 'watchlist', 'watched', 'recommendation'));
END $$;

-- 3. Continue Watching table (centralized across devices for Google accounts)
CREATE TABLE IF NOT EXISTS public.profile_in_progress (
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  tmdb_id INT NOT NULL CHECK (tmdb_id > 0),
  platform TEXT NOT NULL DEFAULT 'OTT' CHECK (char_length(trim(platform)) BETWEEN 1 AND 64),
  launched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, tmdb_id)
);

CREATE INDEX IF NOT EXISTS idx_profile_in_progress_recent
  ON public.profile_in_progress (profile_id, launched_at DESC);

DROP TRIGGER IF EXISTS trg_profile_in_progress_updated_at ON public.profile_in_progress;
CREATE TRIGGER trg_profile_in_progress_updated_at
  BEFORE UPDATE ON public.profile_in_progress
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. Pending Share Inbox table (Instagram/X/YouTube links saved for later confirmation)
CREATE TABLE IF NOT EXISTS public.profile_pending_shares (
  id TEXT NOT NULL CHECK (char_length(trim(id)) BETWEEN 1 AND 64),
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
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

CREATE INDEX IF NOT EXISTS idx_profile_pending_shares_recent
  ON public.profile_pending_shares (profile_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_profile_pending_shares_updated_at ON public.profile_pending_shares;
CREATE TRIGGER trg_profile_pending_shares_updated_at
  BEFORE UPDATE ON public.profile_pending_shares
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5. Refresh v_profile_summary view (never exposes password_hash; keeps password_updated_at before has_password)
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
