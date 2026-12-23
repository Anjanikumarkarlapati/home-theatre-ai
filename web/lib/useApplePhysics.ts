"use client";

import {
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type TouchEvent as ReactTouchEvent,
} from "react";

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.reduceMotion === "true") {
    return true;
  }
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isFinePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

/**
 * Zero-re-render, cached-rect 3D perspective tilt + radial specular sheen controller.
 * Caches getBoundingClientRect() once on pointerenter so pointermove never forces layout reflow.
 * Automatically no-ops on touch/coarse pointers, TV mode, and reduced-motion.
 */
export function useCardParallax<T extends HTMLElement>(maxTiltDeg = 4.5) {
  const rafRef = useRef<number | null>(null);
  const elRef = useRef<T | null>(null);
  const rectRef = useRef<{ left: number; top: number; width: number; height: number; ts: number } | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const onPointerEnter = useCallback((e: ReactPointerEvent<T>) => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    if (!isFinePointer() || prefersReducedMotion()) return;
    const el = e.currentTarget;
    elRef.current = el;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      rectRef.current = {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        ts: performance.now(),
      };
    }
  }, []);

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<T>) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      if (!isFinePointer() || prefersReducedMotion()) return;
      const el = e.currentTarget;
      elRef.current = el;
      const clientX = e.clientX;
      const clientY = e.clientY;
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const now = performance.now();
        let rect = rectRef.current;
        if (!rect || now - rect.ts > 450) {
          const fresh = el.getBoundingClientRect();
          if (fresh.width <= 0 || fresh.height <= 0) return;
          rect = {
            left: fresh.left,
            top: fresh.top,
            width: fresh.width,
            height: fresh.height,
            ts: now,
          };
          rectRef.current = rect;
        }
        const nx = Math.max(-1, Math.min(1, ((clientX - rect.left) / rect.width) * 2 - 1));
        const ny = Math.max(-1, Math.min(1, ((clientY - rect.top) / rect.height) * 2 - 1));
        const rx = (-ny * maxTiltDeg).toFixed(2);
        const ry = (nx * maxTiltDeg).toFixed(2);
        const sx = (((clientX - rect.left) / rect.width) * 100).toFixed(1);
        const sy = (((clientY - rect.top) / rect.height) * 100).toFixed(1);
        el.style.setProperty("--tilt-x", `${rx}deg`);
        el.style.setProperty("--tilt-y", `${ry}deg`);
        el.style.setProperty("--sheen-x", `${sx}%`);
        el.style.setProperty("--sheen-y", `${sy}%`);
      });
    },
    [maxTiltDeg]
  );

  const onPointerLeave = useCallback((e: ReactPointerEvent<T>) => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    rectRef.current = null;
    const el = e.currentTarget || elRef.current;
    if (!el) return;
    el.style.setProperty("--tilt-x", "0deg");
    el.style.setProperty("--tilt-y", "0deg");
    el.style.setProperty("--sheen-x", "50%");
    el.style.setProperty("--sheen-y", "25%");
  }, []);

  return { onPointerEnter, onPointerMove, onPointerLeave };
}

/**
 * Subtle magnetic cursor displacement (<= 3px) for fine-pointer controls.
 * Caches rect on pointerenter to prevent layout thrashing.
 */
export function useMagneticHover<T extends HTMLElement>(strength = 3) {
  const rafRef = useRef<number | null>(null);
  const rectRef = useRef<{ left: number; top: number; width: number; height: number } | null>(null);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const onPointerEnter = useCallback((e: ReactPointerEvent<T>) => {
    if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
    if (!isFinePointer() || prefersReducedMotion()) return;
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      rectRef.current = { left: r.left, top: r.top, width: r.width, height: r.height };
    }
  }, []);

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<T>) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      if (!isFinePointer() || prefersReducedMotion()) return;
      const el = e.currentTarget;
      const clientX = e.clientX;
      const clientY = e.clientY;
      if (rafRef.current !== null) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = null;
        const rect = rectRef.current || el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = Math.max(-1, Math.min(1, ((clientX - rect.left) / rect.width) * 2 - 1));
        const ny = Math.max(-1, Math.min(1, ((clientY - rect.top) / rect.height) * 2 - 1));
        el.style.setProperty("--mag-x", `${(nx * strength).toFixed(2)}px`);
        el.style.setProperty("--mag-y", `${(ny * strength).toFixed(2)}px`);
      });
    },
    [strength]
  );

  const onPointerLeave = useCallback((e: ReactPointerEvent<T>) => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    rectRef.current = null;
    const el = e.currentTarget;
    el.style.setProperty("--mag-x", "0px");
    el.style.setProperty("--mag-y", "0px");
  }, []);

  return { onPointerEnter, onPointerMove, onPointerLeave };
}

/**
 * 1:1 touch drag-to-dismiss bottom sheet gesture controller (.interactiveSpring).
 * Applies logarithmic upward rubber-band resistance and velocity-aware spring settle.
 */
export function useSpringSheetDismiss<T extends HTMLElement>(
  onClose: () => void,
  dismissThresholdPx = 100
) {
  const sheetRef = useRef<T | null>(null);
  const dragRef = useRef<{
    active: boolean;
    startY: number;
    lastY: number;
    lastTime: number;
    velocityY: number;
    dy: number;
  }>({ active: false, startY: 0, lastY: 0, lastTime: 0, velocityY: 0, dy: 0 });

  const onTouchStart = useCallback((e: ReactTouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1 || prefersReducedMotion()) return;
    const sheet = sheetRef.current;
    if (!sheet) return;
    const now = performance.now();
    const y = e.touches[0].clientY;
    dragRef.current = {
      active: true,
      startY: y,
      lastY: y,
      lastTime: now,
      velocityY: 0,
      dy: 0,
    };
    sheet.style.transition = "none";
  }, []);

  const onTouchMove = useCallback((e: ReactTouchEvent<HTMLElement>) => {
    const state = dragRef.current;
    if (!state.active || e.touches.length !== 1) return;
    const sheet = sheetRef.current;
    if (!sheet) return;
    const y = e.touches[0].clientY;
    const now = performance.now();
    const dt = Math.max(1, now - state.lastTime);
    state.velocityY = (y - state.lastY) / dt;
    state.lastY = y;
    state.lastTime = now;
    const rawDy = y - state.startY;
    const appliedDy = rawDy >= 0 ? rawDy : -Math.log1p(Math.abs(rawDy)) * 8;
    state.dy = rawDy;
    sheet.style.transform = `translate3d(0, ${appliedDy.toFixed(1)}px, 0)`;
  }, []);

  const onTouchEnd = useCallback(() => {
    const state = dragRef.current;
    if (!state.active) return;
    state.active = false;
    const sheet = sheetRef.current;
    if (!sheet) return;

    const shouldDismiss = state.dy > dismissThresholdPx || (state.dy > 44 && state.velocityY > 0.6);
    if (shouldDismiss) {
      sheet.style.transition = "transform 220ms cubic-bezier(0.32, 0.72, 0, 1), opacity 200ms ease";
      sheet.style.transform = "translate3d(0, 100%, 0)";
      sheet.style.opacity = "0";
      window.setTimeout(() => {
        onClose();
        if (sheetRef.current) {
          sheetRef.current.style.transition = "";
          sheetRef.current.style.transform = "";
          sheetRef.current.style.opacity = "";
        }
      }, 200);
    } else {
      sheet.style.transition = "transform 320ms cubic-bezier(0.22, 1.12, 0.36, 1)";
      sheet.style.transform = "translate3d(0, 0, 0)";
      window.setTimeout(() => {
        if (sheetRef.current) {
          sheetRef.current.style.transition = "";
          sheetRef.current.style.transform = "";
        }
      }, 340);
    }
  }, [dismissThresholdPx, onClose]);

  return {
    sheetRef,
    dragHandlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel: onTouchEnd,
    },
  };
}
