import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
  const prefix = basePath ? `${basePath}` : "";

  return {
    id: `${prefix}/`,
    name: "Home Theatre AI",
    short_name: "HomeTheatre",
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
  } as MetadataRoute.Manifest & {
    share_target: {
      action: string;
      method: "GET";
      params: { title: string; text: string; url: string };
    };
  };
}
