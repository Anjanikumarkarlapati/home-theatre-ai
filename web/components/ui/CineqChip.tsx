"use client";

import React from "react";

export interface CineqChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  active?: boolean;
  shortcutKey?: string | number;
  count?: number;
  accentDotColor?: string;
}

/**
 * Unified interactive Filter / Language / OTT / Mood Theatre <Chip /> primitive.
 * - Pill-shaped interactive button (9999px radius) strictly for clickable filters.
 * - Inactive: subtle dark obsidian container + muted stone label.
 * - Active: Champagne Gold border + warm tinted fill + crisp ivory/gold label.
 * - Optional monospace keycap badge (1–4) for Laptop/TV Mood Theatre shortcuts.
 */
export function CineqChip({
  active = false,
  shortcutKey,
  count,
  accentDotColor,
  className = "",
  type = "button",
  children,
  ...rest
}: CineqChipProps) {
  return (
    <button
      type={type}
      aria-pressed={active}
      data-chip-active={active ? "true" : "false"}
      className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-4 text-xs font-semibold transition-all duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E6B84C] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090B] sm:min-h-[38px] ${
        active
          ? "border-[#E6B84C] bg-[#E6B84C]/18 text-[#F2CA63] shadow-[0_0_0_1px_rgba(230,184,76,0.22)]"
          : "border-white/12 bg-[#131317] text-[#A6A29A] hover:border-[#E6B84C]/40 hover:bg-[#1D1D23] hover:text-[#F5F2EB]"
      } ${className}`.trim()}
      {...rest}
    >
      {shortcutKey !== undefined && (
        <kbd
          aria-hidden="true"
          className={`ht-tabular hidden h-5 min-w-[20px] items-center justify-center rounded-md border px-1 text-[11px] font-bold leading-none md:inline-flex ${
            active
              ? "border-[#E6B84C]/70 bg-[#E6B84C] text-[#09090B]"
              : "border-white/16 bg-white/[0.06] text-[#C2BEB6]"
          }`}
        >
          {shortcutKey}
        </kbd>
      )}
      {accentDotColor && (
        <span
          aria-hidden="true"
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: accentDotColor }}
        />
      )}
      <span>{children}</span>
      {count !== undefined && count > 0 && (
        <span
          className={`ht-tabular text-[11px] ${
            active ? "text-[#F5F2EB]" : "text-[#8E8A82]"
          }`}
        >
          {count}
        </span>
      )}
    </button>
  );
}

export { CineqChip as Chip };
