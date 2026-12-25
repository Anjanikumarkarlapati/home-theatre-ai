-- 010_hybrid_rag_parity_and_propensity.sql
-- Idempotent, strictly additive migration closing live-schema drift & enabling counterfactual eval:
-- 1. Ensures catalog_movies has is_dubbed & audio_languages (matching backend/services/hybrid_rag.py).
-- 2. Indexes original_title (weight 'A') inside search_tsv for transliterated/native queries.
-- 3. Adds nullable propensity (0 < p <= 1) on public.impressions for IPS/SNIPS/Doubly Robust eval.
-- 4. Preserves Neon Realtime compatibility (PKs intact, RLS left off on Realtime-read tables).

ALTER TABLE public.catalog_movies
  ADD COLUMN IF NOT EXISTS is_dubbed BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS audio_languages TEXT[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.impressions
  ADD COLUMN IF NOT EXISTS propensity DOUBLE PRECISION;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_impressions_propensity'
  ) THEN
    ALTER TABLE public.impressions
      ADD CONSTRAINT chk_impressions_propensity
      CHECK (propensity IS NULL OR (propensity > 0 AND propensity <= 1));
  END IF;
END $$;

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

-- Backfill original_title weight cleanly without touching other columns
UPDATE public.catalog_movies
SET search_tsv =
  setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('simple', coalesce(metadata->>'original_title', '')), 'A') ||
  setweight(to_tsvector('simple', coalesce(director, '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(array_to_string(genres, ' '), '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(array_to_string(moods, ' '), '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(metadata->>'cast', '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(metadata->>'keywords', '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(metadata->>'overview', '')), 'C');
