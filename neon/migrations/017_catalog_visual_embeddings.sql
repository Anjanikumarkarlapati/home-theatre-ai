-- 017_catalog_visual_embeddings.sql
-- Multimodal visual embedding index (TMDB posters, backdrops, and key scene stills)
-- embedded via Gemini `gemini-embedding-2` into Neon pgvector `halfvec(768)` space.
-- Exact cosine scan over <10,000 rows achieves 1.0 recall in <15ms (no HNSW index needed).

BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;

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

COMMIT;
