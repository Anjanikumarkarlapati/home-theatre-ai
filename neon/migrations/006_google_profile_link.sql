-- 006_google_profile_link.sql
-- Additive columns linking household profiles to Neon Auth (Google OAuth) identities.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS google_user_id TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS google_email TEXT,
  ADD COLUMN IF NOT EXISTS google_linked_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_profiles_google_user_id
  ON public.profiles (google_user_id)
  WHERE google_user_id IS NOT NULL;
