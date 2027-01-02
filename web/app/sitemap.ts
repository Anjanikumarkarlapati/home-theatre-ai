import type { MetadataRoute } from "next";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = (
    process.env.NEXT_PUBLIC_VERCEL_API_URL || "https://home-theatre-ai.vercel.app"
  ).replace(/\/+$/, "");

  return [
    {
      url: `${baseUrl}/`,
      changeFrequency: "daily",
      priority: 1.0,
    },
    {
      url: `${baseUrl}/search/`,
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: `${baseUrl}/similar/`,
      changeFrequency: "daily",
      priority: 0.9,
    },
    {
      url: `${baseUrl}/list/`,
      changeFrequency: "daily",
      priority: 0.8,
    },
    {
      url: `${baseUrl}/share/`,
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/remote/`,
      changeFrequency: "weekly",
      priority: 0.6,
    },
  ];
}
