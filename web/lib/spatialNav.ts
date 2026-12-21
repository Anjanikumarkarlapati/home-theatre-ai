/**
 * 4-direction spatial navigation engine for 10-foot Smart TVs (Android TV, Tizen, webOS, Fire TV)
 * and desktop keyboard navigation, plus modal focus trapping and rail focus memory.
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
 * Finds the best directional neighbor using a weighted cone metric:
 *   score = primaryDist + secondaryDist * 2.5
 * Rejects candidates behind the origin or outside the directional half-plane.
 */
export function findBestSpatialCandidate<T>(
  origin: RectLike,
  candidates: Array<SpatialCandidate<T>>,
  direction: NavDirection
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
    } else if (direction === "left") {
      primary = oc.x - cc.x;
      secondary = Math.abs(cc.y - oc.y);
      if (primary <= 4 || r.right > origin.right - 2) continue;
    } else if (direction === "down") {
      primary = cc.y - oc.y;
      secondary = Math.abs(cc.x - oc.x);
      if (primary <= 4 || r.top < origin.top + 2) continue;
    } else {
      primary = oc.y - cc.y;
      secondary = Math.abs(cc.x - oc.x);
      if (primary <= 4 || r.bottom > origin.bottom - 2) continue;
    }

    // Avoid diagonal traps: penalize off-axis drift strongly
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
  return list.filter((el) => {
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[aria-hidden='true']")) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none";
  });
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

/**
 * Moves focus from the currently focused element in a 4-way D-pad direction.
 * Remembers the last focused movie card per horizontal rail when stepping vertically.
 */
export function moveSpatialFocus(
  direction: NavDirection,
  opts: {
    container?: ParentNode;
    memory?: RailFocusMemory;
  } = {}
): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const active = document.activeElement as HTMLElement | null;
  const root = opts.container || document;
  const focusables = getVisibleFocusables(root);
  if (focusables.length === 0) return null;

  if (!active || active === document.body || !focusables.includes(active)) {
    const first = focusables[0];
    first.focus();
    first.scrollIntoView({ block: "nearest", inline: "nearest" });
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

  let next = findBestSpatialCandidate(originRect, candidates, direction);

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
    next.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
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
