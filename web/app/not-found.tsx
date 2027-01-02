import React from "react";
import { withBasePath } from "@/lib/apiClient";

export default function NotFound() {
  return (
    <main className="ht-gate-canvas flex min-h-screen flex-col items-center justify-center px-6 text-center text-white">
      <div className="max-w-md rounded-2xl border border-white/12 bg-[#181818] p-8 shadow-2xl">
        <p className="ht-tabular text-xs font-semibold uppercase tracking-[0.18em] text-[#E6B84C]">
          404
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-[-0.02em] text-white">
          Page not found
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#B3B3B3]">
          That link doesn&rsquo;t exist on CineQ. Head back to your library and rails.
        </p>
        <a
          href={withBasePath("/")}
          className="mt-6 inline-flex min-h-[46px] items-center justify-center rounded-xl bg-[#E6B84C] px-6 text-sm font-semibold text-[#09090B] transition-colors hover:bg-[#F2CA63]"
        >
          Back to CineQ
        </a>
      </div>
    </main>
  );
}
