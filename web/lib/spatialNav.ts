/**
 * 4-direction spatial navigation engine for 10-foot Smart TVs (Android TV, Google TV,
 * Fire TV, Samsung Tizen, LG webOS, Apple TV) and desktop keyboard navigation.
 *
 * Optimizations:
 * - O(1) horizontal sibling traversal inside [data-rail-id] containers (zero DOM-wide scans).
 * - Multi-vendor TV Back key normalization (Tizen 10009, webOS 461/8, Android TV 4/GoBack, Escape).
 * - Velocity-adaptive Fast Scrub cadence (<160ms key-repeat) + directional impulse attribute.
 */

export type NavDirection = "up" | "down" | "left" | "right";

export interface RectLike {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export interface SpatialCandidate<T = HTMLElement> {
  item: T;
  rect: RectLike;
  railId?: string | null;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function centerOf(r: RectLike): { x: number; y: number } {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/**
 * Normalizes Back/Return key events across Samsung Tizen (10009), LG webOS (461 / 8),
 * Android TV / Fire TV (4 / GoBack / BrowserBack), Apple TV / Web (Escape).
 */
export function isTvBackKeyEvent(e: Pick<KeyboardEvent, "key" | "keyCode">): boolean {
  if (e.key === "Escape" || e.key === "GoBack" || e.key === "BrowserBack") return true;
  if (e.keyCode === 10009 || e.keyCode === 461 || e.keyCode === 4) return true;
  return false;
}

/**
 * Finds the best directional neighbor using a weighted cone metric:
 *   score = primaryDist + secondaryDist * 2.5
 * Rejects candidates behind the origin or outside the directional half-plane.
 */
export function findBestSpatialCandidate<T>(
  origin: RectLike,
  candidates: Array<SpatialCandidate<T>>,
  direction: NavDirection,
  opts?: { strictAxis?: boolean }
): T | null {
  const oc = centerOf(origin);
  let best: T | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const cand of candidates) {
    const r = cand.rect;
    if (r.width <= 0 || r.height <= 0) continue;
    const cc = centerOf(r);

    let primary = 0;
    let secondary = 0;

    if (direction === "right") {
      primary = cc.x - oc.x;
      secondary = Math.abs(cc.y - oc.y);
      if (primary <= 4 || r.left < origin.left + 2) continue;
      if (opts?.strictAxis && secondary > Math.max(origin.height, r.height) * 0.9 + 24) {
        continue;
      }
    } else if (direction === "left") {
      primary = oc.x - cc.x;
      secondary = Math.abs(cc.y - oc.y);
      if (primary <= 4 || r.right > origin.right - 2) continue;
      if (opts?.strictAxis && secondary > Math.max(origin.height, r.height) * 0.9 + 24) {
        continue;
      }
    } else if (direction === "down") {
      primary = cc.y - oc.y;
      secondary = Math.abs(cc.x - oc.x);
      if (primary <= 4 || r.top < origin.top + 2) continue;
    } else {
      primary = oc.y - cc.y;
      secondary = Math.abs(cc.x - oc.x);
      if (primary <= 4 || r.bottom > origin.bottom - 2) continue;
    }

    const score = primary + secondary * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = cand.item;
    }
  }

  return best;
}

export function getVisibleFocusables(root: ParentNode = document): HTMLElement[] {
  if (typeof window === "undefined") return [];
  const list = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  const out: HTMLElement[] = [];
  for (const el of list) {
    if (el.getAttribute("aria-hidden") === "true") continue;
    if (el.closest("[aria-hidden='true']")) continue;
    // Fast layout check before calling getComputedStyle
    if (el.offsetParent === null && el.tagName !== "BODY") {
      const style = window.getComputedStyle(el);
      if (style.position !== "fixed" || style.display === "none" || style.visibility === "hidden") {
        continue;
      }
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    out.push(el);
  }
  return out;
}

export interface RailFocusMemory {
  remember: (railId: string, elementKey: string) => void;
  recall: (railId: string) => string | null;
  clear: () => void;
}

export function createRailFocusMemory(): RailFocusMemory {
  const map = new Map<string, string>();
  return {
    remember(railId: string, elementKey: string) {
      if (railId && elementKey) map.set(railId, elementKey);
    },
    recall(railId: string): string | null {
      return map.get(railId) ?? null;
    },
    clear() {
      map.clear();
    },
  };
}

export type FocusVelocity = "normal" | "fast";

export interface FocusVelocityTracker {
  recordMove: (nowMs?: number) => FocusVelocity;
  getVelocity: () => FocusVelocity;
  reset: () => void;
}

/**
 * Velocity-adaptive tvOS focus cadence tracker.
 * Rapid repeated directional inputs (< thresholdMs) switch focus transitions into "fast" mode
 * so holding a D-pad arrow zips across rails with zero queued animation lag.
 */
export function createFocusVelocityTracker(
  thresholdMs = 160,
  resetMs = 220,
  onChange?: (velocity: FocusVelocity) => void
): FocusVelocityTracker {
  let lastTs = -Infinity;
  let current: FocusVelocity = "normal";
  let timer: ReturnType<typeof setTimeout> | null = null;

  const setVelocity = (next: FocusVelocity) => {
    if (current !== next) {
      current = next;
      onChange?.(next);
    }
  };

  return {
    recordMove(nowMs = typeof performance !== "undefined" ? performance.now() : Date.now()): FocusVelocity {
      const delta = nowMs - lastTs;
      lastTs = nowMs;
      const next: FocusVelocity = delta >= 0 && delta < thresholdMs ? "fast" : "normal";
      setVelocity(next);
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        setVelocity("normal");
      }, resetMs);
      return next;
    },
    getVelocity(): FocusVelocity {
      return current;
    },
    reset() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      lastTs = -Infinity;
      setVelocity("normal");
    },
  };
}

const defaultVelocityTracker = createFocusVelocityTracker(160, 220, (vel) => {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.focusVelocity = vel;
  }
});

let navDirResetTimer: ReturnType<typeof setTimeout> | null = null;

function markDirectionalImpulse(direction: NavDirection): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.inputMode = "dpad";
  document.documentElement.dataset.navDir = direction;
  if (navDirResetTimer !== null) clearTimeout(navDirResetTimer);
  navDirResetTimer = setTimeout(() => {
    navDirResetTimer = null;
    if (typeof document !== "undefined") {
      delete document.documentElement.dataset.navDir;
    }
  }, 240);
}

/**
 * O(1) horizontal neighbor lookup inside a rail container ([data-rail-id]).
 * Avoids scanning the entire document on every left/right D-pad press.
 */
export function findHorizontalRailSibling(
  active: HTMLElement,
  direction: "left" | "right"
): HTMLElement | null {
  const railEl = active.closest<HTMLElement>("[data-rail-id]");
  if (!railEl) return null;
  const items = Array.from(railEl.querySelectorAll<HTMLElement>("[data-rail-item='true'], [data-movie-id]"));
  const idx = items.indexOf(active);
  if (idx === -1) return null;
  const nextIdx = direction === "right" ? idx + 1 : idx - 1;
  if (nextIdx < 0 || nextIdx >= items.length) return null;
  const candidate = items[nextIdx];
  if (candidate.hasAttribute("disabled") || candidate.getAttribute("aria-hidden") === "true") {
    return null;
  }
  return candidate;
}

/**
 * Moves focus from the currently focused element in a 4-way D-pad direction.
 * Uses O(1) rail sibling movement for left/right inside rails, remembers the last focused
 * movie card per horizontal rail when stepping vertically, and adapts cadence on rapid repeats.
 */
export function moveSpatialFocus(
  direction: NavDirection,
  opts: {
    container?: ParentNode;
    memory?: RailFocusMemory;
    strictAxis?: boolean;
  } = {}
): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement as HTMLElement | null;
  const root = opts.container || document;

  const velocity = defaultVelocityTracker.recordMove();
  const scrollBehavior: ScrollBehavior = velocity === "fast" ? "auto" : "smooth";
  markDirectionalImpulse(direction);

  // Fast O(1) horizontal sibling traversal within active rail
  if (
    active &&
    active !== document.body &&
    (direction === "left" || direction === "right") &&
    (!opts.container || opts.container.contains(active))
  ) {
    const sibling = findHorizontalRailSibling(active, direction);
    if (sibling) {
      const originRail = active.closest<HTMLElement>("[data-rail-id]")?.dataset.railId ?? null;
      const nextMovieId = sibling.dataset.movieId;
      if (originRail && nextMovieId && opts.memory) {
        opts.memory.remember(originRail, nextMovieId);
      }
      sibling.focus();
      sibling.scrollIntoView({ block: "nearest", inline: "center", behavior: scrollBehavior });
      return sibling;
    }
  }

  const focusables = getVisibleFocusables(root);
  if (focusables.length === 0) return null;

  if (!active || active === document.body || !focusables.includes(active)) {
    const first = focusables[0];
    first.focus();
    first.scrollIntoView({ block: "nearest", inline: "nearest", behavior: scrollBehavior });
    return first;
  }

  const originRect = active.getBoundingClientRect();
  const originRail = active.closest<HTMLElement>("[data-rail-id]")?.dataset.railId ?? null;
  const originMovieId = active.dataset.movieId;

  if (originRail && originMovieId && opts.memory) {
    opts.memory.remember(originRail, originMovieId);
  }

  const candidates: Array<SpatialCandidate<HTMLElement>> = [];
  for (const el of focusables) {
    if (el === active) continue;
    const rect = el.getBoundingClientRect();
    const railId = el.closest<HTMLElement>("[data-rail-id]")?.dataset.railId ?? null;
    candidates.push({ item: el, rect, railId });
  }

  let next = findBestSpatialCandidate(originRect, candidates, direction, {
    strictAxis: opts.strictAxis,
  });

  // If moving vertically into another rail, prefer the remembered card in that rail
  if (next && (direction === "up" || direction === "down") && opts.memory) {
    const targetRail = next.closest<HTMLElement>("[data-rail-id]")?.dataset.railId ?? null;
    if (targetRail && targetRail !== originRail) {
      const rememberedId = opts.memory.recall(targetRail);
      if (rememberedId) {
        const rememberedEl = document.querySelector<HTMLElement>(
          `[data-rail-id="${targetRail}"] [data-movie-id="${rememberedId}"]`
        );
        if (rememberedEl && focusables.includes(rememberedEl)) {
          next = rememberedEl;
        }
      }
    }
  }

  if (next) {
    next.focus();
    next.scrollIntoView({
      block: "nearest",
      inline: direction === "left" || direction === "right" ? "center" : "nearest",
      behavior: scrollBehavior,
    });
  }
  return next;
}

/**
 * Traps Tab/Shift+Tab keyboard focus inside a modal container and returns a cleanup function.
 */
export function trapFocusInContainer(container: HTMLElement | null): () => void {
  if (!container || typeof window === "undefined") return () => {};

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Tab") return;
    const focusables = getVisibleFocusables(container);
    if (focusables.length === 0) return;

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = document.activeElement as HTMLElement | null;

    if (e.shiftKey) {
      if (!current || current === first || !container.contains(current)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!current || current === last || !container.contains(current)) {
      e.preventDefault();
      first.focus();
    }
  };

  container.addEventListener("keydown", onKeyDown);
  return () => container.removeEventListener("keydown", onKeyDown);
}
