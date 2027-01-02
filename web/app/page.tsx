"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { HeroSpotlight } from "@/components/HeroSpotlight";
import { MobileBottomNav, type MobileNavTab } from "@/components/MobileBottomNav";
import { MobileFilterSheet } from "@/components/MobileFilterSheet";
import { MovieCard } from "@/components/MovieCard";
import { MovieRail } from "@/components/MovieRail";
import { MuseDiscoveries } from "@/components/MuseDiscoveries";
import { OttLogo } from "@/components/OttLogo";
import type { AudioListenMatchResult } from "@/components/PendingShareInbox";
import { ProfileGate } from "@/components/ProfileGate";
import { externalMovieFromCanonical } from "@/lib/externalMovies";
import { TasteHomeShelf } from "@/components/TasteHomeShelf";
import { TopNavBar, type AppDestination } from "@/components/TopNavBar";

function DynamicViewSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className="space-y-6 py-4"
    >
      <div className="h-44 w-full animate-pulse rounded-2xl border border-white/8 bg-[#181818]" />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="aspect-[2/3] animate-pulse rounded-xl bg-[#181818]" />
        ))}
      </div>
      <span className="sr-only">{label}</span>
    </div>
  );
}

function DynamicModalSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading panel"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="h-72 w-full max-w-lg animate-pulse rounded-2xl border border-white/12 bg-[#181818]" />
    </div>
  );
}

const AppleSearchView = dynamic(
  () => import("@/components/AppleSearchView").then((m) => m.AppleSearchView),
  { ssr: false, loading: () => <DynamicViewSkeleton label="Loading search" /> }
);
const SimilarPodiumView = dynamic(
  () => import("@/components/SimilarPodiumView").then((m) => m.SimilarPodiumView),
  { ssr: false, loading: () => <DynamicViewSkeleton label="Loading similar movies" /> }
);
const PendingShareInbox = dynamic(
  () => import("@/components/PendingShareInbox").then((m) => m.PendingShareInbox),
  { ssr: false, loading: () => <div className="h-24 animate-pulse rounded-2xl bg-[#181818]" /> }
);
const MovieDetailModal = dynamic(
  () => import("@/components/MovieDetailModal").then((m) => m.MovieDetailModal),
  { ssr: false, loading: () => <DynamicModalSkeleton /> }
);
const PlusProfileModal = dynamic(
  () => import("@/components/PlusProfileModal").then((m) => m.PlusProfileModal),
  { ssr: false, loading: () => <DynamicModalSkeleton /> }
);
const PairPhoneModal = dynamic(
  () => import("@/components/PairPhoneModal").then((m) => m.PairPhoneModal),
  { ssr: false, loading: () => <DynamicModalSkeleton /> }
);
const VoiceAssistantModal = dynamic(
  () => import("@/components/VoiceAssistantModal").then((m) => m.VoiceAssistantModal),
  { ssr: false, loading: () => <DynamicModalSkeleton /> }
);
const GenreShowcaseModal = dynamic(
  () => import("@/components/GenreShowcaseModal").then((m) => m.GenreShowcaseModal),
  { ssr: false, loading: () => <DynamicModalSkeleton /> }
);
const OttPlatformPickerModal = dynamic(
  () => import("@/components/OttPlatformPickerModal").then((m) => m.OttPlatformPickerModal),
  { ssr: false, loading: () => <DynamicModalSkeleton /> }
);
const RecommendedMoviePrompt = dynamic(
  () => import("@/components/RecommendedMoviePrompt").then((m) => m.RecommendedMoviePrompt),
  { ssr: false, loading: () => <DynamicModalSkeleton /> }
);
import {
  fetchCatalogDubbed,
  fetchCatalogLanguage,
  fetchCatalogMeta,
  fetchNeonProfileState,
  getWebApiUrl,
  isCrossOriginWebApi,
  pollRemoteRelayCommands,
  postEventsBatch,
  postImpressionsBatch,
  saveNeonProfileState,
  smartSearchCatalog,
  subscribeProfileSyncStream,
  withBasePath,
  type RemoteProfileState,
  type SmartSearchApiResponse,
} from "@/lib/apiClient";
import {
  buildMovieDerivedIndex,
  isMalayalamTeluguDub,
  isTamilTeluguDub,
  matchesLanguageSelection,
} from "@/lib/artworkSegregation";
import {
  exchangeGoogleTokenForSession,
  isApiBaseConfigured,
  logoutSession,
} from "@/lib/authClient";
import {
  buildMovieShareMessage,
  buildMovieShareUrl,
  clearPendingSharedMovie,
  hydrateRecommendedMovie,
  loadPendingSharedMovie,
  parseMovieShareFromSearch,
  savePendingSharedMovie,
  type SharedMovieRecommendation,
} from "@/lib/movieShareLink";
import { dedupeCanonicalEntities } from "@/lib/canonicalEntity";
import {
  buildLanguageCategoryRails,
  rankDubbedMoviesForTaste,
  splitReelAndViewAll,
} from "@/lib/categoryRails";
import { buildContinueWatchingRail } from "@/lib/continueWatchingEngine";
import { buildComebackRail } from "@/lib/comebackCatalog";
import { buildIndianFestivalRail } from "@/lib/festivalCatalog";
import {
  filterNewThisWeekMovies,
  getNewThisWeekRailCopy,
  istTodayIso,
  type NewThisWeekFilter,
} from "@/lib/newThisWeek";
import {
  buildUnderratedGemsRail,
  type UnderratedGemFilter,
} from "@/lib/underratedGems";
import { isFestivalEligibleLanguage } from "@/lib/seasonalCalendar";
import { buildRailEditorialCopy } from "@/lib/nlg";
import { rerankWithDecisionApi, retrieveRelevantUserReactions } from "@/lib/decisionClient";
import {
  detectBrowserDeviceProfile,
  detectDeviceProfile,
  isDedicatedTvRemoteKeyEvent,
  loadTvOverrideMode,
  saveTvOverrideMode,
  type DeviceProfile,
  type TvOverrideMode,
} from "@/lib/deviceProfile";
import {
  applyWatchlistCrdtOp,
  clearRatingTombstones,
  clearWatchlistCrdt,
  createWatchlistCrdt,
  loadRatingTombstones,
  loadWatchlistCrdt,
  lwwValues,
  mergeRatingsWithHlc,
  mergeWatchlistCrdtStates,
  reconcileWatchlistCrdtWithAuthoritativeRemote,
  saveRatingTombstones,
  saveWatchlistCrdt,
  type WatchlistCrdtState,
} from "@/lib/hlcSync";
import { createImpressionTracker, type ImpressionTracker } from "@/lib/impressionTracker";
import {
  createCrossTabSyncChannel,
  getPlatformCapabilities,
} from "@/lib/platformAdapter";
import {
  buildGoogleProfileId,
  findOrCreateGoogleProfile,
  getNeonAuthSession,
  getNeonAuthToken,
  isNeonAuthConfigured,
  linkGuestProfileToGoogle,
  normalizeGoogleEmail,
  PENDING_GUEST_TRANSFER_KEY,
  setMemoryGoogleBridgeToken,
  signInWithGoogle,
  signOutNeonAuth,
  type NeonAuthUser,
} from "@/lib/neonAuth";
import {
  buildNlgMovieContexts,
  parseQueryNluViaApi,
  streamNlgReplyViaApi,
} from "@/lib/nlpClient";
import {
  mergeNluConstraints,
  removeConstraintChip,
  type NluConstraintChip,
  type NluConstraints,
} from "@/lib/nlpTypes";
import { matchPlatformFilter } from "@/lib/ottPlatforms";
import { recommendOttPlatforms } from "@/lib/outlierDetector";
import { customItemToMovie, isExternalSocialItem } from "@/lib/externalMovies";
import { applyShareDecision } from "@/lib/shareOutcome";
import {
  addPendingShare,
  applyRemoteProfileState,
  clearGoogleOfflineCache,
  createDefaultPrimaryProfile,
  createEmptyProfileData,
  ensureWatchlistContains,
  getProfileStorageMode,
  isCentralSyncProfile,
  isGoogleProfile,
  isGuestProfile,
  loadProfiles,
  mergeProfileData,
  recordInProgress,
  recordMovieOpen,
  recordSearchEvent,
  removePendingShare,
  resetProfileData,
  resolveInitialUnlockedProfileId,
  resolvePendingShareToWatchlist,
  saveProfiles,
  setRememberedGoogleProfileId,
  setUnlockedProfileId,
  toggleProfileListId,
  updateProfileRating,
} from "@/lib/profileStore";
import { getActiveFestival, selectFestivalMovies } from "@/lib/seasonalCalendar";
import {
  appendShareHistoryEntry,
  decideShareOutcome,
  extractAndValidateSharePayload,
  matchSharePayloadToCatalog,
  resolveShareViaPipeline,
  resolveVisionExtractionToCatalog,
  type RawSharePayload,
  type ShareHistoryEntry,
  type ShareMatchResolution,
  type VisionMovieExtraction,
} from "@/lib/shareMatcher";
import {
  buildLocalGroundedNlgSummary,
  buildLocalNluConstraints,
  searchMoviesWithNearby,
} from "@/lib/smartSearch";
import {
  createRailFocusMemory,
  isTvBackKeyEvent,
  moveSpatialFocus,
} from "@/lib/spatialNav";
import {
  createSingleFlightSaveQueue,
  flushSyncQueueWithRetry,
  type SingleFlightSaveQueue,
} from "@/lib/syncQueue";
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
  rankAntiHypeHiddenGems,
  rankComfortRevisit,
  rankDirectorSpotlight,
  rankIncludedOnUserOtts,
  rankMoviePoolForTaste,
  rankSecondaryBecauseYouLoved,
  rankSurface,
  rankTasteHome,
  tasteDailyKey,
} from "@/lib/tasteEngine";
import { inferUserPersona } from "@/lib/mirofishPersonaEngine";
import {
  rankNextWatchCandidates,
  type ChooseMoodKey,
} from "@/lib/nextWatchPredictor";
import {
  loadSurpriseHistory,
  pickPersonalizedSurpriseMovie,
  recordSurprisePick,
} from "@/lib/surpriseMeEngine";
import {
  handleSmartBack,
  hasNativeVoiceSearch,
  normalizeTvKey,
  registerAndroidCallbacks,
  startNativeVoiceSearch,
} from "@/lib/tvBridge";
import { useGeminiVoiceMic } from "@/lib/useGeminiVoiceMic";
import type { CatalogMeta, Movie, PendingShareItem, Profile, QueuedImpression } from "@/lib/types";
import {
  applyUiPreferencesToDocument,
  DEFAULT_UI_PREFERENCES,
  loadUiPreferences,
  saveUiPreferences,
  type UiPreferences,
} from "@/lib/uiPreferences";

const SHARE_HISTORY_PREFIX = "ht_share_history_v1_";
const GOOGLE_DIRTY_KEY_PREFIX = "ht_google_dirty_v1_";

function readGoogleDirtyFlag(profileId: string): boolean {
  if (typeof window === "undefined" || !profileId) return false;
  try {
    return window.localStorage.getItem(`${GOOGLE_DIRTY_KEY_PREFIX}${profileId}`) === "1";
  } catch {
    return false;
  }
}

function setGoogleDirtyFlag(profileId: string, dirty: boolean): void {
  if (typeof window === "undefined" || !profileId) return;
  try {
    const key = `${GOOGLE_DIRTY_KEY_PREFIX}${profileId}`;
    if (dirty) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function hasGuestSavedData(d: Profile["data"]): boolean {
  return (
    Object.keys(d.ratings || {}).length > 0 ||
    (d.watchlist?.length || 0) > 0 ||
    (d.watched?.length || 0) > 0 ||
    (d.likes?.length || 0) > 0 ||
    (d.dislikes?.length || 0) > 0 ||
    (d.customItems?.length || 0) > 0 ||
    (d.inProgress?.length || 0) > 0 ||
    (d.pendingShares?.length || 0) > 0
  );
}

function makeDeviceId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `dev_${globalThis.crypto.randomUUID().slice(0, 8)}`;
  }
  const bytes = new Uint8Array(4);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
    return `dev_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return `dev_${Date.now().toString(36)}`;
}

const LANG_OPTIONS: Array<{ key: "all" | "te" | "hi" | "en"; label: string }> = [
  { key: "te", label: "Telugu" },
  { key: "hi", label: "Hindi" },
  { key: "en", label: "English" },
  { key: "all", label: "All Languages" },
];

const DESTINATION_TO_PATH: Record<AppDestination, string> = {
  home: "/",
  search: "/search/",
  similar: "/similar/",
  list: "/list/",
};

function resolveDestinationFromPathname(rawPath: string | null | undefined): AppDestination {
  const clean = (rawPath || "/").toLowerCase().replace(/\/+$/, "") || "/";
  if (clean.endsWith("/search")) return "search";
  if (clean.endsWith("/similar")) return "similar";
  if (clean.endsWith("/list")) return "list";
  return "home";
}

function mapActiveMoodToChooseMood(rawMood: string): ChooseMoodKey {
  const lower = String(rawMood || "").toLowerCase();
  if (!lower || lower === "all") return "any";
  if (lower.includes("thrill") || lower.includes("suspense") || lower.includes("mystery") || lower.includes("crime") || lower.includes("horror")) {
    return "thriller";
  }
  if (lower.includes("com") || lower.includes("laugh") || lower.includes("fun") || lower.includes("rom")) {
    return "comedy";
  }
  if (lower.includes("feel") || lower.includes("family") || lower.includes("warm") || lower.includes("heart")) {
    return "feelgood";
  }
  if (lower.includes("emot") || lower.includes("drama")) {
    return "emotional";
  }
  if (lower.includes("action") || lower.includes("mass") || lower.includes("adren")) {
    return "action";
  }
  return "any";
}

export default function HomePage() {
  const pathname = usePathname();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [checkingGoogleSession, setCheckingGoogleSession] = useState(false);

  const [meta, setMeta] = useState<CatalogMeta | null>(null);
  const [moviesTe, setMoviesTe] = useState<Movie[]>([]);
  const [moviesHi, setMoviesHi] = useState<Movie[]>([]);
  const [moviesEn, setMoviesEn] = useState<Movie[]>([]);
  const [moviesDubs, setMoviesDubs] = useState<Movie[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [catalogRetryNonce, setCatalogRetryNonce] = useState(0);
  const [tvPreviewMovie, setTvPreviewMovie] = useState<Movie | null>(null);
  const [tvScrolledPastStage, setTvScrolledPastStage] = useState(false);
  const [myListVisibleCount, setMyListVisibleCount] = useState(24);
  const [incomingRec, setIncomingRec] = useState<SharedMovieRecommendation | null>(null);
  const [similarAnchorId, setSimilarAnchorId] = useState<number | null>(null);
  const [similarAnchorMovieOverride, setSimilarAnchorMovieOverride] = useState<Movie | null>(null);

  const [activeDestination, setActiveDestination] = useState<AppDestination>(() =>
    resolveDestinationFromPathname(pathname)
  );
  const [activeLang, setActiveLang] = useState<"all" | "te" | "hi" | "en">("te");
  const [activeMood, setActiveMood] = useState("ALL");
  const [activePlatform, setActivePlatform] = useState("ALL");
  const [homeDubFilter, setHomeDubFilter] = useState<"all" | "ml" | "ta">("all");
  const [newThisWeekFilter, setNewThisWeekFilter] = useState<NewThisWeekFilter>("all");
  const [underratedFilter, setUnderratedFilter] = useState<UnderratedGemFilter>("all");
  const [ottPickerOpen, setOttPickerOpen] = useState(false);
  const [showcaseModal, setShowcaseModal] = useState<{
    title: string;
    subtitle?: string;
    accentColor?: string;
    movies: Movie[];
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = useDeferredValue(searchQuery);

  const [uiPrefs, setUiPrefs] = useState<UiPreferences>(DEFAULT_UI_PREFERENCES);
  const [tvOverride, setTvOverride] = useState<TvOverrideMode>("auto");
  const [remoteKeyDetected, setRemoteKeyDetected] = useState(false);
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile>(() =>
    detectDeviceProfile("", 1280, 720)
  );

  const [selectedMovie, setSelectedMovie] = useState<Movie | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [plusInitialTab, setPlusInitialTab] = useState<"display" | "library" | "security">("display");
  const [pairOpen, setPairOpen] = useState(false);
  const [pairMode, setPairMode] = useState<"voice" | "google-login">("voice");
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [syncState, setSyncState] = useState<SyncState>(() => createInitialSyncState(false, 0));
  const [queuedImpressions, setQueuedImpressions] = useState<QueuedImpression[]>([]);
  const [undoDismiss, setUndoDismiss] = useState<{
    movie: Movie;
    kind?: "dismiss" | "share_add" | "dislike";
    note?: string;
  } | null>(null);
  const [shareInput, setShareInput] = useState("");
  const [shareNoteInput, setShareNoteInput] = useState("");
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareConfirm, setShareConfirm] = useState<ShareMatchResolution | null>(null);
  const [shareConfirmSearch, setShareConfirmSearch] = useState("");
  const [pendingShareConfirmId, setPendingShareConfirmId] = useState<string | null>(null);
  const [pendingScreenshotBusy, setPendingScreenshotBusy] = useState(false);
  const [pendingScreenshotHint, setPendingScreenshotHint] = useState<string | null>(null);
  const [shareHistory, setShareHistory] = useState<ShareHistoryEntry[]>([]);
  const [decisionRerankedIds, setDecisionRerankedIds] = useState<number[] | null>(null);
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [voiceToast, setVoiceToast] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [remoteSearch, setRemoteSearch] = useState<SmartSearchApiResponse | null>(null);
  const [remoteSearchLoading, setRemoteSearchLoading] = useState(false);
  const [searchNluOverride, setSearchNluOverride] = useState<NluConstraints | null>(null);
  const [searchNluLoading, setSearchNluLoading] = useState(false);
  const [searchNlgSummary, setSearchNlgSummary] = useState("");
  const [searchNlgStreaming, setSearchNlgStreaming] = useState(false);
  const [searchSubmitNonce, setSearchSubmitNonce] = useState(0);

  const lastFocusedCardRef = useRef<number | null>(null);
  const voiceDeepLinkHandledRef = useRef(false);
  const triggerVoiceRef = useRef<() => void>(() => {});
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tvPreviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const myListSentinelRef = useRef<HTMLDivElement | null>(null);
  const railMemoryRef = useRef(createRailFocusMemory());
  const trackerRef = useRef<ImpressionTracker | null>(null);
  const centralHydratedProfileRef = useRef<string | null>(null);
  const lastSavedStateSigRef = useRef<string>("");
  const googleTransferredRef = useRef<boolean>(false);
  const hasUnsavedGoogleMutationRef = useRef<boolean>(false);
  const centralSaveQueueRef = useRef<SingleFlightSaveQueue<{
    profile: Profile;
    syncMode: "merge" | "authoritative";
    onSaved?: (saved: RemoteProfileState) => void;
  }> | null>(null);
  const latestEnqueuedSigRef = useRef<string>("");
  const latestMutatedSigRef = useRef<string>("");
  const renamedDisplayNameIdsRef = useRef<Set<string>>(new Set());
  const transferredWatchlistIdsRef = useRef<number[]>([]);
  const profilesRef = useRef<Profile[]>([]);
  const saveEpochRef = useRef<number>(0);
  const [googleAuthNeedsReconnect, setGoogleAuthNeedsReconnect] = useState(false);
  const deviceSyncIdRef = useRef<string>("");
  const watchlistCrdtRef = useRef<WatchlistCrdtState | null>(null);
  const ratingTombstonesRef = useRef<Record<string, number>>({});
  const crossTabChannelRef = useRef<ReturnType<typeof createCrossTabSyncChannel> | null>(null);

  const platformCaps = useMemo(() => getPlatformCapabilities(), []);

  const showVoiceToast = useCallback((msg: string, durationMs = 3200) => {
    setVoiceToast(msg);
    if (voiceToastTimerRef.current) clearTimeout(voiceToastTimerRef.current);
    voiceToastTimerRef.current = setTimeout(() => setVoiceToast(null), durationMs);
  }, []);

  // Hydrate profiles, Apple TV UI preferences, TV override, and Google OAuth return
  useEffect(() => {
    let unlocked: string | null = null;
    try {
      const loaded = loadProfiles();
      profilesRef.current = loaded;
      setProfiles(loaded);
      unlocked = resolveInitialUnlockedProfileId(loaded);
      if (unlocked && loaded.some((p) => p.id === unlocked)) {
        setActiveProfileId(unlocked);
      } else {
        setActiveProfileId(null);
      }
      const loadedPrefs = loadUiPreferences();
      setUiPrefs(loadedPrefs);
      applyUiPreferencesToDocument(loadedPrefs);
      setTvOverride(loadTvOverrideMode());
      setSyncState(createInitialSyncState(loadSyncOptIn(), 0));
    } catch {
      const fallbackProfiles = [createDefaultPrimaryProfile()];
      profilesRef.current = fallbackProfiles;
      setProfiles(fallbackProfiles);
      setActiveProfileId(null);
      setUiPrefs(DEFAULT_UI_PREFERENCES);
      setTvOverride("auto");
      setSyncState(createInitialSyncState(false, 0));
    } finally {
      setHydrated(true);
    }

    if (isNeonAuthConfigured()) {
      let cancelled = false;
      let sessionWaitTimer: ReturnType<typeof setTimeout> | null = null;
      if (!unlocked) {
        setCheckingGoogleSession(true);
        sessionWaitTimer = setTimeout(() => {
          if (!cancelled) setCheckingGoogleSession(false);
        }, 1500);
      }
      void getNeonAuthSession()
        .then((session) => {
          if (cancelled) return;
          if (!session?.user) {
            if (unlocked && !isApiBaseConfigured()) {
              const current = loadProfiles();
              const active = current.find((p) => p.id === unlocked);
              if (active && isGoogleProfile(active)) {
                setGoogleAuthNeedsReconnect(true);
                setSyncState((prev) =>
                  transitionSyncMode(
                    prev.optInEnabled ? prev : transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled: true }),
                    {
                      type: "SYNC_FAILED",
                      error: "Sign in with Google on this site to sync your account",
                    }
                  )
                );
              }
            }
            return;
          }
          setGoogleAuthNeedsReconnect(false);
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
          googleTransferredRef.current = linked.copied;
          if (linked.copied && pendingTransferId) {
            setGoogleDirtyFlag(profile.id, true);
            const sourceGuest = current.find((p) => p.id === pendingTransferId);
            transferredWatchlistIdsRef.current = sourceGuest
              ? [...(sourceGuest.data.watchlist || [])]
              : [];
          } else {
            transferredWatchlistIdsRef.current = [];
          }
          if (linked.isNew || linked.copied) {
            saveProfiles(linked.profiles);
            profilesRef.current = linked.profiles;
            setProfiles(linked.profiles);
          }
          const unlockedProfile = unlocked ? current.find((p) => p.id === unlocked) : null;
          if (!unlocked || linked.copied || (unlockedProfile && isGoogleProfile(unlockedProfile))) {
            setRememberedGoogleProfileId(profile.id);
            setUnlockedProfileId(profile.id);
            setActiveProfileId(profile.id);
          }
        })
        .catch(() => {
          // Neon Auth unreachable: remain on cached profile or show profile gate
        })
        .finally(() => {
          if (sessionWaitTimer) clearTimeout(sessionWaitTimer);
          if (!cancelled) setCheckingGoogleSession(false);
        });
      return () => {
        cancelled = true;
        if (sessionWaitTimer) clearTimeout(sessionWaitTimer);
      };
    }
  }, []);

  const handleUpdateUiPrefs = useCallback(
    (next: UiPreferences) => {
      setUiPrefs(next);
      saveUiPreferences(activeProfileId, next);
      applyUiPreferencesToDocument(next);
    },
    [activeProfileId]
  );

  // Sync per-profile UI preferences when switching active profiles
  useEffect(() => {
    if (!hydrated) return;
    const loaded = loadUiPreferences(activeProfileId);
    setUiPrefs(loaded);
    applyUiPreferencesToDocument(loaded);
  }, [activeProfileId, hydrated]);

  // Register minimal PWA Service Worker in production only; unregister stale dev/preview SWs to prevent hydration mismatches
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    const host = window.location.hostname;
    const isDevOrPreview =
      process.env.NODE_ENV !== "production" ||
      host === "localhost" ||
      host === "127.0.0.1" ||
      host.endsWith(".run.app");
    if (isDevOrPreview) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});
      return;
    }
    if (window.location.protocol !== "https:") return;
    void navigator.serviceWorker.register(withBasePath("/sw.js")).catch(() => {
      // Ignore registration failures on restricted origins
    });
  }, []);

  // Strict TV scoping: only activate TV Cinema Edition inside Smart TV mode (.ht-tv-mode)
  const isTvEdition = deviceProfile.isTv;

  // Multi-device & Smart TV detector — uses pure fluid CSS variables (zero CSS zoom!)
  useEffect(() => {
    const updateDevice = () => {
      try {
        const next = detectBrowserDeviceProfile(tvOverride, { remoteKeyDetected });
        setDeviceProfile(next);
        document.documentElement.classList.toggle("ht-tv-mode", next.isTv);
        document.documentElement.classList.toggle("ht-tv-edition", next.isTv);
        // Ensure legacy CSS zoom is never set (causes blurriness & scroll jitter)
        if (document.documentElement.style.zoom) {
          document.documentElement.style.zoom = "";
        }
      } catch {
        // Keep safe default profile
      }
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

    const bridgeTimer = window.setTimeout(updateDevice, 350);

    return () => {
      window.clearTimeout(bridgeTimer);
      window.removeEventListener("resize", updateDevice);
      window.removeEventListener("orientationchange", updateDevice);
      mqCoarse?.removeEventListener?.("change", updateDevice);
      mqHover?.removeEventListener?.("change", updateDevice);
    };
  }, [tvOverride, remoteKeyDetected]);

  // Global Input Modality Isolation: dpad vs pointer vs touch
  useEffect(() => {
    const root = document.documentElement;
    if (!root.dataset.inputMode) {
      root.dataset.inputMode = deviceProfile.isTv ? "dpad" : "pointer";
    }
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === "mouse") {
        root.dataset.inputMode = "pointer";
      } else if (e.pointerType === "touch") {
        root.dataset.inputMode = "touch";
      }
    };
    const onTouchStart = () => {
      root.dataset.inputMode = "touch";
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        isDedicatedTvRemoteKeyEvent(e.key, e.keyCode)
      ) {
        root.dataset.inputMode = "dpad";
      }
      if (isDedicatedTvRemoteKeyEvent(e.key, e.keyCode)) {
        setRemoteKeyDetected((already) => {
          if (!already && tvOverride !== "force-off") {
            showVoiceToast("Smart TV remote detected — 10-Foot TV Mode enabled.", 3000);
          }
          return true;
        });
      }
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("keydown", onKeyDown, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [deviceProfile.isTv, tvOverride, showVoiceToast]);

  const handleChangeTvOverride = useCallback((next: TvOverrideMode) => {
    setTvOverride(next);
    saveTvOverrideMode(next);
  }, []);

  // Dwell-gated impression tracker (400ms preview debounce / 1500ms dwell)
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

  // Clear timers on unmount (mic & speech recognition cleanup lives inside useGeminiVoiceMic)
  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      if (voiceToastTimerRef.current) clearTimeout(voiceToastTimerRef.current);
      if (tvPreviewTimerRef.current) clearTimeout(tvPreviewTimerRef.current);
    };
  }, []);

  // Track the IST calendar day last loaded so open TV/browser sessions auto-refresh at 12:00 AM IST
  const lastCatalogIstDayRef = useRef<string>(istTodayIso());

  // Fast initial payload: fetch meta.json + catalog-te.json + catalog-dubs.json first; defer hi/en lazily
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const istDay = istTodayIso();
        lastCatalogIstDayRef.current = istDay;
        const metaData = await fetchCatalogMeta(istDay);
        const dataVersion = metaData.daily_refresh_at || metaData.build_day || istDay;
        const [teData, dubsData] = await Promise.all([
          fetchCatalogLanguage("te", dataVersion),
          fetchCatalogDubbed(dataVersion).catch(() => [] as Movie[]),
        ]);
        if (cancelled) return;
        setMeta(metaData);
        setMoviesTe(teData);
        setMoviesDubs(dubsData);
        setLoading(false);

        Promise.allSettled([
          fetchCatalogLanguage("hi", dataVersion),
          fetchCatalogLanguage("en", dataVersion),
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
  }, [catalogRetryNonce]);

  // Automatic 12:00 AM IST daily rollover refresh (fires at 00:02 IST after midnight CI/CD deploy + on tab wake)
  useEffect(() => {
    if (typeof window === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const triggerIfIstDayRolled = () => {
      const currentIstDay = istTodayIso();
      if (currentIstDay !== lastCatalogIstDayRef.current) {
        lastCatalogIstDayRef.current = currentIstDay;
        setCatalogRetryNonce((n) => n + 1);
      }
    };

    const scheduleNextIstMidnight = () => {
      const nowMs = Date.now();
      const istOffsetMs = 330 * 60 * 1000;
      const istNowMs = nowMs + istOffsetMs;
      const msInDay = 86_400_000;
      const elapsedTodayIstMs = ((istNowMs % msInDay) + msInDay) % msInDay;
      // Fire 2 minutes after 12:00 AM IST (00:02 IST) so the midnight CI/CD publish finishes
      const delayMs = Math.max(60_000, msInDay - elapsedTodayIstMs + 2 * 60 * 1000);
      timer = setTimeout(() => {
        triggerIfIstDayRolled();
        scheduleNextIstMidnight();
      }, delayMs);
    };

    scheduleNextIstMidnight();

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        triggerIfIstDayRolled();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || null,
    [profiles, activeProfileId]
  );

  const isGuest = useMemo(() => isGuestProfile(activeProfile), [activeProfile]);

  const guestMergeCandidate = useMemo(() => {
    if (!activeProfile || isGuest || !isGoogleProfile(activeProfile)) return null;
    return (
      profiles.find((p) => {
        if (p.id === activeProfile.id || isGoogleProfile(p)) return false;
        return hasGuestSavedData(p.data);
      }) || null
    );
  }, [activeProfile, isGuest, profiles]);

  // Merge all loaded catalog splits + dubbed films, deduplicating by canonical entity while preserving unique IDs
  const allMovies = useMemo(() => {
    const byId = new Map<number, Movie>();
    for (const m of [...moviesTe, ...moviesDubs, ...moviesHi, ...moviesEn]) {
      const existing = byId.get(m.id);
      if (!existing) {
        byId.set(m.id, m);
      } else if (m.is_dub && !existing.is_dub) {
        byId.set(m.id, { ...existing, is_dub: true, dub_lang: m.dub_lang || "te" });
      }
    }
    return dedupeCanonicalEntities(Array.from(byId.values()));
  }, [moviesTe, moviesDubs, moviesHi, moviesEn]);

  const activeCatalog = useMemo(
    () => (allMovies.length > 0 ? allMovies : moviesTe),
    [allMovies, moviesTe]
  );

  // Pre-compute OTT & Empirical Bayes quality metadata once per catalog load (zero sort-loop thrash!)
  const derivedIndex = useMemo(
    () => buildMovieDerivedIndex(activeCatalog),
    [activeCatalog]
  );

  const moviesById = useMemo(() => {
    const map = new Map(activeCatalog.map((m) => [m.id, m]));
    for (const item of activeProfile?.data.customItems || []) {
      if (isExternalSocialItem(item) && !map.has(item.id)) {
        map.set(item.id, customItemToMovie(item));
      }
    }
    return map;
  }, [activeCatalog, activeProfile]);

  const watchlistIds = useMemo(
    () => new Set(activeProfile?.data.watchlist || []),
    [activeProfile]
  );

  // Handle PWA shortcut deep links (?dest=search|similar|list, ?voice=1, ?action=surprise)
  useEffect(() => {
    if (typeof window === "undefined" || loading || !activeProfile) return;
    const params = new URLSearchParams(window.location.search);
    const dest = params.get("dest");
    let urlChanged = false;
    if (dest === "search" || dest === "similar" || dest === "list") {
      setActiveDestination(dest);
    }
    if (params.get("voice") === "1" && !voiceDeepLinkHandledRef.current) {
      voiceDeepLinkHandledRef.current = true;
      setActiveDestination("search");
      params.delete("voice");
      urlChanged = true;
      window.setTimeout(() => {
        triggerVoiceRef.current();
      }, 180);
    }
    if (params.get("action") === "surprise" && activeCatalog.length > 0) {
      const nextWatch = rankNextWatchCandidates(activeCatalog, {
        profile: activeProfile.data,
        connectedOtts: uiPrefs.connectedOtts,
        activeLang,
        limit: 12,
      });
      if (nextWatch.length > 0) {
        const winner = nextWatch[0];
        recordSurprisePick(activeProfile.id, winner.movie.id);
        setSelectedMovie(winner.movie);
      } else {
        const pool = activeCatalog.filter((m) => m.is_released && (m.platforms || []).length > 0);
        if (pool.length > 0) {
          const pick = pool[Math.floor(Math.random() * Math.min(30, pool.length))];
          setSelectedMovie(pick);
        }
      }
      params.delete("action");
      urlChanged = true;
    }
    if (urlChanged) {
      const nextQs = params.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${nextQs ? `?${nextQs}` : ""}`);
    }
  }, [loading, activeProfile, activeCatalog]);

  const serializeCentralProfileState = useCallback((profile: Profile): string => {
    const d = profile.data;
    return JSON.stringify({
      displayName: profile.name || "",
      ratings: d.ratings || {},
      ratingTs: d.ratingTs || {},
      likes: d.likes || [],
      dislikes: d.dislikes || [],
      ignored: d.ignored || [],
      watched: d.watched || [],
      watchlist: d.watchlist || [],
      inProgress: d.inProgress || [],
      customItems: d.customItems || [],
      pendingShares: d.pendingShares || [],
      addons: d.addons || [],
    });
  }, []);

  const persistProfiles = useCallback((next: Profile[]) => {
    profilesRef.current = next;
    setProfiles(next);
    saveProfiles(next);
  }, []);

  const handleUnlock = useCallback((profile: Profile) => {
    setUnlockedProfileId(profile.id);
    if (isGoogleProfile(profile)) {
      setRememberedGoogleProfileId(profile.id);
    } else {
      setRememberedGoogleProfileId(null);
    }
    setActiveProfileId(profile.id);
  }, []);

  const [activeVoicePairCode, setActiveVoicePairCode] = useState("");
  const lastSyncedRevRef = useRef<number>(0);

  const handleTvGoogleAuthenticated = useCallback(
    ({
      profileId,
      user,
      bridgeToken,
      authProvider,
      username,
    }: {
      profileId: string;
      user: NeonAuthUser;
      bridgeToken: string;
      authProvider?: "google" | "local";
      username?: string;
    }) => {
      if (!setMemoryGoogleBridgeToken(bridgeToken)) {
        showVoiceToast("Could not verify TV sign-in token. Please scan again.", 4000);
        return;
      }
      const trimmedProfileId = profileId.trim();
      const prevProfiles = profilesRef.current;

      if (authProvider === "local" || trimmedProfileId.startsWith("local_")) {
        const localId = trimmedProfileId.startsWith("local_")
          ? trimmedProfileId
          : `local_${(username || user.name || "member").toLowerCase().replace(/[^a-z0-9_]/g, "")}`;
        const localName = (user.name && user.name.trim() ? user.name.trim() : username || "Member").slice(0, 32);
        const existingLocal = prevProfiles.find((p) => p.id === localId);
        const localProfile: Profile = existingLocal
          ? { ...existingLocal, name: localName, accountType: "household" }
          : {
              id: localId,
              name: localName,
              isPrimary: false,
              accountType: "household",
              passwordHash: null,
              createdAt: Date.now(),
              data: createEmptyProfileData(),
            };
        const nextLocal = existingLocal
          ? prevProfiles.map((p) => (p.id === localId ? localProfile : p))
          : [...prevProfiles, localProfile];
        saveProfiles(nextLocal);
        profilesRef.current = nextLocal;
        setProfiles(nextLocal);
        saveEpochRef.current += 1;
        centralSaveQueueRef.current?.clear();
        centralHydratedProfileRef.current = null;
        lastSavedStateSigRef.current = "";
        setUnlockedProfileId(localId);
        setActiveProfileId(localId);
        setPairOpen(false);
        setPairMode("voice");
        showVoiceToast(`Signed in as ${localName} · Syncing your library`, 3800);
        return;
      }

      const lowerProfileId = trimmedProfileId.toLowerCase();
      const isEmailProfileId = Boolean(normalizeGoogleEmail(trimmedProfileId));
      const canonicalEmail = isEmailProfileId ? lowerProfileId : user.email;
      const canonicalUser: NeonAuthUser = {
        ...user,
        email: canonicalEmail,
      };
      const normalizedEmail = normalizeGoogleEmail(canonicalUser.email);
      const legacySubId = buildGoogleProfileId(canonicalUser.id);
      const resolvedId = isEmailProfileId
        ? lowerProfileId
        : buildGoogleProfileId(canonicalUser.id, canonicalUser.email);
      const resolvedName = (
        user.name && user.name.trim()
          ? user.name.trim()
          : (canonicalEmail || "Viewer").split("@")[0] || "Viewer"
      ).slice(0, 32);

      const { profile } = findOrCreateGoogleProfile(prevProfiles, canonicalUser);
      const normalizedProfile: Profile = {
        ...profile,
        id: resolvedId,
      };
      const matchIdx = prevProfiles.findIndex(
        (p) =>
          p.id === resolvedId ||
          (Boolean(normalizedEmail) && normalizeGoogleEmail(p.email) === normalizedEmail) ||
          p.id === legacySubId
      );
      const next =
        matchIdx >= 0
          ? prevProfiles.map((p, idx) => (idx === matchIdx ? normalizedProfile : p))
          : [...prevProfiles, normalizedProfile];
      saveProfiles(next);
      profilesRef.current = next;
      setProfiles(next);

      saveEpochRef.current += 1;
      centralSaveQueueRef.current?.clear();
      latestEnqueuedSigRef.current = "";
      latestMutatedSigRef.current = "";
      watchlistCrdtRef.current = null;
      ratingTombstonesRef.current = {};
      transferredWatchlistIdsRef.current = [];
      googleTransferredRef.current = false;
      centralHydratedProfileRef.current = null;
      hasUnsavedGoogleMutationRef.current = false;
      lastSavedStateSigRef.current = "";
      setGoogleAuthNeedsReconnect(false);
      setRememberedGoogleProfileId(resolvedId);
      setUnlockedProfileId(resolvedId);
      setActiveProfileId(resolvedId);
      setPairOpen(false);
      setPairMode("voice");
      showVoiceToast(`Signed in as ${resolvedName} · Syncing your library`, 3800);
    },
    [showVoiceToast]
  );

  const handleAddProfile = useCallback(
    (profile: Profile) => {
      persistProfiles([...profilesRef.current, profile]);
    },
    [persistProfiles]
  );

  const handleUpdateProfile = useCallback(
    (nextProfile: Profile, opts?: { markDirty?: boolean }) => {
      const markDirty = opts?.markDirty !== false;
      const currentProfiles = profilesRef.current;
      const existing = currentProfiles.find((p) => p.id === nextProfile.id);
      if (existing && isGoogleProfile(existing)) {
        const prevSig = serializeCentralProfileState(existing);
        const locked: Profile = {
          ...nextProfile,
          id: existing.id,
          email: existing.email,
          accountType: "google",
          passwordHash: null,
          isPrimary: false,
        };
        if (existing.name !== locked.name) {
          renamedDisplayNameIdsRef.current.add(existing.id);
        }
        const nextSig = serializeCentralProfileState(locked);
        if (markDirty) {
          // Only mark dirty when synced central state actually changed (prevents sticky dirty flag on event-flush acks).
          if (nextSig !== prevSig) {
            latestMutatedSigRef.current = nextSig;
            hasUnsavedGoogleMutationRef.current = true;
            setGoogleDirtyFlag(existing.id, true);
          }
        } else if (!hasUnsavedGoogleMutationRef.current && !readGoogleDirtyFlag(existing.id)) {
          // Cross-tab updates applied while clean must not trigger a competing authoritative PUT.
          lastSavedStateSigRef.current = nextSig;
          latestMutatedSigRef.current = nextSig;
        }
        if (activeProfileRef.current?.id === existing.id) {
          activeProfileRef.current = locked;
        }
        persistProfiles(currentProfiles.map((p) => (p.id === existing.id ? locked : p)));
        return;
      }
      if (existing && existing.name !== nextProfile.name) {
        renamedDisplayNameIdsRef.current.add(nextProfile.id);
      }
      if (activeProfileRef.current?.id === nextProfile.id) {
        activeProfileRef.current = nextProfile;
      }
      persistProfiles(currentProfiles.map((p) => (p.id === nextProfile.id ? nextProfile : p)));
    },
    [persistProfiles, serializeCentralProfileState]
  );

  const handleMergeGuestHistory = useCallback(
    (guestId: string) => {
      if (!activeProfile) return;
      const guest = profiles.find((p) => p.id === guestId);
      if (!guest) return;
      const merged: Profile = {
        ...activeProfile,
        data: mergeProfileData(activeProfile.data, guest.data),
      };
      handleUpdateProfile(merged);
    },
    [activeProfile, profiles, handleUpdateProfile]
  );

  const handleResetGuestData = useCallback(() => {
    if (!activeProfile || !isGuest) return;
    handleUpdateProfile(resetProfileData(activeProfile));
  }, [activeProfile, isGuest, handleUpdateProfile]);

  const handleUpgradeToGoogle = useCallback(() => {
    if (typeof window !== "undefined") {
      try {
        if (activeProfile && isGuestProfile(activeProfile) && hasGuestSavedData(activeProfile.data)) {
          window.sessionStorage.setItem(PENDING_GUEST_TRANSFER_KEY, activeProfile.id);
        } else {
          window.sessionStorage.removeItem(PENDING_GUEST_TRANSFER_KEY);
        }
      } catch {
        // Session storage optional
      }
    }
    void signInWithGoogle().catch((err) => {
      showVoiceToast(
        err instanceof Error ? err.message : "Could not start Google sign-in.",
        3500
      );
    });
  }, [activeProfile, showVoiceToast]);

  const handleToggleSyncOptIn = useCallback(
    (enabled: boolean) => {
      if (isGuest) return;
      saveSyncOptIn(enabled);
      setSyncState((prev) => transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled }));
    },
    [isGuest]
  );

  const storageMode = useMemo(() => getProfileStorageMode(activeProfile), [activeProfile]);

  // Central Neon hydration for Google accounts vs strict device-local lock for Guest accounts
  useEffect(() => {
    if (!hydrated || !activeProfile) return;

    if (storageMode === "device_local") {
      centralHydratedProfileRef.current = null;
      lastSavedStateSigRef.current = "";
      setSyncState((prev) =>
        prev.optInEnabled ? transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled: false }) : prev
      );
      return;
    }

    if (!isCentralSyncProfile(activeProfile)) return;

    // Signed-in accounts automatically use central Neon storage
    setSyncState((prev) =>
      prev.optInEnabled ? prev : transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled: true })
    );

    const useExternalApi = isApiBaseConfigured();
    if (!useExternalApi && !isNeonAuthConfigured()) {
      centralHydratedProfileRef.current = activeProfile.id;
      return;
    }

    if (centralHydratedProfileRef.current === activeProfile.id) return;

    let cancelled = false;
    const profileSnapshot =
      profilesRef.current.find((p) => p.id === activeProfile.id) || activeProfile;

    void (async () => {
      try {
        const neonToken = await getNeonAuthToken();
        if (cancelled) return;
        if (useExternalApi && neonToken) {
          await exchangeGoogleTokenForSession(neonToken, deviceProfile.isTv ? "tv" : "web");
        }
        if (!useExternalApi && !neonToken) {
          setGoogleAuthNeedsReconnect(true);
          setSyncState((prev) =>
            transitionSyncMode(
              prev.optInEnabled ? prev : transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled: true }),
              {
                type: "SYNC_FAILED",
                error: "Google session required on this site to sync ratings & watchlist",
              }
            )
          );
          return;
        }
        setGoogleAuthNeedsReconnect(false);
        if (cancelled) return;

        const remote = await fetchNeonProfileState(profileSnapshot.id, useExternalApi ? null : neonToken);
        if (cancelled) return;
        const canonicalRemoteId =
          typeof remote.profile_id === "string" && remote.profile_id.includes("@")
            ? remote.profile_id.trim().toLowerCase()
            : profileSnapshot.id;

        const remoteHasData =
          Object.keys(remote.ratings || {}).length > 0 ||
          (remote.likes?.length || 0) > 0 ||
          (remote.dislikes?.length || 0) > 0 ||
          (remote.ignored?.length || 0) > 0 ||
          (remote.watched?.length || 0) > 0 ||
          (remote.watchlist?.length || 0) > 0 ||
          (remote.inProgress?.length || 0) > 0 ||
          (remote.customItems?.length || 0) > 0 ||
          (remote.pendingShares?.length || 0) > 0 ||
          (remote.addons?.length || 0) > 0;

        const localHasData =
          Object.keys(profileSnapshot.data.ratings || {}).length > 0 ||
          (profileSnapshot.data.likes?.length || 0) > 0 ||
          (profileSnapshot.data.dislikes?.length || 0) > 0 ||
          (profileSnapshot.data.ignored?.length || 0) > 0 ||
          (profileSnapshot.data.watched?.length || 0) > 0 ||
          (profileSnapshot.data.watchlist?.length || 0) > 0 ||
          (profileSnapshot.data.inProgress?.length || 0) > 0 ||
          (profileSnapshot.data.customItems?.length || 0) > 0 ||
          (profileSnapshot.data.pendingShares?.length || 0) > 0 ||
          (profileSnapshot.data.addons?.length || 0) > 0;

        const remoteBase = applyRemoteProfileState(profileSnapshot, remote);
        const devId = deviceSyncIdRef.current || (deviceSyncIdRef.current = makeDeviceId());
        const localCrdt =
          watchlistCrdtRef.current ||
          loadWatchlistCrdt(profileSnapshot.id, profileSnapshot.data.watchlist || [], devId);
        const localDirty =
          hasUnsavedGoogleMutationRef.current || readGoogleDirtyFlag(profileSnapshot.id);

        let resolvedProfile: Profile;
        if (googleTransferredRef.current || (!remoteHasData && localHasData) || localDirty) {
          // Merge remote + local only when this origin has an explicit guest transfer,
          // Neon is still empty, or this origin has an unsaved local mutation.
          const localTombs = {
            ...loadRatingTombstones(profileSnapshot.id),
            ...ratingTombstonesRef.current,
          };
          const mergedRatings = mergeRatingsWithHlc(
            profileSnapshot.data.ratings || {},
            profileSnapshot.data.ratingTs || {},
            remoteBase.data.ratings || {},
            remoteBase.data.ratingTs || {},
            localTombs
          );
          const remoteCrdt = createWatchlistCrdt(
            remoteBase.data.watchlist || [],
            "neon_remote",
            0 // epoch-0 seed so local removal tombstones are never overwritten by Date.now()
          );
          let mergedCrdt = mergeWatchlistCrdtStates(localCrdt, remoteCrdt, devId);
          if (googleTransferredRef.current && transferredWatchlistIdsRef.current.length > 0) {
            for (const id of transferredWatchlistIdsRef.current) {
              if (Number.isInteger(id) && id > 0) {
                mergedCrdt = applyWatchlistCrdtOp(mergedCrdt, id, true, devId);
              }
            }
          }
          watchlistCrdtRef.current = mergedCrdt;
          saveWatchlistCrdt(canonicalRemoteId, mergedCrdt);

          const baseMerged = mergeProfileData(remoteBase.data, profileSnapshot.data);
          const mergedWatchlistSet = new Set(lwwValues(mergedCrdt.set));
          if (googleTransferredRef.current) {
            for (const id of transferredWatchlistIdsRef.current) {
              if (Number.isInteger(id) && id > 0) mergedWatchlistSet.add(id);
            }
          }
          const mergedData = {
            ...baseMerged,
            ratings: mergedRatings.ratings,
            ratingTs: mergedRatings.ratingTs,
            watchlist: Array.from(mergedWatchlistSet),
          };
          const mergeTarget: Profile = {
            ...profileSnapshot,
            id: canonicalRemoteId,
            email: canonicalRemoteId.includes("@") ? canonicalRemoteId : profileSnapshot.email,
            accountType: "google",
            passwordHash: null,
            data: mergedData,
          };
          let saved: RemoteProfileState | null = null;
          centralHydratedProfileRef.current = canonicalRemoteId;
          latestEnqueuedSigRef.current = serializeCentralProfileState(mergeTarget);
          await getCentralSaveQueue().enqueue({
            profile: mergeTarget,
            syncMode: "merge",
            onSaved: (res) => {
              saved = res;
            },
          });
          if (cancelled) return;
          if (!saved) {
            centralHydratedProfileRef.current = null;
            return;
          }
          googleTransferredRef.current = false;
          transferredWatchlistIdsRef.current = [];
          ratingTombstonesRef.current = {};
          clearRatingTombstones(profileSnapshot.id);
          clearRatingTombstones(canonicalRemoteId);
          resolvedProfile = applyRemoteProfileState(
            {
              ...profileSnapshot,
              id: canonicalRemoteId,
              email: canonicalRemoteId.includes("@") ? canonicalRemoteId : profileSnapshot.email,
              accountType: "google",
              passwordHash: null,
            },
            saved
          );
        } else {
          // Clean load: treat Neon as authoritative so cleared ratings and removed
          // watchlist items from other origins/tabs are never resurrected from local cache.
          const reconciledCrdt = reconcileWatchlistCrdtWithAuthoritativeRemote(
            localCrdt,
            remoteBase.data.watchlist || [],
            devId
          );
          watchlistCrdtRef.current = reconciledCrdt;
          saveWatchlistCrdt(canonicalRemoteId, reconciledCrdt);
          ratingTombstonesRef.current = {};
          clearRatingTombstones(profileSnapshot.id);
          clearRatingTombstones(canonicalRemoteId);
          resolvedProfile = {
            ...remoteBase,
            id: canonicalRemoteId,
            email: canonicalRemoteId.includes("@") ? canonicalRemoteId : remoteBase.email,
            accountType: "google",
            passwordHash: null,
          };
        }

        hasUnsavedGoogleMutationRef.current = false;
        setGoogleDirtyFlag(profileSnapshot.id, false);
        setGoogleDirtyFlag(resolvedProfile.id, false);
        const resolvedSig = serializeCentralProfileState(resolvedProfile);
        lastSavedStateSigRef.current = resolvedSig;
        latestMutatedSigRef.current = resolvedSig;
        centralHydratedProfileRef.current = resolvedProfile.id;
        const nextProfiles = profilesRef.current.map((p) =>
          p.id === profileSnapshot.id ? resolvedProfile : p
        );
        saveProfiles(nextProfiles);
        profilesRef.current = nextProfiles;
        setProfiles(nextProfiles);
        if (resolvedProfile.id !== profileSnapshot.id) {
          setRememberedGoogleProfileId(resolvedProfile.id);
          setUnlockedProfileId(resolvedProfile.id);
          setActiveProfileId(resolvedProfile.id);
        }
        setSyncState((prev) =>
          transitionSyncMode(
            prev.optInEnabled ? prev : transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled: true }),
            { type: "SYNC_SUCCEEDED", syncedAt: Date.now(), pendingCount: 0 }
          )
        );
      } catch (err) {
        if (cancelled) return;
        // CRITICAL (C1): never mark profile hydrated on failed GET — otherwise the next local edit
        // would send syncMode:"authoritative" and prune un-fetched server ratings/watchlist.
        setSyncState((prev) =>
          transitionSyncMode(
            prev.optInEnabled ? prev : transitionSyncMode(prev, { type: "OPT_IN_CHANGED", enabled: true }),
            {
              type: "SYNC_FAILED",
              error: err instanceof Error ? err.message : "Central Neon sync unavailable",
            }
          )
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [hydrated, activeProfile?.id, storageMode, deviceProfile.isTv, serializeCentralProfileState]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cross-origin & multi-device auto-refresh: re-pull fresh Neon state on focus, visibilitychange,
  // online, and every 12s while visible. When clean (no unsaved local mutation), adopt remote state
  // authoritatively so un-watching, removals, and rating edits propagate everywhere.
  const lastRemoteRefreshAtRef = useRef<number>(0);
  useEffect(() => {
    if (
      !hydrated ||
      !activeProfile ||
      storageMode !== "neon_central" ||
      !isCentralSyncProfile(activeProfile) ||
      (!isApiBaseConfigured() && !isNeonAuthConfigured()) ||
      typeof window === "undefined"
    ) {
      return;
    }
    const profileId = activeProfile.id;
    let cancelled = false;
    const refreshFromNeon = async (force = false) => {
      if (
        cancelled ||
        document.visibilityState === "hidden" ||
        centralSaveQueueRef.current?.isBusy() ||
        centralHydratedProfileRef.current !== profileId
      ) {
        return;
      }
      const now = Date.now();
      if (!force && now - lastRemoteRefreshAtRef.current < 4000) return;
      lastRemoteRefreshAtRef.current = now;
      try {
        const useExternalApi = isApiBaseConfigured();
        const neonToken = useExternalApi ? null : await getNeonAuthToken();
        if (cancelled || centralHydratedProfileRef.current !== profileId) return;
        if (!useExternalApi && !neonToken) {
          setGoogleAuthNeedsReconnect(true);
          return;
        }
        setGoogleAuthNeedsReconnect(false);
        const remote = await fetchNeonProfileState(profileId, neonToken);
        if (
          cancelled ||
          centralSaveQueueRef.current?.isBusy() ||
          centralHydratedProfileRef.current !== profileId
        ) {
          return;
        }
        const canonicalRemoteId =
          typeof remote.profile_id === "string" && remote.profile_id.includes("@")
            ? remote.profile_id.trim().toLowerCase()
            : profileId;
        const currentProfiles = profilesRef.current;
        const current = currentProfiles.find((p) => p.id === profileId);
        if (!current) return;

        const remoteBase = applyRemoteProfileState(
          {
            ...current,
            id: canonicalRemoteId,
            email: canonicalRemoteId.includes("@") ? canonicalRemoteId : current.email,
            accountType: "google",
            passwordHash: null,
          },
          remote
        );
        const isDirty =
          hasUnsavedGoogleMutationRef.current || readGoogleDirtyFlag(current.id);
        const devId = deviceSyncIdRef.current || (deviceSyncIdRef.current = makeDeviceId());
        const localCrdt =
          watchlistCrdtRef.current ||
          loadWatchlistCrdt(current.id, current.data.watchlist || [], devId);
        let nextProfile: Profile;
        if (isDirty) {
          if (canonicalRemoteId !== profileId) {
            setGoogleDirtyFlag(canonicalRemoteId, true);
            setGoogleDirtyFlag(profileId, false);
          }
          const remoteCrdt = createWatchlistCrdt(
            remoteBase.data.watchlist || [],
            "neon_remote",
            0
          );
          const mergedCrdt = mergeWatchlistCrdtStates(localCrdt, remoteCrdt, devId);
          watchlistCrdtRef.current = mergedCrdt;
          saveWatchlistCrdt(canonicalRemoteId, mergedCrdt);
          const mergedRatings = mergeRatingsWithHlc(
            current.data.ratings || {},
            current.data.ratingTs || {},
            remoteBase.data.ratings || {},
            remoteBase.data.ratingTs || {},
            ratingTombstonesRef.current
          );
          nextProfile = {
            ...remoteBase,
            data: {
              ...current.data,
              ratings: mergedRatings.ratings,
              ratingTs: mergedRatings.ratingTs,
              watchlist: lwwValues(mergedCrdt.set),
            },
          };
        } else {
          const reconciledCrdt = reconcileWatchlistCrdtWithAuthoritativeRemote(
            localCrdt,
            remoteBase.data.watchlist || [],
            devId
          );
          if (reconciledCrdt !== localCrdt || !watchlistCrdtRef.current) {
            watchlistCrdtRef.current = reconciledCrdt;
            saveWatchlistCrdt(canonicalRemoteId, reconciledCrdt);
          }
          ratingTombstonesRef.current = {};
          clearRatingTombstones(canonicalRemoteId);
          nextProfile = remoteBase;
        }
        const prevSig = serializeCentralProfileState(current);
        const nextSig = serializeCentralProfileState(nextProfile);
        if (prevSig !== nextSig || current.id !== nextProfile.id) {
          if (!isDirty) {
            lastSavedStateSigRef.current = nextSig;
            latestMutatedSigRef.current = nextSig;
          }
          const nextProfiles = currentProfiles.map((p) => (p.id === profileId ? nextProfile : p));
          saveProfiles(nextProfiles);
          profilesRef.current = nextProfiles;
          setProfiles(nextProfiles);
        }
        if (canonicalRemoteId !== profileId) {
          centralHydratedProfileRef.current = canonicalRemoteId;
          setRememberedGoogleProfileId(canonicalRemoteId);
          setUnlockedProfileId(canonicalRemoteId);
          setActiveProfileId(canonicalRemoteId);
        }
        if (!isDirty) {
          setSyncState((prev) =>
            transitionSyncMode(prev, { type: "SYNC_SUCCEEDED", syncedAt: Date.now() })
          );
        }
      } catch {
        // Silent background refresh failure; manual/next mutation retries normally
      }
    };
    const onFocus = () => { void refreshFromNeon(); };
    const onOnline = () => { void refreshFromNeon(true); };
    const onVis = () => {
      if (document.visibilityState === "visible") void refreshFromNeon();
    };
    const pollId = window.setInterval(() => {
      void refreshFromNeon(true);
    }, 12_000);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      window.clearInterval(pollId);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [hydrated, activeProfile?.id, storageMode, serializeCentralProfileState]);

  // Serialized single-flight Neon save queue so slow PUT #1 can never overwrite newer PUT #2.
  const getCentralSaveQueue = useCallback(() => {
    if (!centralSaveQueueRef.current) {
      centralSaveQueueRef.current = createSingleFlightSaveQueue<{
        profile: Profile;
        syncMode: "merge" | "authoritative";
        onSaved?: (saved: RemoteProfileState) => void;
      }>(async ({ profile: target, syncMode, onSaved }) => {
        const epoch = saveEpochRef.current;
        if (centralHydratedProfileRef.current !== target.id) return;
        const targetSig = serializeCentralProfileState(target);
        try {
          const useExternalApi = isApiBaseConfigured();
          const neonToken = useExternalApi ? null : await getNeonAuthToken();
          if (epoch !== saveEpochRef.current || centralHydratedProfileRef.current !== target.id) {
            return;
          }
          if (!useExternalApi && !neonToken) {
            setGoogleAuthNeedsReconnect(true);
            setSyncState((prev) =>
              transitionSyncMode(prev, {
                type: "SYNC_FAILED",
                error: "Google session expired or blocked on this site — reconnect Google to sync",
              })
            );
            return;
          }
          setGoogleAuthNeedsReconnect(false);
          const shouldSendDisplayName = renamedDisplayNameIdsRef.current.has(target.id);
          const saved = await saveNeonProfileState(target.id, target.data, neonToken, {
            syncMode,
            ...(shouldSendDisplayName ? { displayName: target.name } : {}),
          });
          if (epoch !== saveEpochRef.current || centralHydratedProfileRef.current !== target.id) {
            return;
          }
          if (shouldSendDisplayName) {
            renamedDisplayNameIdsRef.current.delete(target.id);
          }
          onSaved?.(saved);
          lastSavedStateSigRef.current = targetSig;
          if (
            syncMode === "authoritative" &&
            latestEnqueuedSigRef.current === targetSig &&
            latestMutatedSigRef.current === targetSig
          ) {
            hasUnsavedGoogleMutationRef.current = false;
            setGoogleDirtyFlag(target.id, false);
            ratingTombstonesRef.current = {};
            clearRatingTombstones(target.id);
          }
          setSyncState((prev) =>
            transitionSyncMode(prev, {
              type: "SYNC_SUCCEEDED",
              syncedAt: Date.now(),
            })
          );
        } catch (err) {
          if (epoch !== saveEpochRef.current) return;
          setSyncState((prev) =>
            transitionSyncMode(prev, {
              type: "SYNC_FAILED",
              error: err instanceof Error ? err.message : "Failed to save state to Neon",
            })
          );
        }
      });
    }
    return centralSaveQueueRef.current;
  }, [serializeCentralProfileState]);

  const enqueueCentralProfileSave = useCallback(
    async (profile: Profile) => {
      if (!isCentralSyncProfile(profile)) return;
      if (!isApiBaseConfigured() && !isNeonAuthConfigured()) return;
      if (centralHydratedProfileRef.current !== profile.id) return;
      latestEnqueuedSigRef.current = serializeCentralProfileState(profile);
      await getCentralSaveQueue().enqueue({ profile, syncMode: "authoritative" });
    },
    [getCentralSaveQueue, serializeCentralProfileState]
  );

  // Debounced central Neon authoritative persistence for signed-in accounts (never fires for Guests)
  useEffect(() => {
    if (
      !hydrated ||
      !activeProfile ||
      storageMode !== "neon_central" ||
      !isCentralSyncProfile(activeProfile) ||
      (!isApiBaseConfigured() && !isNeonAuthConfigured()) ||
      centralHydratedProfileRef.current !== activeProfile.id
    ) {
      return;
    }

    const nextSig = serializeCentralProfileState(activeProfile);
    if (!centralSaveQueueRef.current?.isBusy() && nextSig === lastSavedStateSigRef.current) return;

    const targetProfile = activeProfile;
    const timer = setTimeout(() => {
      void enqueueCentralProfileSave(targetProfile);
    }, 350);

    return () => {
      clearTimeout(timer);
    };
  }, [hydrated, activeProfile, storageMode, serializeCentralProfileState, enqueueCentralProfileSave]);

  // Real-time cross-device SSE profile sync listener (updates TV/phone/laptop immediately on remote mutations)
  useEffect(() => {
    if (
      !hydrated ||
      !activeProfile ||
      storageMode !== "neon_central" ||
      !isCentralSyncProfile(activeProfile) ||
      isApiBaseConfigured() ||
      centralHydratedProfileRef.current !== activeProfile.id
    ) {
      return;
    }

    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    const targetId = activeProfile.id;

    void (async () => {
      const token = await getNeonAuthToken();
      if (cancelled) return;
      unsubscribe = subscribeProfileSyncStream({
        sinceRev: Math.max(lastSyncedRevRef.current, activeProfile.data.syncRev ?? 0),
        token,
        refreshToken: () => getNeonAuthToken(),
        onConnected: (rev) => {
          if (rev > lastSyncedRevRef.current) lastSyncedRevRef.current = rev;
        },
        onSyncUpdate: (rev) => {
          if (cancelled || rev <= lastSyncedRevRef.current) return;
          lastSyncedRevRef.current = rev;
          if (centralSaveQueueRef.current?.isBusy()) return;
          void fetchNeonProfileState(targetId, token)
            .then((remote) => {
              if (cancelled || centralHydratedProfileRef.current !== targetId) return;
              const current = profilesRef.current.find((p) => p.id === targetId);
              if (!current) return;
              const updatedProfile = applyRemoteProfileState(current, {
                ...remote,
                syncRev: remote.sync_rev ?? rev,
              });
              const nextSig = serializeCentralProfileState(updatedProfile);
              if (nextSig === lastSavedStateSigRef.current) return;
              lastSavedStateSigRef.current = nextSig;
              const nextProfiles = profilesRef.current.map((p) =>
                p.id === targetId ? updatedProfile : p
              );
              profilesRef.current = nextProfiles;
              saveProfiles(nextProfiles);
              setProfiles(nextProfiles);
              setSyncState((prev) =>
                transitionSyncMode(prev, {
                  type: "SYNC_SUCCEEDED",
                  syncedAt: Date.now(),
                })
              );
            })
            .catch(() => {
              // Ignore transient pull errors; next heartbeat/save reconciles
            });
        },
      });
    })();

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [hydrated, activeProfile?.id, storageMode, serializeCentralProfileState]);

  // Opt-in idempotent sync flush (supports both direct-Neon Vercel routes & FastAPI; strictly disabled for device-local Guests)
  useEffect(() => {
    if (
      isGuest ||
      storageMode === "device_local" ||
      !syncState.optInEnabled ||
      !activeProfile ||
      (!isCentralSyncProfile(activeProfile) && !isApiBaseConfigured())
    ) {
      return;
    }
    const targetId = activeProfile.id;
    const pendingEvents = activeProfile.data.events.filter((e) => e.synced !== true);
    const pendingImps = queuedImpressions.filter((i) => i.synced !== true);
    if (pendingEvents.length === 0 && pendingImps.length === 0) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      const token = await getNeonAuthToken().catch(() => null);
      if (cancelled) return;
      const latestProfile = profilesRef.current.find((p) => p.id === targetId) ?? activeProfile;
      const expHeaders: Record<string, string> = {};
      if (latestProfile.id.includes("@")) {
        expHeaders["X-Expected-Profile-Email"] = latestProfile.id;
      } else if (latestProfile.id.startsWith("local_")) {
        expHeaders["X-Expected-Local-User"] = latestProfile.id.slice(6);
      } else if (latestProfile.localUsername) {
        expHeaders["X-Expected-Local-User"] = latestProfile.localUsername;
      }
      const result = await flushSyncQueueWithRetry({
        optInEnabled: syncState.optInEnabled,
        storageMode,
        events: latestProfile.data.events,
        impressions: queuedImpressions,
        maxAttempts: 3,
        baseDelayMs: 250,
        transport: {
          sendEvents: (evs) => postEventsBatch(evs, token, expHeaders),
          sendImpressions: (imps) => postImpressionsBatch(imps, token, expHeaders),
        },
      });
      if (cancelled || !result.attempted) return;

      if (result.ackedEventIds.length > 0) {
        const current = profilesRef.current.find((p) => p.id === targetId);
        if (current) {
          const ackSet = new Set(result.ackedEventIds);
          const mergedEvents = current.data.events.map((ev) =>
            ev.client_event_id && ackSet.has(ev.client_event_id) ? { ...ev, synced: true } : ev
          );
          handleUpdateProfile({
            ...current,
            data: { ...current.data, events: mergedEvents },
          });
        }
      }
      if (result.ackedImpressionIds.length > 0) {
        setQueuedImpressions((prev) => {
          const ackSet = new Set(result.ackedImpressionIds);
          return prev.map((imp) =>
            ackSet.has(imp.client_impression_id) ? { ...imp, synced: true } : imp
          );
        });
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
  }, [isGuest, storageMode, syncState.optInEnabled, activeProfile, queuedImpressions, handleUpdateProfile]);

  const handleLockSwitch = useCallback(() => {
    void logoutSession();
    void signOutNeonAuth();
    clearGoogleOfflineCache();
    for (const p of profilesRef.current) {
      if (isGoogleProfile(p)) {
        setGoogleDirtyFlag(p.id, false);
        clearWatchlistCrdt(p.id);
        clearRatingTombstones(p.id);
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem(`${SHARE_HISTORY_PREFIX}${p.id}`);
          } catch {
            // ignore storage errors
          }
        }
      }
    }
    if (activeProfileRef.current?.id) {
      setGoogleDirtyFlag(activeProfileRef.current.id, false);
      if (isGoogleProfile(activeProfileRef.current)) {
        clearWatchlistCrdt(activeProfileRef.current.id);
        clearRatingTombstones(activeProfileRef.current.id);
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem(`${SHARE_HISTORY_PREFIX}${activeProfileRef.current.id}`);
          } catch {
            // ignore storage errors
          }
        }
      }
    }
    saveEpochRef.current += 1;
    centralSaveQueueRef.current?.clear();
    latestEnqueuedSigRef.current = "";
    latestMutatedSigRef.current = "";
    transferredWatchlistIdsRef.current = [];
    centralHydratedProfileRef.current = null;
    lastSavedStateSigRef.current = "";
    hasUnsavedGoogleMutationRef.current = false;
    watchlistCrdtRef.current = null;
    ratingTombstonesRef.current = {};
    lastRemoteRefreshAtRef.current = 0;
    googleTransferredRef.current = false;
    setGoogleAuthNeedsReconnect(false);
    setQueuedImpressions([]);
    const localOnly = profilesRef.current.filter((p) => !isGoogleProfile(p));
    const nextProfiles = localOnly.length > 0 ? localOnly : [createDefaultPrimaryProfile()];
    profilesRef.current = nextProfiles;
    setProfiles(nextProfiles);
    setRememberedGoogleProfileId(null);
    setUnlockedProfileId(null);
    setActiveProfileId(null);
    setCheckingGoogleSession(false);
    setSelectedMovie(null);
    setPlusOpen(false);
    setPairOpen(false);
    setFilterSheetOpen(false);
    setAssistantOpen(false);
    setUndoDismiss(null);
    setActiveDestination("home");
    setActiveMood("ALL");
    setActivePlatform("ALL");
    setSearchQuery("");
  }, []);

  const handleRate = useCallback(
    (movie: Movie, stars: number) => {
      if (!activeProfile) return;
      const nowMs = Date.now();
      const updated = updateProfileRating(activeProfile, movie.id, stars, nowMs);
      const key = String(movie.id);
      const nextTombs = { ...ratingTombstonesRef.current };
      if (stars >= 1 && stars <= 5) {
        delete nextTombs[key];
      } else {
        nextTombs[key] = nowMs;
      }
      ratingTombstonesRef.current = nextTombs;
      saveRatingTombstones(activeProfile.id, nextTombs);
      handleUpdateProfile(updated);
      crossTabChannelRef.current?.post({
        profileId: activeProfile.id,
        type: "ratings_updated",
        payload: {
          ratings: updated.data.ratings,
          ratingTs: updated.data.ratingTs,
          ratingTombstones: nextTombs,
        },
        ts: nowMs,
      });
      if (stars >= 1 && stars <= 5) {
        showVoiceToast(`Rated "${movie.title}" ${Math.round(stars)}★`, 2400);
      } else {
        showVoiceToast(`Cleared rating for "${movie.title}"`, 2400);
      }
    },
    [activeProfile, handleUpdateProfile, showVoiceToast]
  );

  const handleToggleWatched = useCallback(
    (movie: Movie) => {
      if (!activeProfile) return;
      const willBeWatched = !activeProfile.data.watched.includes(movie.id);
      handleUpdateProfile(toggleProfileListId(activeProfile, "watched", movie.id));
      showVoiceToast(
        willBeWatched ? "Marked as watched" : "Removed from watched",
        2400
      );
    },
    [activeProfile, handleUpdateProfile, showVoiceToast]
  );

  const recordWatchlistHlcAndBroadcast = useCallback(
    (profile: Profile, movieId: number, present: boolean) => {
      const devId = deviceSyncIdRef.current || (deviceSyncIdRef.current = makeDeviceId());
      const base =
        watchlistCrdtRef.current ||
        loadWatchlistCrdt(profile.id, profile.data.watchlist || [], devId);
      const next = applyWatchlistCrdtOp(base, movieId, present, devId);
      watchlistCrdtRef.current = next;
      saveWatchlistCrdt(profile.id, next);
      crossTabChannelRef.current?.post({
        profileId: profile.id,
        type: "watchlist_crdt",
        payload: next,
        ts: Date.now(),
      });
    },
    []
  );

  const persistShareHistoryEntry = useCallback(
    (profileId: string, entry: Omit<ShareHistoryEntry, "id">) => {
      setShareHistory((prev) => {
        const next = appendShareHistoryEntry(prev, entry, 30);
        if (typeof window !== "undefined") {
          try {
            window.localStorage.setItem(
              `${SHARE_HISTORY_PREFIX}${profileId}`,
              JSON.stringify(next)
            );
          } catch {
            // ignore storage errors
          }
        }
        return next;
      });
    },
    []
  );

  const flushGoogleProfileStateNow = useCallback(
    async (profile: Profile) => {
      await enqueueCentralProfileSave(profile);
    },
    [enqueueCentralProfileSave]
  );

  // Hydrate per-profile HLC watchlist CRDT & local share history
  useEffect(() => {
    if (!hydrated || !activeProfile) return;
    const devId = deviceSyncIdRef.current || (deviceSyncIdRef.current = makeDeviceId());
    watchlistCrdtRef.current = loadWatchlistCrdt(
      activeProfile.id,
      activeProfile.data.watchlist || [],
      devId
    );
    ratingTombstonesRef.current = loadRatingTombstones(activeProfile.id);
    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(`${SHARE_HISTORY_PREFIX}${activeProfile.id}`);
        if (raw) {
          const parsed = JSON.parse(raw) as ShareHistoryEntry[];
          setShareHistory(Array.isArray(parsed) ? parsed.slice(0, 30) : []);
        } else {
          setShareHistory([]);
        }
      } catch {
        setShareHistory([]);
      }
    }
  }, [hydrated, activeProfile?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Cross-tab conflict-free sync via platformAdapter BroadcastChannel
  useEffect(() => {
    if (typeof window === "undefined") return;
    const ch = createCrossTabSyncChannel("ht_profile_sync_v1", (msg) => {
      const current = activeProfileRef.current;
      if (!current || msg.profileId !== current.id) return;
      const devId = deviceSyncIdRef.current || (deviceSyncIdRef.current = makeDeviceId());

      if (msg.type === "watchlist_crdt" && msg.payload && typeof msg.payload === "object") {
        const incoming = msg.payload as WatchlistCrdtState;
        if (!incoming.set?.addSet || !incoming.set?.removeSet) return;
        const local =
          watchlistCrdtRef.current ||
          loadWatchlistCrdt(current.id, current.data.watchlist || [], devId);
        const merged = mergeWatchlistCrdtStates(local, incoming, devId);
        watchlistCrdtRef.current = merged;
        saveWatchlistCrdt(current.id, merged);
        const nextWatchlistSet = new Set(lwwValues(merged.set));
        // Preserve pre-CRDT items unknown to both addSet and removeSet.
        for (const id of current.data.watchlist || []) {
          const key = String(id);
          if (!(key in merged.set.addSet) && !(key in merged.set.removeSet)) {
            nextWatchlistSet.add(id);
          }
        }
        handleUpdateProfileRef.current(
          {
            ...current,
            data: { ...current.data, watchlist: Array.from(nextWatchlistSet) },
          },
          { markDirty: false }
        );
      } else if (msg.type === "ratings_updated" && msg.payload && typeof msg.payload === "object") {
        const incoming = msg.payload as {
          ratings?: Record<string, number>;
          ratingTs?: Record<string, number>;
          ratingTombstones?: Record<string, number>;
        };
        const mergedTombs: Record<string, number> = { ...ratingTombstonesRef.current };
        if (incoming.ratingTombstones && typeof incoming.ratingTombstones === "object") {
          for (const [k, v] of Object.entries(incoming.ratingTombstones)) {
            const ts = Number(v);
            if (/^\d+$/.test(k) && Number.isFinite(ts) && ts > (mergedTombs[k] || 0)) {
              mergedTombs[k] = ts;
            }
          }
          ratingTombstonesRef.current = mergedTombs;
          saveRatingTombstones(current.id, mergedTombs);
        }
        const mergedRatings = mergeRatingsWithHlc(
          current.data.ratings || {},
          current.data.ratingTs || {},
          incoming.ratings || {},
          incoming.ratingTs || {},
          ratingTombstonesRef.current,
          incoming.ratingTombstones
        );
        handleUpdateProfileRef.current(
          {
            ...current,
            data: {
              ...current.data,
              ratings: mergedRatings.ratings,
              ratingTs: mergedRatings.ratingTs,
            },
          },
          { markDirty: false }
        );
      }
    });
    crossTabChannelRef.current = ch;
    return () => {
      ch.close();
      crossTabChannelRef.current = null;
    };
  }, []);

  const handleToggleWatchlist = useCallback(
    (movie: Movie) => {
      if (!activeProfile) return;
      const willBePresent = !activeProfile.data.watchlist.includes(movie.id);
      let baseProfile = activeProfile;
      // Persist global/non-catalog movies into customItems so they render with posters in My List across reloads
      if (
        willBePresent &&
        !moviesById.has(movie.id) &&
        !baseProfile.data.customItems.some((c) => c.id === movie.id)
      ) {
        baseProfile = {
          ...baseProfile,
          data: {
            ...baseProfile.data,
            customItems: [
              {
                id: movie.id,
                title: movie.title,
                original_title: movie.original_title,
                original_language: movie.original_language || movie.lang_code,
                year: movie.year || "",
                score: movie.score || "",
                score_num: movie.score_num,
                vote_count: movie.vote_count,
                release_date: movie.release_date,
                is_released: movie.is_released,
                lang_code: movie.lang_code || "en",
                genres: movie.genres || [],
                poster_url: movie.poster_url || "",
                overview: movie.overview || "",
                added_at: Date.now(),
                source: "global_similar",
              },
              ...baseProfile.data.customItems,
            ].slice(0, 200),
          },
        };
      }
      const updated = toggleProfileListId(baseProfile, "watchlist", movie.id);
      handleUpdateProfile(updated);
      recordWatchlistHlcAndBroadcast(activeProfile, movie.id, willBePresent);
      showVoiceToast(
        willBePresent
          ? `Added "${movie.title}" to My List`
          : `Removed "${movie.title}" from My List`,
        2400
      );
    },
    [activeProfile, moviesById, handleUpdateProfile, recordWatchlistHlcAndBroadcast, showVoiceToast]
  );

  const handleShareMovie = useCallback(
    async (movie: Movie, customUsername?: string) => {
      if (typeof window === "undefined") return;
      let savedUsername = "";
      try {
        savedUsername = window.localStorage.getItem("ht_share_username")?.trim() || "";
      } catch {
        // Ignore storage errors
      }
      const senderName =
        customUsername?.trim() ||
        savedUsername ||
        activeProfile?.name?.trim() ||
        "A friend";
      const baseAppUrl = `${window.location.origin}${withBasePath("/")}`;
      const url = buildMovieShareUrl(movie, senderName, baseAppUrl, { shareRoute: true });
      const text = buildMovieShareMessage(movie, senderName);

      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        try {
          await navigator.share({ title: `${movie.title} · CineQ`, text, url });
          showVoiceToast(`${senderName} shared "${movie.title}"`, 2600);
          return;
        } catch (err) {
          if (err && typeof err === "object" && (err as { name?: string }).name === "AbortError") {
            return;
          }
        }
      }

      const clipPayload = `${text}\n${url}`;
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(clipPayload);
        } else {
          const ta = document.createElement("textarea");
          ta.value = clipPayload;
          ta.setAttribute("readonly", "true");
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          document.body.removeChild(ta);
        }
        showVoiceToast(`Share link copied as ${senderName}`, 3200);
      } catch {
        showVoiceToast("Could not copy share link", 3000);
      }
    },
    [activeProfile?.name, showVoiceToast]
  );

  const handleAcceptRecommendedMovie = useCallback(
    (movie: Movie, isExternal: boolean) => {
      if (!activeProfile) return;
      let nextProfile = activeProfile;
      if (
        isExternal &&
        !nextProfile.data.customItems.some((c) => c.id === movie.id)
      ) {
        nextProfile = {
          ...nextProfile,
          data: {
            ...nextProfile.data,
            customItems: [
              ...nextProfile.data.customItems,
              {
                id: movie.id,
                title: movie.title,
                year: movie.year || "",
                score: movie.score || "",
                lang_code: movie.lang_code || "te",
                genres: movie.genres || [],
                poster_url: movie.poster_url || "",
                overview: movie.overview || "",
                note: incomingRec?.from ? `Recommended by ${incomingRec.from}` : undefined,
                added_at: Date.now(),
                source: "shared_rec",
              },
            ],
          },
        };
      }
      const { profile: updated, added } = ensureWatchlistContains(nextProfile, movie.id);
      handleUpdateProfile(updated);
      if (added) {
        recordWatchlistHlcAndBroadcast(activeProfile, movie.id, true);
      }
      setIncomingRec(null);
      showVoiceToast(
        added
          ? `Added "${movie.title}" to your Watchlist`
          : `"${movie.title}" is already in your Watchlist`,
        3000
      );
    },
    [activeProfile, handleUpdateProfile, incomingRec?.from, recordWatchlistHlcAndBroadcast, showVoiceToast]
  );

  const handleToggleDislike = useCallback(
    (movie: Movie) => {
      if (!activeProfile) return;
      const willBeDisliked = !activeProfile.data.dislikes.includes(movie.id);
      handleUpdateProfile(toggleProfileListId(activeProfile, "dislikes", movie.id));
      if (willBeDisliked) {
        setUndoDismiss({
          movie,
          kind: "dislike",
          note: `Marked “${movie.title}” as Not for me`,
        });
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setUndoDismiss(null), 5000);
      } else {
        showVoiceToast(`Restored “${movie.title}”`, 2400);
      }
    },
    [activeProfile, handleUpdateProfile, showVoiceToast]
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
      setUndoDismiss({ movie, kind: "dismiss" });
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => {
        setUndoDismiss(null);
      }, 5000);
    },
    [activeProfile, handleUpdateProfile]
  );

  const handleUndoDismiss = useCallback(() => {
    if (!activeProfile || !undoDismiss) return;
    if (undoDismiss.kind === "share_add") {
      if (activeProfile.data.watchlist.includes(undoDismiss.movie.id)) {
        const updated = toggleProfileListId(activeProfile, "watchlist", undoDismiss.movie.id);
        handleUpdateProfile(updated);
        recordWatchlistHlcAndBroadcast(activeProfile, undoDismiss.movie.id, false);
        void flushGoogleProfileStateNow(updated);
      }
    } else if (undoDismiss.kind === "dislike") {
      if (activeProfile.data.dislikes.includes(undoDismiss.movie.id)) {
        handleUpdateProfile(toggleProfileListId(activeProfile, "dislikes", undoDismiss.movie.id));
      }
    } else if (activeProfile.data.ignored.includes(undoDismiss.movie.id)) {
      handleUpdateProfile(toggleProfileListId(activeProfile, "ignored", undoDismiss.movie.id));
    }
    setUndoDismiss(null);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, [
    activeProfile,
    undoDismiss,
    handleUpdateProfile,
    recordWatchlistHlcAndBroadcast,
    flushGoogleProfileStateNow,
  ]);

  const handleProcessSocialShare = useCallback(
    async (raw: RawSharePayload, extraNote = "") => {
      const current = activeProfileRef.current;
      if (!current) return;
      setShareError(null);
      setShareBusy(true);
      try {
        const pipelineRes = await resolveShareViaPipeline({
          raw,
          extraNote,
          catalog: activeCatalog,
          moviesById,
          resolveEndpointUrl: getWebApiUrl("/api/resolve-shared-link/"),
          matchEndpointUrl: getWebApiUrl("/api/share/match/"),
          isSignedIn: !isGuestProfile(current),
          crossOrigin: isCrossOriginWebApi(),
          fallbackCandidates: (q) =>
            searchMoviesWithNearby(activeCatalog, q, {
              activeLang: "all",
              directLimit: 10,
              nearbyLimit: 0,
            }).directMatches.map((d) => d.movie),
        });

        const outcome = decideShareOutcome(pipelineRes);
        const validated = pipelineRes.validated;
        if (outcome.action === "reject" || !validated) {
          setShareError(
            outcome.action === "reject" ? outcome.error || "Unsupported link." : "Unsupported link."
          );
          return;
        }
        const noteText = extraNote.trim();
        const guestTag = isGuestProfile(current) ? " · Saved locally (Guest)" : " · Synced to My List";
        const applied = applyShareDecision(current, outcome, validated, {
          noteText,
          serverNote: pipelineRes.serverResolvedMetaNote,
          serverReason: pipelineRes.serverResolvedReason,
          nowMs: Date.now(),
        });

        if (applied.kind === "reject") {
          setShareError(applied.error || "Unsupported link.");
          return;
        }

        if (applied.kind === "confirm") {
          setShareConfirm(applied.resolution);
          setShareConfirmSearch(applied.resolution.extractedQuery || "");
          setPendingShareConfirmId(null);
          return;
        }

        if (applied.kind === "pending") {
          handleUpdateProfileRef.current(applied.profile);
          void flushGoogleProfileStateNow(applied.profile);
          setShareInput("");
          setShareNoteInput("");
          setActiveDestination("list");
          showVoiceToast(
            pipelineRes.serverResolvedReason ||
              (applied.candidateTitle
                ? `Identified "${applied.candidateTitle}" — saved in Unmatched Reels.`
                : `Saved link (${validated.sourceHost}${guestTag}). Tap Listen to Reel or Speak Hint to match in seconds.`),
            5600
          );
          return;
        }

        // applied.kind === "added": update My List + history + sync immediately
        const nowTs = Date.now();
        const { movie, confidence, profile: updatedProfile, alreadyInWatchlist } = applied;
        handleUpdateProfileRef.current(updatedProfile);
        if (!alreadyInWatchlist) {
          recordWatchlistHlcAndBroadcast(updatedProfile, movie.id, true);
        }
        persistShareHistoryEntry(current.id, {
          url: validated.url,
          sourceHost: validated.sourceHost,
          sourcePlatform: validated.sourcePlatform,
          movieId: movie.id,
          movieTitle: movie.title,
          movieYear: String(movie.year || ""),
          confidence,
          addedAt: nowTs,
        });
        void flushGoogleProfileStateNow(updatedProfile);
        setShareInput("");
        setShareNoteInput("");
        setShareConfirm(null);
        setPendingShareConfirmId(null);
        if (alreadyInWatchlist) {
          showVoiceToast(`"${movie.title}" is already in My List`, 4000);
        } else {
          setUndoDismiss({
            movie,
            kind: "share_add",
            note: `Added "${movie.title}" from ${validated.sourceHost}${guestTag}`,
          });
          if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
          undoTimerRef.current = setTimeout(() => setUndoDismiss(null), 6000);
        }
      } finally {
        setShareBusy(false);
      }
    },
    [
      activeCatalog,
      moviesById,
      showVoiceToast,
      recordWatchlistHlcAndBroadcast,
      persistShareHistoryEntry,
      flushGoogleProfileStateNow,
    ]
  );

  // Screenshot fallback inside Pending Share Inbox (upload or Ctrl+V paste -> Gemini Vision -> existing Undo / Confirm UI)
  const handlePendingScreenshotFile = useCallback(
    async (file: File, item: PendingShareItem) => {
      const current = activeProfileRef.current;
      if (!current || pendingScreenshotBusy) return;

      const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
      const mimeType = file.type.toLowerCase();
      if (!allowedTypes.has(mimeType)) {
        setPendingScreenshotHint("Please upload or paste a PNG, JPEG, WEBP, or GIF screenshot.");
        return;
      }
      if (file.size > 4 * 1024 * 1024) {
        setPendingScreenshotHint("Screenshot is too large (max 4 MB).");
        return;
      }

      setPendingScreenshotBusy(true);
      setPendingScreenshotHint("Analyzing screenshot…");
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ""));
          reader.onerror = () => reject(new Error("Could not read image file."));
          reader.readAsDataURL(file);
        });

        const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] || "" : dataUrl;
        const apiRes = await fetch(getWebApiUrl("/api/resolve-shared-link/"), {
          method: "POST",
          mode: isCrossOriginWebApi() ? "cors" : undefined,
          credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "HomeTheatreAI",
          },
          body: JSON.stringify({
            mode: "screenshot",
            imageBase64: base64,
            mimeType,
            url: item.url,
            note: item.note,
          }),
        });

        const data = (await apiRes.json()) as {
          ok?: boolean;
          mode?: "vision" | "pending";
          missingGeminiKey?: boolean;
          vision?: VisionMovieExtraction | null;
          tmdbSuggestions?: Array<{ title: string; year: string }>;
          reason?: string;
        };

        if (data.missingGeminiKey || data.mode !== "vision" || !data.vision) {
          setPendingScreenshotHint(
            data.reason || "Could not identify a movie from that screenshot. Type the title above."
          );
          return;
        }

        const validated = extractAndValidateSharePayload({ url: item.url });
        const payload = validated.ok
          ? validated
          : {
              ok: true,
              url: item.url,
              sourceHost: item.sourceHost,
              sourcePlatform: "instagram" as const,
              isShortFormUrl: true,
              title: item.title || "",
              clueText: "",
              rawText: item.rawText || "",
            };

        const primaryTmdb = data.tmdbSuggestions?.[0];
        const visionRes = resolveVisionExtractionToCatalog(data.vision, payload, activeCatalog, {
          sourceLabel: "Screenshot vision",
          tmdbMatchTitle: primaryTmdb?.title || null,
          tmdbMatchYear: primaryTmdb?.year || null,
        });

        const guestTag = isGuestProfile(current) ? " · Saved locally (Guest)" : " · Synced to My List";

        if (visionRes.tier === "auto_add" && visionRes.topMatch) {
          const matchedMovie = visionRes.topMatch.movie;
          const updated = resolvePendingShareToWatchlist(current, item.id, matchedMovie.id);
          handleUpdateProfileRef.current(updated);
          setPendingScreenshotHint(null);
          setUndoDismiss({
            movie: matchedMovie,
            kind: "share_add",
            note: `Added "${matchedMovie.title}" from screenshot${guestTag}`,
          });
          if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
          undoTimerRef.current = setTimeout(() => setUndoDismiss(null), 6000);
          return;
        }

        if (visionRes.tier === "confirm" && visionRes.candidates.length > 0) {
          setPendingShareConfirmId(item.id);
          setShareConfirm(visionRes);
          setShareConfirmSearch(visionRes.extractedQuery || "");
          setPendingScreenshotHint(null);
          return;
        }

        if (data.vision.movie_title) {
          setPendingScreenshotHint(
            `Detected "${data.vision.movie_title}" (${Math.round(data.vision.confidence * 100)}%) — search it below or tap Speak Hint.`
          );
        } else {
          setPendingScreenshotHint(
            data.vision.evidence
              ? `No movie confirmed (${data.vision.evidence}). Try Listen to Reel or Speak Hint.`
              : "Could not identify a movie in that image. Try Listen to Reel or Speak Hint."
          );
        }
      } catch {
        setPendingScreenshotHint("Could not analyze image right now. Try Listen to Reel or Speak Hint.");
      } finally {
        setPendingScreenshotBusy(false);
      }
    },
    [activeCatalog, pendingScreenshotBusy]
  );

  // Select a local or global movie from the zero-friction PendingShareInbox
  const handleSelectPendingMovie = useCallback(
    (item: PendingShareItem, movie: Movie) => {
      const current = activeProfileRef.current;
      if (!current) return;
      let baseProfile = current;
      if (
        !moviesById.has(movie.id) &&
        !baseProfile.data.customItems.some((c) => c.id === movie.id)
      ) {
        baseProfile = {
          ...baseProfile,
          data: {
            ...baseProfile.data,
            customItems: [
              {
                id: movie.id,
                title: movie.title,
                original_title: movie.original_title,
                original_language: movie.original_language || movie.lang_code,
                year: movie.year || "",
                score: movie.score || "",
                score_num: movie.score_num,
                vote_count: movie.vote_count,
                release_date: movie.release_date,
                is_released: movie.is_released,
                lang_code: movie.lang_code || "en",
                genres: movie.genres || [],
                poster_url: movie.poster_url || "",
                overview: movie.overview || "",
                added_at: Date.now(),
                source: "social_share_tmdb",
                added_from_url: item.url,
              },
              ...baseProfile.data.customItems,
            ].slice(0, 200),
          },
        };
      }
      const updated = resolvePendingShareToWatchlist(baseProfile, item.id, movie.id);
      handleUpdateProfileRef.current(updated);
      recordWatchlistHlcAndBroadcast(current, movie.id, true);
      void flushGoogleProfileStateNow(updated);
      setPendingScreenshotHint(null);
      setUndoDismiss({
        movie,
        kind: "share_add",
        note: `Added "${movie.title}" from ${item.sourceHost}`,
      });
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      undoTimerRef.current = setTimeout(() => setUndoDismiss(null), 6000);
    },
    [moviesById, recordWatchlistHlcAndBroadcast, flushGoogleProfileStateNow]
  );

  // One-tap Auto-Identify AI retry on an unmatched Reel (bypasses cache & tries embed + open-web mirror search)
  const handleAutoRetryPendingShare = useCallback(
    async (
      item: PendingShareItem
    ): Promise<{
      resolved: boolean;
      message?: string;
      suggestedQuery?: string;
      globalCandidates?: Movie[];
    }> => {
      try {
        const res = await fetch(getWebApiUrl("/api/resolve-shared-link/"), {
          method: "POST",
          mode: isCrossOriginWebApi() ? "cors" : undefined,
          credentials: isCrossOriginWebApi() ? "omit" : "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "HomeTheatreAI",
          },
          body: JSON.stringify({
            mode: "link",
            url: item.url,
            text: item.rawText || "",
            title: item.title || "",
            note: item.note || "",
            bypassCache: true,
          }),
        });
        if (!res.ok) {
          return {
            resolved: false,
            message: "Could not scan this link right now. Tap Listen to Reel or Speak Hint.",
          };
        }
        const data = (await res.json()) as {
          mode?: string;
          canonical?: {
            tmdbId: number;
            title: string;
            year: string;
            originalLanguage?: string;
            posterPath?: string | null;
            overview?: string;
            genreIds?: number[];
            voteAverage?: number;
            voteCount?: number;
            releaseDate?: string;
          } | null;
          tmdbSuggestions?: Array<{
            tmdbId?: number;
            title: string;
            year: string;
            originalLanguage?: string;
            posterPath?: string | null;
            overview?: string;
            genreIds?: number[];
            voteAverage?: number;
            voteCount?: number;
            releaseDate?: string;
          }>;
          extractedTitles?: string[];
          vision?: { movie_title?: string } | null;
          requiresConfirmation?: boolean;
          reason?: string;
        };

        const bestTitle =
          data.canonical?.title ||
          data.vision?.movie_title ||
          data.extractedTitles?.[0] ||
          data.tmdbSuggestions?.[0]?.title ||
          "";

        // Auto-add ONLY when server returns a verified canonical match that does not require confirmation
        if (data.canonical?.tmdbId && !data.requiresConfirmation) {
          const localMatch = moviesById.get(data.canonical.tmdbId);
          const targetMovie =
            localMatch ||
            externalMovieFromCanonical(
              {
                tmdbId: data.canonical.tmdbId,
                title: data.canonical.title,
                year: data.canonical.year || "",
                originalLanguage: data.canonical.originalLanguage || "en",
                posterPath: data.canonical.posterPath,
                overview: data.canonical.overview,
                genreIds: data.canonical.genreIds,
                voteAverage: data.canonical.voteAverage,
                voteCount: data.canonical.voteCount,
                releaseDate: data.canonical.releaseDate,
                matchConfidence: 0.9,
              },
              item.url
            ).movie;
          handleSelectPendingMovie(item, targetMovie);
          return { resolved: true };
        }

        const globalCandidates: Movie[] = [];
        const rawCandidates = [
          ...(data.canonical ? [data.canonical] : []),
          ...(data.tmdbSuggestions || []),
        ];
        const seen = new Set<number>();
        for (const cand of rawCandidates) {
          if (!cand?.tmdbId || seen.has(cand.tmdbId)) continue;
          seen.add(cand.tmdbId);
          const existing = moviesById.get(cand.tmdbId);
          if (existing) {
            globalCandidates.push(existing);
          } else {
            globalCandidates.push(
              externalMovieFromCanonical(
                {
                  tmdbId: cand.tmdbId,
                  title: cand.title,
                  year: cand.year || "",
                  originalLanguage: cand.originalLanguage || "en",
                  posterPath: cand.posterPath,
                  overview: cand.overview,
                  genreIds: cand.genreIds,
                  voteAverage: cand.voteAverage,
                  voteCount: cand.voteCount,
                  releaseDate: cand.releaseDate,
                  matchConfidence: 0.8,
                },
                item.url
              ).movie
            );
          }
          if (globalCandidates.length >= 4) break;
        }

        return {
          resolved: false,
          suggestedQuery: bestTitle || undefined,
          globalCandidates,
          message:
            bestTitle
              ? `Found possible match "${bestTitle}" — tap a card below to add to My List.`
              : data.reason ||
                "Instagram hid this Reel's caption. Tap Listen while playing it or Speak a 1-word hint.",
        };
      } catch {
        return {
          resolved: false,
          message: "Could not reach AI lookup right now. Tap Listen to Reel or Speak Hint.",
        };
      }
    },
    [moviesById, handleSelectPendingMovie]
  );

  // Handle one-tap Listen to Reel match result
  const handleAudioListenResolved = useCallback(
    (item: PendingShareItem, result: AudioListenMatchResult) => {
      if (result.canonical?.tmdbId) {
        const local = moviesById.get(result.canonical.tmdbId);
        const target =
          local ||
          externalMovieFromCanonical(
            {
              tmdbId: result.canonical.tmdbId,
              title: result.canonical.title,
              year: result.canonical.year || "",
              originalLanguage: result.canonical.originalLanguage || "en",
              posterPath: result.canonical.posterPath,
              overview: result.canonical.overview,
              genreIds: result.canonical.genreIds,
              voteAverage: result.canonical.voteAverage,
              voteCount: result.canonical.voteCount,
              releaseDate: result.canonical.releaseDate,
              matchConfidence: 0.88,
            },
            item.url
          ).movie;
        handleSelectPendingMovie(item, target);
      }
    },
    [moviesById, handleSelectPendingMovie]
  );

  // Capture incoming shareable movie recommendation link (?movie=... or ?rec=...)
  // and persist across ProfileGate / Google OAuth reloads until dismissed or saved.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const search = window.location.search || "";
    const parsedFromUrl =
      search.includes("rec=") || search.includes("movie=")
        ? parseMovieShareFromSearch(search)
        : null;
    if (parsedFromUrl) {
      savePendingSharedMovie(parsedFromUrl);
      setIncomingRec(parsedFromUrl);
      try {
        const nextUrl = new URL(window.location.href);
        for (const key of ["rec", "movie", "from", "t", "y", "l", "s", "p", "ott", "rt", "mt"]) {
          nextUrl.searchParams.delete(key);
        }
        window.history.replaceState({}, "", nextUrl.pathname + nextUrl.search + nextUrl.hash);
      } catch {
        // ignore history errors
      }
      return;
    }
    const pending = loadPendingSharedMovie();
    if (pending) {
      setIncomingRec(pending);
    }
  }, []);

  // Consume incoming PWA Web Share Target handoff (?incomingShare=1) once hydrated & catalog ready
  useEffect(() => {
    if (!hydrated || !activeProfile || loading || activeCatalog.length === 0) return;
    if (typeof window === "undefined") return;
    let rawStr: string | null = null;
    try {
      rawStr = window.sessionStorage.getItem("ht_incoming_share_v1");
      if (rawStr) window.sessionStorage.removeItem("ht_incoming_share_v1");
    } catch {
      rawStr = null;
    }
    if (!rawStr) return;
    try {
      const parsed = JSON.parse(rawStr) as RawSharePayload;
      setActiveDestination("list");
      void handleProcessSocialShare(parsed);
      if (window.location.search.includes("incomingShare=1")) {
        window.history.replaceState({}, "", withBasePath("/"));
      }
    } catch {
      // ignore malformed handoff
    }
  }, [hydrated, activeProfile, loading, activeCatalog.length, handleProcessSocialShare]);

  // Listen for QR Remote commands on BroadcastChannel and send real tv_ack only after TV receives them
  useEffect(() => {
    if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel("ht-remote-channel");
    ch.onmessage = (ev) => {
      const msg = ev.data as {
        type?: string;
        query?: string;
        share_url?: string;
        code?: string;
        command_id?: string;
      } | null;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "voice_query" && typeof msg.query === "string" && msg.query.trim()) {
        setActiveDestination("search");
        setSearchQuery(msg.query.trim());
        showVoiceToast(`TV received remote search: "${msg.query.trim()}"`, 3200);
        if (msg.command_id) {
          ch.postMessage({
            type: "tv_ack",
            command_id: msg.command_id,
            code: msg.code || "",
            ts: Date.now(),
          });
        }
      } else if (msg.type === "share_link" && (msg.share_url || msg.query)) {
        setActiveDestination("list");
        void handleProcessSocialShare({
          url: msg.share_url || "",
          text: msg.query || msg.share_url || "",
        });
        if (msg.command_id) {
          ch.postMessage({
            type: "tv_ack",
            command_id: msg.command_id,
            code: msg.code || "",
            ts: Date.now(),
          });
        }
      }
    };
    return () => {
      ch.close();
    };
  }, [handleProcessSocialShare, showVoiceToast]);

  // Cross-device server-backed remote relay polling for paired phone voice & share commands
  useEffect(() => {
    if (!activeVoicePairCode) return;
    let cancelled = false;
    let sinceTs = Date.now() - 10_000;
    const seenCmdIds = new Set<string>();

    const poll = async () => {
      if (cancelled) return;
      const commands = await pollRemoteRelayCommands(activeVoicePairCode, sinceTs);
      if (cancelled || commands.length === 0) return;
      for (const cmd of commands) {
        if (seenCmdIds.has(cmd.command_id)) continue;
        seenCmdIds.add(cmd.command_id);
        if (cmd.ts > sinceTs) sinceTs = cmd.ts;
        if (cmd.type === "voice_query" && cmd.query.trim()) {
          setActiveDestination("search");
          setSearchQuery(cmd.query.trim());
          showVoiceToast(`TV received remote search: "${cmd.query.trim()}"`, 3200);
        } else if (cmd.type === "share_link" && (cmd.share_url || cmd.query)) {
          setActiveDestination("list");
          void handleProcessSocialShare({
            url: cmd.share_url || "",
            text: cmd.query || cmd.share_url || "",
          });
        }
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeVoicePairCode, handleProcessSocialShare, showVoiceToast]);

  const resetFilters = useCallback(() => {
    setActiveLang("te");
    setActiveMood("ALL");
    setActivePlatform("ALL");
    setSearchQuery("");
  }, []);

  // Primary Gemini Voice Mic (MediaRecorder + /api/nlp/transcribe + automatic browser SpeechRecognition fallback)
  const geminiMic = useGeminiVoiceMic({
    languageHint:
      activeLang === "te"
        ? "te-in"
        : activeLang === "hi"
          ? "hi-in"
          : activeLang === "en"
            ? "en-in"
            : "auto",
    autoStopOnSilence: false,
    fallbackToBrowserSpeech: true,
    onInterimTranscript: (interim) => {
      setVoiceTranscript(interim);
      setSearchQuery(interim);
    },
    onFallback: (notice) => {
      showVoiceToast(notice, 4200);
    },
    onTranscript: (transcript) => {
      setVoiceTranscript(transcript);
      setActiveDestination("search");
      setSearchQuery(transcript);
      showVoiceToast(`Voice search: "${transcript}"`, 3000);
    },
    onError: (msg) => {
      showVoiceToast(msg, 4200);
    },
  });

  // Single source of truth eliminates async toggle / state-sync race
  const isListeningVoice = geminiMic.isRecording || geminiMic.isTranscribing;

  // Device-aware Single-Button Voice Search:
  // 1. Native Android TV WebView mic bridge when available
  // 2. Phone QR Remote on Smart TVs without native mic
  // 3. Gemini Voice Mic + automatic Browser SpeechRecognition fallback on phones/laptops
  const handleTriggerVoice = useCallback(() => {
    if (hasNativeVoiceSearch()) {
      const started = startNativeVoiceSearch();
      if (started) {
        setActiveDestination("search");
        showVoiceToast("Listening on TV remote mic…", 3500);
        return;
      }
    }

    if (deviceProfile.voiceMode === "phone_remote") {
      setPairMode("voice");
      setPairOpen(true);
      return;
    }

    if (geminiMic.isRecording || geminiMic.isTranscribing) {
      geminiMic.toggle();
      return;
    }

    setActiveDestination("search");
    setVoiceTranscript("");
    showVoiceToast("Listening… Speak clearly, then tap the mic again when done.", 5000);
    geminiMic.toggle();
  }, [deviceProfile.voiceMode, geminiMic, showVoiceToast]);
  triggerVoiceRef.current = handleTriggerVoice;

  // Register Android TV WebView callbacks
  useEffect(() => {
    return registerAndroidCallbacks({
      onVoiceResult: (q) => {
        setActiveDestination("search");
        setSearchQuery(q);
        showVoiceToast(`Voice search: "${q}"`, 2600);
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

  // Debounced local search telemetry
  useEffect(() => {
    const trimmed = deferredSearchQuery.trim();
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
  }, [deferredSearchQuery]);

  const openMovie = useCallback((mv: Movie, surface?: string, position?: number) => {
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
  }, []);

  const closeMovieModal = useCallback(() => {
    setSelectedMovie(null);
    const targetId = lastFocusedCardRef.current;
    if (targetId !== null && Number.isInteger(targetId) && typeof window !== "undefined") {
      const selector = `[data-movie-id="${targetId}"]`;
      document.querySelector<HTMLElement>(selector)?.focus();
      window.requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(selector);
        el?.focus();
      });
    }
  }, []);

  const menu = useMemo(() => meta?.menu || [], [meta]);

  // 4-Direction Spatial D-pad Nav, `/` Search Shortcut, `1-9` TV Mood Jump, & Multi-Vendor Smart Back
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!activeProfile || e.defaultPrevented) return;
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

      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setActiveDestination("search");
        window.setTimeout(() => {
          document.getElementById("ht-apple-search-input")?.focus();
        }, 60);
        return;
      }

      const action = normalizeTvKey(e.key, e.keyCode);
      const hasAnyModal = Boolean(
        selectedMovie ||
          plusOpen ||
          pairOpen ||
          filterSheetOpen ||
          assistantOpen ||
          shareConfirm ||
          ottPickerOpen ||
          showcaseModal ||
          incomingRec
      );

      if (action.type === "voice") {
        e.preventDefault();
        handleTriggerVoice();
        return;
      }

      if (action.type === "back" || isTvBackKeyEvent(e)) {
        const handled = handleSmartBack({
          hasOpenModal: () => hasAnyModal,
          closeModal: () => {
            if (selectedMovie) closeMovieModal();
            setPlusOpen(false);
            setPairOpen(false);
            setFilterSheetOpen(false);
            setAssistantOpen(false);
            setOttPickerOpen(false);
            setShowcaseModal(null);
            setIncomingRec(null);
            setShareConfirm(null);
            setShareConfirmSearch("");
          },
          hasActiveFilter: () =>
            activeDestination !== "home" ||
            activeMood !== "ALL" ||
            activePlatform !== "ALL" ||
            Boolean(searchQuery),
          resetFilters: () => {
            if (activeDestination !== "home") {
              setActiveDestination("home");
            } else {
              resetFilters();
            }
          },
          isScrolledDown: () => window.scrollY > 120,
          scrollToTop: () => window.scrollTo({ top: 0, behavior: "smooth" }),
        });
        if (handled !== "noop") e.preventDefault();
        return;
      }

      // Android TV / Fire TV hardware DPAD_CENTER (23 / 66 / 160) confirm activation
      if (
        action.type === "confirm" &&
        (e.keyCode === 23 || e.keyCode === 66 || e.keyCode === 160)
      ) {
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.tagName === "BUTTON" ||
            activeEl.tagName === "A" ||
            activeEl.getAttribute("role") === "button")
        ) {
          e.preventDefault();
          activeEl.click();
          return;
        }
      }

      if (action.type === "shortcut" && deviceProfile.isTv && !hasAnyModal) {
        const item = menu[action.digit - 1];
        if (item) {
          e.preventDefault();
          setActiveDestination("home");
          setActiveMood(item.key);
        }
        return;
      }

      if (
        (action.type === "up" ||
          action.type === "down" ||
          action.type === "left" ||
          action.type === "right") &&
        !hasAnyModal
      ) {
        const activeEl = document.activeElement as HTMLElement | null;
        const onRailCard =
          activeEl?.dataset.focusGroup === "rail" ||
          Boolean(activeEl?.dataset.railItem) ||
          Boolean(activeEl?.dataset.movieId);
        if (deviceProfile.isTv || onRailCard) {
          const moved = moveSpatialFocus(action.type, {
            memory: railMemoryRef.current,
            strictAxis: deviceProfile.isTv,
          });
          if (moved) {
            e.preventDefault();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeProfile,
    selectedMovie,
    plusOpen,
    pairOpen,
    filterSheetOpen,
    assistantOpen,
    shareConfirm,
    ottPickerOpen,
    showcaseModal,
    incomingRec,
    activeDestination,
    activeMood,
    activePlatform,
    searchQuery,
    deviceProfile.isTv,
    menu,
    resetFilters,
    closeMovieModal,
    handleTriggerVoice,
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

  const userPersona = useMemo(
    () =>
      inferUserPersona(activeProfile?.data, tasteModel, {
        activeLang,
        isTv: deviceProfile.isTv,
        isMobile:
          deviceProfile.formFactor === "mobile" ||
          deviceProfile.formFactor === "foldable",
      }),
    [activeProfile, tasteModel, activeLang, deviceProfile.isTv, deviceProfile.formFactor]
  );

  const localSearchNlu = useMemo(() => {
    const q = deferredSearchQuery.trim();
    if (q.length < 2) return null;
    return buildLocalNluConstraints(q);
  }, [deferredSearchQuery]);

  const effectiveSearchNlu = searchNluOverride ?? localSearchNlu;

  // Reset manual/server NLU override whenever query is cleared
  useEffect(() => {
    if (searchQuery.trim().length < 2) {
      setSearchNluOverride(null);
      setSearchNlgSummary("");
      setSearchNluLoading(false);
      setSearchNlgStreaming(false);
    }
  }, [searchQuery]);

  const smartSearchResult = useMemo(
    () =>
      searchMoviesWithNearby(activeCatalog, deferredSearchQuery, {
        activeLang: "all",
        activePlatform: "ALL",
        activeMood: "ALL",
        excludedIds: new Set(activeProfile?.data.ignored || []),
        directLimit: 24,
        nearbyLimit: 12,
        nluConstraints: effectiveSearchNlu,
      }),
    [activeCatalog, deferredSearchQuery, activeProfile, effectiveSearchNlu]
  );

  // Conversational NLU + Grounded Streaming NLG for natural-language Search Bar queries
  useEffect(() => {
    const q = deferredSearchQuery.trim();
    if (activeDestination !== "search" || q.length < 2) {
      return;
    }

    const words = q.split(/\s+/).filter(Boolean);
    const isConversational = words.length >= 2 && q.length >= 6;
    const localSummary = buildLocalGroundedNlgSummary(q, smartSearchResult, effectiveSearchNlu);

    // Guests or short single-word queries get instant strictly catalog-grounded local NLG with zero network latency
    if (isGuest || !isConversational) {
      setSearchNluLoading(false);
      setSearchNlgStreaming(false);
      setSearchNlgSummary(localSummary);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearchNluLoading(true);
      let resolvedNlu: NluConstraints | null = effectiveSearchNlu;
      try {
        const nluRes = await parseQueryNluViaApi(
          { query: q, previousConstraints: null },
          controller.signal
        );
        if (controller.signal.aborted) return;
        resolvedNlu = nluRes.mergedConstraints || nluRes.nlu;
        setSearchNluOverride(resolvedNlu);
      } catch {
        if (controller.signal.aborted) return;
        resolvedNlu = localSearchNlu;
      } finally {
        if (!controller.signal.aborted) setSearchNluLoading(false);
      }

      const refinedResult = searchMoviesWithNearby(activeCatalog, q, {
        activeLang: "all",
        activePlatform: "ALL",
        activeMood: "ALL",
        excludedIds: new Set(activeProfile?.data.ignored || []),
        directLimit: 24,
        nearbyLimit: 12,
        nluConstraints: resolvedNlu,
      });

      const { matches, nearbyMatches } = buildNlgMovieContexts(refinedResult, activePlatform);
      setSearchNlgSummary("");
      setSearchNlgStreaming(true);
      let streamed = "";
      try {
        await streamNlgReplyViaApi(
          { query: q, nlu: resolvedNlu, matches, nearbyMatches },
          {
            onDelta: (chunk) => {
              if (controller.signal.aborted) return;
              streamed += chunk;
              setSearchNlgSummary(streamed);
            },
          },
          controller.signal
        );
        if (!controller.signal.aborted && !streamed.trim()) {
          setSearchNlgSummary(buildLocalGroundedNlgSummary(q, refinedResult, resolvedNlu));
        }
      } catch {
        if (!controller.signal.aborted) {
          setSearchNlgSummary(buildLocalGroundedNlgSummary(q, refinedResult, resolvedNlu));
        }
      } finally {
        if (!controller.signal.aborted) setSearchNlgStreaming(false);
      }
    }, 480);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
    // Intentionally triggers on query/destination/submit changes (not on searchNluOverride loop)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDestination, deferredSearchQuery, isGuest, searchSubmitNonce]);

  const handleSearchQueryChange = useCallback((next: string) => {
    setSearchNluOverride(null);
    setSearchQuery(next);
  }, []);

  const handleRemoveSearchConstraintChip = useCallback(
    (chip: NluConstraintChip) => {
      const base = searchNluOverride ?? localSearchNlu;
      if (!base) return;
      const updated = removeConstraintChip(base, chip);
      setSearchNluOverride(updated);
      const nextRes = searchMoviesWithNearby(activeCatalog, deferredSearchQuery, {
        activeLang: "all",
        activePlatform: "ALL",
        activeMood: "ALL",
        excludedIds: new Set(activeProfile?.data.ignored || []),
        directLimit: 24,
        nearbyLimit: 12,
        nluConstraints: updated,
      });
      setSearchNlgSummary(buildLocalGroundedNlgSummary(deferredSearchQuery.trim(), nextRes, updated));
    },
    [searchNluOverride, localSearchNlu, activeCatalog, deferredSearchQuery, activeProfile]
  );

  const handleApplySearchFollowUp = useCallback(
    (followUp: string) => {
      const base = searchNluOverride ?? localSearchNlu;
      const followParsed = buildLocalNluConstraints(followUp);
      const merged = mergeNluConstraints(base, {
        ...followParsed,
        intent: "followup",
        mergeWithPrevious: true,
      });
      setSearchNluOverride(merged);
      const nextQuery = searchQuery.trim()
        ? `${searchQuery.trim()} ${followUp}`.trim()
        : followUp;
      setSearchQuery(nextQuery);
      setSearchSubmitNonce((n) => n + 1);
    },
    [searchNluOverride, localSearchNlu, searchQuery]
  );

  // Debounced remote backend/internet fallback search (disabled for Guests to honor open-profile guardrails)
  useEffect(() => {
    const q = deferredSearchQuery.trim();
    if (isGuest || !isApiBaseConfigured() || q.length < 2) {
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
    const controller = new AbortController();
    setRemoteSearchLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await smartSearchCatalog(q, {
          lang: activeLang,
          limit: 16,
          useLlm: true,
          useInternet: true,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setRemoteSearch(res);
      } catch {
        if (!controller.signal.aborted) setRemoteSearch(null);
      } finally {
        if (!controller.signal.aborted) setRemoteSearchLoading(false);
      }
    }, 450);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [isGuest, deferredSearchQuery, activeLang, smartSearchResult.directMatches]);

  // Malayalam & Tamil movies dubbed in Telugu + Underrated South Gems — personalized to user tastes & ratings
  const { malayalamDubs, tamilDubs, allSouthDubs, underratedGems } = useMemo(() => {
    const ignoredSet = new Set(activeProfile?.data.ignored || []);
    const mlIdSet = new Set(meta?.telugu_dubbed_ml || []);
    const taIdSet = new Set(meta?.telugu_dubbed_ta || []);
    const gemIdSet = new Set(meta?.underrated_gems || []);

    const mlRaw: Movie[] = [];
    const taRaw: Movie[] = [];
    const gemsRaw: Movie[] = [];

    for (const m of activeCatalog) {
      if (ignoredSet.has(m.id)) continue;
      if (mlIdSet.has(m.id) || isMalayalamTeluguDub(m)) {
        mlRaw.push(m);
      } else if (taIdSet.has(m.id) || isTamilTeluguDub(m)) {
        taRaw.push(m);
      }
      if (gemIdSet.has(m.id) && matchesLanguageSelection(m, activeLang)) {
        gemsRaw.push(m);
      }
    }

    const rankOpts = {
      activePlatform,
      ignoredIds: ignoredSet,
      excludeWatched: true,
      allowWatchedFallback: true,
    };

    const ml = rankMoviePoolForTaste(mlRaw, tasteModel, `${dailyKey}:ml_dubs`, rankOpts);
    const ta = rankMoviePoolForTaste(taRaw, tasteModel, `${dailyKey}:ta_dubs`, rankOpts);
    const gems = rankMoviePoolForTaste(gemsRaw, tasteModel, `${dailyKey}:gems`, rankOpts);
    const combined = rankMoviePoolForTaste([...mlRaw, ...taRaw], tasteModel, `${dailyKey}:south_dubs`, rankOpts);

    return {
      malayalamDubs: ml,
      tamilDubs: ta,
      allSouthDubs: combined,
      underratedGems: gems,
    };
  }, [activeCatalog, meta, activeProfile, activeLang, activePlatform, tasteModel, dailyKey]);

  const homeDubFilteredMovies = useMemo(() => {
    const base =
      homeDubFilter === "ml"
        ? malayalamDubs
        : homeDubFilter === "ta"
          ? tamilDubs
          : allSouthDubs;
    if (activePlatform === "ALL") return base;
    const hit = base.filter((m) => matchPlatformFilter(m.platforms, activePlatform));
    return hit.length > 0 ? hit : base;
  }, [homeDubFilter, malayalamDubs, tamilDubs, allSouthDubs, activePlatform]);

  // Taste-personalized catalog pool for Top Picks, Just Added, and Classics (strictly enforces Malayalam-dubbed Telugu isolation & zero disliked leakage!)
  const filteredMovies = useMemo(() => {
    const base =
      activeLang === "te"
        ? [...moviesTe, ...allSouthDubs].filter(
            (m, i, arr) => arr.findIndex((x) => x.id === m.id) === i
          )
        : activeLang === "hi"
          ? moviesHi
          : activeLang === "en"
            ? moviesEn
            : activeCatalog;

    const ignoredSet = new Set(activeProfile?.data.ignored || []);

    const matches = base.filter((mv) => {
      if (ignoredSet.has(mv.id)) return false;
      if (!matchesLanguageSelection(mv, activeLang)) return false;
      if (
        activeMood !== "ALL" &&
        !mv.moods.some((m) => m.toLowerCase() === activeMood.toLowerCase())
      ) {
        return false;
      }
      if (!matchPlatformFilter(mv.platforms, activePlatform)) {
        return false;
      }
      return true;
    });

    return rankMoviePoolForTaste(matches, tasteModel, `${dailyKey}:filtered`, {
      activePlatform,
      ignoredIds: ignoredSet,
      excludeWatched: true,
      allowWatchedFallback: true,
      extraBonus: (mv) => (mv.is_new ? 0.04 : 0),
    });
  }, [
    activeLang,
    moviesTe,
    moviesHi,
    moviesEn,
    allSouthDubs,
    activeCatalog,
    activeProfile,
    activeMood,
    activePlatform,
    tasteModel,
    dailyKey,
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

  const baseTastePicks = useMemo(
    () => rankTasteHome(activeCatalog, tasteModel, dailyKey, 20, activeFilters),
    [activeCatalog, tasteModel, dailyKey, activeFilters]
  );

  // Optional Gemini Decisions API calibrated reranking for signed-in users with taste signals
  useEffect(() => {
    setDecisionRerankedIds(null);
    if (isGuest || tasteModel.signalCount < 2 || baseTastePicks.length < 4) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const dislikedIds = activeProfile?.data.dislikes || [];
      const dislikedMovies = dislikedIds
        .map((id) => moviesById.get(id))
        .filter((m): m is Movie => Boolean(m));
      const dislikedTitles = dislikedMovies.map((m) => m.title);
      const genreCounts = new Map<string, number>();
      for (const dm of dislikedMovies) {
        for (const g of dm.genres || []) {
          genreCounts.set(g, (genreCounts.get(g) || 0) + 1);
        }
      }
      const dislikedGenres = Array.from(genreCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([g]) => g);

      const candidates = baseTastePicks.slice(0, 16);
      const { summary: reactionEvidence } = retrieveRelevantUserReactions({
        candidates,
        ratings: activeProfile?.data.ratings,
        likes: activeProfile?.data.likes,
        dislikes: activeProfile?.data.dislikes,
        moviesById,
      });

      void rerankWithDecisionApi({
        movies: candidates,
        model: tasteModel,
        activeLang,
        dislikedGenres,
        dislikedTitles,
        reactionEvidence,
        signal: controller.signal,
      }).then((res) => {
        if (!controller.signal.aborted && res?.orderedIds?.length) {
          setDecisionRerankedIds(res.orderedIds);
        }
      });
    }, 600);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [isGuest, tasteModel, activeLang, baseTastePicks, activeProfile?.data.dislikes, moviesById]);

  const tastePicks = useMemo(() => {
    if (!decisionRerankedIds || decisionRerankedIds.length === 0) return baseTastePicks;
    const byId = new Map(baseTastePicks.map((m) => [m.id, m]));
    const ordered: Movie[] = [];
    const seen = new Set<number>();
    for (const id of decisionRerankedIds) {
      const m = byId.get(id);
      if (m && !seen.has(id)) {
        seen.add(id);
        ordered.push(m);
      }
    }
    for (const m of baseTastePicks) {
      if (!seen.has(m.id)) ordered.push(m);
    }
    return ordered;
  }, [baseTastePicks, decisionRerankedIds]);

  // Config-driven Asia/Kolkata Festival & Seasonal Rail (strictly Telugu & Hindi Home views only)
  const festivalAllowed = isFestivalEligibleLanguage(activeLang);
  const activeFestival = useMemo(
    () => (festivalAllowed ? getActiveFestival(new Date(), "auto") : null),
    [festivalAllowed]
  );

  const festivalMovies = useMemo(
    () =>
      festivalAllowed && activeFestival
        ? selectFestivalMovies(activeCatalog, activeFestival, tasteModel, {
            activeLang,
            activePlatform,
            limit: 14,
          })
        : [],
    [festivalAllowed, activeCatalog, activeFestival, tasteModel, activeLang, activePlatform]
  );

  // Automatic IST Indian Festivals rail (zero manual picker, Telugu & Hindi only)
  const indianFestivalRail = useMemo(() => {
    if (!festivalAllowed) return null;
    const base = buildIndianFestivalRail(activeCatalog, tasteModel, {
      activeLang,
      activePlatform,
      festivalOverride: "auto",
      limit: 14,
    });
    if (!base) return null;
    const copy = buildRailEditorialCopy({
      kind: "festival",
      festivalName: base.activeFestival.shortLabel,
      languages: [activeLang],
      anchorTitles: base.movies.slice(0, 2).map((m) => m.title),
      movieCount: base.movies.length,
    });
    return { ...base, subtitle: copy.subtitle || base.subtitle };
  }, [festivalAllowed, activeCatalog, tasteModel, activeLang, activePlatform]);

  // Language-aware COMEBACK rail (explicitly anchored by 12th Fail & The Pursuit of Happyness)
  const comebackRail = useMemo(() => {
    const base = buildComebackRail(activeCatalog, activeLang, tasteModel, {
      activePlatform,
      limit: 14,
      dailyKey,
    });
    const copy = buildRailEditorialCopy({
      kind: "comeback",
      title: "COMEBACK",
      languages: activeLang === "all" ? ["hi", "en", "te", "ta", "ml"] : [activeLang],
      anchorTitles: base.movies.slice(0, 2).map((m) => m.title),
      movieCount: base.movies.length,
    });
    return { ...base, subtitle: copy.subtitle || base.subtitle };
  }, [activeCatalog, activeLang, tasteModel, activePlatform, dailyKey]);

  const tasteShelfSubtitle = useMemo(() => {
    if (tastePicks.length === 0) return undefined;
    const copy = buildRailEditorialCopy({
      kind: "taste",
      languages: activeLang === "all" ? undefined : [activeLang],
      anchorTitles: tasteModel.anchorMovie ? [tasteModel.anchorMovie.title] : undefined,
      movieCount: tastePicks.length,
    });
    return copy.subtitle || undefined;
  }, [activeLang, tasteModel.anchorMovie, tastePicks.length]);

  // Plot-exception OTT Taste Category Rails across ALL language scopes ("all" | "te" | "hi" | "en")
  // Strictly obeys matchesLanguageSelection so Malayalam-dubbed Telugu stays isolated inside "te" only.
  const languageCategoryRails = useMemo(() => {
    return buildLanguageCategoryRails(activeCatalog, activeLang, tasteModel, {
      activePlatform,
      limitPerRail: 14,
      dailyKey,
    });
  }, [activeCatalog, activeLang, tasteModel, activePlatform, dailyKey]);

  const musePicks = useMemo(() => {
    const topTasteIds = new Set(tastePicks.slice(0, 8).map((m) => m.id));
    return computeMuseDiscoveries(activeCatalog, tasteModel, topTasteIds, 8, activeFilters);
  }, [activeCatalog, tasteModel, tastePicks, activeFilters]);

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
    if (!activeProfile) return [];
    return buildContinueWatchingRail(activeCatalog, activeProfile.data, {
      activePlatform,
      limit: 12,
    });
  }, [activeProfile, activeCatalog, activePlatform]);

  const becauseYouWatchedCards = useMemo(() => {
    if (!tasteModel.anchorMovie) return [];
    return rankSurface("because_you_watched", activeCatalog, tasteModel, {
      limit: 14,
      dailyKey,
      ...activeFilters,
    });
  }, [activeCatalog, tasteModel, dailyKey, activeFilters]);

  // OTT-Inspired Anti-Hype Rails (Netflix / Prime Video / Apple TV+)
  const antiHypeHiddenGems = useMemo(() => {
    const seen = new Set<number>(tastePicks.map((m) => m.id));
    return rankAntiHypeHiddenGems(activeCatalog, tasteModel, dailyKey, 14, {
      ...activeFilters,
      seenIds: seen,
    });
  }, [activeCatalog, tasteModel, dailyKey, activeFilters, tastePicks]);

  const includedOnUserOttsRail = useMemo(() => {
    const connectedOtts = Object.keys(activeProfile?.data.ottImportMeta || {});
    const seen = new Set<number>([
      ...tastePicks.slice(0, 8).map((m) => m.id),
      ...antiHypeHiddenGems.slice(0, 8).map((m) => m.id),
    ]);
    return rankIncludedOnUserOtts(activeCatalog, tasteModel, connectedOtts, dailyKey, 14, {
      ...activeFilters,
      seenIds: seen,
    });
  }, [activeCatalog, tasteModel, activeProfile?.data.ottImportMeta, dailyKey, activeFilters, tastePicks, antiHypeHiddenGems]);

  const secondaryBecauseYouLovedRail = useMemo(() => {
    const seen = new Set<number>(becauseYouWatchedCards.map((c) => c.movie.id));
    return rankSecondaryBecauseYouLoved(activeCatalog, tasteModel, dailyKey, 14, {
      ...activeFilters,
      seenIds: seen,
    });
  }, [activeCatalog, tasteModel, dailyKey, activeFilters, becauseYouWatchedCards]);

  const directorSpotlightRail = useMemo(
    () => rankDirectorSpotlight(activeCatalog, tasteModel, dailyKey, 10, activeFilters),
    [activeCatalog, tasteModel, dailyKey, activeFilters]
  );

  const watchItAgainMovies = useMemo(() => {
    if (!activeProfile) return [];
    return rankComfortRevisit(activeCatalog, tasteModel, activeProfile.data, 12, activeFilters);
  }, [activeCatalog, tasteModel, activeProfile, activeFilters]);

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
        limit: 10,
        dailyKey,
        ...activeFilters,
      }),
    [filteredMovies, activeCatalog, tasteModel, dailyKey, activeFilters]
  );

  const availableOttOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const mv of activeCatalog) {
      if (!matchesLanguageSelection(mv, activeLang)) continue;
      for (const p of mv.platforms || []) {
        const clean = p.trim();
        if (!clean) continue;
        counts.set(clean, (counts.get(clean) || 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);
  }, [activeCatalog, activeLang]);

  const tasteRankedDubs = useMemo(
    () => rankDubbedMoviesForTaste(allSouthDubs, tasteModel, { activePlatform, limit: 16, dailyKey }),
    [allSouthDubs, tasteModel, activePlatform, dailyKey]
  );

  const newArrivals = useMemo(() => {
    const ottOnly = filteredMovies.filter((m) => Array.isArray(m.platforms) && m.platforms.length > 0);
    const ignoredSet = new Set(activeProfile?.data.ignored || []);
    const pool = !meta
      ? ottOnly
      : (() => {
          const idSet = new Set(meta.new_arrivals);
          const hits = ottOnly.filter((m) => idSet.has(m.id));
          return hits.length > 0 ? hits : ottOnly;
        })();
    return rankMoviePoolForTaste(pool, tasteModel, `${dailyKey}:just_added`, {
      activePlatform,
      limit: 20,
      ignoredIds: ignoredSet,
      excludeWatched: true,
      allowWatchedFallback: true,
      extraBonus: (mv) => (mv.is_new ? 0.08 : (mv.freshness || 0) * 0.05),
    });
  }, [meta, filteredMovies, activeProfile, tasteModel, dailyKey, activePlatform]);

  const upcomingOttMovies = useMemo(() => {
    const upIds = new Set(meta?.upcoming_ott || []);
    const ignoredSet = new Set(activeProfile?.data.ignored || []);
    const pool = activeCatalog.filter(
      (m) =>
        matchesLanguageSelection(m, activeLang) &&
        (!Array.isArray(m.platforms) || m.platforms.length === 0) &&
        (upIds.size === 0 || upIds.has(m.id))
    );
    return rankMoviePoolForTaste(pool, tasteModel, `${dailyKey}:upcoming`, {
      limit: 20,
      ignoredIds: ignoredSet,
      excludeWatched: false,
      allowWatchedFallback: true,
      allowUnreleased: true,
    });
  }, [meta, activeCatalog, activeLang, activeProfile, tasteModel, dailyKey]);

  const classics = useMemo(() => {
    if (!meta) return [];
    const idSet = new Set(meta.classics_2000s);
    const ignoredSet = new Set(activeProfile?.data.ignored || []);
    const pool = filteredMovies.filter((m) => idSet.has(m.id));
    return rankMoviePoolForTaste(pool, tasteModel, `${dailyKey}:classics`, {
      activePlatform,
      limit: 20,
      ignoredIds: ignoredSet,
      excludeWatched: true,
      allowWatchedFallback: true,
    });
  }, [meta, filteredMovies, activeProfile, tasteModel, dailyKey, activePlatform]);

  const newThisWeekResult = useMemo(() => {
    const watchedIds = new Set(activeProfile?.data.watched || []);
    const ratedIds = new Set(
      Object.keys(activeProfile?.data.ratings || {})
        .map((k) => Number(k))
        .filter((n) => Number.isFinite(n) && n > 0)
    );
    const dislikedIds = new Set(activeProfile?.data.dislikes || []);
    const ignoredIds = new Set(activeProfile?.data.ignored || []);
    return filterNewThisWeekMovies(activeCatalog, meta, {
      activeLang,
      watchedIds,
      ratedIds,
      dislikedIds,
      ignoredIds,
      activePlatform,
      filter: newThisWeekFilter,
      limit: 30,
    });
  }, [activeCatalog, meta, activeProfile, activeLang, activePlatform, newThisWeekFilter]);

  const newThisWeekCopy = useMemo(
    () => getNewThisWeekRailCopy(activeLang, newThisWeekResult, newThisWeekFilter),
    [activeLang, newThisWeekResult, newThisWeekFilter]
  );

  // Language-adaptive unseen Underrated Gems rail (includes Telugu originals & Telugu-dubbed gems on default "te")
  const homeUnderratedRail = useMemo(() => {
    const watchedIds = new Set(activeProfile?.data.watched || []);
    const ratedIds = new Set(
      Object.keys(activeProfile?.data.ratings || {})
        .map((k) => Number(k))
        .filter((n) => Number.isFinite(n) && n > 0)
    );
    const dislikedIds = new Set(activeProfile?.data.dislikes || []);
    const ignoredIds = new Set(activeProfile?.data.ignored || []);
    return buildUnderratedGemsRail(activeCatalog, meta, tasteModel, {
      activeLang,
      activePlatform,
      filter: underratedFilter,
      watchedIds,
      ratedIds,
      dislikedIds,
      ignoredIds,
      dailyKey,
      limit: 20,
    });
  }, [activeCatalog, meta, tasteModel, activeProfile, activeLang, activePlatform, underratedFilter, dailyKey]);

  useEffect(() => {
    if (activeLang !== "te" && activeLang !== "all") {
      if (newThisWeekFilter === "telugu" || newThisWeekFilter === "dubbed") {
        setNewThisWeekFilter("all");
      }
      if (underratedFilter !== "all") {
        setUnderratedFilter("all");
      }
    }
  }, [activeLang, newThisWeekFilter, underratedFilter]);

  const heroSlides = useMemo(() => {
    const weeklyPremieres = !newThisWeekResult.fallbackUsed
      ? newThisWeekResult.allUnwatched
      : [];
    const personalizedBase = tastePicks.length > 0 ? tastePicks : newArrivals.length > 0 ? newArrivals : filteredMovies;
    const seen = new Set<number>();
    const pool: Movie[] = [];
    for (const m of [...weeklyPremieres.slice(0, 2), ...personalizedBase, ...newArrivals, ...filteredMovies]) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      pool.push(m);
    }
    if (pool.length === 0) return [];
    const verified = pool.filter((m) => {
      const d = derivedIndex.get(m.id);
      return Boolean(d?.availableInIndia && !d?.quality.isLowVoteOutlier);
    });
    const source = verified.length > 0 ? verified : pool;
    return source.slice(0, 5);
  }, [newThisWeekResult, tastePicks, newArrivals, filteredMovies, derivedIndex]);

  const heroMovie = heroSlides[0] || null;

  const activeFilterCount =
    (activeMood !== "ALL" ? 1 : 0) +
    (activePlatform !== "ALL" ? 1 : 0) +
    (activeLang !== "te" ? 1 : 0);

  const handleDiceRoll = useCallback(() => {
    const recentIds = new Set<number>(
      activeProfile?.id ? loadSurpriseHistory(activeProfile.id).map((entry) => entry.movieId) : []
    );
    const chooseMood = mapActiveMoodToChooseMood(activeMood);

    // Run the anti-popularity Next-Watch predictor (last-5 transitions + Taste DNA + inverse-popularity novelty + connected OTTs)
    let nextWatchCandidates = rankNextWatchCandidates(activeCatalog, {
      profile: activeProfile?.data ?? null,
      tasteModel,
      connectedOtts: uiPrefs.connectedOtts,
      activeLang,
      activePlatform,
      mood: chooseMood,
      excludeIds: recentIds,
      dailyKey,
      limit: 24,
    });
    if (nextWatchCandidates.length === 0 && recentIds.size > 0) {
      // Cycle cleanly once every unseen match has been spun
      nextWatchCandidates = rankNextWatchCandidates(activeCatalog, {
        profile: activeProfile?.data ?? null,
        tasteModel,
        connectedOtts: uiPrefs.connectedOtts,
        activeLang,
        activePlatform,
        mood: chooseMood,
        dailyKey,
        limit: 24,
      });
    }

    if (nextWatchCandidates.length > 0) {
      const winner = nextWatchCandidates[0];
      if (activeProfile?.id) {
        recordSurprisePick(activeProfile.id, winner.movie.id);
      }
      openMovie(winner.movie, "dice", 0);
      showVoiceToast(
        `${winner.matchPct}% Match · ${winner.movie.title} — ${winner.reason}`,
        4500
      );
      return;
    }

    const pick = pickPersonalizedSurpriseMovie({
      catalog: activeCatalog,
      profile: activeProfile?.data,
      profileId: activeProfile?.id,
      tasteModel,
      dailyKey,
      activeLang,
      activePlatform,
      activeMood,
      connectedOtts: uiPrefs.connectedOtts,
    });
    if (pick) {
      if (activeProfile?.id) {
        recordSurprisePick(activeProfile.id, pick.movie.id);
      }
      openMovie(pick.movie, "dice", 0);
      showVoiceToast(pick.reason, 4200);
      return;
    }
    const fallbackPool = tastePicks.length > 0 ? tastePicks : filteredMovies;
    if (fallbackPool.length === 0) return;
    const idx = Math.floor(Math.random() * fallbackPool.length);
    openMovie(fallbackPool[idx], "dice", idx);
  }, [
    activeCatalog,
    activeProfile,
    tasteModel,
    dailyKey,
    activeLang,
    activePlatform,
    activeMood,
    uiPrefs.connectedOtts,
    tastePicks,
    filteredMovies,
    openMovie,
    showVoiceToast,
  ]);

  const handlePersonaQuickAction = useCallback(() => {
    const action = userPersona.persona.quickSingleButtonAction;
    if (action === "surprise") {
      handleDiceRoll();
      return;
    }
    if (action === "similar") {
      setActiveDestination("similar");
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    if (action === "voice") {
      handleTriggerVoice();
      return;
    }
    if (action === "weeknight") {
      const el = document.getElementById("section-weeknight_sub2h");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      } else {
        handleDiceRoll();
      }
      return;
    }
    if (action === "new_this_week") {
      const el = document.getElementById("section-new_this_week");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      return;
    }
    handleDiceRoll();
  }, [userPersona.persona.quickSingleButtonAction, handleDiceRoll, handleTriggerVoice]);

  // TV-only Live Focus Preview Stage (120ms debounced, skipped during rapid D-pad fast-scrub)
  useEffect(() => {
    if (!deviceProfile.isTv || activeDestination !== "home") {
      setTvPreviewMovie(null);
      setTvScrolledPastStage(false);
      return;
    }
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      const card = target?.closest<HTMLElement>("[data-movie-id]");
      if (!card) return;
      if (document.documentElement.dataset.focusVelocity === "fast") return;
      const id = Number(card.dataset.movieId);
      if (!Number.isFinite(id)) return;
      const mv = moviesById.get(id);
      if (!mv) return;
      if (tvPreviewTimerRef.current) clearTimeout(tvPreviewTimerRef.current);
      tvPreviewTimerRef.current = setTimeout(() => {
        if (document.documentElement.dataset.focusVelocity === "fast") return;
        setTvPreviewMovie(mv);
      }, 120);
    };
    const onScroll = () => {
      setTvScrolledPastStage(window.scrollY > 420);
    };
    document.addEventListener("focusin", onFocusIn, true);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("focusin", onFocusIn, true);
      window.removeEventListener("scroll", onScroll);
      if (tvPreviewTimerRef.current) clearTimeout(tvPreviewTimerRef.current);
    };
  }, [deviceProfile.isTv, activeDestination, moviesById]);

  const myListBatchSize = deviceProfile.isTv ? 12 : 24;

  useEffect(() => {
    if (activeDestination === "list") {
      setMyListVisibleCount(myListBatchSize);
    }
  }, [activeDestination, myListBatchSize, activeProfileId]);

  useEffect(() => {
    if (activeDestination !== "list" || myListVisibleCount >= watchlistMovies.length) return;
    const sentinel = myListSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setMyListVisibleCount((prev) =>
            Math.min(watchlistMovies.length, prev + myListBatchSize)
          );
        }
      },
      { rootMargin: "240px 0px" }
    );
    obs.observe(sentinel);
    return () => obs.disconnect();
  }, [activeDestination, myListVisibleCount, watchlistMovies.length, myListBatchSize]);

  // Sync activeDestination and deep-link query params (?q=, ?id=) with App Router pathname and browser Back/Forward history
  useEffect(() => {
    const routeDest = resolveDestinationFromPathname(pathname);
    setActiveDestination(routeDest);
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (routeDest === "search") {
      const q = (params.get("q") || "").trim();
      if (q) setSearchQuery(q);
    } else if (routeDest === "similar") {
      const rawId = Number(params.get("id"));
      if (Number.isInteger(rawId) && rawId > 0) {
        setSimilarAnchorId(rawId);
      }
    }
  }, [pathname]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const nextDest = resolveDestinationFromPathname(window.location.pathname);
      setActiveDestination(nextDest);
      const params = new URLSearchParams(window.location.search);
      if (nextDest === "search") {
        const q = (params.get("q") || "").trim();
        if (q) setSearchQuery(q);
      } else if (nextDest === "similar") {
        const rawId = Number(params.get("id"));
        if (Number.isInteger(rawId) && rawId > 0) {
          setSimilarAnchorId(rawId);
        }
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const handleSelectDestination = useCallback((dest: AppDestination) => {
    setActiveDestination(dest);
    if (typeof window !== "undefined") {
      try {
        const targetPath = withBasePath(DESTINATION_TO_PATH[dest]);
        if (resolveDestinationFromPathname(window.location.pathname) !== dest) {
          window.history.pushState({ destination: dest }, "", targetPath);
        }
      } catch {
        // Ignore history restrictions in sandboxed webviews
      }
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (dest === "search") {
      window.setTimeout(() => {
        document.getElementById("ht-apple-search-input")?.focus();
      }, 120);
    }
  }, []);

  if (!hydrated || (!activeProfile && checkingGoogleSession)) {
    return (
      <main className="ht-gate-canvas flex min-h-dvh w-full flex-col items-center justify-center gap-2 overflow-x-clip px-4 text-[#B3B3B3]">
        <span className="ht-brand-wordmark text-[28px] text-white sm:text-[32px]">
          Cine<span className="text-[#E6B84C]">Q</span>
        </span>
        <span className="text-sm text-[#B3B3B3]">Loading your library…</span>
      </main>
    );
  }

  if (!activeProfile) {
    return (
      <>
        <ProfileGate
          profiles={profiles}
          catalogMovies={activeCatalog}
          isTv={deviceProfile.isTv}
          onUnlock={handleUnlock}
          onAddProfile={handleAddProfile}
          onUpdateProfile={handleUpdateProfile}
          onSelectPrimaryLang={(lang) => setActiveLang(lang)}
          onOpenTvCode={() => {
            setPairMode("voice");
            setPairOpen(true);
          }}
          onOpenGoogleQr={() => {
            setPairMode("google-login");
            setPairOpen(true);
          }}
          suspended={pairOpen}
        />
        {pairOpen && (
          <PairPhoneModal
            open={pairOpen}
            isTv={deviceProfile.isTv}
            mode={pairMode}
            onGoogleAuthenticated={handleTvGoogleAuthenticated}
            onVoicePairCodeChange={setActiveVoicePairCode}
            onClose={() => {
              setPairOpen(false);
              setPairMode("voice");
            }}
          />
        )}
      </>
    );
  }

  const isCompactViewport = deviceProfile.formFactor === "mobile";
  const visibleWatchlistMovies = watchlistMovies.slice(0, myListVisibleCount);
  const remainingWatchlistCount = Math.max(0, watchlistMovies.length - visibleWatchlistMovies.length);
  const pendingSyncCount =
    syncState.pendingCount +
    (hasUnsavedGoogleMutationRef.current ? 1 : 0);

  const ratings = activeProfile.data.ratings;
  const weeknightSubtitles = Object.fromEntries(
    weeknightCards.filter((c) => c.reason).map((c) => [c.movie.id, c.reason!])
  );
  const trendingSubtitles = Object.fromEntries(
    trendingCards.filter((c) => c.reason).map((c) => [c.movie.id, c.reason!])
  );
  const voiceLabel =
    deviceProfile.voiceMode === "phone_remote"
      ? "Pair Phone Mic Remote"
      : isListeningVoice
        ? "Stop Voice Search"
        : "Voice Search";

  return (
    <div
      data-ecosystem={deviceProfile.ecosystem}
      data-form-factor={deviceProfile.formFactor}
      data-platform={platformCaps.platform}
      data-share-flow={platformCaps.recommendedShareFlow}
      data-voice-mode={deviceProfile.voiceMode}
      data-tv-source={deviceProfile.tvDetectionSource}
      className={`min-h-dvh w-full overflow-x-clip bg-[var(--bg-canvas)] text-white ${
        uiPrefs.textScale === "easy" ? "easy-mode" : ""
      } ${deviceProfile.isTv ? "ht-tv-mode" : ""} ${isTvEdition ? "ht-tv-edition" : ""}`}
    >
      {/* Apple TV 3-Zone Top Navigation Bar + Compact Mobile Header + Optional GPU Side Drawer */}
      <TopNavBar
        activeDestination={activeDestination}
        onSelectDestination={handleSelectDestination}
        navLayout={uiPrefs.navLayout}
        autoMinimizeBar={uiPrefs.autoMinimizeBar}
        isTv={deviceProfile.isTv}
        tvEdition={isTvEdition}
        isGuest={isGuest}
        profileName={activeProfile.name}
        profileAvatarUrl={activeProfile.avatarUrl}
        profileEmail={activeProfile.email}
        voiceListening={isListeningVoice}
        voiceLabel={voiceLabel}
        watchlistCount={watchlistMovies.length}
        dubbedCount={allSouthDubs.length}
        pinnedOtts={uiPrefs.pinnedOtts}
        activePlatform={activePlatform}
        onSelectPlatform={setActivePlatform}
        onOpenVoice={handleTriggerVoice}
        onOpenPairTv={() => {
          setPairMode("google-login");
          setPairOpen(true);
        }}
        onOpenAccount={() => {
          setPlusInitialTab("display");
          setPlusOpen(true);
        }}
        onLockSwitch={handleLockSwitch}
        syncStatus={{
          mode: storageMode,
          pendingCount: pendingSyncCount,
          syncing: Boolean(centralSaveQueueRef.current?.isBusy()),
          needsReconnect: googleAuthNeedsReconnect,
          error: syncState.lastError,
          onReconnect: handleUpgradeToGoogle,
          onRetry: activeProfile
            ? () => {
                void enqueueCentralProfileSave(activeProfile);
              }
            : undefined,
        }}
      />

      {activeProfile && isGoogleProfile(activeProfile) && googleAuthNeedsReconnect && (
        <div
          role="alert"
          className="border-b border-amber-500/30 bg-amber-950/50 px-4 py-2.5 text-xs text-amber-100"
        >
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2">
            <span>
              Google sync is paused on this site (browser blocked or expired session). Reconnect Google so ratings &amp; watchlist stay synced across all websites and devices.
            </span>
            <button
              type="button"
              onClick={handleUpgradeToGoogle}
              className="min-h-[44px] shrink-0 rounded-lg bg-[#E6B84C] px-4 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63]"
            >
              Reconnect Google
            </button>
          </div>
        </div>
      )}

      <main className="min-w-0 pb-[calc(84px+env(safe-area-inset-bottom))] md:pb-14">
        <div
          className="mx-auto w-full"
          style={{
            maxWidth: "var(--stage-max-width)",
            paddingLeft: "var(--tv-safe-x)",
            paddingRight: "var(--tv-safe-x)",
            paddingTop: "var(--tv-safe-y)",
          }}
        >
          {loading ? (
            <div
              role="status"
              aria-busy="true"
              aria-label="Loading movie catalog"
              className="space-y-9 sm:space-y-11"
            >
              <div
                className="animate-pulse rounded-[24px] border border-white/8 bg-[#181818]"
                style={{ minHeight: "var(--hero-min-height)" }}
              />
              <div>
                <div className="mb-4 h-6 w-52 animate-pulse rounded-md bg-[#232323]" />
                <div className="flex gap-4 overflow-hidden">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-video shrink-0 animate-pulse rounded-[12px] bg-[#181818]"
                      style={{ width: "var(--still-card-w)" }}
                    />
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-4 h-6 w-44 animate-pulse rounded-md bg-[#232323]" />
                <div className="flex gap-4 overflow-hidden">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-[2/3] shrink-0 animate-pulse rounded-[12px] bg-[#181818]"
                      style={{ width: "var(--poster-card-w)" }}
                    />
                  ))}
                </div>
              </div>
              <span className="sr-only">Loading catalog...</span>
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="rounded-2xl border border-[#E6B84C]/40 bg-[#181818] p-8 text-center"
            >
              <p className="text-base font-semibold text-[#FF6B6B]">{loadError}</p>
              <p className="mt-1.5 text-xs text-[#B3B3B3]">
                Check your connection or retry loading the catalog cache.
              </p>
              <button
                type="button"
                id="ht-catalog-retry-btn"
                onClick={() => setCatalogRetryNonce((n) => n + 1)}
                className="mt-4 min-h-[44px] rounded-xl bg-[#E6B84C] px-6 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63]"
              >
                Retry Loading Catalog
              </button>
            </div>
          ) : activeDestination === "search" ? (
            /* DEDICATED APPLE TV FULL-STAGE SEARCH & VOICE HUB (zero floating dropdowns) */
            <AppleSearchView
              catalog={activeCatalog}
              query={searchQuery}
              onQueryChange={handleSearchQueryChange}
              result={smartSearchResult}
              activeNlu={effectiveSearchNlu}
              nluLoading={searchNluLoading}
              nlgSummary={searchNlgSummary}
              nlgStreaming={searchNlgStreaming}
              remoteSearch={remoteSearch}
              remoteLoading={remoteSearchLoading}
              isTv={deviceProfile.isTv}
              isCompactViewport={isCompactViewport}
              isGuest={isGuest}
              voiceListening={isListeningVoice}
              voiceTranscript={voiceTranscript}
              voiceLabel={voiceLabel}
              derivedIndex={derivedIndex}
              watchlistIds={watchlistIds}
              ratings={ratings}
              preferredPlatform={activePlatform}
              onTriggerVoice={handleTriggerVoice}
              onOpenPairMic={() => {
                setPairMode("voice");
                setPairOpen(true);
              }}
              onRemoveConstraintChip={handleRemoveSearchConstraintChip}
              onApplyFollowUp={handleApplySearchFollowUp}
              onSubmitConversationalSearch={() => setSearchSubmitNonce((n) => n + 1)}
              onOpenMovie={(m, surface, pos) => openMovie(m, surface, pos)}
              onQuickToggleWatchlist={handleToggleWatchlist}
              onOttLaunch={handleOttLaunch}
              onOpenAssistant={!isGuest ? () => setAssistantOpen(true) : undefined}
              onDismissMovie={handleDismissMovie}
              onFocusStart={(surface, id, pos) =>
                trackerRef.current?.onFocusStart(surface, id, pos)
              }
              onFocusEnd={(surface, id) => trackerRef.current?.onFocusEnd(surface, id)}
            />
          ) : activeDestination === "similar" ? (
            <SimilarPodiumView
              catalog={activeCatalog}
              anchorMovie={
                similarAnchorMovieOverride ||
                (similarAnchorId !== null
                  ? activeCatalog.find((m) => m.id === similarAnchorId)
                  : null) ||
                tasteModel.anchorMovie ||
                activeCatalog.find((m) => (ratings[String(m.id)] || 0) >= 4) ||
                activeCatalog[0] ||
                null
              }
              watchlistIds={watchlistIds}
              ratings={ratings}
              excludedIds={tasteModel.excludedIds}
              tasteModel={tasteModel}
              persona={
                userPersona
                  ? {
                      id: userPersona.persona.id,
                      label: userPersona.persona.archetypeBadge || userPersona.persona.name,
                      preferredGenres: userPersona.persona.preferredGenres,
                      preferredMoods: userPersona.persona.preferredMoods,
                      maxRuntimeMin: userPersona.persona.maxPreferredRuntime,
                    }
                  : null
              }
              activeLang={activeLang}
              isTv={deviceProfile.isTv}
              isCompactViewport={isCompactViewport}
              onSelectAnchor={(m) => {
                setSimilarAnchorId(m.id);
                setSimilarAnchorMovieOverride(moviesById.has(m.id) ? null : m);
                if (typeof window !== "undefined") {
                  try {
                    const nextUrl = `${withBasePath("/similar/")}?id=${encodeURIComponent(String(m.id))}`;
                    window.history.replaceState({ destination: "similar", movieId: m.id }, "", nextUrl);
                  } catch {
                    // ignore sandboxed history errors
                  }
                }
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              onOpenMovie={(m) => openMovie(m, "similar_podium", 0)}
              onToggleWatchlist={handleToggleWatchlist}
            />
          ) : activeDestination === "list" ? (
            /* DEDICATED APPLE TV MY LIST / UP NEXT VIEW */
            <section id="section-list-hub" className="ht-ambient-stage space-y-8 pb-8">
              <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-6">
                <div className="space-y-2">
                  <div className="flex items-baseline gap-4">
                    <span className="ht-kpi-lead" aria-label={`${watchlistMovies.length} saved titles`}>
                      {watchlistMovies.length}
                    </span>
                    <h1 className="ht-type-heading text-white">
                      My List
                    </h1>
                  </div>
                  <p className="ht-type-meta text-[#B3B3B3]">
                    {activeProfile.name}
                    {isGuest ? " · Saved locally" : " · Synced across devices"}
                    {" · "}
                    {watchlistMovies.length > 0
                      ? "Ready for your next movie night"
                      : "Save films from Home, Search, or paste a shared Reel/post link below"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    id="ht-list-surprise-btn"
                    onClick={handleDiceRoll}
                    className="min-h-[44px] rounded-xl border border-[#E6B84C]/45 bg-[#E6B84C]/15 px-4 text-sm font-semibold text-[#F2CA63] transition-colors hover:bg-[#E6B84C]/25"
                  >
                    Surprise Me
                  </button>
                  <button
                    type="button"
                    id="ht-list-import-ott-btn"
                    onClick={() => {
                      setPlusInitialTab("library");
                      setPlusOpen(true);
                    }}
                    className="min-h-[44px] rounded-xl border border-white/15 bg-white/[0.06] px-4 text-sm font-semibold text-white transition-colors hover:bg-white/[0.14]"
                  >
                    Export / Import OTT
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSelectDestination("home")}
                    className="min-h-[44px] rounded-xl bg-white/[0.08] px-4 text-sm font-semibold text-white hover:bg-white/[0.15]"
                  >
                    Explore Home
                  </button>
                </div>
              </div>

              {/* Layered Glass Social Link Share-to-My-List Box (8pt grid spacing) */}
              <div
                id="ht-share-link-box"
                className="ht-glass-l2 rounded-2xl border p-4 sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-white">
                      Add from Instagram, Threads, Facebook, X/Twitter, YouTube, or TikTok
                    </h2>
                    <p className="mt-0.5 text-xs text-[#8C8C8C]">
                      Paste a shared link (and optional caption or movie clue). Verified matches auto-add to My List with Undo.
                      {platformCaps.recommendedShareFlow === "ios_shortcut_or_native"
                        ? " On iOS, tap Paste or use an Apple Shortcut."
                        : ""}
                    </p>
                  </div>
                  <span className="text-[11px] font-medium text-[#8C8C8C]">
                    {isGuest ? "Guest · Browser only" : "Synced to Profile"}
                  </span>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!shareInput.trim() || shareBusy) return;
                    void handleProcessSocialShare(
                      { text: shareInput.trim() },
                      shareNoteInput
                    );
                  }}
                  className="mt-3 flex flex-col gap-2 sm:flex-row"
                >
                  <div className="relative flex flex-1 items-center">
                    <input
                      id="ht-share-url-input"
                      type="text"
                      maxLength={800}
                      value={shareInput}
                      onChange={(e) => {
                        setShareInput(e.target.value);
                        if (shareError) setShareError(null);
                      }}
                      onPaste={(e) => {
                        const pasted = e.clipboardData?.getData("text") || "";
                        if (pasted.trim()) {
                          setShareError(null);
                        }
                      }}
                      placeholder="Paste Instagram, Threads, Facebook, X, YouTube, or TikTok link…"
                      aria-label="Shared social link or text"
                      className="min-h-[44px] w-full rounded-xl border border-white/[0.12] bg-[#0D0D0D] pl-3.5 pr-11 text-xs text-white placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none"
                    />
                    {shareInput.length > 0 && !shareBusy && (
                      <button
                        type="button"
                        id="ht-share-clear-btn"
                        aria-label="Clear link input"
                        onClick={() => {
                          setShareInput("");
                          setShareNoteInput("");
                          setShareError(null);
                        }}
                        className="absolute right-1 flex h-9 w-9 items-center justify-center rounded-lg text-sm text-[#9CA3AF] transition-colors hover:bg-white/[0.08] hover:text-white"
                      >
                        ×
                      </button>
                    )}
                  </div>
                  <input
                    id="ht-share-note-input"
                    type="text"
                    maxLength={160}
                    value={shareNoteInput}
                    onChange={(e) => setShareNoteInput(e.target.value)}
                    placeholder="Optional movie clue…"
                    aria-label="Optional movie title clue"
                    className="min-h-[44px] rounded-xl border border-white/[0.12] bg-[#0D0D0D] px-3.5 text-xs text-white placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none sm:w-48"
                  />
                  <button
                    type="button"
                    id="ht-share-paste-btn"
                    disabled={shareBusy}
                    onClick={() => {
                      void (async () => {
                        if (
                          typeof navigator === "undefined" ||
                          !navigator.clipboard?.readText
                        ) {
                          setShareError("Clipboard paste unavailable here. Paste directly into the link box.");
                          return;
                        }
                        try {
                          const clip = (await navigator.clipboard.readText()).trim();
                          if (!clip) {
                            setShareError("Clipboard is empty. Copy a social link first.");
                            return;
                          }
                          setShareInput(clip.slice(0, 800));
                          setShareError(null);
                          if (extractAndValidateSharePayload({ text: clip }).ok) {
                            await handleProcessSocialShare({ text: clip }, shareNoteInput);
                          }
                        } catch {
                          setShareError("Clipboard access denied. Paste directly into the link box.");
                        }
                      })();
                    }}
                    className="min-h-[44px] shrink-0 rounded-xl border border-white/[0.14] bg-[#181818] px-3.5 text-xs font-semibold text-white transition-colors hover:border-white/40 disabled:opacity-45"
                  >
                    Paste
                  </button>
                  <button
                    type="submit"
                    id="ht-share-submit-btn"
                    disabled={shareBusy || !shareInput.trim()}
                    className="min-h-[44px] shrink-0 rounded-xl bg-[#E6B84C] px-4 text-xs font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63] disabled:opacity-45"
                  >
                    {shareBusy ? "Matching…" : "Add to My List"}
                  </button>
                </form>
                {shareBusy && (
                  <p role="status" aria-live="polite" className="mt-2 text-xs text-[#B3B3B3]">
                    Inspecting shared link, metadata &amp; catalog match…
                  </p>
                )}
                {shareError && (
                  <p role="alert" className="mt-2 text-xs text-[#F5C518]">{shareError}</p>
                )}
                {shareHistory.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/[0.08] pt-2.5">
                    <span className="text-[11px] font-medium text-[#8C8C8C]">Recent shares:</span>
                    {shareHistory.slice(0, 4).map((entry) => {
                      const matchedMovie = moviesById.get(entry.movieId);
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          onClick={() => {
                            if (matchedMovie) openMovie(matchedMovie, "share_history", 0);
                          }}
                          disabled={!matchedMovie}
                          className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-white/[0.1] bg-[#181818] px-2.5 py-1 text-[11px] text-[#E5E5E5] transition-colors hover:border-white/30 hover:bg-[#232323] disabled:cursor-default disabled:opacity-75"
                        >
                          <span className="font-semibold text-white">{entry.movieTitle}</span>
                          <span className="text-[#8C8C8C]">· {entry.sourceHost}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Zero-friction Unmatched Reels & Links Inbox (Listen to Reel, Auto-Identify AI, Speak Hint) */}
              <PendingShareInbox
                items={activeProfile.data.pendingShares || []}
                catalog={activeCatalog}
                screenshotBusy={pendingScreenshotBusy}
                screenshotHint={pendingScreenshotHint}
                onSelectMovie={handleSelectPendingMovie}
                onRemoveItem={(itemId) =>
                  handleUpdateProfile(removePendingShare(activeProfile, itemId))
                }
                onUploadScreenshot={(file, item) => void handlePendingScreenshotFile(file, item)}
                onAutoRetryItem={handleAutoRetryPendingShare}
                onAudioListenResolved={handleAudioListenResolved}
              />

              {continueWatchingCards.length > 0 && (
                <MovieRail
                  id="section-list-continue"
                  railId="rail-list-continue"
                  title="Continue Watching"
                  subtitle="Recently launched on your streaming apps"
                  movies={continueWatchingCards.map((c) => c.movie)}
                  variant={uiPrefs.continueWatchingArt === "poster" ? "poster" : "landscape"}
                  badge="Resume"
                  showProgress
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "continue_watching", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onDismissMovie={handleDismissMovie}
                />
              )}

              {watchlistMovies.length > 0 ? (
                <div className="space-y-6">
                  <div
                    data-rail-id="my-list-grid"
                    className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
                  >
                    {visibleWatchlistMovies.map((mv, idx) => (
                      <MovieCard
                        key={mv.id}
                        movie={mv}
                        fluidWidth
                        isCompactViewport={isCompactViewport}
                        derived={derivedIndex.get(mv.id)}
                        userRating={ratings[String(mv.id)]}
                        inWatchlist
                        preferredPlatform={activePlatform}
                        onOpen={(m) => openMovie(m, "watchlist", idx)}
                        onQuickToggleWatchlist={handleToggleWatchlist}
                        onDismiss={handleDismissMovie}
                      />
                    ))}
                  </div>
                  {remainingWatchlistCount > 0 && (
                    <div ref={myListSentinelRef} className="flex justify-center pt-1">
                      <button
                        type="button"
                        data-rail-item="true"
                        onClick={() =>
                          setMyListVisibleCount((prev) =>
                            Math.min(watchlistMovies.length, prev + myListBatchSize)
                          )
                        }
                        className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-white/18 bg-[#181818] px-6 text-sm font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-[#232323]"
                      >
                        <span>Load more saved titles</span>
                        <span className="ht-tabular text-xs text-[#B3B3B3]">
                          ({remainingWatchlistCount} left)
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-white/15 bg-[#181818] p-8 text-center">
                  <h2 className="text-lg font-semibold text-white">Your My List is empty</h2>
                  <p className="mt-1.5 text-sm text-[#B3B3B3]">
                    Tap + List on any movie card or paste a shared Reel/post link above to save it here.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleSelectDestination("search")}
                    className="mt-4 min-h-[44px] rounded-xl bg-[#E6B84C] px-5 text-sm font-semibold text-[#09090B] hover:bg-[#F2CA63]"
                  >
                    Find a film
                  </button>
                </div>
              )}
            </section>
          ) : (
            /* APPLE TV HOME EXPERIENCE */
            <>
              <HeroSpotlight
                movie={heroMovie}
                slides={heroSlides}
                preferredPlatform={activePlatform}
                autoPlayHero={uiPrefs.autoPlayHero}
                isCompactViewport={isCompactViewport}
                isTv={deviceProfile.isTv}
                tvPreviewMovie={deviceProfile.isTv ? tvPreviewMovie : null}
                onOpenDetails={(m) => openMovie(m, "hero", 0)}
                onOttLaunch={handleOttLaunch}
              />

              {/* TV-only Living-Room Unified Cinema Dock & Remote 1-9 Mood Theatre Ribbon */}
              {deviceProfile.isTv && (
                <div className="mt-5 space-y-3">
                  <nav
                    id="ht-tv-quick-dock"
                    aria-label="TV quick jump dock"
                    data-rail-id="tv-quick-dock"
                    className="flex items-center justify-between gap-2.5 overflow-x-auto rounded-2xl px-4 py-3 [scrollbar-width:none]"
                  >
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="mr-1 text-xs font-extrabold uppercase tracking-[0.14em] text-[#F5C518]">
                        Cinema Dock
                      </span>
                      {LANG_OPTIONS.map((opt) => (
                        <button
                          key={`tv-lang-${opt.key}`}
                          type="button"
                          data-rail-item="true"
                          aria-pressed={activeLang === opt.key}
                          onClick={() => setActiveLang(opt.key)}
                          className="rounded-xl border border-white/15 bg-white/[0.06] font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-white/[0.14]"
                        >
                          {opt.key === "all" ? "All" : opt.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        id="ht-ott-selector-btn"
                        data-rail-item="true"
                        aria-haspopup="dialog"
                        aria-expanded={ottPickerOpen}
                        onClick={() => setOttPickerOpen(true)}
                        className="rounded-xl border border-white/15 bg-white/[0.06] font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-white/[0.14]"
                      >
                        {activePlatform === "ALL" ? "OTT Apps" : activePlatform}
                      </button>
                      {[
                        { label: "New", targetId: "section-new_this_week" },
                        { label: "Continue", targetId: "section-continue_watching" },
                        { label: "Top 10", targetId: "section-trending_velocity" },
                        { label: "Under 2h", targetId: "section-weeknight_sub2h" },
                        { label: "Classics", targetId: "section-classics_2000s" },
                      ].map((item) => (
                        <button
                          key={item.targetId}
                          type="button"
                          data-rail-item="true"
                          onClick={() => {
                            const el = document.getElementById(item.targetId);
                            if (el) {
                              el.scrollIntoView({ behavior: "smooth", block: "start" });
                              el.querySelector<HTMLElement>("[data-rail-item='true']")?.focus();
                            }
                          }}
                          className="rounded-xl border border-white/15 bg-white/[0.06] font-semibold text-white transition-colors hover:border-[#F5C518] hover:bg-white/[0.14]"
                        >
                          {item.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        id="ht-surprise-me-btn"
                        data-rail-item="true"
                        onClick={handleDiceRoll}
                        className="ht-surprise-cta rounded-xl font-bold"
                      >
                        Surprise Me
                      </button>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        id="ht-tv-dock-mic-btn"
                        data-rail-item="true"
                        onClick={() => {
                          setPairMode("voice");
                          setPairOpen(true);
                        }}
                        className="rounded-xl border border-[#F5C518]/65 bg-[#F5C518]/16 font-bold text-[#F5C518] transition-colors hover:bg-[#F5C518]/26"
                      >
                        Mic (QR)
                      </button>
                      {isGuest && (
                        <button
                          type="button"
                          id="ht-tv-dock-google-qr-btn"
                          data-rail-item="true"
                          onClick={() => {
                            setPairMode("google-login");
                            setPairOpen(true);
                          }}
                          className="rounded-xl bg-white font-bold text-[#08080C] transition-colors hover:bg-[#E5E5E5]"
                        >
                          Google (QR)
                        </button>
                      )}
                    </div>
                  </nav>

                  {menu.length > 0 && (
                    <div
                      id="ht-tv-mood-ribbon"
                      data-rail-id="tv-mood-ribbon"
                      aria-label="Mood Theatre shortcuts 1 to 9"
                      className="flex items-center gap-2 overflow-x-auto rounded-2xl px-4 py-2.5 [scrollbar-width:none]"
                    >
                      <span className="mr-1 shrink-0 text-xs font-extrabold uppercase tracking-[0.14em] text-[#D4D4DC]">
                        Mood Theatre
                      </span>
                      <button
                        type="button"
                        data-rail-item="true"
                        aria-pressed={activeMood === "ALL"}
                        onClick={() => setActiveMood("ALL")}
                        className={`shrink-0 rounded-xl border font-semibold transition-colors ${
                          activeMood === "ALL"
                            ? "border-[#F5C518] bg-[#F5C518] text-[#08080C]"
                            : "border-white/15 bg-white/[0.06] text-white hover:border-[#F5C518]"
                        }`}
                      >
                        All Moods
                      </button>
                      {menu.slice(0, 9).map((mItem, idx) => {
                        const active = activeMood === mItem.key;
                        return (
                          <button
                            key={mItem.key}
                            type="button"
                            data-rail-item="true"
                            aria-pressed={active}
                            onClick={() => setActiveMood(active ? "ALL" : mItem.key)}
                            className={`inline-flex shrink-0 items-center gap-2 rounded-xl border font-semibold transition-colors ${
                              active
                                ? "border-[#F5C518] bg-[#F5C518]/20 text-white"
                                : "border-white/12 bg-white/[0.05] text-[#D4D4DC] hover:border-[#F5C518]/70 hover:text-white"
                            }`}
                          >
                            <span className="ht-tv-keycap">{idx + 1}</span>
                            <span
                              aria-hidden="true"
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: mItem.color || "#F5C518" }}
                            />
                            <span>{mItem.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Contextual Browse Strip + Live Tailor-Made User Persona Bar (8pt grid + layered glass) */}
              <section
                aria-label="Browse Filters"
                className="ht-tv-hide-redundant mt-6 flex flex-col gap-4 border-b border-[#E6B84C]/12 pb-6"
              >
                <div
                  data-rail-id="home-persona-bar"
                  className="ht-glass-l2 flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-4"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-white sm:text-sm">
                      {userPersona.personalizedGreeting}
                    </p>
                    <p className="truncate text-[11px] text-[#A3A3A3]">
                      {userPersona.signalBasis} · {userPersona.tailoredVoicePrompt}
                    </p>
                  </div>
                  <div className="flex flex-wrap shrink-0 items-center gap-2">
                    <button
                      type="button"
                      id="ht-persona-quick-btn"
                      data-rail-item="true"
                      onClick={handlePersonaQuickAction}
                      className="inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E6B84C]/45 bg-[#E6B84C]/14 px-3 text-xs font-semibold text-[#F2CA63] transition-colors hover:bg-[#E6B84C]/24 sm:min-h-[38px]"
                    >
                      <span>{userPersona.persona.quickSingleButtonLabel}</span>
                    </button>
                    <button
                      type="button"
                      id="ht-home-voice-btn"
                      data-rail-item="true"
                      aria-pressed={isListeningVoice}
                      onClick={handleTriggerVoice}
                      className={`inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-xs font-semibold transition-colors sm:min-h-[38px] ${
                        isListeningVoice
                          ? "border-[#E6B84C] bg-[#E6B84C] text-[#09090B]"
                          : "border-white/15 bg-[#181818] text-white hover:border-white/30 hover:bg-[#232323]"
                      }`}
                    >
                      <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
                        <path
                          d="M10 2.5a2.5 2.5 0 0 0-2.5 2.5v4.5a2.5 2.5 0 0 0 5 0V5A2.5 2.5 0 0 0 10 2.5Z"
                          stroke="currentColor"
                          strokeWidth="1.6"
                        />
                        <path
                          d="M5.5 9.5a4.5 4.5 0 0 0 9 0M10 14v3.2M7.5 17.2h5"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      </svg>
                      <span>{isListeningVoice ? "Listening…" : "Voice Mic"}</span>
                    </button>
                  </div>
                </div>

                <div
                  data-rail-id="home-browse-strip"
                  className="ht-rail-scroll flex items-center gap-2.5 overflow-x-auto py-1"
                >
                  {/* Language Segmented Selector */}
                  <div
                    role="group"
                    aria-label="Language"
                    className="inline-flex shrink-0 items-center gap-0.5 rounded-xl bg-[#181818] p-1 ring-1 ring-white/[0.09]"
                  >
                    {LANG_OPTIONS.map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        data-rail-item="true"
                        aria-pressed={activeLang === opt.key}
                        onClick={() => setActiveLang(opt.key)}
                        className={`min-h-[44px] whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors sm:min-h-[38px] ${
                          activeLang === opt.key
                            ? "bg-white text-black shadow-sm"
                            : "text-[#B3B3B3] hover:bg-white/[0.06] hover:text-white"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {/* Single OTT Platforms selector button (shows all available platforms & recommendations) */}
                  <button
                    type="button"
                    id={deviceProfile.isTv ? undefined : "ht-ott-selector-btn"}
                    data-rail-item="true"
                    aria-haspopup="dialog"
                    aria-expanded={ottPickerOpen}
                    onClick={() => setOttPickerOpen(true)}
                    className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 text-xs font-semibold transition-colors sm:min-h-[42px] ${
                      activePlatform !== "ALL"
                        ? "border-[#F5C518]/60 bg-[#F5C518]/15 text-white"
                        : "border-white/14 bg-[#181818] text-white hover:border-white/30 hover:bg-[#232323]"
                    }`}
                  >
                    {activePlatform !== "ALL" ? (
                      <>
                        <OttLogo platform={activePlatform} size={16} />
                        <span>{activePlatform}</span>
                      </>
                    ) : (
                      <span>OTT Platforms</span>
                    )}
                    <span aria-hidden="true" className="text-[#8C8C8C]">▾</span>
                  </button>

                  {/* Filters Sheet trigger (especially useful on Mobile/Tablet) */}
                  <button
                    type="button"
                    id="ht-mobile-filters-chip"
                    data-rail-item="true"
                    onClick={() => setFilterSheetOpen(true)}
                    className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 text-xs font-semibold transition-colors sm:min-h-[42px] ${
                      activeFilterCount > 0
                        ? "border-[#E6B84C] bg-[#E6B84C]/15 text-white"
                        : "border-white/14 bg-[#181818] text-[#C8C8CE] hover:border-white/28 hover:text-white"
                    }`}
                  >
                    <span>Mood &amp; Filters</span>
                    {activeFilterCount > 0 && (
                      <span className="ht-tabular font-bold text-[#F5C518]">
                        ({activeFilterCount})
                      </span>
                    )}
                  </button>

                  {/* Highlighted Surprise Me CTA */}
                  <button
                    type="button"
                    id={deviceProfile.isTv ? undefined : "ht-surprise-me-btn"}
                    data-rail-item="true"
                    onClick={handleDiceRoll}
                    className="ht-surprise-cta inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-xs font-bold transition-transform active:scale-95 sm:pointer-fine:min-h-[42px]"
                  >
                    <svg viewBox="0 0 20 20" fill="none" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
                      <path d="M10 2l1.8 4.6L16.5 8.5l-4.7 1.9L10 15l-1.8-4.6L3.5 8.5l4.7-1.9L10 2Z" fill="currentColor" />
                    </svg>
                    <span>Surprise Me</span>
                  </button>

                  {/* One-tap Age-Inclusive Comfort Text Size Toggle (Standard -> Large -> Easy) */}
                  <button
                    type="button"
                    id="ht-text-scale-toggle"
                    data-rail-item="true"
                    aria-label={`Reading comfort size: ${uiPrefs.textScale}. Tap to change text size for easier reading.`}
                    title="Adjust text and button size for comfortable reading"
                    onClick={() => {
                      const nextScale =
                        uiPrefs.textScale === "standard"
                          ? "large"
                          : uiPrefs.textScale === "large"
                            ? "easy"
                            : "standard";
                      handleUpdateUiPrefs({ ...uiPrefs, textScale: nextScale });
                    }}
                    className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl border px-3.5 text-xs font-semibold transition-colors sm:pointer-fine:min-h-[42px] ${
                      uiPrefs.textScale !== "standard"
                        ? "border-white/45 bg-white text-black"
                        : "border-white/14 bg-[#181818] text-[#D4D4D8] hover:border-white/30 hover:text-white"
                    }`}
                  >
                    <span className="font-bold tracking-tight">Aa</span>
                    <span>
                      {uiPrefs.textScale === "easy"
                        ? "Easy Mode"
                        : uiPrefs.textScale === "large"
                          ? "Large Text"
                          : "Text Size"}
                    </span>
                  </button>

                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      data-rail-item="true"
                      onClick={resetFilters}
                      className="min-h-[44px] shrink-0 whitespace-nowrap rounded-xl px-3 text-xs font-medium text-[#B3B3B3] hover:text-white sm:pointer-fine:min-h-[42px]"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </section>

              {/* 0. Language-Adaptive New This Week Rail (Default: Telugu & Dubbed, strictly OTT-verified & unwatched) */}
              {(newThisWeekResult.allUnwatched.length > 0 || newThisWeekResult.movies.length > 0) && (
                <MovieRail
                  id="section-new_this_week"
                  railId="rail-new_this_week"
                  title={newThisWeekCopy.title}
                  subtitle={newThisWeekCopy.subtitle}
                  accentColor="#E6B84C"
                  initialVisibleCount={10}
                  movies={newThisWeekResult.movies}
                  badgesById={newThisWeekResult.badgesById}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  emptyMessage={newThisWeekCopy.emptyMessage}
                  headerAccessory={(() => {
                    const visibleChips = newThisWeekCopy.chips.filter(
                      (chip) => chip.id === "all" || chip.count > 0 || newThisWeekFilter === chip.id
                    );
                    if (visibleChips.length <= 1) return undefined;
                    return (
                      <div
                        id="ht-new-this-week-chips"
                        data-rail-id="ntw-filters"
                        role="group"
                        aria-label="Filter New This Week releases"
                        className="inline-flex flex-wrap items-center gap-0.5 rounded-xl bg-[#181818] p-1 ring-1 ring-white/[0.09]"
                      >
                        {visibleChips.map((chip) => {
                          const active = newThisWeekFilter === chip.id;
                          return (
                            <button
                              key={chip.id}
                              type="button"
                              data-rail-item="true"
                              data-ntw-filter={chip.id}
                              aria-pressed={active}
                              onClick={() => setNewThisWeekFilter(chip.id)}
                              className={`inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors sm:min-h-[34px] ${
                                active
                                  ? chip.id === "today"
                                    ? "bg-[#E6B84C] text-[#09090B]"
                                    : "bg-white text-black shadow-sm"
                                  : "text-[#B3B3B3] hover:bg-white/[0.06] hover:text-white"
                              }`}
                            >
                              <span>{chip.label}</span>
                              <span
                                className={`ht-tabular text-[11px] font-medium ${
                                  active
                                    ? chip.id === "today"
                                      ? "text-white/85"
                                      : "text-black/70"
                                    : "text-[#8C8C8C]"
                                }`}
                              >
                                {chip.count}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })()}
                  onOpenMovie={(m, pos) => openMovie(m, "new_this_week", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onViewAll={
                    newThisWeekResult.movies.length > 0
                      ? () =>
                          setShowcaseModal({
                            title: newThisWeekCopy.title,
                            subtitle: newThisWeekCopy.modalSubtitle,
                            accentColor: "#E6B84C",
                            movies: newThisWeekResult.movies,
                          })
                      : undefined
                  }
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("new_this_week", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("new_this_week", id)}
                />
              )}

              {/* 1. Continue Watching (Netflix + Prime immediate resume) */}
              {continueWatchingCards.length > 0 && (
                <MovieRail
                  id="section-continue_watching"
                  railId="rail-continue_watching"
                  title="Continue Watching"
                  subtitle="Pick up right where you left off"
                  movies={continueWatchingCards.map((c) => c.movie)}
                  variant={uiPrefs.continueWatchingArt === "poster" ? "poster" : "landscape"}
                  badge="Resume"
                  showProgress
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "continue_watching", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("continue_watching", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("continue_watching", id)}
                />
              )}

              {/* 2. Config-driven Seasonal & Festival Spotlight (Asia/Kolkata, never empty) */}
              {activeFestival && festivalMovies.length > 0 && (
                <MovieRail
                  id={`section-festival-${activeFestival.key}`}
                  railId={`rail-festival_${activeFestival.key}`}
                  title={activeFestival.label}
                  subtitle={`${activeFestival.eyebrow} · ${activeFestival.subtitle}`}
                  movies={festivalMovies}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, `festival_${activeFestival.key}`, pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart(`festival_${activeFestival.key}`, id, pos)
                  }
                  onFocusEnd={(id) =>
                    trackerRef.current?.onFocusEnd(`festival_${activeFestival.key}`, id)
                  }
                />
              )}

              {/* 2b. Automatic IST Indian Festivals Rail (Telugu & Hindi only — zero manual picker) */}
              {indianFestivalRail && indianFestivalRail.movies.length > 0 && (
                <div id="section-indian-festivals" className="mt-10 border-t border-white/[0.08] pt-6 sm:mt-12">
                  <MovieRail
                    id={`section-indian-festivals-${indianFestivalRail.key}`}
                    railId={`rail-indian_festivals`}
                    title={indianFestivalRail.title}
                    subtitle={indianFestivalRail.subtitle}
                    accentColor="#F5C518"
                    movies={indianFestivalRail.movies}
                    derivedIndex={derivedIndex}
                    isCompactViewport={isCompactViewport}
                    isTv={deviceProfile.isTv}
                    watchlistIds={watchlistIds}
                    ratings={ratings}
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, indianFestivalRail.id, pos)}
                    onQuickToggleWatchlist={handleToggleWatchlist}
                    onViewAll={() =>
                      setShowcaseModal({
                        title: indianFestivalRail.title,
                        subtitle: indianFestivalRail.subtitle,
                        accentColor: "#F5C518",
                        movies: indianFestivalRail.movies,
                      })
                    }
                    onFocusStart={(id, pos) =>
                      trackerRef.current?.onFocusStart(indianFestivalRail.id, id, pos)
                    }
                    onFocusEnd={(id) =>
                      trackerRef.current?.onFocusEnd(indianFestivalRail.id, id)
                    }
                  />
                </div>
              )}

              {/* 3. Top Picks for You (20 Daily Picks refreshed at 00:00 IST) */}
              <TasteHomeShelf
                model={tasteModel}
                dailyKey={dailyKey}
                picks={tastePicks}
                ratings={ratings}
                preferredPlatform={activePlatform}
                isCompactViewport={isCompactViewport}
                subtitleOverride={tasteShelfSubtitle}
                onOpenMovie={(m, pos) => openMovie(m, "home", pos)}
                onFocusStart={(id, pos) => trackerRef.current?.onFocusStart("home", id, pos)}
                onFocusEnd={(id) => trackerRef.current?.onFocusEnd("home", id)}
                onResetFilters={resetFilters}
              />

              {/* 3a-i. Hidden Gems Below the Hype (MACR Anti-Hype Counterfactual Discovery) */}
              {antiHypeHiddenGems.length >= 3 && (
                <MovieRail
                  id="section-hidden_gems_antihype"
                  railId="rail-hidden_gems_antihype"
                  title="Hidden Gems Below the Hype"
                  subtitle="High-craft films tuned to your real taste — zero mainstream promotion bias"
                  accentColor="#34D399"
                  initialVisibleCount={8}
                  movies={antiHypeHiddenGems}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "hidden_gems_antihype", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("hidden_gems_antihype", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("hidden_gems_antihype", id)}
                />
              )}

              {/* 3a-ii. Included on Your OTTs Tonight (Prime Video Subscription Shelf) */}
              {includedOnUserOttsRail.movies.length >= 3 && (
                <MovieRail
                  id="section-included_on_your_otts"
                  railId="rail-included_on_your_otts"
                  title="Included on Your OTTs Tonight"
                  subtitle={`Ready to stream on ${includedOnUserOttsRail.ottLabels.join(", ")}`}
                  accentColor="#60A5FA"
                  initialVisibleCount={8}
                  movies={includedOnUserOttsRail.movies}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "included_on_your_otts", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("included_on_your_otts", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("included_on_your_otts", id)}
                />
              )}

              {/* 3a. Underrated Gems You Haven't Seen (Language-adaptive, includes Telugu & Telugu-dubbed) */}
              {(homeUnderratedRail.allUnseen.length > 0 || homeUnderratedRail.movies.length > 0) && (
                <MovieRail
                  id="section-underrated_gems"
                  railId="rail-underrated_gems"
                  title={homeUnderratedRail.title}
                  subtitle={homeUnderratedRail.subtitle}
                  accentColor="#46D369"
                  initialVisibleCount={10}
                  movies={homeUnderratedRail.movies}
                  subtitlesById={homeUnderratedRail.subtitlesById}
                  badgesById={homeUnderratedRail.badgesById}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  emptyMessage={homeUnderratedRail.emptyMessage}
                  headerAccessory={
                    homeUnderratedRail.showDubChips ? (
                      <div
                        id="ht-underrated-gems-chips"
                        data-rail-id="underrated-filters"
                        role="group"
                        aria-label="Filter Underrated Gems"
                        className="inline-flex flex-wrap items-center gap-0.5 rounded-xl bg-[#181818] p-1 ring-1 ring-white/[0.09]"
                      >
                        {(
                          [
                            { id: "all", label: "All", count: homeUnderratedRail.allUnseen.length },
                            { id: "telugu", label: "Telugu", count: homeUnderratedRail.teluguCount },
                            { id: "dubbed", label: "Telugu Dubbed", count: homeUnderratedRail.dubbedCount },
                          ] as const
                        ).map((chip) => {
                          const active = underratedFilter === chip.id;
                          return (
                            <button
                              key={chip.id}
                              type="button"
                              data-rail-item="true"
                              data-underrated-filter={chip.id}
                              aria-pressed={active}
                              onClick={() => setUnderratedFilter(chip.id)}
                              className={`inline-flex min-h-[44px] items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors sm:min-h-[34px] ${
                                active
                                  ? "bg-white text-black shadow-sm"
                                  : "text-[#B3B3B3] hover:bg-white/[0.06] hover:text-white"
                              }`}
                            >
                              <span>{chip.label}</span>
                              <span
                                className={`ht-tabular text-[11px] font-medium ${
                                  active ? "text-black/70" : "text-[#8C8C8C]"
                                }`}
                              >
                                {chip.count}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    ) : undefined
                  }
                  onOpenMovie={(m, pos) => openMovie(m, "underrated_gems", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onViewAll={
                    homeUnderratedRail.movies.length > 10
                      ? () => {
                          const { viewAllItems } = splitReelAndViewAll(
                            homeUnderratedRail.movies,
                            10
                          );
                          setShowcaseModal({
                            title: `More ${homeUnderratedRail.title}`,
                            subtitle: `${viewAllItems.length} additional hidden gems not shown on Home`,
                            accentColor: "#46D369",
                            movies: viewAllItems,
                          });
                        }
                      : undefined
                  }
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("underrated_gems", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("underrated_gems", id)}
                />
              )}

              {/* 3b. COMEBACK — Inspirational second-chance & rise-against-odds rail */}
              {comebackRail.movies.length > 0 && (
                <MovieRail
                  id="section-comeback"
                  railId="rail-comeback"
                  title={comebackRail.title}
                  subtitle={comebackRail.subtitle}
                  movies={comebackRail.movies}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "comeback", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("comeback", id, pos)
                  }
                  onFocusEnd={(id) =>
                    trackerRef.current?.onFocusEnd("comeback", id)
                  }
                />
              )}

              {/* 4. Top 10 Trending Now (Netflix numbered chart rail promoted to top discovery tier) */}
              {filteredMovies.length > 0 && trendingCards.length > 0 && (
                <MovieRail
                  id="section-trending_velocity"
                  railId="rail-trending_velocity"
                  title="Top 10 Trending Now"
                  subtitle="Gaining momentum across audiences this week"
                  movies={trendingCards.map((c) => c.movie)}
                  subtitlesById={trendingSubtitles}
                  numbered
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "trending_velocity", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("trending_velocity", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("trending_velocity", id)}
                />
              )}

              {/* 5. Because You Watched (Netflix + Prime contextual anchor shelf) */}
              {becauseYouWatchedCards.length > 0 && tasteModel.anchorMovie && (
                <MovieRail
                  id="section-because_you_watched"
                  railId="rail-because_you_watched"
                  title={`Because You Watched ${tasteModel.anchorMovie.title}`}
                  subtitle="Matched by mood, genre, and filmmaking craft"
                  movies={becauseYouWatchedCards.map((c) => c.movie)}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "because_you_watched", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("because_you_watched", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("because_you_watched", id)}
                />
              )}

              {/* 5b. Multi-Interest Cluster #2 "Because You Loved [Anchor 2]" */}
              {secondaryBecauseYouLovedRail && secondaryBecauseYouLovedRail.movies.length >= 3 && (
                <MovieRail
                  id="section-because_you_loved_cluster2"
                  railId="rail-because_you_loved_cluster2"
                  title={`Because You Loved ${secondaryBecauseYouLovedRail.anchor.title}`}
                  subtitle={`From your ${secondaryBecauseYouLovedRail.clusterLabel} taste world`}
                  accentColor="#F5C518"
                  initialVisibleCount={8}
                  movies={secondaryBecauseYouLovedRail.movies}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "because_you_loved_cluster2", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("because_you_loved_cluster2", id, pos)
                  }
                  onFocusEnd={(id) =>
                    trackerRef.current?.onFocusEnd("because_you_loved_cluster2", id)
                  }
                />
              )}

              {/* 6. Color-Coded Mood & Genre Category Rails (Disjoint Reel + View All overflow) */}
              {languageCategoryRails.map((catRail) => {
                const { viewAllItems } = splitReelAndViewAll(catRail.movies, 8);
                return (
                  <MovieRail
                    key={catRail.id}
                    id={`section-${catRail.id}`}
                    railId={`rail-${catRail.id}`}
                    title={catRail.title}
                    subtitle={catRail.subtitle}
                    accentColor={catRail.accentColor}
                    initialVisibleCount={8}
                    movies={catRail.movies}
                    derivedIndex={derivedIndex}
                    isCompactViewport={isCompactViewport}
                    isTv={deviceProfile.isTv}
                    watchlistIds={watchlistIds}
                    ratings={ratings}
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, catRail.id, pos)}
                    onQuickToggleWatchlist={handleToggleWatchlist}
                    onViewAll={
                      viewAllItems.length > 0
                        ? () =>
                            setShowcaseModal({
                              title: `More ${catRail.title}`,
                              subtitle: `${viewAllItems.length} additional picks beyond the inline reel`,
                              accentColor: catRail.accentColor,
                              movies: viewAllItems,
                            })
                        : undefined
                    }
                    onFocusStart={(id, pos) => trackerRef.current?.onFocusStart(catRail.id, id, pos)}
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd(catRail.id, id)}
                  />
                );
              })}

              {/* 6b. Apple TV+-Inspired Director & Auteur Spotlight */}
              {directorSpotlightRail && directorSpotlightRail.movies.length >= 2 && (
                <MovieRail
                  id="section-director_spotlight"
                  railId="rail-director_spotlight"
                  title={`Director Spotlight · ${directorSpotlightRail.director}`}
                  subtitle="Curated filmography from a filmmaker you consistently love"
                  accentColor="#D4AF37"
                  initialVisibleCount={8}
                  movies={directorSpotlightRail.movies}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "director_spotlight", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("director_spotlight", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("director_spotlight", id)}
                />
              )}

              {/* 7. Taste-Filtered Dubbed Movies (shown ONLY when Telugu "te" is selected) */}
              {activeLang === "te" && tasteRankedDubs.length > 0 && (() => {
                const allPlatDubs = allSouthDubs.filter(
                  (m) => activePlatform === "ALL" || matchPlatformFilter(m.platforms, activePlatform)
                );
                const inlineIds = new Set(tasteRankedDubs.slice(0, 8).map((m) => m.id));
                const overflowDubs = allPlatDubs.filter((m) => !inlineIds.has(m.id));
                return (
                  <MovieRail
                    id="section-dubbed-movies"
                    railId="rail-dubbed_all"
                    title="Dubbed Movies For Your Taste"
                    subtitle={`Tailored Telugu-dubbed picks matched to your vibe`}
                    accentColor="#A855F7"
                    initialVisibleCount={8}
                    movies={tasteRankedDubs}
                    overflowMovies={overflowDubs}
                    derivedIndex={derivedIndex}
                    isCompactViewport={isCompactViewport}
                    isTv={deviceProfile.isTv}
                    watchlistIds={watchlistIds}
                    ratings={ratings}
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, "dubbed_all", pos)}
                    onQuickToggleWatchlist={handleToggleWatchlist}
                    onViewAll={
                      overflowDubs.length > 0
                        ? () =>
                            setShowcaseModal({
                              title: "More Telugu-Dubbed Movies",
                              subtitle: `${overflowDubs.length} more Telugu-dubbed titles ranked by your taste`,
                              accentColor: "#A855F7",
                              movies: overflowDubs,
                            })
                        : undefined
                    }
                    onFocusStart={(id, pos) =>
                      trackerRef.current?.onFocusStart("dubbed_all", id, pos)
                    }
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd("dubbed_all", id)}
                  />
                );
              })()}

              {/* 9. My List Section */}
              <section id="section-watchlist" className="mt-9 scroll-mt-5 sm:mt-11 lg:mt-14">
                {watchlistMovies.length > 0 ? (
                  <MovieRail
                    id="rail-watchlist-section"
                    railId="rail-watchlist"
                    title="My List"
                    subtitle={`${watchlistMovies.length} saved for your next movie night`}
                    movies={watchlistMovies}
                    badge="Saved"
                    derivedIndex={derivedIndex}
                    isCompactViewport={isCompactViewport}
                    isTv={deviceProfile.isTv}
                    watchlistIds={watchlistIds}
                    ratings={ratings}
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, "watchlist", pos)}
                    onQuickToggleWatchlist={handleToggleWatchlist}
                    onFocusStart={(id, pos) =>
                      trackerRef.current?.onFocusStart("watchlist", id, pos)
                    }
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd("watchlist", id)}
                  />
                ) : (
                  <div className="rounded-2xl border border-dashed border-white/15 bg-[#0D0D0D] p-5 sm:p-7">
                    <p className="text-xs font-semibold text-[#F5C518]">My List</p>
                    <h2 className="mt-1 text-lg font-semibold text-white sm:text-xl">
                      Save a film for later
                    </h2>
                    <p className="mt-1 text-sm text-[#B3B3B3]">
                      Titles you add to My List will be ready here for your next movie night.
                    </p>
                    <button
                      type="button"
                      onClick={() => handleSelectDestination("search")}
                      className="mt-3 min-h-[44px] rounded-lg border border-white/20 bg-[#181818] px-4 text-sm font-semibold text-white hover:border-white/40"
                    >
                      Find a film
                    </button>
                  </div>
                )}
              </section>

              {/* 9b. Netflix-Inspired "Watch It Again" Comfort Revisit */}
              {watchItAgainMovies.length >= 2 && (
                <MovieRail
                  id="section-watch_it_again"
                  railId="rail-watch_it_again"
                  title="Watch It Again"
                  subtitle="Your highest-rated favorites ready for a comfort revisit"
                  accentColor="#FB7185"
                  initialVisibleCount={8}
                  movies={watchItAgainMovies}
                  derivedIndex={derivedIndex}
                  isCompactViewport={isCompactViewport}
                  isTv={deviceProfile.isTv}
                  watchlistIds={watchlistIds}
                  ratings={ratings}
                  preferredPlatform={activePlatform}
                  onOpenMovie={(m, pos) => openMovie(m, "watch_it_again", pos)}
                  onQuickToggleWatchlist={handleToggleWatchlist}
                  onFocusStart={(id, pos) =>
                    trackerRef.current?.onFocusStart("watch_it_again", id, pos)
                  }
                  onFocusEnd={(id) => trackerRef.current?.onFocusEnd("watch_it_again", id)}
                />
              )}

              {filteredMovies.length === 0 ? (
                <div
                  id="ht-global-empty"
                  className="mt-8 rounded-2xl border border-dashed border-white/15 bg-[#0D0D0D] p-8 text-center"
                >
                  <p className="text-sm text-[#B3B3B3]">
                    No movies match your current filters.
                  </p>
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="mt-3 min-h-[44px] rounded-xl bg-[#E6B84C] px-5 text-xs font-semibold text-[#09090B]"
                  >
                    Clear filters
                  </button>
                </div>
              ) : (
                <>
                  <div id="ht-global-empty" className="hidden" aria-hidden="true" />

                  {/* 10. Weeknight Under 2h */}
                  {weeknightCards.length > 0 && (
                    <MovieRail
                      id="section-weeknight_sub2h"
                      railId="rail-weeknight_sub2h"
                      title="Weeknight Under 2h"
                      subtitle="Tightly paced movies 120 minutes or shorter"
                      movies={weeknightCards.map((c) => c.movie)}
                      subtitlesById={weeknightSubtitles}
                      derivedIndex={derivedIndex}
                      isCompactViewport={isCompactViewport}
                      isTv={deviceProfile.isTv}
                      watchlistIds={watchlistIds}
                      ratings={ratings}
                      preferredPlatform={activePlatform}
                      onOpenMovie={(m, pos) => openMovie(m, "weeknight_sub2h", pos)}
                      onQuickToggleWatchlist={handleToggleWatchlist}
                      onFocusStart={(id, pos) =>
                        trackerRef.current?.onFocusStart("weeknight_sub2h", id, pos)
                      }
                      onFocusEnd={(id) => trackerRef.current?.onFocusEnd("weeknight_sub2h", id)}
                    />
                  )}

                  {/* 11. Muse Cross-Language Discoveries */}
                  <MuseDiscoveries
                    picks={musePicks}
                    ratings={ratings}
                    recommendedOtts={recommendedOtts}
                    activePlatform={activePlatform}
                    isCompactViewport={isCompactViewport}
                    onSelectPlatform={setActivePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, "muse", pos)}
                    onFocusStart={(id, pos) => trackerRef.current?.onFocusStart("muse", id, pos)}
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd("muse", id)}
                  />

                  {/* 12. Top Catalog / Language Picks */}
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
                    derivedIndex={derivedIndex}
                    isCompactViewport={isCompactViewport}
                    isTv={deviceProfile.isTv}
                    watchlistIds={watchlistIds}
                    ratings={ratings}
                    preferredPlatform={activePlatform}
                    onOpenMovie={(m, pos) => openMovie(m, "catalog", pos)}
                    onQuickToggleWatchlist={handleToggleWatchlist}
                    onFocusStart={(id, pos) => trackerRef.current?.onFocusStart("catalog", id, pos)}
                    onFocusEnd={(id) => trackerRef.current?.onFocusEnd("catalog", id)}
                  />

                  {/* 13. 2000s Modern Classics */}
                  {classics.length > 0 && (() => {
                    const { viewAllItems: classicOverflow } = splitReelAndViewAll(classics, 8);
                    return (
                      <MovieRail
                        id="section-classics_2000s"
                        railId="rail-classics_2000s"
                        title="2000s Modern Classics"
                        subtitle="High-craft favourites since 2000"
                        accentColor="#D4AF37"
                        movies={classics}
                        derivedIndex={derivedIndex}
                        isCompactViewport={isCompactViewport}
                        isTv={deviceProfile.isTv}
                        watchlistIds={watchlistIds}
                        ratings={ratings}
                        preferredPlatform={activePlatform}
                        onOpenMovie={(m, pos) => openMovie(m, "classics", pos)}
                        onQuickToggleWatchlist={handleToggleWatchlist}
                        onViewAll={
                          classicOverflow.length > 0
                            ? () =>
                                setShowcaseModal({
                                  title: "More 2000s Modern Classics",
                                  subtitle: `${classicOverflow.length} more favourites since 2000`,
                                  accentColor: "#D4AF37",
                                  movies: classicOverflow,
                                })
                            : undefined
                        }
                        onFocusStart={(id, pos) =>
                          trackerRef.current?.onFocusStart("classics", id, pos)
                        }
                        onFocusEnd={(id) => trackerRef.current?.onFocusEnd("classics", id)}
                      />
                    );
                  })()}

                  {/* 15. Upcoming on OTT (theatrical / pre-OTT releases separated from Just Added) */}
                  {upcomingOttMovies.length > 0 && (
                    <MovieRail
                      id="section-upcoming_ott"
                      railId="rail-upcoming_ott"
                      title="Upcoming on OTT"
                      subtitle="In theaters or awaiting Indian OTT release — add to Watchlist to track them"
                      accentColor="#60A5FA"
                      badge="Soon"
                      movies={upcomingOttMovies}
                      derivedIndex={derivedIndex}
                      isCompactViewport={isCompactViewport}
                      isTv={deviceProfile.isTv}
                      watchlistIds={watchlistIds}
                      ratings={ratings}
                      preferredPlatform={activePlatform}
                      onOpenMovie={(m, pos) => openMovie(m, "upcoming_ott", pos)}
                      onQuickToggleWatchlist={handleToggleWatchlist}
                      onViewAll={() =>
                        setShowcaseModal({
                          title: "Upcoming on OTT",
                          subtitle: "Tap + to pre-save titles to your Watchlist",
                          accentColor: "#60A5FA",
                          movies: upcomingOttMovies,
                        })
                      }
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
          className="fixed bottom-20 left-1/2 z-[60] flex max-w-[92vw] -translate-x-1/2 items-center gap-2.5 rounded-xl border border-white/25 bg-[#181818] px-4 py-2.5 text-xs font-medium text-white shadow-xl md:bottom-6"
        >
          <span>{voiceToast}</span>
          {isListeningVoice && (
            <button
              type="button"
              onClick={handleTriggerVoice}
              className="min-h-[44px] rounded-lg bg-[#E6B84C] px-3 font-semibold text-[#09090B] sm:min-h-[36px]"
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
          className="fixed bottom-20 left-1/2 z-[60] flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/20 bg-[#181818] px-4 py-2.5 text-xs text-white shadow-xl md:bottom-6"
        >
          <span>
            {undoDismiss.note || `Hidden “${undoDismiss.movie.title}”`}
          </span>
          <button
            type="button"
            onClick={handleUndoDismiss}
            className="min-h-[44px] shrink-0 rounded-lg bg-[#E6B84C] px-3 font-semibold text-[#09090B] hover:bg-[#F2CA63] sm:min-h-[36px]"
          >
            Undo
          </button>
        </div>
      )}

      {/* Uncertain Social Share Confirmation Card (reusing existing modal styling) */}
      {shareConfirm && (
        <div
          id="ht-share-confirm-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Confirm shared movie match"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShareConfirm(null);
          }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-[#141414]/88 p-0 sm:items-center sm:p-4"
        >
          <div className="w-full max-w-lg rounded-t-2xl border border-[#FFFFFF]/15 bg-[#181818] p-5 pb-[calc(20px+env(safe-area-inset-bottom))] text-[#FFFFFF] sm:rounded-2xl sm:pb-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-bold">Confirm Movie for My List</h2>
                <p className="mt-0.5 text-xs text-[#B3B3B3]">
                  Shared from {shareConfirm.payload.sourceHost}
                  {isGuest ? " · Saved locally (Guest)" : ""}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close share confirmation"
                onClick={() => setShareConfirm(null)}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-[#FFFFFF]/20 bg-[#141414] text-base sm:h-9 sm:w-9"
              >
                ×
              </button>
            </div>

            <div className="mt-3 space-y-2">
              {shareConfirm.candidates.slice(0, 4).map(({ movie, confidence, reason }) => (
                <button
                  key={movie.id}
                  type="button"
                  onClick={() => {
                    const updated = pendingShareConfirmId
                      ? resolvePendingShareToWatchlist(activeProfile, pendingShareConfirmId, movie.id)
                      : ensureWatchlistContains(
                          activeProfile,
                          movie.id,
                          Date.now(),
                          { source: "social_share_confirm", host: shareConfirm.payload.sourceHost }
                        ).profile;
                    handleUpdateProfile(updated);
                    recordWatchlistHlcAndBroadcast(activeProfile, movie.id, true);
                    persistShareHistoryEntry(activeProfile.id, {
                      url: shareConfirm.payload.url,
                      sourceHost: shareConfirm.payload.sourceHost,
                      sourcePlatform: shareConfirm.payload.sourcePlatform,
                      movieId: movie.id,
                      movieTitle: movie.title,
                      movieYear: String(movie.year || ""),
                      confidence,
                      addedAt: Date.now(),
                    });
                    void flushGoogleProfileStateNow(updated);
                    setShareConfirm(null);
                    setPendingShareConfirmId(null);
                    setUndoDismiss({
                      movie,
                      kind: "share_add",
                      note: `Added "${movie.title}" to My List${isGuest ? " · Saved locally (Guest)" : ""}`,
                    });
                    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
                    undoTimerRef.current = setTimeout(() => setUndoDismiss(null), 5000);
                  }}
                  className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/[0.1] bg-[#0D0D0D] px-3.5 py-2.5 text-left transition-colors hover:border-[#46D369]"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-white">
                      {movie.title} ({movie.year})
                    </p>
                    <p className="truncate text-[11px] text-[#8C8C8C]">
                      {reason} · {Math.round(confidence * 100)}% match
                    </p>
                  </div>
                  <span className="shrink-0 text-xs font-bold text-[#46D369]">+ My List</span>
                </button>
              ))}
            </div>

            <div className="mt-3 border-t border-white/[0.08] pt-3">
              <input
                type="text"
                value={shareConfirmSearch}
                onChange={(e) => setShareConfirmSearch(e.target.value)}
                placeholder="Or search another movie title…"
                aria-label="Search catalog to match shared link"
                className="min-h-[44px] w-full rounded-xl border border-white/[0.12] bg-[#0D0D0D] px-3 text-xs text-white placeholder:text-[#8C8C8C] focus:border-white/40 focus:outline-none sm:min-h-[40px]"
              />
              {shareConfirmSearch.trim().length >= 2 && (
                <div className="mt-2 space-y-1.5">
                  {searchMoviesWithNearby(activeCatalog, shareConfirmSearch, {
                    activeLang: "all",
                    directLimit: 3,
                    nearbyLimit: 0,
                  }).directMatches.map(({ movie }) => (
                    <button
                      key={`s-${movie.id}`}
                      type="button"
                      onClick={() => {
                        const updated = pendingShareConfirmId
                          ? resolvePendingShareToWatchlist(activeProfile, pendingShareConfirmId, movie.id)
                          : ensureWatchlistContains(
                              activeProfile,
                              movie.id,
                              Date.now(),
                              { source: "social_share_search" }
                            ).profile;
                        handleUpdateProfile(updated);
                        setShareConfirm(null);
                        setPendingShareConfirmId(null);
                        showVoiceToast(`Added "${movie.title}" to My List.`, 3000);
                      }}
                      className="flex w-full items-center justify-between rounded-lg border border-white/[0.08] bg-[#141414] px-3 py-2 text-left text-xs hover:border-white/40"
                    >
                      <span className="truncate font-semibold text-white">
                        {movie.title} ({movie.year})
                      </span>
                      <span className="shrink-0 font-bold text-[#46D369]">+ Add</span>
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  if (!pendingShareConfirmId) {
                    const updated = addPendingShare(activeProfile, {
                      url: shareConfirm.payload.url,
                      sourceHost: shareConfirm.payload.sourceHost,
                      rawText: shareConfirm.payload.rawText || undefined,
                      extractedCandidate: shareConfirm.extractedQuery || undefined,
                    });
                    handleUpdateProfile(updated);
                    showVoiceToast("Saved link to Pending Share Inbox.", 3000);
                  }
                  setShareConfirm(null);
                  setPendingShareConfirmId(null);
                  setActiveDestination("list");
                }}
                className="mt-3 min-h-[44px] w-full rounded-xl border border-white/[0.12] bg-[#0D0D0D] text-xs font-semibold text-[#B3B3B3] hover:text-white sm:min-h-[40px]"
              >
                {pendingShareConfirmId
                  ? "Keep in Pending Share Inbox"
                  : "None of these — Save to Pending Share Inbox"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TV-Only Non-Obscuring Now-Focused Cinema Ribbon when scrolled deep into rails */}
      {deviceProfile.isTv && activeDestination === "home" && tvScrolledPastStage && tvPreviewMovie && (
        <div
          id="ht-tv-focus-bar"
          aria-live="polite"
          className="pointer-events-none fixed inset-x-0 bottom-0 z-30 border-t border-[#F5C518]/35 bg-[#09090B] px-[var(--tv-safe-x)] py-3"
        >
          <div className="mx-auto flex max-w-[var(--stage-max-width)] items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3 text-[18px]">
              <span className="ht-tv-badge shrink-0">Focused</span>
              <span className="truncate font-bold text-white">{tvPreviewMovie.title}</span>
              <span className="ht-tabular shrink-0 text-[#D4D4DC]">{tvPreviewMovie.year}</span>
              {tvPreviewMovie.score && (
                <span className="ht-tabular shrink-0 font-bold text-[#46D369]">
                  {tvPreviewMovie.score}
                </span>
              )}
              {tvPreviewMovie.platforms?.[0] && (
                <span className="shrink-0 text-[#F5C518]">· {tvPreviewMovie.platforms[0]}</span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2 text-[15px] text-[#D4D4DC]">
              <span className="ht-tv-keycap">OK</span>
              <span>Details</span>
              <span aria-hidden="true" className="text-[#8C8C8C]">·</span>
              <span className="ht-tv-keycap">Back</span>
              <span>Top</span>
            </div>
          </div>
        </div>
      )}

      {/* Mobile 4-Tab Apple TV Bottom Navigation Bar */}
      <MobileBottomNav
        activeTab={activeDestination as MobileNavTab}
        onSelect={(tab) => handleSelectDestination(tab)}
      />

      <MobileFilterSheet
        open={filterSheetOpen}
        activeLang={activeLang}
        activeMood={activeMood}
        activePlatform={activePlatform}
        menu={menu}
        isTv={deviceProfile.isTv}
        onLangChange={setActiveLang}
        onMoodChange={setActiveMood}
        onPlatformChange={setActivePlatform}
        onReset={resetFilters}
        onClose={() => setFilterSheetOpen(false)}
      />

      {ottPickerOpen && (
        <OttPlatformPickerModal
          open={ottPickerOpen}
          activePlatform={activePlatform}
          availablePlatforms={availableOttOptions}
          recommendedOtts={recommendedOtts}
          isTv={deviceProfile.isTv}
          onSelect={setActivePlatform}
          onClose={() => setOttPickerOpen(false)}
        />
      )}

      {showcaseModal && (
        <GenreShowcaseModal
          open={Boolean(showcaseModal)}
          title={showcaseModal.title}
          subtitle={showcaseModal.subtitle}
          accentColor={showcaseModal.accentColor}
          movies={showcaseModal.movies}
          derivedIndex={derivedIndex}
          watchlistIds={watchlistIds}
          ratings={ratings}
          preferredPlatform={activePlatform}
          isTv={deviceProfile.isTv}
          isCompactViewport={isCompactViewport}
          onOpenMovie={(m) => openMovie(m, "genre_showcase", 0)}
          onQuickToggleWatchlist={handleToggleWatchlist}
          onClose={() => setShowcaseModal(null)}
        />
      )}

      {selectedMovie && (
        <MovieDetailModal
          movie={selectedMovie}
          allMovies={activeCatalog}
          isTv={deviceProfile.isTv}
          excludedIds={tasteModel.excludedIds}
          preferredPlatform={activePlatform}
          userRating={activeProfile.data.ratings[String(selectedMovie.id)] || 0}
          isWatched={activeProfile.data.watched.includes(selectedMovie.id)}
          isWatchlisted={activeProfile.data.watchlist.includes(selectedMovie.id)}
          isDisliked={activeProfile.data.dislikes.includes(selectedMovie.id)}
          onClose={closeMovieModal}
          onRate={handleRate}
          onToggleWatched={handleToggleWatched}
          onToggleWatchlist={handleToggleWatchlist}
          onToggleDislike={handleToggleDislike}
          onOpenMovie={(m) => openMovie(m, "modal_alike", 0)}
          onExploreSimilar={(m) => {
            closeMovieModal();
            setSimilarAnchorId(m.id);
            setSimilarAnchorMovieOverride(moviesById.has(m.id) ? null : m);
            setActiveDestination("similar");
            if (typeof window !== "undefined") {
              try {
                const nextUrl = `${withBasePath("/similar/")}?id=${encodeURIComponent(String(m.id))}`;
                window.history.pushState({ destination: "similar", movieId: m.id }, "", nextUrl);
              } catch {
                // ignore sandboxed history restrictions
              }
            }
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
          onOttLaunch={handleOttLaunch}
          onShareMovie={(m, customUsername) => void handleShareMovie(m, customUsername)}
          defaultShareUsername={activeProfile?.name}
        />
      )}

      {incomingRec && !loading && (
        <RecommendedMoviePrompt
          recommendation={incomingRec}
          movie={hydrateRecommendedMovie(incomingRec, activeCatalog).movie}
          isExternal={hydrateRecommendedMovie(incomingRec, activeCatalog).isExternal}
          isWatchlisted={activeProfile.data.watchlist.includes(incomingRec.id)}
          isTv={deviceProfile.isTv}
          onAddToWatchlist={(m, isExt) => {
            clearPendingSharedMovie();
            handleAcceptRecommendedMovie(m, isExt);
          }}
          onViewDetails={(m) => {
            clearPendingSharedMovie();
            setIncomingRec(null);
            openMovie(m, "shared_rec", 0);
          }}
          onDismiss={() => {
            clearPendingSharedMovie();
            setIncomingRec(null);
          }}
        />
      )}

      {plusOpen && (
        <PlusProfileModal
          open={plusOpen}
          initialTab={plusInitialTab}
          profile={activeProfile}
          allMovies={activeCatalog}
          syncState={syncState}
          uiPrefs={uiPrefs}
          onUpdateUiPrefs={handleUpdateUiPrefs}
          tvOverride={tvOverride}
          onChangeTvOverride={handleChangeTvOverride}
          isTv={deviceProfile.isTv}
          guestMergeCandidate={guestMergeCandidate}
          onMergeGuestHistory={handleMergeGuestHistory}
          onResetGuestData={handleResetGuestData}
          onSignInGoogle={handleUpgradeToGoogle}
          onToggleSyncOptIn={!isGuest ? handleToggleSyncOptIn : undefined}
          onClose={() => setPlusOpen(false)}
          onUpdateProfile={handleUpdateProfile}
          onLockSwitch={handleLockSwitch}
        />
      )}

      {pairOpen && (
        <PairPhoneModal
          open={pairOpen}
          isTv={deviceProfile.isTv}
          mode={pairMode}
          onGoogleAuthenticated={handleTvGoogleAuthenticated}
          onVoicePairCodeChange={setActiveVoicePairCode}
          onClose={() => {
            setPairOpen(false);
            setPairMode("voice");
          }}
        />
      )}

      {!isGuest && assistantOpen && (
        <VoiceAssistantModal
          open={assistantOpen}
          catalog={activeCatalog}
          activeLang={activeLang}
          activePlatform={activePlatform}
          isTv={deviceProfile.isTv}
          onClose={() => setAssistantOpen(false)}
          onOpenMovie={(m) => openMovie(m, "assistant", 0)}
          onApplySearch={(q) => {
            setActiveDestination("search");
            setSearchQuery(q);
          }}
        />
      )}
    </div>
  );
}
