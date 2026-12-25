-- 012_shared_link_cache.sql
-- Shared L2 persistent metadata cache for cross-platform social Reel/post resolution.
-- Stores ONLY public resolved metadata (zero user PII, zero cookies, zero raw image bytes, zero signed CDN URLs).
-- RLS intentionally remains OFF (shared non-user catalog/link cache, ready for Neon Realtime when upgraded to PG18/19).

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
