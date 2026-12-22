"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HeroSpotlight } from "@/components/HeroSpotlight";
import { MobileBottomNav, type MobileNavTab } from "@/components/MobileBottomNav";
import { MobileFilterSheet } from "@/components/MobileFilterSheet";
import { MovieDetailModal } from "@/components/MovieDetailModal";
import { MovieRail } from "@/components/MovieRail";
import { MuseDiscoveries } from "@/components/MuseDiscoveries";
import { OttLogo } from "@/components/OttLogo";
import { PairPhoneModal } from "@/components/PairPhoneModal";
import { PlusProfileModal } from "@/components/PlusProfileModal";
import { ProfileGate } from "@/components/ProfileGate";
import { PWAInstallButton } from "@/components/PWAInstallButton";
import { SearchResultsStage } from "@/components/SearchResultsStage";
import { SidebarNav } from "@/components/SidebarNav";
import { SmartSearchBox } from "@/components/SmartSearchBox";
import { TasteHomeShelf } from "@/components/TasteHomeShelf";
import { VoiceAssistantModal } from "@/components/VoiceAssistantModal";
import {
  fetchCatalogLanguage,
  fetchCatalogMeta,
  postEventsBatch,
  postImpressionsBatch,
  smartSearchCatalog,
  withBasePath,
  type SmartSearchApiResponse,
} from "@/lib/apiClient";
import { logoutSession } from "@/lib/authClient";
import {
  getNeonAuthSession,
  isNeonAuthConfigured,
  linkGuestProfileToGoogle,
  PENDING_GUEST_TRANSFER_KEY,
  signOutNeonAuth,
} from "@/lib/neonAuth";
import { dedupeCanonicalEntities } from "@/lib/canonicalEntity";
import {
  detectBrowserDeviceProfile,
  detectDeviceProfile,
  isDedicatedTvRemoteKeyEvent,
  loadTvOverrideMode,
  saveTvOverrideMode,
  type DeviceProfile,
  type TvOverrideMode,
} from "@/lib/deviceProfile";
import { createImpressionTracker, type ImpressionTracker } from "@/lib/impressionTracker";
import { matchPlatformFilter } from "@/lib/ottPlatforms";
import { searchMoviesWithNearby } from "@/lib/smartSearch";
import {
  assessIndianOttAvailability,
  assessMovieQualityAndOutliers,
  computeCatalogQualityStats,
  recommendOttPlatforms,
} from "@/lib/outlierDetector";
import {
  getUnlockedProfileId,
  loadProfiles,
  recordInProgress,
  recordMovieOpen,
  recordSearchEvent,
  saveProfiles,
  setUnlockedProfileId,
  toggleProfileListId,
  updateProfileRating,
} from "@/lib/profileStore";
import { createRailFocusMemory, moveSpatialFocus } from "@/lib/spatialNav";
import { flushSyncQueue } from "@/lib/syncQueue";
import {
  createInitialSyncState,
  loadSyncOptIn,
  saveSyncOptIn,
  transitionSyncMode,
  type SyncState,
} from "@/lib/syncStateMachine";
import {
  buildTasteModel,
  computeMuseDiscoveries,
  rankSurface,
  rankTasteHome,
  tasteDailyKey,
} from "@/lib/tasteEngine";
import {
  calibrateTvZoom,
  handleSmartBack,
  normalizeTvKey,
  registerAndroidCallbacks,
} from "@/lib/tvBridge";
import type { CatalogMeta, Movie, Profile, QueuedImpression } from "@/lib/types";

interface SpeechRecInstance {
  lang: string;
  interimResults?: boolean;
  maxAlternatives?: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  start: () => void;
  stop: () => void;
}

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
  const [tvOverride, setTvOverride] = useState<TvOverrideMode>("auto");
  const [remoteKeyDetected, setRemoteKeyDetected] = useState(false);
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile>(() =>
    detectDeviceProfile("", 1280, 720)
  );
  const [mobileTab, setMobileTab] = useState<MobileNavTab>("home");

  const [selectedMovie, setSelectedMovie] = useState<Movie | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [syncState, setSyncState] = useState<SyncState>(() => createInitialSyncState(false, 0));
  const [queuedImpressions, setQueuedImpressions] = useState<QueuedImpression[]>([]);
  const [undoDismiss, setUndoDismiss] = useState<{ movie: Movie } | null>(null);
  const [isListeningVoice, setIsListeningVoice] = useState(false);
  const [voiceToast, setVoiceToast] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [remoteSearch, setRemoteSearch] = useState<SmartSearchApiResponse | null>(null);
  const [remoteSearchLoading, setRemoteSearchLoading] = useState(false);

  const lastFocusedCardRef = useRef<number | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speechRecRef = useRef<SpeechRecInstance | null>(null);
  const railMemoryRef = useRef(createRailFocusMemory());
  const trackerRef = useRef<ImpressionTracker | null>(null);

  const showVoiceToast = useCallback((msg: string, durationMs = 3500) => {
    setVoiceToast(msg);
    if (voiceToastTimerRef.current) clearTimeout(voiceToastTimerRef.current);
    voiceToastTimerRef.current = setTimeout(() => setVoiceToast(null), durationMs);
  }, []);

  // Hydrate profiles, TV override preference, and session unlock state
  useEffect(() => {
    const loaded = loadProfiles();
    setProfiles(loaded);
    const unlocked = getUnlockedProfileId();
    if (unlocked && loaded.some((p) => p.id === unlocked)) {
      setActiveProfileId(unlocked);
    } else {
      setActiveProfileId(null);
    }
    setTvOverride(loadTvOverrideMode());
    setSyncState(createInitialSyncState(loadSyncOptIn(), 0));
    setHydrated(true);

    // Restore Google OAuth session from Neon Auth when returning from callback
    if (!unlocked && isNeonAuthConfigured()) {
      let cancelled = false;
      void getNeonAuthSession().then((session) => {
        if (cancelled || !session?.user) return;
        const current = loadProfiles();
        let pendingTransferId: string | null = null;
        try {
          pendingTransferId = window.sessionStorage.getItem(PENDING_GUEST_TRANSFER_KEY);
          window.sessionStorage.removeItem(PENDING_GUEST_TRANSFER_KEY);
        } catch {
          pendingTransferId = null;
        }
        const linked = linkGuestProfileToGoogle(current, session.user, pendingTransferId);
        const { profile } = linked;
        if (linked.isNew || linked.copied) {
          saveProfiles(linked.profiles);
          setProfiles(linked.profiles);
        }
        setUnlockedProfileId(profile.id);
        setActiveProfileId(profile.id);
      });
      return () => {
        cancelled = true;
      };
    }
  }, []);

  // Automatic multi-device & Smart TV ecosystem detector
  // Reacts to resize, orientationchange, pointer/hover media queries, late Android TV bridge injection, and TV remote keys
  useEffect(() => {
    const updateDevice = () => {
      const next = detectBrowserDeviceProfile(tvOverride, { remoteKeyDetected });
      setDeviceProfile(next);
      document.documentElement.classList.toggle("ht-tv-mode", next.isTv);
      const zoom = calibrateTvZoom(next.isTv);
      document.documentElement.style.zoom = zoom !== 1 ? String(zoom) : "";
    };
    updateDevice();
    window.addEventListener("resize", updateDevice);
    window.addEventListener("orientationchange", updateDevice);

    const mqCoarse =
      typeof window.matchMedia === "function" ? window.matchMedia("(pointer: coarse)") : null;
    const mqHover =
      typeof window.matchMedia === "function" ? window.matchMedia("(hover: none)") : null;
    mqCoarse?.addEventListener?.("change", updateDevice);
    mqHover?.addEventListener?.("change", updateDevice);

    // Re-check briefly after mount in case Android TV WebView injects HTAndroidBridge asynchronously
    const bridgeTimer = window.setTimeout(updateDevice, 350);

    return () => {
      window.clearTimeout(bridgeTimer);
      window.removeEventListener("resize", updateDevice);
      window.removeEventListener("orientationchange", updateDevice);
      mqCoarse?.removeEventListener?.("change", updateDevice);
      mqHover?.removeEventListener?.("change", updateDevice);
    };
  }, [tvOverride, remoteKeyDetected]);

  // Automatic Smart TV remote-control sensing (DPAD_CENTER, Tizen Return, webOS Back, Media/Channel keys)
  useEffect(() => {
    const onRemoteSense = (e: KeyboardEvent) => {
      if (isDedicatedTvRemoteKeyEvent(e.key, e.keyCode)) {
        setRemoteKeyDetected((already) => {
          if (!already && tvOverride !== "force-off") {
            showVoiceToast("Smart TV remote detected — 10-Foot TV Mode enabled.", 3200);
          }
          return true;
        });
      }
    };
    window.addEventListener("keydown", onRemoteSense, { passive: true });
    return () => window.removeEventListener("keydown", onRemoteSense);
  }, [tvOverride, showVoiceToast]);

  const handleToggleTvMode = useCallback(() => {
    setTvOverride((prev) => {
      let next: TvOverrideMode;
      if (deviceProfile.isTv) {
        next = deviceProfile.autoDetectedTv ? "force-off" : "auto";
      } else {
        next = prev === "force-off" && deviceProfile.autoDetectedTv ? "auto" : "force-on";
      }
      saveTvOverrideMode(next);
      return next;
    });
  }, [deviceProfile.isTv, deviceProfile.autoDetectedTv]);

  // Dwell-gated impression tracker (400ms preview debounce / 1500ms impression threshold)
  useEffect(() => {
    const tracker = createImpressionTracker({
      onImpression: (imp) => {
        setQueuedImpressions((prev) => {
          const idx = prev.findIndex((p) => p.client_impression_id === imp.client_impression_id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = imp;
            return copy;
          }
          return [...prev.slice(-499), imp];
        });
      },
    });
    trackerRef.current = tracker;
    return () => {
      tracker.dispose();
      trackerRef.current = null;
    };
  }, []);

  // Clear timers & active speech recognition on unmount
  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      if (voiceToastTimerRef.current) clearTimeout(voiceToastTimerRef.current);
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
    };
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
    () => dedupeCanonicalEntities([...moviesTe, ...moviesHi, ...moviesEn]),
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

  const handleToggleSyncOptIn = useCallback((enabled: boolean) => {
    saveSyncOptIn(enabled);
    setSyncState((prev) => transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled }));
  }, []);

  // Opt-in idempotent sync flush: 0 network calls when optInEnabled === false
  useEffect(() => {
    if (!syncState.optInEnabled || !activeProfile) return;
    const pendingEvents = activeProfile.data.events.filter((e) => e.synced !== true);
    const pendingImps = queuedImpressions.filter((i) => i.synced !== true);
    if (pendingEvents.length === 0 && pendingImps.length === 0) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await flushSyncQueue({
        optInEnabled: syncState.optInEnabled,
        events: activeProfile.data.events,
        impressions: queuedImpressions,
        transport: {
          sendEvents: postEventsBatch,
          sendImpressions: postImpressionsBatch,
        },
      });
      if (cancelled || !result.attempted) return;

      if (result.ackedEventIds.length > 0) {
        handleUpdateProfile({
          ...activeProfile,
          data: { ...activeProfile.data, events: result.events },
        });
      }
      if (result.ackedImpressionIds.length > 0) {
        setQueuedImpressions(result.impressions);
      }

      const remaining =
        result.events.filter((e) => e.synced !== true).length +
        result.impressions.filter((i) => i.synced !== true).length;

      setSyncState((prev) =>
        result.error
          ? transitionSyncMode(prev, {
              type: "SYNC_FAILED",
              error: result.error,
              pendingCount: remaining,
            })
          : transitionSyncMode(prev, {
              type: "SYNC_SUCCEEDED",
              syncedAt: Date.now(),
              pendingCount: remaining,
            })
      );
    }, 1200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [syncState.optInEnabled, activeProfile, queuedImpressions, handleUpdateProfile]);

  const handleLockSwitch = useCallback(() => {
    void logoutSession();
    void signOutNeonAuth();
    setUnlockedProfileId(null);
    setActiveProfileId(null);
    setSelectedMovie(null);
    setPlusOpen(false);
    setPairOpen(false);
    setFilterSheetOpen(false);
    setUndoDismiss(null);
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

  const handleToggleWatchlist = useCallback(
    (movie: Movie) => {
      if (!activeProfile) return;
      handleUpdateProfile(toggleProfileListId(activeProfile, "watchlist", movie.id));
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

  const handleOttLaunch = useCallback(
    (movie: Movie, platform: string) => {
      if (!activeProfile) return;
      handleUpdateProfile(recordInProgress(activeProfile, movie.id, platform));
    },
    [activeProfile, handleUpdateProfile]
  );

  const handleDismissMovie = useCallback(
    (movie: Movie) => {
      if (!activeProfile) return;
      if (activeProfile.data.ignored.includes(movie.id)) return;
      handleUpdateProfile(toggleProfileListId(activeProfile, "ignored", movie.id));
      setUndoDismiss({ movie });
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => {
        setUndoDismiss(null);
      }, 5000);
    },
    [activeProfile, handleUpdateProfile]
  );

  const handleUndoDismiss = useCallback(() => {
    if (!activeProfile || !undoDismiss) return;
    if (activeProfile.data.ignored.includes(undoDismiss.movie.id)) {
      handleUpdateProfile(toggleProfileListId(activeProfile, "ignored", undoDismiss.movie.id));
    }
    setUndoDismiss(null);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, [activeProfile, undoDismiss, handleUpdateProfile]);

  const resetFilters = useCallback(() => {
    setActiveMood("ALL");
    setActivePlatform("ALL");
    setSearchQuery("");
  }, []);

  /**
   * Device-specific Voice Search:
   * - Smart TV (`deviceProfile.voiceMode === "phone_remote"`): opens Phone Mic Remote pairing
   *   (with optional native Android TV remote mic action inside the modal).
   * - Mobile, Tablet, Foldable, Laptop, Desktop (`deviceProfile.voiceMode === "built_in_mic"`):
   *   uses the device's built-in browser microphone directly via Web Speech API.
   */
  const handleVoiceSearch = useCallback(() => {
    if (deviceProfile.voiceMode === "phone_remote") {
      setPairOpen(true);
      return;
    }
    setAssistantOpen(true);
  }, [deviceProfile.voiceMode]);

  // Register Android TV WebView callbacks
  useEffect(() => {
    return registerAndroidCallbacks({
      onVoiceResult: (q) => {
        setSearchQuery(q);
        showVoiceToast(`Voice search: "${q}"`, 2500);
      },
      onRestoreFocus: () => {
        const focusId = lastFocusedCardRef.current;
        if (focusId !== null && Number.isInteger(focusId)) {
          const el = document.querySelector<HTMLElement>(`[data-movie-id="${focusId}"]`);
          el?.focus();
        }
      },
    });
  }, [showVoiceToast]);

  const activeProfileRef = useRef<Profile | null>(null);
  activeProfileRef.current = activeProfile;
  const handleUpdateProfileRef = useRef(handleUpdateProfile);
  handleUpdateProfileRef.current = handleUpdateProfile;

  // Local behavioral data collection for search queries (debounced, works offline/dev mode)
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) return;
    const timer = setTimeout(() => {
      const current = activeProfileRef.current;
      if (!current) return;
      const next = recordSearchEvent(current, trimmed);
      if (next !== current) {
        handleUpdateProfileRef.current(next);
      }
    }, 800);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const openMovie = useCallback(
    (mv: Movie, surface?: string, position?: number) => {
      lastFocusedCardRef.current = mv.id;
      if (surface) {
        trackerRef.current?.onClick(surface, mv.id, position ?? 0);
      }
      const current = activeProfileRef.current;
      if (current) {
        const next = recordMovieOpen(current, mv.id, surface || "catalog");
        if (next !== current) {
          handleUpdateProfileRef.current(next);
        }
      }
      setSelectedMovie(mv);
    },
    []
  );

  const closeMovieModal = useCallback(() => {
    setSelectedMovie(null);
    const targetId = lastFocusedCardRef.current;
    if (targetId !== null && Number.isInteger(targetId) && typeof window !== "undefined") {
      window.requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(`[data-movie-id="${targetId}"]`);
        el?.focus();
      });
    }
  }, []);

  const menu = useMemo(() => meta?.menu || [], [meta]);

  // 4-Direction Spatial D-pad Nav, `/` Search Shortcut, `1-9` TV Mood Jump, & 3-tier Smart Back
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextField =
        Boolean(target) &&
        (target!.tagName === "INPUT" ||
          target!.tagName === "TEXTAREA" ||
          target!.tagName === "SELECT" ||
          target!.isContentEditable);

      if (isTextField) {
        if (e.key === "Escape") {
          target?.blur();
        }
        return;
      }

      // Desktop `/` shortcut focuses search bar immediately
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const searchInput =
          (document.getElementById("ht-sidebar-search") as HTMLInputElement | null) ||
          (document.getElementById("ht-mobile-search") as HTMLInputElement | null);
        if (searchInput && searchInput.offsetParent !== null) {
          e.preventDefault();
          searchInput.focus();
          return;
        }
      }

      const action = normalizeTvKey(e.key, e.keyCode);

      if (action.type === "back") {
        const handled = handleSmartBack({
          hasOpenModal: () => Boolean(selectedMovie || plusOpen || pairOpen || filterSheetOpen),
          closeModal: () => {
            if (selectedMovie) closeMovieModal();
            setPlusOpen(false);
            setPairOpen(false);
            setFilterSheetOpen(false);
          },
          hasActiveFilter: () =>
            activeMood !== "ALL" || activePlatform !== "ALL" || Boolean(searchQuery),
          resetFilters,
          isScrolledDown: () => window.scrollY > 120,
          scrollToTop: () => window.scrollTo({ top: 0, behavior: "smooth" }),
        });
        if (handled !== "noop") e.preventDefault();
        return;
      }

      // 1-9 mood quick-jump on Smart TV
      if (action.type === "shortcut" && deviceProfile.isTv && !selectedMovie && !plusOpen && !pairOpen) {
        const item = menu[action.digit - 1];
        if (item) {
          e.preventDefault();
          setActiveMood(item.key);
        }
        return;
      }

      // 4-direction spatial navigation on Smart TV or when navigating movie cards
      if (
        (action.type === "up" ||
          action.type === "down" ||
          action.type === "left" ||
          action.type === "right") &&
        !selectedMovie &&
        !plusOpen &&
        !pairOpen &&
        !filterSheetOpen
      ) {
        const activeEl = document.activeElement as HTMLElement | null;
        const onRailCard = activeEl?.dataset.focusGroup === "rail";
        if (deviceProfile.isTv || onRailCard) {
          const moved = moveSpatialFocus(action.type, { memory: railMemoryRef.current });
          if (moved) {
            e.preventDefault();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedMovie,
    plusOpen,
    pairOpen,
    filterSheetOpen,
    activeMood,
    activePlatform,
    searchQuery,
    deviceProfile.isTv,
    menu,
    resetFilters,
    closeMovieModal,
  ]);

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
      inProgress: [],
      customItems: [],
      addons: [],
      events: [],
    };
    return buildTasteModel(moviesById, activeProfile?.data || emptyData);
  }, [moviesById, activeProfile]);

  const activeCatalog = useMemo(
    () => (allMovies.length > 0 ? allMovies : moviesTe),
    [allMovies, moviesTe]
  );

  const catalogQualityStats = useMemo(
    () => computeCatalogQualityStats(activeCatalog),
    [activeCatalog]
  );

  const smartSearchResult = useMemo(
    () =>
      searchMoviesWithNearby(activeCatalog, searchQuery, {
        activeLang,
        activePlatform,
        activeMood,
        excludedIds: new Set(activeProfile?.data.ignored || []),
        directLimit: 24,
        nearbyLimit: 12,
      }),
    [activeCatalog, searchQuery, activeLang, activePlatform, activeMood, activeProfile]
  );

  // Debounced full-DB + Gemini LLM + TMDB internet fallback search when local hits are weak or missing
  useEffect(() => {
    const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || "").trim();
    const q = searchQuery.trim();
    if (!apiBase || q.length < 2) {
      setRemoteSearch(null);
      setRemoteSearchLoading(false);
      return;
    }
    const topLocal = smartSearchResult.directMatches[0];
    if (topLocal && topLocal.score >= 85) {
      setRemoteSearch(null);
      setRemoteSearchLoading(false);
      return;
    }
    let cancelled = false;
    setRemoteSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await smartSearchCatalog(q, {
          lang: activeLang,
          limit: 16,
          useLlm: true,
          useInternet: true,
        });
        if (!cancelled) {
          setRemoteSearch(res);
        }
      } catch {
        if (!cancelled) {
          setRemoteSearch(null);
        }
      } finally {
        if (!cancelled) {
          setRemoteSearchLoading(false);
        }
      }
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, activeLang, smartSearchResult.directMatches]);

  const filteredMovies = useMemo(() => {
    const q = searchQuery.trim();
    if (q.length >= 2) {
      // Combine typo-tolerant direct matches with nearby matches so users never hit false dead ends
      const combined = [
        ...smartSearchResult.directMatches.map((d) => d.movie),
        ...smartSearchResult.nearbyMovies.map((n) => n.movie),
      ];
      return combined;
    }

    const base =
      activeLang === "te"
        ? moviesTe
        : activeLang === "hi"
          ? moviesHi
          : activeLang === "en"
            ? moviesEn
            : allMovies;

    const ignoredSet = new Set(activeProfile?.data.ignored || []);

    const matches = base.filter((mv) => {
      if (ignoredSet.has(mv.id)) return false;
      if (
        activeMood !== "ALL" &&
        !mv.moods.some((m) => m.toLowerCase() === activeMood.toLowerCase())
      ) {
        return false;
      }
      if (!matchPlatformFilter(mv.platforms, activePlatform)) {
        return false;
      }
      if (q) {
        const hay = `${mv.title} ${mv.director || ""} ${mv.cast || ""} ${mv.genres.join(" ")} ${mv.platforms.join(" ")}`.toLowerCase();
        if (!hay.includes(q.toLowerCase())) return false;
      }
      return true;
    });

    // Rank by Empirical Bayes outlier-damped quality + verified Indian OTT availability
    return [...matches].sort((a, b) => {
      const qaA = assessMovieQualityAndOutliers(a, catalogQualityStats);
      const qaB = assessMovieQualityAndOutliers(b, catalogQualityStats);
      const ottA = assessIndianOttAvailability(a, activePlatform);
      const ottB = assessIndianOttAvailability(b, activePlatform);
      const scoreA =
        qaA.calibratedQuality + (ottA.availableInIndia ? 0.12 : -0.14) + (a.is_new ? 0.04 : 0);
      const scoreB =
        qaB.calibratedQuality + (ottB.availableInIndia ? 0.12 : -0.14) + (b.is_new ? 0.04 : 0);
      return scoreB - scoreA || a.id - b.id;
    });
  }, [
    activeLang,
    moviesTe,
    moviesHi,
    moviesEn,
    allMovies,
    activeProfile,
    activeMood,
    activePlatform,
    searchQuery,
    smartSearchResult,
    catalogQualityStats,
  ]);

  const activeFilters = useMemo(
    () => ({
      activePlatform,
      activeLang,
      activeMood,
    }),
    [activePlatform, activeLang, activeMood]
  );

  const recommendedOtts = useMemo(
    () => recommendOttPlatforms(activeCatalog, tasteModel, { activeLang, limit: 5 }),
    [activeCatalog, tasteModel, activeLang]
  );

  const tastePicks = useMemo(() => {
    const ranked = rankTasteHome(activeCatalog, tasteModel, dailyKey, 20, activeFilters);
    if (!searchQuery.trim()) return ranked;
    const allowedIds = new Set(filteredMovies.map((m) => m.id));
    return ranked.filter((m) => allowedIds.has(m.id));
  }, [activeCatalog, tasteModel, dailyKey, activeFilters, searchQuery, filteredMovies]);

  const musePicks = useMemo(() => {
    const topTasteIds = new Set(tastePicks.slice(0, 8).map((m) => m.id));
    const picks = computeMuseDiscoveries(activeCatalog, tasteModel, topTasteIds, 8, activeFilters);
    if (!searchQuery.trim()) return picks;
    const allowedIds = new Set(filteredMovies.map((m) => m.id));
    return picks.filter((p) => allowedIds.has(p.movie.id));
  }, [activeCatalog, tasteModel, tastePicks, activeFilters, searchQuery, filteredMovies]);

  const watchlistMovies = useMemo(() => {
    const ids = activeProfile?.data.watchlist || [];
    const out: Movie[] = [];
    for (const id of ids) {
      const m = moviesById.get(id);
      if (m) out.push(m);
    }
    return out;
  }, [activeProfile, moviesById]);

  const continueWatchingCards = useMemo(() => {
    const inProgressIds = (activeProfile?.data.inProgress || []).map((e) => e.movie_id);
    if (inProgressIds.length === 0) return [];
    return rankSurface("continue_watching", activeCatalog, tasteModel, {
      limit: 12,
      inProgressIds,
      activePlatform,
    });
  }, [activeProfile, activeCatalog, tasteModel, activePlatform]);

  const becauseYouWatchedCards = useMemo(() => {
    if (!tasteModel.anchorMovie) return [];
    const cards = rankSurface("because_you_watched", activeCatalog, tasteModel, {
      limit: 14,
      dailyKey,
      ...activeFilters,
    });
    if (!searchQuery.trim()) return cards;
    const allowedIds = new Set(filteredMovies.map((m) => m.id));
    return cards.filter((c) => allowedIds.has(c.movie.id));
  }, [activeCatalog, tasteModel, dailyKey, activeFilters, searchQuery, filteredMovies]);

  const weeknightCards = useMemo(
    () =>
      rankSurface("weeknight_sub2h", filteredMovies.length > 0 ? filteredMovies : activeCatalog, tasteModel, {
        limit: 14,
        dailyKey,
        ...activeFilters,
      }),
    [filteredMovies, activeCatalog, tasteModel, dailyKey, activeFilters]
  );

  const trendingCards = useMemo(
    () =>
      rankSurface("trending_velocity", filteredMovies.length > 0 ? filteredMovies : activeCatalog, tasteModel, {
        limit: 14,
        dailyKey,
        ...activeFilters,
      }),
    [filteredMovies, activeCatalog, tasteModel, dailyKey, activeFilters]
  );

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

  const heroMovie = useMemo(() => {
    const pool = newArrivals.length > 0 ? newArrivals : filteredMovies;
    if (pool.length === 0) return null;
    // Prefer a verified Indian OTT release with credible votes over low-vote outliers
    const verifiedIndian = pool.find((m) => {
      const ott = assessIndianOttAvailability(m, activePlatform);
      const qa = assessMovieQualityAndOutliers(m, catalogQualityStats);
      return ott.availableInIndia && !qa.isLowVoteOutlier;
    });
    return verifiedIndian || pool[0];
  }, [newArrivals, filteredMovies, activePlatform, catalogQualityStats]);

  const activeFilterCount =
    (activeMood !== "ALL" ? 1 : 0) +
    (activePlatform !== "ALL" ? 1 : 0) +
    (activeLang !== "te" ? 1 : 0);

  const handleDiceRoll = useCallback(() => {
    const pool = tastePicks.length > 0 ? tastePicks : filteredMovies;
    if (pool.length === 0) return;
    const idx = Math.floor(Math.random() * pool.length);
    openMovie(pool[idx], "dice", idx);
  }, [tastePicks, filteredMovies, openMovie]);

  const focusSearchInput = useCallback(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
    window.setTimeout(() => {
      const candidates = [
        document.getElementById("ht-mobile-search"),
        document.getElementById("ht-sidebar-search"),
      ];
      candidates.find((node) => node instanceof HTMLInputElement && node.getClientRects().length > 0)?.focus();
    }, 180);
  }, []);

  const handleMobileTab = useCallback((tab: MobileNavTab) => {
    setMobileTab(tab);
    if (tab === "home") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (tab === "search") {
      focusSearchInput();
    } else if (tab === "list") {
      document.getElementById("section-watchlist")?.scrollIntoView({ behavior: "smooth" });
    } else if (tab === "profile") {
      setPlusOpen(true);
    }
  }, [focusSearchInput]);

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
        catalogMovies={allMovies.length > 0 ? allMovies : moviesTe}
        onUnlock={handleUnlock}
        onAddProfile={handleAddProfile}
        onUpdateProfile={handleUpdateProfile}
        onSelectPrimaryLang={(lang) => setActiveLang(lang)}
      />
    );
  }

  const ratings = activeProfile.data.ratings;
  const weeknightSubtitles = Object.fromEntries(
    weeknightCards.filter((c) => c.reason).map((c) => [c.movie.id, c.reason!])
  );
  const trendingSubtitles = Object.fromEntries(
    trendingCards.filter((c) => c.reason).map((c) => [c.movie.id, c.reason!])
  );

  return (
    <div
      data-ecosystem={deviceProfile.ecosystem}
      data-form-factor={deviceProfile.formFactor}
      data-voice-mode={deviceProfile.voiceMode}
      data-tv-source={deviceProfile.tvDetectionSource}
      className={`flex min-h-screen bg-[#0e0d0b] text-[#f0ebe1] ${easyMode ? "easy-mode" : ""} ${
        deviceProfile.isTv ? "ht-tv-mode" : ""
      }`}
    >
      <SidebarNav
        activeProfile={activeProfile}
        deviceProfile={deviceProfile}
        activeMood={activeMood}
        activePlatform={activePlatform}
        activeLang={activeLang}
        activeDestination={mobileTab}
        menu={menu}
        searchQuery={searchQuery}
        searchResult={smartSearchResult}
        easyMode={easyMode}
        tvOverride={tvOverride}
        isListeningVoice={isListeningVoice}
        onNavigate={handleMobileTab}
        onMoodChange={setActiveMood}
        onPlatformChange={setActivePlatform}
        onLangChange={setActiveLang}
        onSearchChange={setSearchQuery}
        onSelectSearchMovie={(m, source, pos) => openMovie(m, source, pos)}
        onVoiceSearch={handleVoiceSearch}
        onOpenPairPhone={() => setPairOpen(true)}
        onOpenPlus={() => setPlusOpen(true)}
        onToggleEasyMode={() => setEasyMode((v) => !v)}
        onToggleTvMode={handleToggleTvMode}
        onLockSwitch={handleLockSwitch}
        onDiceRoll={handleDiceRoll}
      />

      <main className="min-w-0 flex-1 pb-[calc(88px+env(safe-area-inset-bottom))] md:pb-12">
        <div
          className="mx-auto w-full"
          style={{
            maxWidth: "var(--stage-max-width)",
            paddingLeft: "var(--tv-safe-x)",
            paddingRight: "var(--tv-safe-x)",
            paddingTop: "var(--tv-safe-y)",
          }}
        >
          {/* Mobile compact header (<768px) with built-in device Voice Mic + PWA Install */}
          <header className="ht-mobile-header mb-3 flex items-center justify-between gap-2 md:hidden">
            <div className="flex min-w-0 items-center gap-2">
              <img
                src={withBasePath("/logo.svg")}
                alt="Home Theatre AI"
                className="h-8 w-8 shrink-0 rounded-md border border-[#f0ebe1]/15 bg-[#1b1916] p-0.5"
              />
              <span className="truncate text-sm font-bold tracking-tight">Home Theatre AI</span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <PWAInstallButton compact />
              <button
                type="button"
                id="ht-mobile-voice-btn"
                aria-label={isListeningVoice ? "Stop listening" : "Voice search with phone mic"}
                onClick={handleVoiceSearch}
                className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-colors ${
                  isListeningVoice
                    ? "border-[#e66c49] bg-[#e66c49] text-[#0e0d0b]"
                    : "border-[#f0ebe1]/15 bg-[#1b1916] text-[#f0ebe1]"
                }`}
              >
                <svg viewBox="0 0 20 20" fill="none" className="h-5 w-5" aria-hidden="true">
                  <rect x="7.5" y="3" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.8" />
                  <path
                    d="M4.8 9.8a5.2 5.2 0 0 0 10.4 0M10 15v2.5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                onClick={handleLockSwitch}
                className="min-h-[44px] rounded-xl border border-[#f0ebe1]/15 bg-[#1b1916] px-3 text-xs font-semibold text-[#c9a461]"
              >
                {activeProfile.name}
              </button>
            </div>
          </header>

          {/* Mobile smart search input (with live fuzzy & nearby matches) + quick-filter strip */}
          <div className="ht-mobile-tools mb-4 space-y-2.5 md:hidden">
            <SmartSearchBox
              id="ht-mobile-search"
              value={searchQuery}
              placeholder="Search title, actor, director, mood, year..."
              searchResult={smartSearchResult}
              dropdownAlign="full"
              onChange={setSearchQuery}
              onSelectMovie={(m, source, pos) => openMovie(m, source, pos)}
            />
            <div className="ht-rail-scroll flex items-center gap-2 overflow-x-auto pb-0.5">
              <button
                type="button"
                id="ht-mobile-filters-chip"
                onClick={() => setFilterSheetOpen(true)}
                className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold ${
                  activeFilterCount > 0
                    ? "border-[#e66c49] bg-[#e66c49]/15 text-[#f0ebe1]"
                    : "border-[#f0ebe1]/15 bg-[#1b1916] text-[#f0ebe1]"
                }`}
              >
                <span>Filters</span>
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-[#e66c49] px-1.5 py-0.5 text-xs font-bold text-[#0e0d0b]">
                    {activeFilterCount}
                  </span>
                )}
              </button>
              {activePlatform !== "ALL" && (
                <button
                  type="button"
                  onClick={() => setActivePlatform("ALL")}
                  className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-xl border border-[#e66c49]/50 bg-[#1b1916] px-3 text-xs font-semibold text-[#f0ebe1]"
                >
                  <OttLogo platform={activePlatform} size={15} />
                  <span>{activePlatform} ×</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setFilterSheetOpen(true)}
                className="min-h-[44px] shrink-0 rounded-xl border border-[#f0ebe1]/12 bg-[#141210] px-3 text-xs font-medium text-[#b5ada0]"
              >
                {activeLang === "all"
                  ? "All Langs"
                  : activeLang === "te"
                    ? "Telugu"
                    : activeLang === "hi"
                      ? "Hindi"
                      : "English"}
              </button>
              <button
                type="button"
                onClick={handleDiceRoll}
                className="min-h-[44px] shrink-0 rounded-xl border border-[#c9a461]/35 bg-[#1b1916] px-3.5 text-xs font-semibold text-[#c9a461]"
              >
                Roll Tonight
              </button>
            </div>
          </div>

          {loading ? (
            <div
              role="status"
              aria-busy="true"
              aria-label="Loading movie catalog"
              className="space-y-9 sm:space-y-11"
            >
              <div
                className="animate-pulse rounded-2xl border border-[#f0ebe1]/8 bg-[#141210]"
                style={{ minHeight: "var(--hero-min-height)" }}
              />
              <div>
                <div className="mb-3 h-5 w-48 animate-pulse rounded bg-[#25221d]" />
                <div className="flex gap-3 overflow-hidden">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-[2/3] w-[148px] shrink-0 animate-pulse rounded-xl bg-[#1b1916] sm:w-[168px] lg:w-[184px]"
                    />
                  ))}
                </div>
              </div>
              <span className="sr-only">Loading catalog...</span>
            </div>
          ) : loadError ? (
            <div className="rounded-2xl border border-[#e66c49]/40 bg-[#1b1916] p-8 text-center">
              <p className="text-sm font-semibold text-[#f07e5d]">{loadError}</p>
            </div>
          ) : (
            <>
              {searchQuery.trim().length >= 2 && (
                <SearchResultsStage
                  result={smartSearchResult}
                  remoteSearch={remoteSearch}
                  remoteLoading={remoteSearchLoading}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onApplyQuery={setSearchQuery}
                  onClearSearch={() => setSearchQuery("")}
                  onOpenMovie={(m, surface, pos) => openMovie(m, surface, pos)}
                  onOpenAssistant={() => setAssistantOpen(true)}
                  onDismissMovie={handleDismissMovie}
                  onFocusStart={(surface, id, pos) =>
                    trackerRef.current?.onFocusStart(surface, id, pos)
                  }
                  onFocusEnd={(surface, id) => trackerRef.current?.onFocusEnd(surface, id)}
                />
              )}

              {searchQuery.trim().length < 2 && (
                <HeroSpotlight
                  movie={heroMovie}
                  preferredPlatform={activePlatform}
                  onOpenDetails={(m) => openMovie(m, "hero", 0)}
                  onOttLaunch={handleOttLaunch}
                />
              )}

              {continueWatchingCards.length > 0 && (
                <MovieRail
                  id="section-continue_watching"
                  railId="rail-continue_watching"
                  title="Continue Watching"
                  subtitle="Recently launched on your streaming apps"
                  movies={continueWatchingCards.map((c) => c.movie)}
                  badge="Resume"
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "continue_watching", pos)}
                  onDismissMovie={handleDismissMovie}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("continue_watching", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("continue_watching", id)}
                />
              )}

              <TasteHomeShelf
                model={tasteModel}
                dailyKey={dailyKey}
                picks={tastePicks}
                ratings={ratings}
                preferredPlatform={activePlatform}
                onOpenMovie={(m, pos) => openMovie(m, "home", pos)}
                onDismissMovie={handleDismissMovie}
                onFocusStart={(id, pos) => trackerRef.current?.onFocusStart("home", id, pos)}
                onFocusEnd={(id) => trackerRef.current?.onFocusEnd("home", id)}
                onResetFilters={resetFilters}
              />

              <section id="section-watchlist" className="mt-9 scroll-mt-5 sm:mt-11 lg:mt-14">
                {watchlistMovies.length > 0 ? (
                  <MovieRail
                    id="rail-watchlist-section"
                    railId="rail-watchlist"
                    title="My List"
                    subtitle={`${watchlistMovies.length} saved for your next movie night`}
                    movies={watchlistMovies}
                    badge="Saved"
                    ratings={ratings}
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, "watchlist", pos)}
                    onDismissMovie={handleDismissMovie}
                    onFocusStart={(id, pos) => trackerRef.current?.onFocusStart("watchlist", id, pos)}
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd("watchlist", id)}
                  />
                ) : (
                  <div className="rounded-2xl border border-dashed border-[#f0ebe1]/15 bg-[#141210] p-5 sm:p-7">
                    <p className="text-xs font-semibold text-[#c9a461]">My List</p>
                    <h2 className="mt-1 text-lg font-semibold text-[#f0ebe1] sm:text-xl">
                      Save a film for later
                    </h2>
                    <p className="mt-1 text-sm text-[#b5ada0]">
                      Titles you add to My List will be ready here for your next movie night.
                    </p>
                    <button
                      type="button"
                      onClick={focusSearchInput}
                      className="mt-3 min-h-[44px] rounded-lg border border-[#f0ebe1]/20 bg-[#1b1916] px-4 text-sm font-semibold text-[#f0ebe1] hover:border-[#e66c49]"
                    >
                      Find a film
                    </button>
                  </div>
                )}
              </section>

              <MuseDiscoveries
                picks={musePicks}
                ratings={ratings}
                recommendedOtts={recommendedOtts}
                activePlatform={activePlatform}
                onSelectPlatform={setActivePlatform}
                onOpenMovie={(m, pos) => openMovie(m, "muse", pos)}
                onDismissMovie={handleDismissMovie}
                onFocusStart={(id, pos) => trackerRef.current?.onFocusStart("muse", id, pos)}
                onFocusEnd={(id) => trackerRef.current?.onFocusEnd("muse", id)}
              />

              {becauseYouWatchedCards.length > 0 && tasteModel.anchorMovie && (
                <MovieRail
                  id="section-because_you_watched"
                  railId="rail-because_you_watched"
                  title={`Because You Watched ${tasteModel.anchorMovie.title}`}
                  subtitle="Matched by mood, genre, and filmmaking craft"
                  movies={becauseYouWatchedCards.map((c) => c.movie)}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "because_you_watched", pos)}
                  onDismissMovie={handleDismissMovie}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("because_you_watched", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("because_you_watched", id)}
                />
              )}

              {filteredMovies.length === 0 ? (
                <div
                  id="ht-global-empty"
                  className="mt-8 rounded-2xl border border-dashed border-[#f0ebe1]/15 bg-[#141210] p-8 text-center"
                >
                  <p className="text-sm text-[#b5ada0]">
                    No movies match your current search or filters.
                  </p>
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
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, "new_arrivals", pos)}
                    onDismissMovie={handleDismissMovie}
                    onFocusStart={(id, pos) =>
                      trackerRef.current?.onFocusStart("new_arrivals", id, pos)
                    }
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd("new_arrivals", id)}
                  />

                  {trendingCards.length > 0 && (
                    <MovieRail
                      id="section-trending_velocity"
                      railId="rail-trending_velocity"
                      title="Trending Now"
                      subtitle="Gaining momentum across audiences this week"
                      movies={trendingCards.map((c) => c.movie)}
                      subtitlesById={trendingSubtitles}
                      ratings={ratings}
                      preferredPlatform={activePlatform}
                      onOpenMovie={(m, pos) => openMovie(m, "trending_velocity", pos)}
                      onDismissMovie={handleDismissMovie}
                      onFocusStart={(id, pos) =>
                        trackerRef.current?.onFocusStart("trending_velocity", id, pos)
                      }
                      onFocusEnd={(id) => trackerRef.current?.onFocusEnd("trending_velocity", id)}
                    />
                  )}

                  {weeknightCards.length > 0 && (
                    <MovieRail
                      id="section-weeknight_sub2h"
                      railId="rail-weeknight_sub2h"
                      title="Weeknight Under 2h"
                      subtitle="Tightly paced movies 120 minutes or shorter"
                      movies={weeknightCards.map((c) => c.movie)}
                      subtitlesById={weeknightSubtitles}
                      ratings={ratings}
                      preferredPlatform={activePlatform}
                      onOpenMovie={(m, pos) => openMovie(m, "weeknight_sub2h", pos)}
                      onDismissMovie={handleDismissMovie}
                      onFocusStart={(id, pos) =>
                        trackerRef.current?.onFocusStart("weeknight_sub2h", id, pos)
                      }
                      onFocusEnd={(id) => trackerRef.current?.onFocusEnd("weeknight_sub2h", id)}
                    />
                  )}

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
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, "catalog", pos)}
                    onDismissMovie={handleDismissMovie}
                    onFocusStart={(id, pos) => trackerRef.current?.onFocusStart("catalog", id, pos)}
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd("catalog", id)}
                  />

                  {classics.length > 0 && (
                    <MovieRail
                      id="section-classics_2000s"
                      railId="rail-classics_2000s"
                      title="2000s Modern Classics"
                      subtitle="High-craft favourites since 2000"
                      movies={classics}
                      ratings={ratings}
                      preferredPlatform={activePlatform}
                      onOpenMovie={(m, pos) => openMovie(m, "classics", pos)}
                      onDismissMovie={handleDismissMovie}
                      onFocusStart={(id, pos) =>
                        trackerRef.current?.onFocusStart("classics", id, pos)
                      }
                      onFocusEnd={(id) => trackerRef.current?.onFocusEnd("classics", id)}
                    />
                  )}
                </>
              )}
            </>
          )}
        </div>
      </main>

      {voiceToast && (
        <div
          id="ht-voice-toast"
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 z-50 flex max-w-[92vw] -translate-x-1/2 items-center gap-2.5 rounded-xl border border-[#e66c49]/50 bg-[#1b1916] px-4 py-2.5 text-xs font-medium text-[#f0ebe1] shadow-xl md:bottom-6"
        >
          <span>{voiceToast}</span>
          {isListeningVoice && (
            <button
              type="button"
              onClick={handleVoiceSearch}
              className="min-h-[36px] rounded-lg bg-[#e66c49] px-3 font-semibold text-[#0e0d0b]"
            >
              Stop
            </button>
          )}
        </div>
      )}

      {undoDismiss && (
        <div
          id="ht-undo-toast"
          role="status"
          aria-live="polite"
          className="fixed bottom-20 left-1/2 z-50 flex -translate-x-1/2 items-center gap-3 rounded-xl border border-[#f0ebe1]/20 bg-[#1b1916] px-4 py-2.5 text-xs text-[#f0ebe1] shadow-xl md:bottom-6"
        >
          <span>Hidden &ldquo;{undoDismiss.movie.title}&rdquo;</span>
          <button
            type="button"
            onClick={handleUndoDismiss}
            className="min-h-[36px] rounded-lg bg-[#e66c49] px-3 font-semibold text-[#0e0d0b] hover:bg-[#f07e5d]"
          >
            Undo
          </button>
        </div>
      )}

      <MobileBottomNav
        activeTab={mobileTab}
        onSelect={handleMobileTab}
      />

      <MobileFilterSheet
        open={filterSheetOpen}
        activeLang={activeLang}
        activeMood={activeMood}
        activePlatform={activePlatform}
        menu={menu}
        onLangChange={setActiveLang}
        onMoodChange={setActiveMood}
        onPlatformChange={setActivePlatform}
        onReset={resetFilters}
        onClose={() => setFilterSheetOpen(false)}
      />

      <MovieDetailModal
        movie={selectedMovie}
        allMovies={activeCatalog}
        excludedIds={tasteModel.excludedIds}
        preferredPlatform={activePlatform}
        userRating={selectedMovie ? activeProfile.data.ratings[String(selectedMovie.id)] || 0 : 0}
        isWatched={selectedMovie ? activeProfile.data.watched.includes(selectedMovie.id) : false}
        isWatchlisted={
          selectedMovie ? activeProfile.data.watchlist.includes(selectedMovie.id) : false
        }
        isDisliked={selectedMovie ? activeProfile.data.dislikes.includes(selectedMovie.id) : false}
        onClose={closeMovieModal}
        onRate={handleRate}
        onToggleWatched={handleToggleWatched}
        onToggleWatchlist={handleToggleWatchlist}
        onToggleDislike={handleToggleDislike}
        onOpenMovie={(m) => openMovie(m, "modal_alike", 0)}
        onOttLaunch={handleOttLaunch}
      />

      <PlusProfileModal
        open={plusOpen}
        profile={activeProfile}
        allMovies={activeCatalog}
        syncState={syncState}
        onToggleSyncOptIn={handleToggleSyncOptIn}
        onClose={() => setPlusOpen(false)}
        onUpdateProfile={handleUpdateProfile}
        onLockSwitch={handleLockSwitch}
      />

      <PairPhoneModal
        open={pairOpen}
        isTv={deviceProfile.isTv}
        onClose={() => setPairOpen(false)}
      />

      <VoiceAssistantModal
        open={assistantOpen}
        catalog={activeCatalog}
        activeLang={activeLang}
        activePlatform={activePlatform}
        onClose={() => setAssistantOpen(false)}
        onOpenMovie={(m) => openMovie(m, "assistant", 0)}
        onApplySearch={(q) => setSearchQuery(q)}
      />

      <button
        type="button"
        id="ht-assistant-fab"
        aria-label="Open Gemini Voice Assistant"
        onClick={() => setAssistantOpen(true)}
        className="fixed bottom-24 right-4 z-40 hidden items-center gap-2 rounded-full border border-[#e66c49]/60 bg-[#1b1916] px-4 py-2.5 text-xs font-semibold text-[#f0ebe1] shadow-lg hover:border-[#e66c49] hover:bg-[#25221d] md:bottom-6 md:right-6 md:inline-flex"
      >
        <span aria-hidden="true">🎙</span>
        <span>Voice Assistant</span>
      </button>
    </div>
  );
}
