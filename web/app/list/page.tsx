import type { Metadata } from "next";
import React, { Suspense } from "react";
import HomePage from "@/app/page";

export const metadata: Metadata = {
  title: "My List & Shared Links · CineQ",
  description:
    "Your saved watchlist, Continue Watching resume rail, and social link importer on CineQ.",
  openGraph: {
    title: "My List & Shared Links · CineQ",
    description:
      "Your saved watchlist, Continue Watching resume rail, and social link importer on CineQ.",
  },
};

export default function ListRoutePage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#09090B]" />}>
      <HomePage />
    </Suspense>
  );
}
