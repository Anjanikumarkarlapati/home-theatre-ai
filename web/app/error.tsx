"use client";

import React from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="ht-gate-canvas flex min-h-screen flex-col items-center justify-center px-6 text-center text-[#FFFFFF]">
      <h1 className="text-3xl font-bold tracking-tight">Something went wrong</h1>
      <p className="mt-3 max-w-md text-[15px] leading-relaxed text-[#B3B3B3]">
        {error?.message || "Home Theatre AI encountered an unexpected error."}
      </p>
      <button
        type="button"
        onClick={() => reset()}
        className="mt-6 min-h-[48px] rounded-xl bg-[#E50914] px-6 text-sm font-semibold text-[#FFFFFF] transition-colors hover:bg-[#F40612]"
      >
        Try again
      </button>
    </main>
  );
}
