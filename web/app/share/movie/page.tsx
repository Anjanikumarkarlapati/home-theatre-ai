import type { Metadata } from "next";
import { Suspense } from "react";
import {
  buildSharedMovieMetadataSummary,
  parseMovieShareFromSearch,
} from "@/lib/movieShareLink";
import ShareMovieClientHandoff from "./ShareMovieClientHandoff";

const isStaticExport =
  process.env.HT_STATIC_EXPORT === "1" ||
  process.env.NEXT_PUBLIC_STATIC_EXPORT === "1" ||
  Boolean((process.env.NEXT_PUBLIC_BASE_PATH || "").trim());

type ShareMoviePageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

function toSearchString(params: Record<string, string | string[] | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (Array.isArray(v)) {
      if (v[0]) sp.set(k, v[0]);
    } else if (typeof v === "string" && v) {
      sp.set(k, v);
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : "";
}

export async function generateMetadata(props: ShareMoviePageProps): Promise<Metadata> {
  if (isStaticExport || !props.searchParams) {
    return {
      title: "Shared Movie Recommendation",
      description: "Open this shared movie pick on CineQ to view OTT availability and add it to My List.",
    };
  }
  try {
    const resolved = await props.searchParams;
    const rec = parseMovieShareFromSearch(toSearchString(resolved || {}));
    if (!rec) {
      return {
        title: "Shared Movie Recommendation",
        description: "Open this shared movie pick on CineQ to view OTT availability and add it to My List.",
      };
    }
    const summary = buildSharedMovieMetadataSummary(rec, rec.from);
    return {
      title: summary.pageTitle,
      description: summary.ogDescription,
      openGraph: {
        type: "video.movie",
        siteName: "CineQ",
        title: summary.ogTitle,
        description: summary.ogDescription,
        ...(summary.ogImage ? { images: [{ url: summary.ogImage, alt: rec.title }] } : {}),
      },
      twitter: {
        card: "summary_large_image",
        title: summary.ogTitle,
        description: summary.ogDescription,
        ...(summary.ogImage ? { images: [summary.ogImage] } : {}),
      },
    };
  } catch {
    return {
      title: "Shared Movie Recommendation",
      description: "Open this shared movie pick on CineQ to view OTT availability and add it to My List.",
    };
  }
}

export default function ShareMoviePage() {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-[#09090B] px-6 text-center text-white">
          <p className="text-sm text-[#B3B3B3]">Opening shared movie on CineQ…</p>
        </main>
      }
    >
      <ShareMovieClientHandoff />
    </Suspense>
  );
}
