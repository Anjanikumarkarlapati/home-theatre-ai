import type { Metadata } from "next";
import React, { Suspense } from "react";
import HomePage from "@/app/page";

export const metadata: Metadata = {
  title: "Search Movies & Actor Filmographies · CineQ",
  description:
    "Typo-tolerant movie search, mood discovery, and complete actor filmographies grouped by genre on CineQ.",
  openGraph: {
    title: "Search Movies & Actor Filmographies · CineQ",
    description:
      "Typo-tolerant movie search, mood discovery, and complete actor filmographies grouped by genre on CineQ.",
  },
};

export default function SearchRoutePage() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-[#09090B]" />}>
      <HomePage />
    </Suspense>
  );
}
