"use client";

import React, { useEffect } from "react";
import { withBasePath } from "@/lib/apiClient";
import {
  parseMovieShareFromSearch,
  savePendingSharedMovie,
} from "@/lib/movieShareLink";

export default function ShareMovieClientHandoff() {
  useEffect(() => {
    const rec = parseMovieShareFromSearch(window.location.search);
    if (rec) {
      savePendingSharedMovie(rec);
    }
    const target = withBasePath(window.location.search ? `/${window.location.search}` : "/");
    window.location.replace(target);
  }, []);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#09090B] px-6 text-center text-white">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-white/[0.06] p-6 backdrop-blur-xl">
        <h1 className="text-[20px] font-semibold">Opening Shared Movie…</h1>
        <p className="mt-2 text-[13px] text-[#B3B3B3]">
          Loading movie details and OTT availability on CineQ.
        </p>
        <a
          href={withBasePath("/")}
          className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#E6B84C] px-6 text-[16px] font-medium text-[#09090B] hover:bg-[#F2CA63]"
        >
          Open CineQ
        </a>
      </div>
    </main>
  );
}
