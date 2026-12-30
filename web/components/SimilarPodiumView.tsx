"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  rankSimilarMovies,
  searchAnchorMovies,
  SIMILAR_MATCH_OPTIONS,
  type SimilarLanguageScope,
  type SimilarMatchBreakdown,
  type SimilarMatchMode,
  type SimilarMovieMatch,
  type SimilarPersonaHint,
} from "@/lib/similarMovies";
import { getWebApiUrl, isCrossOriginWebApi } from "@/lib/apiClient";
import { isDubbedIntoTelugu, selectTmdbImageWidth } from "@/lib/artworkSegregation";
import {
  computeAnchorSemanticBoosts,
  loadClientEmbeddings,
  type ClientEmbeddingStore,
} from "@/lib/clientEmbeddings";
import { resolveMovieFranchise } from "@/lib/franchiseGraph";
import { pickPrimaryOttAction } from "@/lib/ottPlatforms";
import { tasteDailyKey, tasteHomeScore } from "@/lib/tasteEngine";
import { launchOttDeepLink } from "@/lib/tvBridge";
import type { Movie, TasteModel } from "@/lib/types";

interface ClientGlobalCacheEntry {
  expiresAt: number;
  globalEnabled: boolean;
  collectionName: string | null;
  anchorMeta: GlobalAnchorMeta | null;
  semanticBoostById: Record<number, number> | null;
  items: SimilarMovieMatch[];
}

const CLIENT_GLOBAL_SIMILAR_CACHE = new Map<string, ClientGlobalCacheEntry>();
const CLIENT_GLOBAL_CACHE_TTL_MS = 10 * 60 * 1000;
const CLIENT_GLOBAL_CACHE_MAX = 60;

function formatMovieScore(movie: Movie): string | null {
  const num =
    typeof movie.score_num === "number" && movie.score_num > 0
      ? movie.score_num
      : Number.parseFloat(movie.score || "");
  if (!Number.isFinite(num) || num <= 0) return null;
  return num.toFixed(1);
}

function formatRuntime(minutes?: number | null): string | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return null;
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs <= 0) return `${mins}m`;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

function formatVotes(votes?: number | null): string | null {
  if (typeof votes !== "number" || !Number.isFinite(votes) || votes <= 0) return null;
  if (votes >= 1000) return `${(votes / 1000).toFixed(1).replace(/\.0$/, "")}k votes`;
  return `${Math.round(votes)} votes`;
}

function formatReleaseDate(dateStr?: string, year?: string): string {
  if (dateStr && /^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    const parsed = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      });
    }
  }
  return year || "—";
}

type AvailabilityScope = "all" | "india" | "global_only";
type SimilarSortMode = "best_match" | "for_taste" | "highest_rated" | "newest" | "under_2h";

interface GlobalAnchorMeta {
  director?: string;
  cast?: string;
  runtime?: number | null;
  release_date?: string;
  vote_count?: number;
  score_num?: number;
  overview?: string;
  genres?: string[];
  keywords?: string[];
  collectionName?: string | null;
}

interface SimilarPodiumViewProps {
  catalog: Movie[];
  anchorMovie: Movie | null;
  watchlistIds: Set<number>;
  ratings: Record<string, number>;
  excludedIds?: Set<number>;
  tasteModel?: TasteModel | null;
  persona?: SimilarPersonaHint | null;
  activeLang?: "all" | "te" | "hi" | "en";
  isTv?: boolean;
  isCompactViewport?: boolean;
  onSelectAnchor: (movie: Movie) => void;
  onOpenMovie: (movie: Movie) => void;
  onToggleWatchlist: (movie: Movie) => void;
}

const LANG_LABEL: Record<string, string> = {
  te: "Telugu",
  hi: "Hindi",
  en: "English",
  ml: "Malayalam",
  ta: "Tamil",
  kn: "Kannada",
  ko: "Korean",
  ja: "Japanese",
  es: "Spanish",
  fr: "French",
};

const SORT_OPTIONS: Array<{ key: SimilarSortMode; label: string }> = [
  { key: "best_match", label: "Best Match" },
  { key: "for_taste", label: "For Your Taste" },
  { key: "highest_rated", label: "Highest Rated" },
  { key: "newest", label: "Newest" },
  { key: "under_2h", label: "Under 2h" },
];

function formatLangLabel(code?: string): string {
  const c = (code || "").toLowerCase();
  return LANG_LABEL[c] || (c ? c.toUpperCase() : "Global");
}

function getPlatformSummary(movie: Movie): string | null {
  const plats = movie.platforms || [];
  if (plats.length === 0) return null;
  return plats.slice(0, 3).join(" · ");
}

function extractTopCast(cast?: string, limit = 3): string[] {
  if (!cast) return [];
  return cast
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean)
    .slice(0, limit);
}

export function SimilarPodiumView({
  catalog,
  anchorMovie,
  watchlistIds,
  ratings,
  excludedIds,
  tasteModel,
  persona,
  activeLang = "all",
  isTv = false,
  isCompactViewport = false,
  onSelectAnchor,
  onOpenMovie,
  onToggleWatchlist,
}: SimilarPodiumViewProps) {
  const [matchMode, setMatchMode] = useState<SimilarMatchMode>("all");
  const [languageScope, setLanguageScope] = useState<SimilarLanguageScope>("all");
  const [availabilityScope, setAvailabilityScope] = useState<AvailabilityScope>("all");
  const [sortMode, setSortMode] = useState<SimilarSortMode>("best_match");
  const pageBatchSize = isTv ? 12 : 24;
  const [visibleCount, setVisibleCount] = useState<number>(pageBatchSize);
  const [failedImages, setFailedImages] = useState<Record<number, boolean>>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [globalPickerResults, setGlobalPickerResults] = useState<Movie[]>([]);
  const [globalPickerLoading, setGlobalPickerLoading] = useState(false);

  // Floating circular anchor-movie widget while scrolling past the top hero card
  const [showFloatingCircle, setShowFloatingCircle] = useState(false);
  const [floatingOpen, setFloatingOpen] = useState(false);

  const [globalMatches, setGlobalMatches] = useState<SimilarMovieMatch[]>([]);
  const [globalLoading, setGlobalLoading] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [globalSemanticBoosts, setGlobalSemanticBoosts] = useState<Record<number, number> | null>(null);
  const [embeddingStore, setEmbeddingStore] = useState<ClientEmbeddingStore | null>(null);

  useEffect(() => {
    let active = true;
    void loadClientEmbeddings().then((store) => {
      if (active && store) setEmbeddingStore(store);
    });
    return () => {
      active = false;
    };
  }, []);
  const [globalRetryTick, setGlobalRetryTick] = useState(0);
  const [globalEnabled, setGlobalEnabled] = useState(true);
  const [globalCollectionName, setGlobalCollectionName] = useState<string | null>(null);
  const [globalAnchorMeta, setGlobalAnchorMeta] = useState<GlobalAnchorMeta | null>(null);

  const heroCardRef = useRef<HTMLDivElement>(null);
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const floatingInputRef = useRef<HTMLInputElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (pickerOpen) {
      window.setTimeout(() => pickerInputRef.current?.focus(), 40);
    }
  }, [pickerOpen]);

  useEffect(() => {
    if (floatingOpen) {
      window.setTimeout(() => floatingInputRef.current?.focus(), 40);
    }
  }, [floatingOpen]);

  // Show the floating circular anchor bubble whenever the user scrolls past the anchor hero
  useEffect(() => {
    const heroEl = heroCardRef.current;
    if (typeof window === "undefined") return;

    const handleScrollFallback = () => {
      if (!heroEl) {
        setShowFloatingCircle(window.scrollY > 360);
        return;
      }
      const rect = heroEl.getBoundingClientRect();
      setShowFloatingCircle(rect.bottom < 84);
    };

    if (heroEl && typeof IntersectionObserver !== "undefined") {
      const obs = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          const pastTop = !entry.isIntersecting && entry.boundingClientRect.bottom < 96;
          setShowFloatingCircle(pastTop);
          if (!pastTop) setFloatingOpen(false);
        },
        { threshold: 0, rootMargin: "-72px 0px 0px 0px" }
      );
      obs.observe(heroEl);
      window.addEventListener("scroll", handleScrollFallback, { passive: true });
      return () => {
        obs.disconnect();
        window.removeEventListener("scroll", handleScrollFallback);
      };
    }

    handleScrollFallback();
    window.addEventListener("scroll", handleScrollFallback, { passive: true });
    return () => window.removeEventListener("scroll", handleScrollFallback);
  }, [anchorMovie?.id]);

  // Close floating popover with Escape key
  useEffect(() => {
    if (!floatingOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFloatingOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [floatingOpen]);

  // Fetch live global TMDB recommendations + rich anchor metadata (0ms client LRU cache hit on revisit)
  useEffect(() => {
    if (!anchorMovie) {
      setGlobalMatches([]);
      setGlobalAnchorMeta(null);
      return;
    }
    const cacheKey = `${anchorMovie.id}:${matchMode}`;
    const cached = CLIENT_GLOBAL_SIMILAR_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      setGlobalEnabled(cached.globalEnabled);
      setGlobalCollectionName(cached.collectionName);
      setGlobalAnchorMeta(cached.anchorMeta);
      setGlobalMatches(cached.items);
      setGlobalSemanticBoosts(cached.semanticBoostById);
      setGlobalLoading(false);
      return;
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 10_000);
    setGlobalLoading(true);
    setGlobalError(null);
    setGlobalMatches([]);
    setGlobalCollectionName(null);
    setGlobalAnchorMeta(null);
    setGlobalSemanticBoosts(null);

    const url = getWebApiUrl(
      `/api/similar/?tmdbId=${encodeURIComponent(String(anchorMovie.id))}&mode=${encodeURIComponent(matchMode)}&limit=20`
    );

    void fetch(url, {
      method: "GET",
      mode: isCrossOriginWebApi() ? "cors" : undefined,
      credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
      signal: controller.signal,
    })
      .then((r) => {
        if (!r.ok) {
          throw new Error(`HTTP ${r.status}`);
        }
        return r.json();
      })
      .then(
        (
          data: {
            ok?: boolean;
            globalEnabled?: boolean;
            collectionName?: string | null;
            anchorMeta?: GlobalAnchorMeta;
            semanticBoostById?: Record<number, number>;
            items?: Array<{
              movie: Movie;
              score: number;
              matchPct: number;
              reason: string;
              indiaAvailable: boolean;
              isGlobalExpansion?: boolean;
              matchBreakdown?: SimilarMatchBreakdown;
            }>;
          } | null
        ) => {
          if (controller.signal.aborted || !data) return;
          if (data.globalEnabled === false) {
            setGlobalEnabled(false);
            setGlobalMatches([]);
            return;
          }
          if (data.ok === false) {
            setGlobalError("Could not load global matches right now.");
            setGlobalMatches([]);
            return;
          }
          setGlobalEnabled(true);
          const colName = data.collectionName || null;
          const aMeta = data.anchorMeta || null;
          setGlobalCollectionName(colName);
          setGlobalAnchorMeta(aMeta);
          const semBoosts =
            data.semanticBoostById && typeof data.semanticBoostById === "object"
              ? data.semanticBoostById
              : null;
          setGlobalSemanticBoosts(semBoosts);
          const items: SimilarMovieMatch[] = Array.isArray(data.items)
            ? data.items.map((it) => ({
                movie: it.movie,
                score: it.score,
                matchPct: it.matchPct,
                reason: it.reason,
                indiaAvailable: it.indiaAvailable,
                isGlobalExpansion: true,
                matchBreakdown: it.matchBreakdown,
              }))
            : [];
          setGlobalMatches(items);
          if (CLIENT_GLOBAL_SIMILAR_CACHE.size >= CLIENT_GLOBAL_CACHE_MAX) {
            const oldest = CLIENT_GLOBAL_SIMILAR_CACHE.keys().next().value;
            if (oldest) CLIENT_GLOBAL_SIMILAR_CACHE.delete(oldest);
          }
          CLIENT_GLOBAL_SIMILAR_CACHE.set(cacheKey, {
            expiresAt: Date.now() + CLIENT_GLOBAL_CACHE_TTL_MS,
            globalEnabled: true,
            collectionName: colName,
            anchorMeta: aMeta,
            semanticBoostById: semBoosts,
            items,
          });
        }
      )
      .catch(() => {
        if (!controller.signal.aborted) {
          setGlobalMatches([]);
          setGlobalError("Global matches timed out or failed to load.");
        }
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
        if (!controller.signal.aborted) {
          setGlobalLoading(false);
        }
      });

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [anchorMovie?.id, matchMode, globalRetryTick]);

  // Live global TMDB search inside both the Anchor Picker and Floating Circle Switcher
  useEffect(() => {
    if (!pickerOpen && !floatingOpen) return;
    const trimmed = pickerQuery.trim();
    if (trimmed.length < 2) {
      setGlobalPickerResults([]);
      setGlobalPickerLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setGlobalPickerLoading(true);
      void fetch(
        getWebApiUrl(`/api/similar/?q=${encodeURIComponent(trimmed)}`),
        {
          method: "GET",
          mode: isCrossOriginWebApi() ? "cors" : undefined,
          credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
          signal: controller.signal,
        }
      )
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { movies?: Movie[] } | null) => {
          if (controller.signal.aborted) return;
          setGlobalPickerResults(Array.isArray(data?.movies) ? data.movies : []);
        })
        .catch(() => {
          if (!controller.signal.aborted) setGlobalPickerResults([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setGlobalPickerLoading(false);
        });
    }, 280);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [pickerOpen, floatingOpen, pickerQuery]);

  // Quick-pick anchor candidates (rated favorites -> recent acclaimed hits)
  const quickAnchors = useMemo(() => {
    const rated = catalog
      .filter((m) => (ratings[String(m.id)] || 0) >= 4)
      .sort((a, b) => (ratings[String(b.id)] || 0) - (ratings[String(a.id)] || 0));
    const fallback = [...catalog]
      .filter((m) => m.is_released && (m.bayesian_quality || 0) >= 0.72)
      .sort((a, b) => (b.bayesian_quality || 0) - (a.bayesian_quality || 0));
    const seen = new Set<number>();
    const out: Movie[] = [];
    for (const m of [...rated, ...fallback]) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
      if (out.length >= 10) break;
    }
    return out;
  }, [catalog, ratings]);

  const pickerResults = useMemo(() => {
    const q = pickerQuery.trim();
    if (!q) return quickAnchors;
    const local = searchAnchorMovies(q, catalog, 8, activeLang);
    const seen = new Set<number>(local.map((m) => m.id));
    const merged = [...local];
    for (const gm of globalPickerResults) {
      if (!seen.has(gm.id)) {
        seen.add(gm.id);
        merged.push(gm);
      }
    }
    return merged.slice(0, 12);
  }, [pickerQuery, catalog, quickAnchors, globalPickerResults, activeLang]);

  // Merge live TMDB anchor metadata onto anchorMovie for rich display (director, cast, runtime, keywords, votes)
  const enrichedAnchor = useMemo(() => {
    if (!anchorMovie) return null;
    if (!globalAnchorMeta) return anchorMovie;
    return {
      ...anchorMovie,
      director: anchorMovie.director || globalAnchorMeta.director || "",
      cast: anchorMovie.cast || globalAnchorMeta.cast || "",
      runtime: anchorMovie.runtime || globalAnchorMeta.runtime || undefined,
      release_date: anchorMovie.release_date || globalAnchorMeta.release_date || "",
      vote_count: anchorMovie.vote_count || globalAnchorMeta.vote_count || 0,
      score_num: anchorMovie.score_num || globalAnchorMeta.score_num || 0,
      overview: anchorMovie.overview || globalAnchorMeta.overview || "",
      genres:
        anchorMovie.genres && anchorMovie.genres.length > 0
          ? anchorMovie.genres
          : globalAnchorMeta.genres || [],
      keywords:
        anchorMovie.keywords && anchorMovie.keywords.length > 0
          ? anchorMovie.keywords
          : globalAnchorMeta.keywords || [],
    };
  }, [anchorMovie, globalAnchorMeta]);

  const anchorFranchise = useMemo(() => {
    if (!enrichedAnchor) return null;
    return resolveMovieFranchise(enrichedAnchor, catalog);
  }, [enrichedAnchor, catalog]);

  const franchiseSiblings = useMemo(() => {
    if (!enrichedAnchor) return [];
    const negativeIds = tasteModel?.negativeIds || new Set<number>();
    const out: Movie[] = [];
    const seen = new Set<number>([enrichedAnchor.id]);
    for (const m of anchorFranchise?.movies || []) {
      if (seen.has(m.id) || negativeIds.has(m.id)) continue;
      seen.add(m.id);
      out.push(m);
    }
    for (const gm of globalMatches) {
      if (
        gm.matchBreakdown?.sameFranchise &&
        !seen.has(gm.movie.id) &&
        !negativeIds.has(gm.movie.id)
      ) {
        seen.add(gm.movie.id);
        out.push(gm.movie);
      }
    }
    return out.sort((a, b) => (Number(a.year) || 9999) - (Number(b.year) || 9999));
  }, [enrichedAnchor, anchorFranchise, globalMatches, tasteModel]);

  const effectiveFranchiseName =
    anchorFranchise?.franchiseLabel ||
    globalCollectionName ||
    globalAnchorMeta?.collectionName ||
    null;

  const modeOptions = useMemo(() => {
    if (effectiveFranchiseName) {
      return [
        SIMILAR_MATCH_OPTIONS[0],
        {
          key: "franchise" as SimilarMatchMode,
          label: "Same Franchise",
          description: `Parts & chapters in ${effectiveFranchiseName}`,
        },
        ...SIMILAR_MATCH_OPTIONS.slice(1),
      ];
    }
    return SIMILAR_MATCH_OPTIONS;
  }, [effectiveFranchiseName]);

  useEffect(() => {
    if (matchMode === "franchise" && !effectiveFranchiseName) {
      setMatchMode("all");
    }
  }, [anchorMovie?.id, effectiveFranchiseName, matchMode]);

  // Fuse offline int8 client embeddings (works on GitHub TV & offline) with live Neon pgvector boosts
  const mergedSemanticBoosts = useMemo(() => {
    if (!enrichedAnchor || matchMode === "franchise") return null;
    const localBoosts = computeAnchorSemanticBoosts(embeddingStore, enrichedAnchor.id);
    const hasLocal = Object.keys(localBoosts).length > 0;
    const hasGlobal = Boolean(globalSemanticBoosts && Object.keys(globalSemanticBoosts).length > 0);
    if (!hasLocal && !hasGlobal) return null;
    return hasGlobal ? { ...localBoosts, ...globalSemanticBoosts } : localBoosts;
  }, [embeddingStore, enrichedAnchor, globalSemanticBoosts, matchMode]);

  // Local catalog matches (uses enrichedAnchor + fused client/Neon semantic embeddings!)
  const localMatches = useMemo(() => {
    if (!enrichedAnchor) return [];
    const effectiveExcluded =
      matchMode === "franchise"
        ? new Set<number>(tasteModel?.negativeIds ? Array.from(tasteModel.negativeIds) : [])
        : new Set<number>(excludedIds ? Array.from(excludedIds) : []);
    return rankSimilarMovies(enrichedAnchor, catalog, matchMode, effectiveExcluded, 28, {
      languageScope,
      activeLang,
      tasteModel,
      persona,
      includeWatchedInFranchise: true,
      semanticBoostById: mergedSemanticBoosts,
    });
  }, [
    enrichedAnchor,
    catalog,
    matchMode,
    excludedIds,
    languageScope,
    activeLang,
    tasteModel,
    persona,
    mergedSemanticBoosts,
  ]);

  // Blend local + global TMDB matches seamlessly, deduplicating by movie ID and preserving non-India-OTT titles!
  const allBlendedMatches = useMemo(() => {
    if (!enrichedAnchor) return [];
    const excluded =
      matchMode === "franchise"
        ? new Set<number>()
        : excludedIds || new Set<number>();
    const negativeIds = tasteModel?.negativeIds || new Set<number>();
    const byId = new Map<number, SimilarMovieMatch>();

    const isEligibleYearAndRelease = (m: Movie): boolean => {
      if (m.is_released === false) return false;
      const yr = Number(String(m.year || m.release_date || "").slice(0, 4));
      return Number.isFinite(yr) && yr >= 2000;
    };

    for (const lm of localMatches) {
      if (
        lm.movie.id === enrichedAnchor.id ||
        excluded.has(lm.movie.id) ||
        negativeIds.has(lm.movie.id) ||
        !isEligibleYearAndRelease(lm.movie)
      ) {
        continue;
      }
      byId.set(lm.movie.id, lm);
    }

    for (const gm of globalMatches) {
      if (
        gm.movie.id === enrichedAnchor.id ||
        excluded.has(gm.movie.id) ||
        negativeIds.has(gm.movie.id) ||
        !isEligibleYearAndRelease(gm.movie)
      ) {
        continue;
      }
      if (languageScope === "same" && enrichedAnchor.lang_code) {
        const gLang = (gm.movie.original_language || gm.movie.lang_code || "").toLowerCase();
        const aLang = (enrichedAnchor.original_language || enrichedAnchor.lang_code || "").toLowerCase();
        if (gLang && aLang && gLang !== aLang && !gm.reason.toLowerCase().includes("franchise")) {
          continue;
        }
      }
      const existing = byId.get(gm.movie.id);
      if (existing) {
        // Corroboration boost when BOTH local engine & TMDB global agree!
        const mergedSignals = Array.from(
          new Set([
            ...(existing.matchBreakdown?.signals || []),
            ...(gm.matchBreakdown?.signals || []),
            "Verified Local + Global Match",
          ])
        ).slice(0, 4);
        byId.set(gm.movie.id, {
          ...existing,
          matchPct: Math.min(99, Math.max(existing.matchPct || 80, gm.matchPct || 80) + 3),
          score: existing.score + 2.8,
          matchBreakdown: existing.matchBreakdown
            ? {
                ...existing.matchBreakdown,
                sharedKeywords: Array.from(
                  new Set([
                    ...existing.matchBreakdown.sharedKeywords,
                    ...(gm.matchBreakdown?.sharedKeywords || []),
                  ])
                ).slice(0, 4),
                signals: mergedSignals,
              }
            : gm.matchBreakdown,
        });
      } else {
        // Enrich global-only item with taste alignment if tasteModel has signals
        let enrichedGm = gm;
        if (tasteModel && tasteModel.signalCount > 0) {
          const ts = tasteHomeScore(gm.movie, tasteModel, tasteDailyKey());
          if (ts >= 0.72 && gm.matchBreakdown) {
            enrichedGm = {
              ...gm,
              matchBreakdown: {
                ...gm.matchBreakdown,
                tasteAligned: true,
                signals: Array.from(
                  new Set([...gm.matchBreakdown.signals, "Matches Your Taste"])
                ).slice(0, 4),
              },
            };
          }
        }
        byId.set(gm.movie.id, enrichedGm);
      }
    }

    const list = Array.from(byId.values());
    list.sort((a, b) => {
      const pctDiff = (b.matchPct ?? 0) - (a.matchPct ?? 0);
      if (pctDiff !== 0) return pctDiff;
      return b.score - a.score;
    });

    // Enforce director fatigue cap (max 2 non-franchise titles per director) on final blended "all" grid
    if (matchMode === "all") {
      const capped: SimilarMovieMatch[] = [];
      const dirCounts: Record<string, number> = {};
      for (const item of list) {
        const dir = (item.movie.director || "").trim().toLowerCase();
        const isFran = Boolean(item.matchBreakdown?.sameFranchise);
        if (!isFran && dir && (dirCounts[dir] || 0) >= 2) {
          continue;
        }
        if (dir) dirCounts[dir] = (dirCounts[dir] || 0) + 1;
        capped.push(item);
      }
      return capped;
    }

    return list;
  }, [enrichedAnchor, localMatches, globalMatches, excludedIds, tasteModel, languageScope, matchMode]);

  const indiaCount = useMemo(
    () => allBlendedMatches.filter((m) => m.indiaAvailable ?? (m.movie.platforms || []).length > 0).length,
    [allBlendedMatches]
  );
  const globalOnlyCount = useMemo(
    () => allBlendedMatches.filter((m) => !(m.indiaAvailable ?? (m.movie.platforms || []).length > 0)).length,
    [allBlendedMatches]
  );

  // Apply user's availability filter + sort mode
  const matches = useMemo(() => {
    let scoped = allBlendedMatches;
    if (availabilityScope === "india") {
      scoped = scoped.filter(
        (m) => m.indiaAvailable ?? (m.movie.platforms || []).length > 0
      );
    } else if (availabilityScope === "global_only") {
      scoped = scoped.filter(
        (m) => !(m.indiaAvailable ?? (m.movie.platforms || []).length > 0)
      );
    }

    if (sortMode === "under_2h") {
      const shortList = scoped.filter(
        (m) => typeof m.movie.runtime === "number" && m.movie.runtime > 0 && m.movie.runtime <= 120
      );
      return shortList;
    }

    if (sortMode === "highest_rated") {
      return [...scoped].sort(
        (a, b) =>
          (Number(b.movie.score_num) || 0) - (Number(a.movie.score_num) || 0) ||
          (b.matchPct ?? 0) - (a.matchPct ?? 0)
      );
    }

    if (sortMode === "newest") {
      return [...scoped].sort(
        (a, b) =>
          (Number(b.movie.year) || 0) - (Number(a.movie.year) || 0) ||
          (b.matchPct ?? 0) - (a.matchPct ?? 0)
      );
    }

    if (sortMode === "for_taste" && tasteModel && tasteModel.signalCount > 0) {
      const dk = tasteDailyKey();
      return [...scoped].sort((a, b) => {
        const ta = tasteHomeScore(a.movie, tasteModel, dk) * 28 + (a.matchPct ?? 70) * 0.72;
        const tb = tasteHomeScore(b.movie, tasteModel, dk) * 28 + (b.matchPct ?? 70) * 0.72;
        return tb - ta;
      });
    }

    return scoped;
  }, [allBlendedMatches, availabilityScope, sortMode, tasteModel]);

  useEffect(() => {
    setVisibleCount(pageBatchSize);
  }, [anchorMovie?.id, matchMode, languageScope, availabilityScope, sortMode, pageBatchSize]);

  useEffect(() => {
    if (visibleCount >= matches.length) return;
    const sentinel = loadMoreRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisibleCount((prev) => Math.min(matches.length, prev + pageBatchSize));
        }
      },
      { rootMargin: "260px 0px" }
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [visibleCount, matches.length, pageBatchSize]);

  const visibleMatches = useMemo(() => matches.slice(0, visibleCount), [matches, visibleCount]);
  const remainingMatches = Math.max(0, matches.length - visibleMatches.length);

  const backdropSrc =
    selectTmdbImageWidth(
      enrichedAnchor?.backdrop_url || enrichedAnchor?.poster_url,
      "hero_backdrop",
      isCompactViewport
    ) || "";
  const anchorPosterSrc =
    selectTmdbImageWidth(
      enrichedAnchor?.poster_url,
      "theatrical_poster",
      isCompactViewport
    ) || "";
  const anchorScore = enrichedAnchor ? formatMovieScore(enrichedAnchor) : null;
  const anchorVotes = enrichedAnchor ? formatVotes(enrichedAnchor.vote_count) : null;
  const anchorRuntime = enrichedAnchor ? formatRuntime(enrichedAnchor.runtime) : null;
  const anchorPlatforms = enrichedAnchor ? getPlatformSummary(enrichedAnchor) : null;
  const anchorUserRating = enrichedAnchor ? ratings[String(enrichedAnchor.id)] || 0 : 0;
  const anchorCast = enrichedAnchor ? extractTopCast(enrichedAnchor.cast, 5) : [];
  const anchorIsTeluguDub = enrichedAnchor ? isDubbedIntoTelugu(enrichedAnchor) : false;

  return (
    <section
      id="section-similar-podium"
      aria-label="Similar Movies Explorer"
      className="space-y-6 pb-10"
    >
      {/* Top Podium Hero Card with Complete Movie Metadata */}
      <div
        ref={heroCardRef}
        className="relative overflow-hidden rounded-2xl border border-white/[0.1] bg-[#141414]"
      >
        {backdropSrc && (
          <div className="pointer-events-none absolute inset-0" aria-hidden="true">
            <img
              src={backdropSrc}
              alt=""
              width={1280}
              height={720}
              loading="lazy"
              decoding="async"
              referrerPolicy="no-referrer"
              className="ht-tv-no-blur h-full w-full object-cover opacity-30 blur-[2px] scale-105"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-[#0B0B0B] via-[#0B0B0B]/88 to-[#0B0B0B]/45" />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0B] via-transparent to-transparent" />
          </div>
        )}

        <div className="relative z-10 p-4 sm:p-6 lg:p-7">
          {/* Header Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-[#F5C518]">
                Similar Movies Explorer
                {persona?.label
                  ? ` · Tuned for ${persona.label}`
                  : tasteModel && tasteModel.signalCount > 0
                    ? " · Tuned to Your Taste"
                    : ""}
              </p>
              <h1 className="mt-1 text-balance text-xl font-extrabold tracking-tight text-white sm:text-2xl lg:text-3xl">
                Movies Similar to {enrichedAnchor ? enrichedAnchor.title : "Your Pick"}
              </h1>
              <p className="mt-1 text-xs text-[#A3A3A3] sm:text-sm">
                Matches plot, director, cast, franchise, tone, keywords &amp; your ratings — including acclaimed global titles not on Indian OTT.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setPickerOpen((v) => !v)}
              data-rail-id="similar-controls"
              data-rail-item="0"
              className="inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-white px-4 text-xs font-bold text-black transition-colors hover:bg-white/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}>
                <circle cx="11" cy="11" r="7" />
                <path strokeLinecap="round" d="m20 20-3.5-3.5" />
              </svg>
              {pickerOpen ? "Close Picker" : "Change Anchor Movie"}
            </button>
          </div>

          {/* Quick Anchor Switcher Strip (User's Top-Rated & Favorites) */}
          {quickAnchors.length > 1 && (
            <div data-rail-id="similar-quick-anchors" className="mt-3.5 flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
              <span className="shrink-0 text-xs font-semibold uppercase tracking-[0.08em] text-[#9CA3AF]">
                Quick Anchor:
              </span>
              {quickAnchors.slice(0, 7).map((qa) => {
                const isSelected = enrichedAnchor?.id === qa.id;
                const userStars = ratings[String(qa.id)] || 0;
                return (
                  <button
                    key={qa.id}
                    type="button"
                    data-rail-item="true"
                    onClick={() => onSelectAnchor(qa)}
                    className={`min-h-[44px] shrink-0 rounded-lg border px-3 text-xs font-semibold transition-colors ${
                      isSelected
                        ? "border-[#E50914] bg-[#E50914]/20 text-white"
                        : "border-white/[0.1] bg-white/[0.05] text-[#CCCCCC] hover:border-white/30 hover:text-white"
                    }`}
                  >
                    {qa.title}
                    {userStars >= 4 ? ` · ${userStars}★` : ""}
                  </button>
                );
              })}
            </div>
          )}

          {/* Anchor Movie Picker Drawer (local + global TMDB worldwide search!) */}
          {pickerOpen && (
            <div className="mt-4 rounded-xl border border-white/[0.12] bg-[#101010]/95 p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  ref={pickerInputRef}
                  type="search"
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="Search any movie worldwide (Telugu, Hindi, English, Korean, Japanese, etc.)…"
                  aria-label="Search anchor movie worldwide"
                  className="min-h-[44px] flex-1 rounded-xl border border-white/[0.15] bg-[#1A1A1A] px-3.5 text-sm text-white placeholder:text-[#8C8C8C] focus:border-white/50 focus:outline-none"
                />
                {globalPickerLoading && (
                  <span className="text-xs text-[#A3A3A3]">Searching worldwide…</span>
                )}
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {pickerResults.map((m) => {
                  const active = enrichedAnchor?.id === m.id;
                  const plats = getPlatformSummary(m);
                  const mScore = formatMovieScore(m);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        onSelectAnchor(m);
                        setPickerOpen(false);
                        setPickerQuery("");
                      }}
                      className={`flex min-h-[60px] items-center gap-3 rounded-xl border p-2 text-left transition-colors ${
                        active
                          ? "border-[#E50914] bg-[#E50914]/15"
                          : "border-white/[0.08] bg-[#181818] hover:border-white/30 hover:bg-[#222222]"
                      }`}
                    >
                      {m.poster_url ? (
                        <img
                          src={selectTmdbImageWidth(m.poster_url, "theatrical_poster", true) || m.poster_url}
                          alt=""
                          width={32}
                          height={48}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="h-12 w-8 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <div className="flex h-12 w-8 shrink-0 items-center justify-center rounded bg-white/[0.08] text-xs font-bold text-[#9CA3AF]">
                          {m.year || "Film"}
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-bold text-white">{m.title}</p>
                        <p className="truncate text-xs text-[#B3B3B3]">
                          {m.year || "—"} · {formatLangLabel(m.lang_code)}
                          {mScore ? ` · ★ ${mScore}` : ""}
                          {plats ? ` · ${plats}` : " · Global"}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Selected Anchor Spotlight — Comprehensive Movie Data (reserved min-height prevents CLS) */}
          {enrichedAnchor ? (
            <div className="mt-5 flex min-h-[196px] flex-col gap-5 sm:flex-row sm:items-start">
              {anchorPosterSrc && !failedImages[enrichedAnchor.id] ? (
                <img
                  src={anchorPosterSrc}
                  alt={enrichedAnchor.title}
                  width={144}
                  height={224}
                  loading="eager"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => setFailedImages((prev) => ({ ...prev, [enrichedAnchor.id]: true }))}
                  className="h-48 w-32 shrink-0 rounded-xl border border-white/[0.12] object-cover shadow-2xl sm:h-56 sm:w-36"
                />
              ) : (
                <div className="flex h-48 w-32 shrink-0 items-center justify-center rounded-xl border border-white/[0.12] bg-[#1E1E1E] text-sm font-bold text-[#9CA3AF] sm:h-56 sm:w-36">
                  {enrichedAnchor.year || "Film"}
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-2.5">
                {/* Original Title + Franchise line */}
                {(enrichedAnchor.original_title &&
                  enrichedAnchor.original_title.toLowerCase() !==
                    enrichedAnchor.title.toLowerCase()) ||
                effectiveFranchiseName ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#B3B3B3]">
                    {enrichedAnchor.original_title &&
                      enrichedAnchor.original_title.toLowerCase() !==
                        enrichedAnchor.title.toLowerCase() && (
                        <span>Original Title: {enrichedAnchor.original_title}</span>
                      )}
                    {effectiveFranchiseName && (
                      <span className="font-semibold text-[#F5C518]">
                        Franchise: {effectiveFranchiseName}
                      </span>
                    )}
                  </div>
                ) : null}

                {/* Core Facts Row: Release Date, Language, Audio/Dub, Runtime, Score & Votes, User Rating */}
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium text-[#D4D4D4] ht-tabular">
                  <span className="font-bold text-white">
                    {formatReleaseDate(enrichedAnchor.release_date, enrichedAnchor.year)}
                  </span>
                  <span>·</span>
                  <span>{formatLangLabel(enrichedAnchor.original_language || enrichedAnchor.lang_code)}</span>
                  {anchorIsTeluguDub && (
                    <>
                      <span>·</span>
                      <span className="font-semibold text-[#60A5FA]">Telugu Dub Available</span>
                    </>
                  )}
                  {anchorRuntime && (
                    <>
                      <span>·</span>
                      <span>{anchorRuntime}</span>
                    </>
                  )}
                  {anchorScore && (
                    <>
                      <span>·</span>
                      <span className="font-bold text-[#F5C518]">
                        ★ {anchorScore}
                        {anchorVotes ? ` (${anchorVotes})` : ""}
                      </span>
                    </>
                  )}
                  {anchorUserRating > 0 && (
                    <>
                      <span>·</span>
                      <span className="font-bold text-[#46D369]">
                        Your Rating: {anchorUserRating}★
                      </span>
                    </>
                  )}
                </div>

                {/* Availability Line */}
                <p
                  className={`text-xs font-semibold ${
                    anchorPlatforms ? "text-[#46D369]" : "text-[#A3A3A3]"
                  }`}
                >
                  {anchorPlatforms
                    ? `Streaming in India: ${anchorPlatforms}`
                    : "Not on Indian OTT · Global Title"}
                </p>

                {/* Structured Credits & Metadata Grid */}
                <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-xs text-[#CCCCCC] sm:grid-cols-2">
                  {enrichedAnchor.director && (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 font-semibold text-[#8C8C8C]">Director:</dt>
                      <dd className="truncate text-white">{enrichedAnchor.director}</dd>
                    </div>
                  )}
                  {anchorCast.length > 0 && (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 font-semibold text-[#8C8C8C]">Starring:</dt>
                      <dd className="truncate text-white">{anchorCast.join(", ")}</dd>
                    </div>
                  )}
                  {enrichedAnchor.genres && enrichedAnchor.genres.length > 0 && (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 font-semibold text-[#8C8C8C]">Genres:</dt>
                      <dd className="truncate text-white">
                        {enrichedAnchor.genres.slice(0, 5).join(" · ")}
                      </dd>
                    </div>
                  )}
                  {enrichedAnchor.moods && enrichedAnchor.moods.length > 0 && (
                    <div className="flex gap-1.5">
                      <dt className="shrink-0 font-semibold text-[#8C8C8C]">Mood &amp; Tone:</dt>
                      <dd className="truncate capitalize text-white">
                        {enrichedAnchor.moods.slice(0, 4).join(" · ")}
                      </dd>
                    </div>
                  )}
                </dl>

                {/* Story Themes / Keywords */}
                {enrichedAnchor.keywords && enrichedAnchor.keywords.length > 0 && (
                  <p className="text-xs text-[#A3A3A3]">
                    <span className="font-semibold text-[#8C8C8C]">Themes: </span>
                    {enrichedAnchor.keywords.slice(0, 6).join(" · ")}
                  </p>
                )}

                {/* Synopsis */}
                {enrichedAnchor.overview && (
                  <p className="line-clamp-3 max-w-3xl text-sm leading-relaxed text-[#CCCCCC]">
                    {enrichedAnchor.overview}
                  </p>
                )}

                {/* Primary Actions */}
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => onOpenMovie(enrichedAnchor)}
                    className="min-h-[44px] rounded-xl bg-[#E50914] px-5 text-xs font-bold text-white transition-colors hover:bg-[#F40612]"
                  >
                    Watch &amp; Full Details
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(enrichedAnchor)}
                    className="min-h-[44px] rounded-xl border border-white/[0.16] bg-white/[0.08] px-4 text-xs font-semibold text-white transition-colors hover:bg-white/[0.15]"
                  >
                    {watchlistIds.has(enrichedAnchor.id) ? "✓ In My List" : "+ My List"}
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="mt-5 rounded-xl border border-dashed border-white/15 bg-[#101010] p-6 text-center">
              <p className="text-sm font-semibold text-white">Pick a movie to explore similar titles</p>
              <p className="mt-1 text-xs text-[#B3B3B3]">
                Search any Telugu, Hindi, English, or global film to unlock 6-dimension similarity matching.
              </p>
              <button
                type="button"
                onClick={() => setPickerOpen(true)}
                className="mt-4 min-h-[44px] rounded-xl bg-[#E50914] px-5 text-xs font-bold text-white hover:bg-[#F40612]"
              >
                Choose Anchor Movie
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Dedicated Franchise / Universe Strip (separated from Similar Discovery grid, preserves watched sequels) */}
      {effectiveFranchiseName && franchiseSiblings.length > 0 && matchMode !== "franchise" && (
        <div
          id="ht-similar-franchise-strip"
          data-rail-id="similar-franchise-strip"
          className="rounded-2xl border border-[#F5C518]/30 bg-[#121216] p-4 sm:p-5"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-[#F5C518]">
                Franchise &amp; Universe
              </p>
              <h2 className="mt-0.5 text-base font-bold text-white sm:text-lg">
                {effectiveFranchiseName} ({franchiseSiblings.length + 1} films)
              </h2>
            </div>
            <button
              type="button"
              data-rail-item="true"
              onClick={() => setMatchMode("franchise")}
              className="min-h-[44px] rounded-xl border border-[#F5C518]/45 bg-[#F5C518]/12 px-4 text-xs font-bold text-[#F5C518] hover:bg-[#F5C518]/22"
            >
              View Franchise Only
            </button>
          </div>
          <div className="ht-rail-scroll flex gap-3 overflow-x-auto pb-1">
            {franchiseSiblings.map((sib) => {
              const sibPoster = selectTmdbImageWidth(sib.poster_url, "theatrical_poster", true);
              return (
                <button
                  key={`fran-${sib.id}`}
                  type="button"
                  data-rail-item="true"
                  onClick={() => onOpenMovie(sib)}
                  className="flex min-h-[72px] w-[240px] shrink-0 items-center gap-3 rounded-xl border border-white/[0.1] bg-[#18181F] p-2.5 text-left transition-colors hover:border-[#F5C518]/60 hover:bg-[#22222B]"
                >
                  {sibPoster ? (
                    <img
                      src={sibPoster}
                      alt={sib.title}
                      width={40}
                      height={60}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-[60px] w-10 shrink-0 rounded-md object-cover"
                    />
                  ) : (
                    <div className="flex h-[60px] w-10 shrink-0 items-center justify-center rounded-md bg-[#232323] text-xs font-bold text-[#9CA3AF]">
                      {sib.year || "—"}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-white">{sib.title}</p>
                    <p className="ht-tabular mt-0.5 truncate text-xs text-[#B3B3B3]">
                      {sib.year || "—"} · {formatLangLabel(sib.original_language || sib.lang_code)}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Dimension + Availability + Language + Sort Controls */}
      <div className="space-y-3">
        {/* Match Dimension Tabs */}
        <div
          className="flex flex-wrap items-center gap-2 border-b border-white/[0.08] pb-3"
          role="tablist"
          aria-label="Similarity dimensions"
        >
          {modeOptions.map((opt) => {
            const active = matchMode === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMatchMode(opt.key)}
                className={`min-h-[44px] rounded-xl px-3.5 text-xs font-semibold transition-colors ${
                  active
                    ? "bg-white text-black"
                    : "border border-white/[0.1] bg-[#181818] text-[#CCCCCC] hover:border-white/30 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Availability, Language & Sort Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Worldwide vs India vs Global-only availability toggle */}
          <div
            className="inline-flex flex-wrap rounded-xl border border-white/[0.1] bg-[#141414] p-1"
            role="group"
            aria-label="Country availability filter"
          >
            <button
              type="button"
              onClick={() => setAvailabilityScope("all")}
              className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                availabilityScope === "all"
                  ? "bg-white/[0.16] text-white"
                  : "text-[#A3A3A3] hover:text-white"
              }`}
            >
              All Worldwide ({allBlendedMatches.length})
            </button>
            <button
              type="button"
              onClick={() => setAvailabilityScope("india")}
              className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                availabilityScope === "india"
                  ? "bg-white/[0.16] text-white"
                  : "text-[#A3A3A3] hover:text-white"
              }`}
            >
              Streaming in India ({indiaCount})
            </button>
            <button
              type="button"
              onClick={() => setAvailabilityScope("global_only")}
              className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                availabilityScope === "global_only"
                  ? "bg-white/[0.16] text-white"
                  : "text-[#A3A3A3] hover:text-white"
              }`}
            >
              Not on Indian OTT ({globalOnlyCount})
            </button>
          </div>

          {/* Language Scope + Sort Selector + Live Global Status */}
          <div className="flex flex-wrap items-center gap-2.5">
            {globalLoading && (
              <span
                role="status"
                aria-busy="true"
                className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#181818] px-3 py-1.5 text-xs text-[#D4D4D8]"
              >
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-[#F5C518]/30 border-t-[#F5C518]" aria-hidden="true" />
                <span>Expanding worldwide matches…</span>
              </span>
            )}
            {!globalLoading && globalError && (
              <div className="inline-flex items-center gap-2 rounded-lg border border-amber-400/25 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-200">
                <span>{globalError}</span>
                <button
                  type="button"
                  onClick={() => setGlobalRetryTick((t) => t + 1)}
                  className="min-h-[44px] rounded px-2 font-semibold text-white underline underline-offset-2 hover:text-amber-100"
                >
                  Retry
                </button>
              </div>
            )}

            <div className="inline-flex rounded-xl border border-white/[0.1] bg-[#141414] p-1">
              <button
                type="button"
                onClick={() => setLanguageScope("all")}
                className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                  languageScope === "all"
                    ? "bg-white/[0.16] text-white"
                    : "text-[#A3A3A3] hover:text-white"
                }`}
              >
                All Languages
              </button>
              <button
                type="button"
                onClick={() => setLanguageScope("same")}
                className={`min-h-[44px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                  languageScope === "same"
                    ? "bg-white/[0.16] text-white"
                    : "text-[#A3A3A3] hover:text-white"
                }`}
              >
                Same Language ({formatLangLabel(enrichedAnchor?.original_language || enrichedAnchor?.lang_code)})
              </button>
            </div>

            {isTv ? (
              <div
                data-rail-id="similar-tv-sort"
                role="radiogroup"
                aria-label="Sort similar movies"
                className="inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-[#F5C518]/30 bg-[#0E0E14] p-1"
              >
                {SORT_OPTIONS.map((opt) => {
                  const active = sortMode === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-rail-item="true"
                      onClick={() => setSortMode(opt.key)}
                      className={`min-h-[48px] rounded-lg px-4 text-sm font-bold transition-colors ${
                        active
                          ? "bg-[#F5C518] text-[#08080C]"
                          : "bg-transparent text-[#D4D4DC] hover:bg-white/[0.1] hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <label className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-white/[0.1] bg-[#141414] px-3 py-1.5 text-xs text-[#A3A3A3]">
                <span className="font-semibold">Sort</span>
                <select
                  aria-label="Sort similar movies"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SimilarSortMode)}
                  className="bg-transparent text-xs font-bold text-white focus:outline-none"
                >
                  {SORT_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key} className="bg-[#141414] text-white">
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </div>
      </div>

      {/* Ranked Recommendations Grid with Complete Rich Movie Data + Skeleton While Loading */}
      {matches.length === 0 && globalLoading ? (
        <div
          id="ht-similar-skeleton-grid"
          role="status"
          aria-busy="true"
          aria-label="Loading similar movie matches"
          className={
            isTv
              ? "grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
              : "grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4"
          }
        >
          {Array.from({ length: 6 }).map((_, i) => (
            <div
              key={i}
              className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#161616]"
            >
              <div className="aspect-[16/10] w-full bg-gradient-to-r from-[#1D1D1D] via-[#262626] to-[#1D1D1D]" />
              <div className="space-y-2.5 p-3.5">
                <div className="h-4 w-3/4 rounded bg-[#262626]" />
                <div className="h-3 w-1/2 rounded bg-[#1E1E1E]" />
                <div className="h-10 w-full rounded-lg bg-[#1E1E1E]" />
              </div>
            </div>
          ))}
        </div>
      ) : matches.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#141414] p-8 text-center">
          <p className="text-sm font-semibold text-white">
            {availabilityScope === "global_only" && !globalEnabled
              ? "Global TMDB expansion is offline in this environment."
              : "No movies match this exact filter combination."}
          </p>
          <p className="mt-1 text-xs text-[#9CA3AF]">
            Switch to &ldquo;All Worldwide&rdquo; or reset sort/filters to see full predictions.
          </p>
          <button
            type="button"
            onClick={() => {
              setAvailabilityScope("all");
              setLanguageScope("all");
              setMatchMode("all");
              setSortMode("best_match");
            }}
            className="mt-4 min-h-[44px] rounded-xl bg-white px-4 text-xs font-bold text-black hover:bg-white/90"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          <div
            className={
              isTv
                ? "grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3"
                : "grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4"
            }
            data-rail-id="similar-matches-grid"
          >
            {visibleMatches.map((match, idx) => {
            const { movie, reason, matchPct, indiaAvailable, matchBreakdown } = match;
            const inIndia = indiaAvailable ?? (movie.platforms || []).length > 0;
            const platformLabel = getPlatformSummary(movie);
            const inWatchlist = watchlistIds.has(movie.id);
            const scoreFormatted = formatMovieScore(movie);
            const runtimeLabel = formatRuntime(movie.runtime);
            const votesLabel = formatVotes(movie.vote_count);
            const userStars = ratings[String(movie.id)] || 0;
            const castList = extractTopCast(movie.cast, 2);
            const isDub = isDubbedIntoTelugu(movie);
            const signalSummary =
              matchBreakdown?.signals && matchBreakdown.signals.length > 0
                ? matchBreakdown.signals.slice(0, 4)
                : [];
            const anchorYr = Number(String(enrichedAnchor?.year || "").slice(0, 4));
            const candYr = Number(String(movie.year || "").slice(0, 4));
            const yearDelta =
              Number.isFinite(anchorYr) && anchorYr > 0 && Number.isFinite(candYr) && candYr > 0
                ? Math.abs(anchorYr - candYr)
                : null;
            const eraLabel = matchBreakdown?.sameFranchise
              ? movie.collection_name || "Same Franchise"
              : matchBreakdown?.sameEra
                ? yearDelta !== null && yearDelta <= 2
                  ? "Same Timeline"
                  : "Same Era"
                : null;
            const axisChips: string[] = [];
            if (matchBreakdown?.sharedGenres?.length) axisChips.push(`Genre: ${matchBreakdown.sharedGenres.slice(0, 2).join(", ")}`);
            if (matchBreakdown?.sharedDirector) axisChips.push(`Dir: ${matchBreakdown.sharedDirector}`);
            if (matchBreakdown?.sharedCast?.length) axisChips.push(`Cast: ${matchBreakdown.sharedCast.slice(0, 2).join(", ")}`);
            if (matchBreakdown?.sharedMoods?.length) axisChips.push(`Vibe: ${matchBreakdown.sharedMoods.slice(0, 2).join(", ")}`);
            if (matchBreakdown?.sharedKeywords?.length) axisChips.push(`Theme: ${matchBreakdown.sharedKeywords.slice(0, 2).join(", ")}`);

            return (
              <article
                key={movie.id}
                className="group flex flex-col overflow-hidden rounded-xl border border-white/[0.08] bg-[#161616] transition-transform duration-200 hover:-translate-y-0.5 hover:border-white/25"
              >
                {/* Poster Button */}
                <button
                  type="button"
                  data-movie-id={movie.id}
                  data-rail-id="similar-matches-grid"
                  data-rail-item={idx}
                  onClick={() => onOpenMovie(movie)}
                  className="relative aspect-[16/10] w-full overflow-hidden bg-[#1E1E1E] text-left focus-visible:outline-2 focus-visible:outline-[#E50914]"
                >
                  {selectTmdbImageWidth(movie.backdrop_url || movie.poster_url, "still_frame", isCompactViewport) && !failedImages[movie.id] ? (
                    <img
                      src={
                        selectTmdbImageWidth(
                          movie.backdrop_url || movie.poster_url,
                          "still_frame",
                          isCompactViewport
                        ) || ""
                      }
                      alt={movie.title}
                      width={480}
                      height={300}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => setFailedImages((prev) => ({ ...prev, [movie.id]: true }))}
                      className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center p-3 text-center text-xs font-bold text-[#9CA3AF]">
                      {movie.title}
                    </div>
                  )}
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/95 via-black/35 to-black/20" />

                  {/* Top-Left Calibrated Match % */}
                  {matchPct ? (
                    <span className="absolute left-2.5 top-2.5 rounded-md bg-black/85 px-2 py-0.5 text-xs font-bold text-[#46D369] backdrop-blur-sm ht-tabular">
                      {matchPct}% Match
                    </span>
                  ) : null}

                  {/* Top-Right Rating / Dub indicator */}
                  <div className="absolute right-2.5 top-2.5 flex items-center gap-1.5">
                    {isDub && (
                      <span className="rounded-md bg-black/85 px-2 py-0.5 text-xs font-bold text-[#60A5FA] backdrop-blur-sm">
                        Telugu Dub
                      </span>
                    )}
                    {scoreFormatted && (
                      <span className="rounded-md bg-black/85 px-2 py-0.5 text-xs font-bold text-[#F5C518] backdrop-blur-sm ht-tabular">
                        ★ {scoreFormatted}
                      </span>
                    )}
                  </div>

                  {/* Bottom Poster Metadata */}
                  <div className="absolute inset-x-3 bottom-2.5">
                    <p className="ht-tv-similar-title line-clamp-1 text-sm font-bold text-white drop-shadow">
                      {movie.title}
                    </p>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[#D4D4D4] ht-tabular">
                      <span>{movie.year || "—"}</span>
                      <span>·</span>
                      <span>{formatLangLabel(movie.original_language || movie.lang_code)}</span>
                      {runtimeLabel && (
                        <>
                          <span>·</span>
                          <span>{runtimeLabel}</span>
                        </>
                      )}
                      {votesLabel && (
                        <>
                          <span>·</span>
                          <span className="text-[#B3B3B3]">{votesLabel}</span>
                        </>
                      )}
                      {userStars > 0 && (
                        <>
                          <span>·</span>
                          <span className="font-bold text-[#46D369]">You: {userStars}★</span>
                        </>
                      )}
                    </div>
                  </div>
                </button>

                {/* Rich Structured Card Body */}
                <div className="flex flex-1 flex-col justify-between gap-2.5 p-3.5">
                  <div className="space-y-2">
                    {/* Primary Match Reason */}
                    <p className="line-clamp-1 text-xs font-bold text-white">
                      {reason}
                    </p>

                    {/* Structured Why-It-Matched Breakdown (genre, cast, director, vibe, era, timeline, franchise) */}
                    {eraLabel && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-[0.06em] ${
                            matchBreakdown?.sameFranchise
                              ? "border border-[#F5C518]/50 bg-[#F5C518]/15 text-[#F5C518]"
                              : "bg-white/[0.08] text-[#D4D4D8]"
                          }`}
                        >
                          {eraLabel}
                        </span>
                        {runtimeLabel && (
                          <span className="ht-tabular rounded-md bg-white/[0.08] px-2 py-0.5 text-xs font-semibold text-[#D4D4D8]">
                            {runtimeLabel}
                          </span>
                        )}
                      </div>
                    )}
                    {axisChips.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {axisChips.slice(0, isTv ? 3 : 4).map((chip) => (
                          <span
                            key={chip}
                            className="rounded-md bg-[#F5C518]/10 px-2 py-0.5 text-xs font-medium text-[#FDE68A]"
                          >
                            {chip}
                          </span>
                        ))}
                      </div>
                    ) : (
                      signalSummary.length > 0 && (
                        <p className="line-clamp-2 text-xs leading-snug text-[#F5C518]/90">
                          {signalSummary.join(" · ")}
                        </p>
                      )
                    )}

                    {/* Director, Cast & Genres */}
                    <div className="space-y-0.5 text-xs text-[#B3B3B3]">
                      {(movie.director || castList.length > 0) && (
                        <p className="line-clamp-1">
                          {movie.director ? `Dir. ${movie.director}` : ""}
                          {movie.director && castList.length > 0 ? " · " : ""}
                          {castList.length > 0 ? castList.join(", ") : ""}
                        </p>
                      )}
                      {movie.genres && movie.genres.length > 0 && (
                        <p className="line-clamp-1 text-[#A1A1AA]">
                          {movie.genres.slice(0, 3).join(" · ")}
                          {movie.moods && movie.moods.length > 0
                            ? ` · ${movie.moods[0]}`
                            : ""}
                        </p>
                      )}
                    </div>

                    {/* Synopsis Preview */}
                    {movie.overview && (
                      <p className="line-clamp-2 text-xs leading-relaxed text-[#CCCCCC]">
                        {movie.overview}
                      </p>
                    )}

                    {/* Honest Indian OTT / Global Availability */}
                    <p
                      className={`line-clamp-1 text-xs font-semibold ${
                        inIndia ? "text-[#46D369]" : "text-[#A3A3A3]"
                      }`}
                    >
                      {inIndia && platformLabel
                        ? `India OTT · ${platformLabel}`
                        : "Not on Indian OTT · Global Pick"}
                    </p>
                  </div>

                  {/* Card Actions */}
                  {(() => {
                    const directOtt = inIndia ? pickPrimaryOttAction(movie) : null;
                    return (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {directOtt && (
                          <button
                            type="button"
                            onClick={() =>
                              launchOttDeepLink(
                                directOtt.platform,
                                directOtt.package,
                                directOtt.tv_url,
                                directOtt.launch_url
                              )
                            }
                            className="min-h-[44px] w-full whitespace-nowrap rounded-lg bg-[#E50914] px-3 text-xs font-bold text-white transition-colors hover:bg-[#f40612] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E50914]"
                          >
                            {directOtt.is_direct
                              ? `Watch on ${directOtt.shortLabel}`
                              : `Find on ${directOtt.shortLabel}`}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenMovie(movie)}
                          className="min-h-[44px] flex-1 whitespace-nowrap rounded-lg bg-white/[0.1] px-2.5 text-xs font-bold text-white transition-colors hover:bg-white/[0.18] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        >
                          Details
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectAnchor(movie)}
                          className="min-h-[44px] flex-1 whitespace-nowrap rounded-lg border border-white/[0.12] bg-white/[0.04] px-2 text-xs font-semibold text-[#E5E5E5] transition-colors hover:bg-white/[0.12] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                        >
                          Match This
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleWatchlist(movie)}
                          aria-label={inWatchlist ? `Remove ${movie.title} from My List` : `Add ${movie.title} to My List`}
                          className={`min-h-[44px] whitespace-nowrap rounded-lg px-2.5 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                            inWatchlist
                              ? "bg-[#46D369]/20 text-[#46D369] hover:bg-[#46D369]/30"
                              : "border border-white/[0.12] bg-white/[0.04] text-white hover:bg-white/[0.14]"
                          }`}
                        >
                          {inWatchlist ? "✓ Saved" : "+ List"}
                        </button>
                      </div>
                    );
                  })()}
                </div>
              </article>
            );
          })}
          </div>
          {remainingMatches > 0 && (
            <div ref={loadMoreRef} className="flex justify-center pt-2">
              <button
                type="button"
                data-rail-item="true"
                onClick={() => setVisibleCount((prev) => Math.min(matches.length, prev + pageBatchSize))}
                className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/18 bg-[#181818] px-6 text-sm font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-[#232323]"
              >
                <span>Load more matches</span>
                <span className="ht-tabular text-xs text-[#B3B3B3]">({remainingMatches} left)</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Floating Circular Chatbot-Style Anchor Movie Bubble (hidden in Smart TV mode to prevent D-pad clutter) */}
      {!isTv && enrichedAnchor && (
        <div
          className={`fixed bottom-24 right-4 z-40 flex flex-col items-end gap-3 transition-[opacity,transform] duration-200 sm:bottom-6 sm:right-6 ${
            showFloatingCircle
              ? "pointer-events-auto translate-y-0 opacity-100"
              : "pointer-events-none translate-y-4 opacity-0"
          }`}
          aria-hidden={!showFloatingCircle}
        >
          {/* Expanded Compact Popover for the Typed / Selected Anchor Movie */}
          {floatingOpen && showFloatingCircle && (
            <div
              data-testid="similar-floating-anchor-popover"
              role="dialog"
              aria-label={`Anchor movie quick switcher for ${enrichedAnchor.title}`}
              className="w-[min(calc(100vw-2rem),360px)] overflow-hidden rounded-2xl border border-white/[0.14] bg-[#141414]/95 shadow-2xl backdrop-blur-xl"
            >
              {/* Anchor Movie Summary Header */}
              <div className="flex items-start gap-3 border-b border-white/[0.08] p-3.5">
                {anchorPosterSrc ? (
                  <img
                    src={anchorPosterSrc}
                    alt={enrichedAnchor.title}
                    width={44}
                    height={64}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="h-16 w-11 shrink-0 rounded-lg border border-white/[0.12] object-cover"
                  />
                ) : (
                  <div className="flex h-16 w-11 shrink-0 items-center justify-center rounded-lg border border-white/[0.12] bg-[#1E1E1E] text-xs font-bold text-[#9CA3AF]">
                    {enrichedAnchor.year || "Film"}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-[#F5C518]">
                    Matching Similar To
                  </p>
                  <p className="truncate text-sm font-bold text-white">
                    {enrichedAnchor.title}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-[#B3B3B3] tabular-nums">
                    {enrichedAnchor.year || "—"}
                    {" · "}
                    {formatLangLabel(enrichedAnchor.original_language || enrichedAnchor.lang_code)}
                    {anchorScore ? ` · ★ ${anchorScore}` : ""}
                    {anchorRuntime ? ` · ${anchorRuntime}` : ""}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-[#9CA3AF]">
                    {matches.length} matches shown
                    {anchorPlatforms ? ` · ${anchorPlatforms}` : " · Global title"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setFloatingOpen(false)}
                  aria-label="Close movie quick switcher"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#B3B3B3] transition-colors hover:bg-white/[0.1] hover:text-white focus-visible:outline-2 focus-visible:outline-white"
                >
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2}>
                    <path strokeLinecap="round" d="M6 6l12 12M18 6 6 18" />
                  </svg>
                </button>
              </div>

              {/* Type Another Movie Directly Inside Floating Bubble */}
              <div className="space-y-2.5 p-3.5">
                <div className="relative">
                  <input
                    ref={floatingInputRef}
                    type="search"
                    value={pickerQuery}
                    onChange={(e) => setPickerQuery(e.target.value)}
                    placeholder="Type any movie to switch matches…"
                    aria-label="Type a movie name to switch similar matches"
                    className="min-h-[44px] w-full rounded-xl border border-white/[0.15] bg-[#1C1C1C] px-3 text-xs text-white placeholder:text-[#9CA3AF] focus:border-white/50 focus:outline-none"
                  />
                  {globalPickerLoading && (
                    <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-[#A3A3A3]">
                      Searching…
                    </span>
                  )}
                </div>

                {/* Live Instant Search Suggestions */}
                {pickerQuery.trim().length > 0 && (
                  <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
                    {pickerResults.slice(0, 6).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          onSelectAnchor(m);
                          setPickerQuery("");
                          setFloatingOpen(false);
                        }}
                        className="flex min-h-[44px] w-full items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#1A1A1A] px-2.5 py-1.5 text-left transition-colors hover:border-white/25 hover:bg-[#242424]"
                      >
                        {m.poster_url ? (
                          <img
                            src={selectTmdbImageWidth(m.poster_url, "theatrical_poster", true) || m.poster_url}
                            alt=""
                            width={24}
                            height={36}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="h-9 w-6 shrink-0 rounded object-cover"
                          />
                        ) : (
                          <div className="flex h-9 w-6 shrink-0 items-center justify-center rounded bg-white/[0.08] text-xs font-bold text-[#9CA3AF]">
                            {m.year || "—"}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-white">{m.title}</p>
                          <p className="truncate text-xs text-[#B3B3B3] tabular-nums">
                            {m.year || "—"} · {formatLangLabel(m.original_language || m.lang_code)}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                )}

                {/* Quick Dimension Switcher */}
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick match mode">
                  {modeOptions.slice(0, 6).map((opt) => {
                    const active = matchMode === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setMatchMode(opt.key)}
                        className={`min-h-[44px] whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold transition-colors ${
                          active
                            ? "bg-white text-black"
                            : "border border-white/[0.1] bg-[#1B1B1B] text-[#CCCCCC] hover:border-white/30 hover:text-white"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {/* Quick Footer Actions */}
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setFloatingOpen(false);
                      onOpenMovie(enrichedAnchor);
                    }}
                    className="min-h-[44px] flex-1 whitespace-nowrap rounded-xl bg-[#E50914] px-3 text-xs font-bold text-white transition-colors hover:bg-[#f40612]"
                  >
                    Watch / Details
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setFloatingOpen(false);
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}
                    className="min-h-[44px] whitespace-nowrap rounded-xl border border-white/[0.14] bg-white/[0.06] px-3 text-xs font-semibold text-white transition-colors hover:bg-white/[0.14]"
                  >
                    Top
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Circular Chatbot-Style Anchor Movie Bubble Trigger */}
          <div className="group/fab flex items-center gap-2.5">
            {!floatingOpen && (
              <span className="pointer-events-none hidden max-w-[200px] truncate rounded-xl border border-white/[0.12] bg-[#141414]/95 px-3 py-1.5 text-xs font-semibold text-white opacity-0 shadow-lg backdrop-blur-md transition-opacity duration-200 group-hover/fab:opacity-100 group-focus-within/fab:opacity-100 sm:block">
                {enrichedAnchor.title}
              </span>
            )}
            <button
              type="button"
              data-testid="similar-floating-anchor-circle"
              aria-expanded={floatingOpen}
              aria-label={`Current anchor movie: ${enrichedAnchor.title}. ${floatingOpen ? "Close" : "Open"} quick movie switcher`}
              onClick={() => setFloatingOpen((v) => !v)}
              className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-[#E50914] bg-[#161616] shadow-[0_8px_28px_rgba(0,0,0,0.65)] transition-transform duration-200 hover:scale-105 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-[60px] sm:w-[60px]"
            >
              {anchorPosterSrc ? (
                <img
                  src={anchorPosterSrc}
                  alt={enrichedAnchor.title}
                  width={60}
                  height={60}
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover"
                />
              ) : (
                <span className="px-1 text-center text-xs font-bold leading-tight text-white">
                  {enrichedAnchor.title.slice(0, 12)}
                </span>
              )}
              <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent py-0.5 text-center text-xs font-bold text-white">
                {floatingOpen ? "Close" : "Anchor"}
              </span>
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
