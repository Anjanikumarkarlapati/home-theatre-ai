-- 008_share_history_and_daily_bedtime.sql
-- Adds central social-share / Instagram reel history tracking for Google accounts.
-- Guest accounts remain strictly device-local (blocked by chk_profiles_no_guest_id).

CREATE TABLE IF NOT EXISTS public.profile_share_history (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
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
