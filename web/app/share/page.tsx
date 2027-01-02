"use client";

import React, { useEffect, useState } from "react";
import { withBasePath } from "@/lib/apiClient";
import { parseMovieShareFromSearch, savePendingSharedMovie } from "@/lib/movieShareLink";
import { extractAndValidateSharePayload } from "@/lib/shareMatcher";

const INCOMING_SHARE_KEY = "ht_incoming_share_v1";

/**
 * Lightweight Web Share Target receiver (`/share/`).
 *
 * Reads incoming GET query params (`title`, `text`, `url`, or CineQ `movie`/`rec`),
 * extracts URLs from `text` (Android Share quirk), validates against the strict social/OTT/CineQ
 * allowlist, stores the payload in sessionStorage, and hands off immediately to the main CineQ shell.
 */
export default function ShareTargetPage() {
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const directRec = parseMovieShareFromSearch(window.location.search);
    if (directRec) {
      savePendingSharedMovie(directRec);
      window.location.replace(withBasePath("/"));
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const raw = {
      title: params.get("title") || "",
      text: params.get("text") || "",
      url: params.get("url") || "",
    };

    // If a CineQ share URL was pasted/shared via text or url, unwrap it directly in 0ms
    const embeddedRec =
      parseMovieShareFromSearch(raw.url) || parseMovieShareFromSearch(raw.text);
    if (embeddedRec) {
      savePendingSharedMovie(embeddedRec);
      window.location.replace(withBasePath("/"));
      return;
    }

    const validated = extractAndValidateSharePayload(raw);
    if (!validated.ok) {
      setErrorMsg(validated.error || "Unsupported share payload.");
      return;
    }

    try {
      window.sessionStorage.setItem(INCOMING_SHARE_KEY, JSON.stringify(raw));
    } catch {
      // ignore sessionStorage quota failures
    }
    window.location.replace(withBasePath("/?incomingShare=1"));
  }, []);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#141414] px-6 text-center text-[#FFFFFF]">
      <div className="w-full max-w-md rounded-2xl border border-[#FFFFFF]/15 bg-[#181818] p-6">
        <h1 className="text-base font-bold">
          {errorMsg ? "Could Not Import Shared Link" : "Opening in CineQ…"}
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-[#B3B3B3]">
          {errorMsg || "Matching your shared link against the movie catalog and updating My List."}
        </p>
        <a
          href={withBasePath("/")}
          className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#E6B84C] px-5 text-xs font-semibold text-[#09090B] hover:bg-[#F2CA63]"
        >
          Return to CineQ
        </a>
      </div>
    </main>
  );
}
