-- 011_pending_shares_parity.sql
-- Strictly additive migration bringing live public.profile_pending_shares into parity
-- with neon/schema.sql, backend/routers/profiles.py, and web/lib/server/profileStateService.ts.
-- Preserves all legacy columns (owner_user_id, source_url, shared_title, shared_text, etc.).

ALTER TABLE public.profile_pending_shares
  ADD COLUMN IF NOT EXISTS url TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS source_host TEXT NOT NULL DEFAULT 'social',
  ADD COLUMN IF NOT EXISTS raw_text TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS title TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS extracted_candidate TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT '';

-- Backfill any legacy rows cleanly (no-op when empty)
UPDATE public.profile_pending_shares
SET url = COALESCE(NULLIF(url, ''), source_url),
    title = COALESCE(NULLIF(title, ''), COALESCE(shared_title, '')),
    raw_text = COALESCE(NULLIF(raw_text, ''), COALESCE(shared_text, ''))
WHERE url = '' AND source_url IS NOT NULL AND source_url <> '';

-- Allow inserts from schema-parity writers that populate `url` / `profile_id`
ALTER TABLE public.profile_pending_shares
  ALTER COLUMN owner_user_id SET DEFAULT '',
  ALTER COLUMN source_url SET DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_profile_pending_shares_profile_url
  ON public.profile_pending_shares (profile_id, url);
