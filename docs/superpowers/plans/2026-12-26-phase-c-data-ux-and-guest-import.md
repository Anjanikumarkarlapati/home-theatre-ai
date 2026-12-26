# Phase C Implementation Plan — Data Continuity, Clear-Rating, Guest->Google Import, Hover Actions, Filter Clear & 404

> **For agentic workers:** Executed via `superpowers:subagent-driven-development`. No `git commit`, `git push`, live Neon DDL, or production deploy — keep all changes in the working tree for user approval at the pre-release gate.

**Context (Verified Live Neon Facts):**
- Live Neon (`winter-scene-97280118` / `br-tiny-forest-bivdwpkl`) holds ALL user data intact:
  - `account-b@example.com` (redacted): 8 ratings, 1 watchlist, 6 watched (pre-tidy)
  - `account-a@example.com` (redacted): 16 ratings, 18 watchlist, 8 watched
  - `account-c@example.com` (redacted): 1 rating, 1 watched
- Live `neon_auth.session` holds 10 active sessions valid through `2027-01-02`.
- Vercel & GitHub Pages are still serving `051e082` (before Phase A/B fixes).

## Global Constraints
1. Minimal, surgical diffs only — zero new npm/pip deps, zero new DB tables, zero changes to `.env*` or secrets.
2. Preserve all Phase A + Phase B invariants (canonical TV URL `https://anjanikumarkarlapati.github.io/home-theatre-ai/`, TV-only D-pad/QR/720p fit, memory-only `bridge_token`, `X-TV-Poll-Secret` header-only, dynamic API route imports for `HT_STATIC_EXPORT=1`).
3. Do NOT run `git commit`, `git push`, live Neon DDL, or production deploy.
4. Strict TDD (RED failing test -> GREEN minimal implementation -> focused verify). Never spawn subagents inside implementers or reviewers.

---

### Task C1: Rating Clear, Modal Focus Stability, Toast Feedback, Card Hover Actions, Hero Stability & Clear Filters

**Files:**
- Modify: `web/lib/profileStore.ts`
- Modify: `web/components/MovieDetailModal.tsx`
- Modify: `web/components/MovieCard.tsx`
- Modify: `web/app/globals.css`
- Modify: `web/components/HeroSpotlight.tsx`
- Modify: `web/app/page.tsx`
- Create: `web/__tests__/phaseCRatingAndUiFixes.test.ts`

**Requirements:**
1. `web/lib/profileStore.ts` — `updateProfileRating`: when `stars <= 0` (clearing rating), also delete `movieId` from `likes` and `dislikes` (previously lines 764-767 left stale `likes`/`dislikes` behind!).
2. `web/components/MovieDetailModal.tsx`:
   - Clicking the currently active star (`star === userRating`) invokes `onRate(movie, 0)` to clear the rating. Update `aria-label` to `star === userRating ? \`Clear ${star}-star rating\` : \`Rate ${star} stars\`` and `aria-pressed={filled}`.
   - Render a clean subtle `"Clear"` button (`id="ht-rate-clear-btn"`, `onClick={() => onRate(movie, 0)}`) next to the star strip when `userRating > 0`.
   - Change the focus `useEffect` dependency from `[movie, onClose]` to `[movie?.id, onClose]` so rating/updating a movie object never steals keyboard focus back to `primaryCtaRef`!
3. `web/components/MovieCard.tsx` & `web/app/globals.css`:
   - Fix root-cause bug: `globals.css:737` targeted `.ht-card-focus:hover .ht-card-hover-actions`, but `.ht-card-hover-actions` is a **sibling** of `.ht-card-focus` inside `.group/card`!
   - Update `globals.css:737` to `.group\/card:hover .ht-card-hover-actions, .group\/card:focus-within .ht-card-hover-actions { opacity: 1; transform: translate3d(0, 0, 0); }` (and check `MovieCard.tsx` keeps `pointer-fine:flex` + `opacity-0 group-hover/card:opacity-100 focus:opacity-100` cleanly without blocking card clicks).
4. `web/components/HeroSpotlight.tsx`:
   - Replace blind `setActiveIndex(0)` on `poolSignature` change with preserving the currently displayed `activeMovie.id` if it is still in `pool` (falling back to `0` only if removed), so rating a movie never causes a jarring hero reset/crossfade jump!
5. `web/app/page.tsx`:
   - `handleRate`: show crisp toast feedback (`stars === 0` -> `"Rating cleared"`, else `"Rated ${stars}★"`).
   - `handleToggleWatchlist`: show crisp toast feedback (`willBePresent ? \`Added "${movie.title}" to My List\` : \`Removed "${movie.title}" from My List\``).
   - `handleToggleWatched`: show crisp toast feedback (`willBeWatched ? "Marked as watched" : "Removed from watched"`).
   - `resetFilters`: also call `setActiveLang("te")` so `"Clear"` / `"Clear filters"` resets ALL active filter groups (language, mood, platform, search) consistently with `activeFilterCount`!
6. `web/__tests__/phaseCRatingAndUiFixes.test.ts`: test `updateProfileRating` clearing rating + removing stale `likes`/`dislikes` (both 5->0 and 1->0) + emitting `rate` event with `value: 0`; test `selectPreservedHeroIndex` helper (optional tiny pure export or test direct behavior) if extracted. Keep tests honest and minimal.

---

### Task C2: Guest -> Google Auto-Import, Serialized Authoritative Save Queue, Watchlist Tombstone Safety & Session Recovery

**Files:**
- Modify: `web/app/page.tsx`
- Modify: `web/components/PlusProfileModal.tsx`
- Modify: `web/components/ProfileGate.tsx`
- Extend: `web/__tests__/stateSyncAndExclusionInvariants.test.ts`

**Requirements:**
1. **Guest -> Google auto-import (`web/app/page.tsx` + `web/components/PlusProfileModal.tsx`)**:
   - In `handleUpgradeToGoogle` (`page.tsx`): when `activeProfile && isGuestProfile(activeProfile)`, if it has any ratings/watchlist/likes/dislikes/watched/customItems, save `window.sessionStorage.setItem(PENDING_GUEST_TRANSFER_KEY, activeProfile.id)` before calling `signInWithGoogle()` (try/catch for storage); if NOT a guest (e.g. Google reconnect button), remove `PENDING_GUEST_TRANSFER_KEY` so reconnect never absorbs an unrelated local guest profile!
   - Also check `page.tsx:345-350` (already reads `PENDING_GUEST_TRANSFER_KEY` and calls `linkGuestProfileToGoogle`!): ensure `googleTransferredRef.current = linked.copied` triggers `syncMode: "merge"` save to Neon immediately upon hydration!
   - In `PlusProfileModal.tsx`: compute `guestSavedCount` (`ratings + watchlist + watched + likes + dislikes + customItems`) and label `#ht-guest-upgrade-google-btn` as `guestSavedCount > 0 ? \`Sign in with Google & import ${guestSavedCount} items\` : "Sign in with Google"` (so the user knows their data imports automatically!).
2. **Serialized single-flight Neon save queue (`web/app/page.tsx`)**:
   - Add `saveInFlightRef = useRef<boolean>(false)` and `pendingSaveRef = useRef<Profile | null>(null)` and a small helper `enqueueCentralProfileSave(profile: Profile)` used by BOTH the debounced save effect AND `flushGoogleProfileStateNow`!
   - Guarantees at most ONE `PUT /api/profile/state/` is in flight at a time, coalescing intermediate edits to the latest `pendingSaveRef.current`, so slower PUT #1 (`{A}`) can NEVER overtake faster PUT #2 (`{A, B}`) or resurrect a deleted watchlist item!
   - Tighten debounced Google mutation save delay to `350ms` (fast cross-device consistency) while keeping `syncMode: "authoritative"`.
   - When `lastSavedStateSigRef.current` updates inside the queue, compare against the snapshot that actually succeeded (not a stale closure!).
3. **Dirty `refreshFromNeon` & cross-tab CRDT watchlist safety (`web/app/page.tsx`)**:
   - In `refreshFromNeon` when `hasUnsavedGoogleMutationRef.current` is true: merge `watchlist` via `watchlistCrdtRef` (with remote seeded at epoch `0`) instead of blindly keeping stale `current.data.watchlist`.
   - In `BroadcastChannel` `watchlist_crdt` handler (`page.tsx:1367-1370`): keep any item in `current.data.watchlist` absent from both `merged.set.addSet` and `merged.set.removeSet` (matching hydration's non-CRDT legacy preservation!).
4. **Google profile click check on `github.io` (`web/components/ProfileGate.tsx`)**:
   - Import `getNeonAuthSession` from `@/lib/neonAuth`. In `handleSelectProfile` for Google profiles (`!isApiBaseConfigured() && isNeonAuthConfigured()`), check `getNeonAuthToken()` first; if null, check `getNeonAuthSession()` before redirecting to `signInWithGoogle()` (avoids unnecessary chooser redirect when session metadata is reachable). Also keep `signInWithGoogle()` without `prompt: "select_account"`.
5. Extend `web/__tests__/stateSyncAndExclusionInvariants.test.ts`:
   - Test `linkGuestProfileToGoogle` imports guest ratings, watchlist, watched, likes, dislikes, and custom items into the Google account while keeping Google email/name/avatar.
   - Test CRDT removal tombstone wins over epoch-0 remote add (verifying watchlist removal never resurrects).

---

### Task C3: Branded 404 Page (`not-found.tsx`) & `robots.txt`

**Files:**
- Create: `web/app/not-found.tsx`
- Create: `web/public/robots.txt`

**Requirements:**
- `web/app/not-found.tsx`: clean dark Apple TV-themed 404 page using `withBasePath("/")` link ("Back to Home Theatre"), zero external assets, works identically on Vercel and GitHub Pages `HT_STATIC_EXPORT=1`.
- `web/public/robots.txt`: `User-agent: *\nAllow: /\n`.
