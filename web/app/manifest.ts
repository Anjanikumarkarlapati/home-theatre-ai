import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
  const prefix = basePath ? `${basePath}` : "";

  return {
    id: `${prefix}/`,
    name: "CineQ",
    short_name: "CineQ",
    description:
      "Multi-device Indian OTT discovery across Smart TV, Desktop, Tablet, Mobile, and Phone Mic Remote.",
    start_url: `${prefix}/`,
    scope: `${prefix}/`,
    display: "standalone",
    orientation: "any",
    background_color: "#141414",
    theme_color: "#141414",
    categories: ["entertainment", "movies"],
    icons: [
      {
        src: `${prefix}/pwa-192x192.png`,
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `${prefix}/pwa-512x512.png`,
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: `${prefix}/pwa-maskable-512x512.png`,
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: `${prefix}/logo.svg`,
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any",
      },
    ],
    share_target: {
      action: `${prefix}/share/`,
      method: "GET",
      params: {
        title: "title",
        text: "text",
        url: "url",
      },
    },
    shortcuts: [
      {
        name: "Surprise Me",
        short_name: "Surprise",
        description: "Pick a quality movie matched to your mood",
        url: `${prefix}/?action=surprise`,
        icons: [{ src: `${prefix}/pwa-192x192.png`, sizes: "192x192" }],
      },
      {
        name: "Voice Search",
        short_name: "Search",
        description: "Search by mood, cast, director, or plot",
        url: `${prefix}/?dest=search&voice=1`,
        icons: [{ src: `${prefix}/pwa-192x192.png`, sizes: "192x192" }],
      },
      {
        name: "Share Reel to Watchlist",
        short_name: "Share Reel",
        description: "Send an Instagram or YouTube link to your CineQ Watchlist",
        url: `${prefix}/share/`,
        icons: [{ src: `${prefix}/pwa-192x192.png`, sizes: "192x192" }],
      },
      {
        name: "My Watchlist",
        short_name: "Watchlist",
        description: "Open your saved movies and Continue Watching",
        url: `${prefix}/?dest=list`,
        icons: [{ src: `${prefix}/pwa-192x192.png`, sizes: "192x192" }],
      },
    ],
  } as MetadataRoute.Manifest & {
    share_target: {
      action: string;
      method: "GET";
      params: { title: string; text: string; url: string };
    };
    shortcuts: Array<{
      name: string;
      short_name: string;
      description: string;
      url: string;
      icons?: Array<{ src: string; sizes: string }>;
    }>;
  };
}
