"use client";

import React from "react";
import { getOttMeta, normalizeOttKey } from "@/lib/ottPlatforms";

interface OttLogoProps {
  platform: string;
  size?: number;
  className?: string;
}

/**
 * Crisp inline SVG brand emblems for all supported OTT platforms.
 * Zero external image fetches, zero layout shift, crisp at 14px–32px across TV, Desktop, and Mobile.
 */
export function OttLogo({ platform, size = 18, className = "" }: OttLogoProps) {
  const key = normalizeOttKey(platform);
  const meta = getOttMeta(platform);
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    "aria-hidden": true as const,
    className: `shrink-0 ${className}`,
  };

  switch (key) {
    case "netflix":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#180406" />
          <path d="M7 4.5h3.1v15H7v-15Z" fill="#B20710" />
          <path d="M13.9 4.5H17v15h-3.1v-15Z" fill="#B20710" />
          <path d="M7 4.5h3.2L17 19.5h-3.2L7 4.5Z" fill="#E50914" />
        </svg>
      );

    case "prime":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#061D29" />
          <text
            x="12"
            y="12.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="7.4"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            prime
          </text>
          <path
            d="M5.5 15.8c3.7 2.4 9.1 2.4 12.6-.2"
            stroke="#00A8E1"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <path
            d="M16.4 14.9l2.4.5-.7 2.2"
            stroke="#00A8E1"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "jiohotstar":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#0B1B3A" />
          <path
            d="M12 4.2 13.8 9.6 19.4 10.2 15 13.6 16.4 19.2 12 16 7.6 19.2 9 13.6 4.6 10.2 10.2 9.6 12 4.2Z"
            fill="#3B82F6"
          />
          <circle cx="12" cy="12" r="2.2" fill="#93C5FD" />
        </svg>
      );

    case "aha":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#FF6B00" />
          <text
            x="12"
            y="15.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.8"
            fontWeight="900"
            letterSpacing="-0.4"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            aha
          </text>
        </svg>
      );

    case "zee5":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#1C0E2B" />
          <circle cx="12" cy="12" r="8.2" stroke="#A855F7" strokeWidth="1.8" strokeDasharray="38 10" />
          <text
            x="12"
            y="15.2"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.2"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            Z5
          </text>
        </svg>
      );

    case "sonyliv":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#091D2B" />
          <rect x="2.5" y="2.5" width="19" height="19" rx="4" stroke="#38BDF8" strokeWidth="1.4" />
          <text
            x="12"
            y="15"
            textAnchor="middle"
            fill="#38BDF8"
            fontSize="8.6"
            fontWeight="900"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            LIV
          </text>
        </svg>
      );

    case "sunnxt":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#2A1B06" />
          <circle cx="12" cy="12" r="4.5" fill="#F5A623" />
          <path
            d="M12 3.8v2.2M12 18v2.2M3.8 12H6M18 12h2.2M6.2 6.2l1.6 1.6M16.2 16.2l1.6 1.6M17.8 6.2l-1.6 1.6M7.8 16.2l-1.6 1.6"
            stroke="#F5A623"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case "appletv":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#181818" />
          <rect x="2" y="2" width="20" height="20" rx="4" stroke="#FFFFFF" strokeOpacity="0.3" strokeWidth="1.2" />
          <text
            x="12"
            y="15.3"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="9.5"
            fontWeight="700"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            tv+
          </text>
        </svg>
      );

    case "lionsgate":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#241D07" />
          <path d="M8.5 7.2 17.5 12 8.5 16.8V7.2Z" fill="#E8B923" />
        </svg>
      );

    case "mubi":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#0B1938" />
          <circle cx="7.5" cy="9" r="1.9" fill="#FFFFFF" />
          <circle cx="12" cy="9" r="1.9" fill="#FFFFFF" />
          <circle cx="16.5" cy="9" r="1.9" fill="#3B82F6" />
          <circle cx="7.5" cy="15" r="1.9" fill="#FFFFFF" />
          <circle cx="12" cy="15" r="1.9" fill="#FFFFFF" />
          <circle cx="16.5" cy="15" r="1.9" fill="#FFFFFF" />
        </svg>
      );

    case "vimovies":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#290A0F" />
          <text
            x="11.2"
            y="15.5"
            textAnchor="middle"
            fill="#EE2737"
            fontSize="10"
            fontWeight="900"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            Vi
          </text>
          <circle cx="17.8" cy="14.5" r="1.7" fill="#F5A623" />
        </svg>
      );

    case "etvwin":
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#290B0B" />
          <text
            x="12"
            y="15"
            textAnchor="middle"
            fill="#EF4444"
            fontSize="7.4"
            fontWeight="900"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            ETV
          </text>
        </svg>
      );

    case "youtube":
      return (
        <svg {...common}>
          <rect x="1.5" y="4.5" width="21" height="15" rx="4.2" fill="#FF1E1E" />
          <path d="M10 9.1 15.6 12 10 14.9V9.1Z" fill="#FFFFFF" />
        </svg>
      );

    default: {
      const initial = (platform || "O").trim().charAt(0).toUpperCase();
      return (
        <svg {...common}>
          <rect width="24" height="24" rx="5" fill="#232323" />
          <text
            x="12"
            y="15.5"
            textAnchor="middle"
            fill={meta?.brandColor || "#E50914"}
            fontSize="10.5"
            fontWeight="800"
            fontFamily="ui-sans-serif, system-ui, sans-serif"
          >
            {initial}
          </text>
        </svg>
      );
    }
  }
}
