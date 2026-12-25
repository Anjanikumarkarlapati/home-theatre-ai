-- 009_hybrid_rag_fts_index.sql
-- Adds weighted full-text search vector (BM25-style lexical branch) + year/lang indexes
-- on public.catalog_movies to pair with public.catalog_embeddings (halfvec(768)) for Hybrid RAG RRF.

ALTER TABLE public.catalog_movies
  ADD COLUMN IF NOT EXISTS search_tsv tsvector;

CREATE OR REPLACE FUNCTION public.catalog_movies_search_tsv_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_tsv :=
    setweight(to_tsvector('simple', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.director, '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(array_to_string(NEW.genres, ' '), '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(array_to_string(NEW.moods, ' '), '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.metadata->>'cast', '')), 'B') ||
    setweight(to_tsvector('simple', coalesce(NEW.metadata->>'overview', '')), 'C') ||
    setweight(to_tsvector('simple', coalesce(NEW.metadata->>'keywords', '')), 'B');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_catalog_movies_search_tsv ON public.catalog_movies;
CREATE TRIGGER trg_catalog_movies_search_tsv
  BEFORE INSERT OR UPDATE ON public.catalog_movies
  FOR EACH ROW EXECUTE FUNCTION public.catalog_movies_search_tsv_update();

-- Backfill existing catalog rows cleanly
UPDATE public.catalog_movies
SET search_tsv =
  setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('simple', coalesce(director, '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(array_to_string(genres, ' '), '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(array_to_string(moods, ' '), '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(metadata->>'cast', '')), 'B') ||
  setweight(to_tsvector('simple', coalesce(metadata->>'overview', '')), 'C') ||
  setweight(to_tsvector('simple', coalesce(metadata->>'keywords', '')), 'B')
WHERE search_tsv IS NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_movies_search_tsv
  ON public.catalog_movies USING gin (search_tsv);

CREATE INDEX IF NOT EXISTS idx_catalog_movies_year_lang
  ON public.catalog_movies (lang_code, year DESC, vote_average DESC)
  WHERE year >= 2000;
