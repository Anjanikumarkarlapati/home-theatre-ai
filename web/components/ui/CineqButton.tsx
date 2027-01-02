"use client";

import React, { forwardRef } from "react";

export type CineqButtonVariant = "primary" | "glass" | "ghost" | "icon";
export type CineqButtonSize = "sm" | "md" | "lg" | "tv";

export interface CineqButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: CineqButtonVariant;
  size?: CineqButtonSize;
  loading?: boolean;
  loadingLabel?: string;
  confirmed?: boolean;
  leadingIcon?: React.ReactNode;
}

const VARIANT_CLASSES: Record<CineqButtonVariant, string> = {
  primary:
    "bg-[#E6B84C] text-[#09090B] font-bold shadow-[0_10px_28px_rgba(230,184,76,0.28)] hover:bg-[#F2CA63] disabled:opacity-50",
  glass:
    "ht-glass-l3 border border-[#E6B84C]/28 text-[#F5F2EB] font-semibold hover:border-[#E6B84C]/55 hover:bg-[#26262F]/90 disabled:opacity-50",
  ghost:
    "border border-white/12 bg-white/[0.04] text-[#C2BEB6] font-semibold hover:border-[#E6B84C]/40 hover:bg-white/[0.09] hover:text-[#F5F2EB] disabled:opacity-45",
  icon:
    "ht-glass-l2 border border-[#E6B84C]/22 text-[#F5F2EB] hover:border-[#E6B84C]/55 hover:bg-[#1D1D23] disabled:opacity-45",
};

const CONFIRMED_CLASSES =
  "border border-[#E6B84C]/65 bg-[#E6B84C]/18 text-[#F2CA63] font-semibold hover:bg-[#E6B84C]/26";

const SIZE_CLASSES: Record<CineqButtonSize, string> = {
  sm: "min-h-[44px] px-3.5 text-xs rounded-xl sm:min-h-[38px]",
  md: "min-h-[44px] px-5 text-sm rounded-xl md:rounded-lg",
  lg: "min-h-[48px] px-6 text-[15px] rounded-xl md:rounded-lg",
  tv: "min-h-[52px] px-7 text-[17px] rounded-xl",
};

/**
 * Unified CineQ IMAX Prestige <Button /> primitive with explicit Default, Hover,
 * Active (scale 0.98), Focus-Visible (2px Champagne Gold ring + 2px offset),
 * Loading (inline spinner), and Confirmed states.
 */
export const CineqButton = forwardRef<HTMLButtonElement, CineqButtonProps>(function CineqButton(
  {
    variant = "primary",
    size = "md",
    loading = false,
    loadingLabel,
    confirmed = false,
    leadingIcon,
    disabled,
    className = "",
    type = "button",
    children,
    ...rest
  },
  ref
) {
  const isIcon = variant === "icon";
  const baseClass =
    "inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-all duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090B] disabled:pointer-events-none";
  const surfaceClass = confirmed ? CONFIRMED_CLASSES : VARIANT_CLASSES[variant];
  const sizeClass = isIcon
    ? "min-h-[44px] min-w-[44px] rounded-full p-0"
    : SIZE_CLASSES[size];

  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-button-state={loading ? "loading" : confirmed ? "confirmed" : "default"}
      className={`${baseClass} ${surfaceClass} ${sizeClass} ${className}`.trim()}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className={`h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent`}
        />
      ) : (
        leadingIcon
      )}
      <span>{loading && loadingLabel ? loadingLabel : children}</span>
    </button>
  );
});

export { CineqButton as Button };
