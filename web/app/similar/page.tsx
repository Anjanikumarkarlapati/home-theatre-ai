import type { Metadata } from "next";
import React, { Suspense } from "react";
import HomePage from "@/app/page";

export const metadata: Metadata = {
  title: "Similar Movies · 8-Mode Pure Cinema Match · CineQ",
  description:
    "Find movies closely matching any title across 8 pure cinema modes: All Dimensions, Genre & Theme, Cast, Director, Story & Plot, Mood, Hidden Gems, and Franchise.",
  openGraph: {
    title: "Similar Movies · 8-Mode Pure Cinema Match · CineQ",
    description:
      "Find movies closely matching any title across 8 pure cinema modes on CineQ.",
  },
};

export default function SimilarRoutePage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#09090B]" />}>
      <HomePage />
    </Suspense>
  );
}
