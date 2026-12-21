"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HeroSpotlight } from "@/components/HeroSpotlight";
import { MobileBottomNav } from "@/components/MobileBottomNav";
import { MovieDetailModal } from "@/components/MovieDetailModal";
import { MovieRail } from "@/components/MovieRail";
import { MuseDiscoveries } from "@/components/MuseDiscoveries";
import { PairPhoneModal } from "@/components/PairPhoneModal";
import { PlusProfileModal } from "@/components/PlusProfileModal";
import { ProfileGate } from "@/components/ProfileGate";
import { SidebarNav } from "@/components/SidebarNav";
import { TasteHomeShelf } from "@/components/TasteHomeShelf";
import {
  fetchCatalogLanguage,
  fetchCatalogMeta,
  withBasePath,
} from "@/lib/apiClient";
import {
  getUnlockedProfileId,
  loadProfiles,
  saveProfiles,
  setUnlockedProfileId,
  toggleProfileListId,
  updateProfileRating,
} from "@/lib/profileStore";
import {
  buildTasteModel,
  computeMuseDiscoveries,
  rankTasteHome,
  tasteDailyKey,
} from "@/lib/tasteEngine";
import {
  calibrateTvZoom,
  handleSmartBack,
  normalizeTvKey,
  registerAndroidCallbacks,
  startNativeVoiceSearch,
} from "@/lib/tvBridge";
import type { CatalogMeta, Movie, Profile } from "@/lib/types";

export default function HomePage() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const [meta, setMeta] = useState<CatalogMeta | null>(null);
  const [moviesTe, setMoviesTe] = useState<Movie[]>([]);
  const [moviesHi, setMoviesHi] = useState<Movie[]>([]);
  const [moviesEn, setMoviesEn] = useState<Movie[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeLang, setActiveLang] = useState<"all" | "te" | "hi" | "en">("te");
  const [activeMood, setActiveMood] = useState("ALL");
  const [activePlatform, setActivePlatform] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [easyMode, setEasyMode] = useState(false);
  const [mobileTab, setMobileTab] = useState<"home" | "taste" | "muse" | "search" | "profile">("home");

  const [selectedMovie, setSelectedMovie] = useState<Movie | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const lastFocusedCardRef = useRef<number | null>(null);

  // Hydrate profiles + session unlock state (fresh session always lands on Who's watching?)
  useEffect(() => {
    const loaded = loadProfiles();
    setProfiles(loaded);
    const unlocked = getUnlockedProfileId();
    if (unlocked && loaded.some((p) => p.id === unlocked)) {
      setActiveProfileId(unlocked);
    } else {
      setActiveProfileId(null);
    }
    setHydrated(true);

    const zoom = calibrateTvZoom();
    if (zoom !== 1) {
      document.documentElement.style.zoom = String(zoom);
    }
  }, []);

  // Fast initial payload: fetch meta.json + catalog-te.json first; defer hi/en lazily
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [metaData, teData] = await Promise.all([
          fetchCatalogMeta(),
          fetchCatalogLanguage("te"),
        ]);
        if (cancelled) return;
        setMeta(metaData);
        setMoviesTe(teData);
        setLoading(false);

        // Background lazy load for Muse cross-language discoveries & language switch
        Promise.allSettled([
          fetchCatalogLanguage("hi"),
          fetchCatalogLanguage("en"),
        ]).then(([hiRes, enRes]) => {
          if (cancelled) return;
          if (hiRes.status === "fulfilled") setMoviesHi(hiRes.value);
          if (enRes.status === "fulfilled") setMoviesEn(enRes.value);
        });
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Failed to load catalog.");
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || null,
    [profiles, activeProfileId]
  );

  const allMovies = useMemo(
    () => [...moviesTe, ...moviesHi, ...moviesEn],
    [moviesTe, moviesHi, moviesEn]
  );

  const moviesById = useMemo(
    () => new Map(allMovies.map((m) => [m.id, m])),
    [allMovies]
  );

  const persistProfiles = useCallback((next: Profile[]) => {
    setProfiles(next);
    saveProfiles(next);
  }, []);

  const handleUnlock = useCallback((profile: Profile) => {
    setUnlockedProfileId(profile.id);
    setActiveProfileId(profile.id);
  }, []);

  const handleAddProfile = useCallback(
    (profile: Profile) => {
      persistProfiles([...profiles, profile]);
    },
    [profiles, persistProfiles]
  );

  const handleUpdateProfile = useCallback(
    (nextProfile: Profile) => {
      persistProfiles(profiles.map((p) => (p.id === nextProfile.id ? nextProfile : p)));
    },
    [profiles, persistProfiles]
  );

  const handleLockSwitch = useCallback(() => {
    setUnlockedProfileId(null);
    setActiveProfileId(null);
    setSelectedMovie(null);
    setPlusOpen(false);
    setPairOpen(false);
    setActiveMood("ALL");
    setActivePlatform("ALL");
    setSearchQuery("");
  }, []);

  const handleRate = useCallback(
    (movie: Movie, stars: number) => {
      if (!activeProfile) return;
      const updated = updateProfileRating(activeProfile, movie.id, stars);
      handleUpdateProfile(updated);
    },
    [activeProfile, handleUpdateProfile]
  );

  const handleToggleWatched = useCallback(
    (movie: Movie) => {
      if (!activeProfile) return;
      handleUpdateProfile(toggleProfileListId(activeProfile, "watched", movie.id));
    },
    [activeProfile, handleUpdateProfile]
  );

  const handleToggleDislike = useCallback(
    (movie: Movie) => {
      if (!activeProfile) return;
      handleUpdateProfile(toggleProfileListId(activeProfile, "dislikes", movie.id));
    },
    [activeProfile, handleUpdateProfile]
  );

  const resetFilters = useCallback(() => {
    setActiveMood("ALL");
    setActivePlatform("ALL");
    setSearchQuery("");
  }, []);

  const handleVoiceSearch = useCallback(() => {
    if (startNativeVoiceSearch()) return;
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (SpeechRec) {
      try {
        const rec = new SpeechRec() as {
          lang: string;
          onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
          start: () => void;
        };
        rec.lang = "en-IN";
        rec.onresult = (ev) => {
          const text = ev.results?.[0]?.[0]?.transcript || "";
          if (text) setSearchQuery(text);
        };
        rec.start();
        return;
      } catch {
        // fall back to opening phone pairing
      }
    }
    setPairOpen(true);
  }, []);

  // Register Android TV WebView callbacks
  useEffect(() => {
    return registerAndroidCallbacks({
      onVoiceResult: (q) => setSearchQuery(q),
      onRestoreFocus: () => {
        if (lastFocusedCardRef.current) {
          const el = document.querySelector<HTMLElement>(
            `[data-movie-id="${lastFocusedCardRef.current}"]`
          );
          el?.focus();
        }
      },
    });
  }, []);

  const openMovie = useCallback((mv: Movie) => {
    lastFocusedCardRef.current = mv.id;
    setSelectedMovie(mv);
  }, []);

  const closeMovieModal = useCallback(() => {
    setSelectedMovie(null);
    const targetId = lastFocusedCardRef.current;
    if (targetId && typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-movie-id="${targetId}"]`);
        el?.focus();
      });
    }
  }, []);

  // 3-tier Smart Back & D-pad key shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }
      const action = normalizeTvKey(e.key, e.keyCode);
      if (action.type === "back") {
        const handled = handleSmartBack({
          hasOpenModal: () => Boolean(selectedMovie || plusOpen || pairOpen),
          closeModal: () => {
            if (selectedMovie) closeMovieModal();
            setPlusOpen(false);
            setPairOpen(false);
          },
          hasActiveFilter: () => activeMood !== "ALL" || activePlatform !== "ALL" || Boolean(searchQuery),
          resetFilters,
          isScrolledDown: () => window.scrollY > 120,
          scrollToTop: () => window.scrollTo({ top: 0, behavior: "smooth" }),
        });
        if (handled !== "noop") e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedMovie, plusOpen, pairOpen, activeMood, activePlatform, searchQuery, resetFilters, closeMovieModal]);

  const dailyKey = useMemo(() => tasteDailyKey(), []);

  const tasteModel = useMemo(() => {
    const emptyData = {
      ratings: {},
      ratingTs: {},
      likes: [],
      dislikes: [],
      ignored: [],
      watched: [],
      watchlist: [],
      customItems: [],
      addons: [],
      events: [],
    };
    return buildTasteModel(moviesById, activeProfile?.data || emptyData);
  }, [moviesById, activeProfile]);

  const filteredMovies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const base =
      activeLang === "te"
        ? moviesTe
        : activeLang === "hi"
          ? moviesHi
          : activeLang === "en"
            ? moviesEn
            : allMovies;

    return base.filter((mv) => {
      if (activeMood !== "ALL" && !mv.moods.some((m) => m.toLowerCase() === activeMood.toLowerCase())) {
        return false;
      }
      if (activePlatform !== "ALL" && !mv.platforms.some((p) => p.toLowerCase() === activePlatform.toLowerCase())) {
        return false;
      }
      if (q) {
        const hay = `${mv.title} ${mv.director || ""} ${mv.cast || ""} ${mv.genres.join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeLang, moviesTe, moviesHi, moviesEn, allMovies, activeMood, activePlatform, searchQuery]);

  const tastePicks = useMemo(() => {
    const ranked = rankTasteHome(allMovies.length > 0 ? allMovies : moviesTe, tasteModel, dailyKey, 20);
    if (activePlatform === "ALL" && !searchQuery.trim()) return ranked;
    const allowedIds = new Set(filteredMovies.map((m) => m.id));
    return ranked.filter((m) => allowedIds.has(m.id));
  }, [allMovies, moviesTe, tasteModel, dailyKey, activePlatform, searchQuery, filteredMovies]);

  const musePicks = useMemo(() => {
    const topTasteIds = new Set(tastePicks.slice(0, 8).map((m) => m.id));
    return computeMuseDiscoveries(allMovies.length > 0 ? allMovies : moviesTe, tasteModel, topTasteIds, 8);
  }, [allMovies, moviesTe, tasteModel, tastePicks]);

  const newArrivals = useMemo(() => {
    if (!meta) return filteredMovies.slice(0, 20);
    const idSet = new Set(meta.new_arrivals);
    const hits = filteredMovies.filter((m) => idSet.has(m.id));
    return hits.length > 0 ? hits : filteredMovies.slice(0, 20);
  }, [meta, filteredMovies]);

  const classics = useMemo(() => {
    if (!meta) return [];
    const idSet = new Set(meta.classics_2000s);
    return filteredMovies.filter((m) => idSet.has(m.id));
  }, [meta, filteredMovies]);

  const heroMovie = newArrivals[0] || filteredMovies[0] || null;

  const handleDiceRoll = useCallback(() => {
    const pool = tastePicks.length > 0 ? tastePicks : filteredMovies;
    if (pool.length === 0) return;
    const idx = Math.floor(Math.random() * pool.length);
    openMovie(pool[idx]);
  }, [tastePicks, filteredMovies, openMovie]);

  const handleMobileTab = useCallback((tab: "home" | "taste" | "muse" | "search" | "profile") => {
    setMobileTab(tab);
    if (tab === "home") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (tab === "taste") {
      document.getElementById("section-taste-home")?.scrollIntoView({ behavior: "smooth" }) ||
        document.getElementById("ht-taste-onboard")?.scrollIntoView({ behavior: "smooth" });
    } else if (tab === "muse") {
      document.getElementById("section-muse-discoveries")?.scrollIntoView({ behavior: "smooth" });
    } else if (tab === "search") {
      document.getElementById("ht-mobile-search")?.focus();
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (tab === "profile") {
      setPlusOpen(true);
    }
  }, []);

  // Wait for hydration before deciding between gate and hub
  if (!hydrated) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#0e0d0b] text-[#b5ada0]">
        Loading Home Theatre AI...
      </main>
    );
  }

  // Fresh sessions always land on Who's watching?
  if (!activeProfile) {
    return (
      <ProfileGate
        profiles={profiles}
        onUnlock={handleUnlock}
        onAddProfile={handleAddProfile}
      />
    );
  }

  const ratings = activeProfile.data.ratings;
  const menu = meta?.menu || [];

  return (
    <div className={`flex min-h-screen bg-[#0e0d0b] text-[#f0ebe1] ${easyMode ? "easy-mode" : ""}`}>
      <SidebarNav
        activeProfile={activeProfile}
        activeMood={activeMood}
        activePlatform={activePlatform}
        activeLang={activeLang}
        menu={menu}
        searchQuery={searchQuery}
        easyMode={easyMode}
        onMoodChange={setActiveMood}
        onPlatformChange={setActivePlatform}
        onLangChange={setActiveLang}
        onSearchChange={setSearchQuery}
        onVoiceSearch={handleVoiceSearch}
        onOpenPairPhone={() => setPairOpen(true)}
        onOpenPlus={() => setPlusOpen(true)}
        onToggleEasyMode={() => setEasyMode((v) => !v)}
        onLockSwitch={handleLockSwitch}
        onDiceRoll={handleDiceRoll}
      />

      <main className="min-w-0 flex-1 pb-24 md:pb-12">
        <div
          className="mx-auto w-full"
          style={{
            maxWidth: "var(--stage-max-width)",
            paddingLeft: "var(--tv-safe-x)",
            paddingRight: "var(--tv-safe-x)",
            paddingTop: "var(--tv-safe-y)",
          }}
        >
          {/* Mobile compact header */}
          <header className="mb-4 flex items-center justify-between gap-2 md:hidden">
            <div className="flex items-center gap-2">
              <img
                src={withBasePath("/logo.svg")}
                alt="Home Theatre AI"
                className="h-8 w-8 rounded-md border border-[#f0ebe1]/15 bg-[#1b1916] p-0.5"
              />
              <span className="text-sm font-bold tracking-tight">Home Theatre AI</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleLockSwitch}
                className="min-h-[44px] rounded-xl border border-[#f0ebe1]/15 bg-[#1b1916] px-3 text-xs font-semibold text-[#c9a461]"
              >
                {activeProfile.name}
              </button>
            </div>
          </header>

          {/* Mobile search input */}
          <div className="mb-4 md:hidden">
            <input
              id="ht-mobile-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search movies, director, cast..."
              aria-label="Search movies"
              className="min-h-[44px] w-full rounded-xl border border-[#f0ebe1]/15 bg-[#141210] px-4 text-sm text-[#f0ebe1] placeholder:text-[#8f877b]"
            />
          </div>

          {loading ? (
            <div className="rounded-2xl border border-[#f0ebe1]/10 bg-[#141210] p-10 text-center text-sm text-[#b5ada0]">
              Loading catalog...
            </div>
          ) : loadError ? (
            <div className="rounded-2xl border border-[#e66c49]/40 bg-[#1b1916] p-8 text-center">
              <p className="text-sm font-semibold text-[#f07e5d]">{loadError}</p>
            </div>
          ) : (
            <>
              <HeroSpotlight movie={heroMovie} onOpenDetails={openMovie} />

              <TasteHomeShelf
                model={tasteModel}
                dailyKey={dailyKey}
                picks={tastePicks}
                ratings={ratings}
                onOpenMovie={openMovie}
                onResetFilters={resetFilters}
              />

              <MuseDiscoveries
                picks={musePicks}
                ratings={ratings}
                onOpenMovie={openMovie}
              />

              {filteredMovies.length === 0 ? (
                <div
                  id="ht-global-empty"
                  className="mt-8 rounded-2xl border border-dashed border-[#f0ebe1]/15 bg-[#141210] p-8 text-center"
                >
                  <p className="text-sm text-[#b5ada0]">No movies match your current search or filters.</p>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="mt-3 min-h-[44px] rounded-xl bg-[#e66c49] px-5 text-xs font-semibold text-[#0e0d0b]"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                <>
                  <div id="ht-global-empty" className="hidden" aria-hidden="true" />
                  <MovieRail
                    id="section-new_arrivals"
                    railId="rail-new_arrivals"
                    title="Just Added"
                    subtitle={`Updated ${meta?.build_day || "daily"} · modern OTT releases`}
                    movies={newArrivals}
                    ratings={ratings}
                    onOpenMovie={openMovie}
                  />

                  <MovieRail
                    id="section-all_picks"
                    railId="rail-all_picks"
                    title={
                      activeMood === "ALL"
                        ? `Top ${activeLang === "all" ? "Catalog" : activeLang.toUpperCase()} Picks`
                        : `${activeMood.charAt(0).toUpperCase() + activeMood.slice(1)} Picks`
                    }
                    subtitle={`${filteredMovies.length} movies available`}
                    movies={filteredMovies}
                    ratings={ratings}
                    onOpenMovie={openMovie}
                  />

                  {classics.length > 0 && (
                    <MovieRail
                      id="section-classics_2000s"
                      railId="rail-classics_2000s"
                      title="2000s Modern Classics"
                      subtitle="High-craft favourites since 2000"
                      movies={classics}
                      ratings={ratings}
                      onOpenMovie={openMovie}
                    />
                  )}
                </>
              )}
            </>
          )}
        </div>
      </main>

      <MobileBottomNav activeTab={mobileTab} onSelect={handleMobileTab} />

      <MovieDetailModal
        movie={selectedMovie}
        allMovies={allMovies.length > 0 ? allMovies : moviesTe}
        excludedIds={tasteModel.excludedIds}
        userRating={selectedMovie ? activeProfile.data.ratings[String(selectedMovie.id)] || 0 : 0}
        isWatched={selectedMovie ? activeProfile.data.watched.includes(selectedMovie.id) : false}
        isDisliked={selectedMovie ? activeProfile.data.dislikes.includes(selectedMovie.id) : false}
        onClose={closeMovieModal}
        onRate={handleRate}
        onToggleWatched={handleToggleWatched}
        onToggleDislike={handleToggleDislike}
        onOpenMovie={openMovie}
      />

      <PlusProfileModal
        open={plusOpen}
        profile={activeProfile}
        allMovies={allMovies.length > 0 ? allMovies : moviesTe}
        onClose={() => setPlusOpen(false)}
        onUpdateProfile={handleUpdateProfile}
        onLockSwitch={handleLockSwitch}
      />

      <PairPhoneModal open={pairOpen} onClose={() => setPairOpen(false)} />
    </div>
  );
}
