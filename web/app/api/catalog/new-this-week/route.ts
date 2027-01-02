import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { filterNewThisWeekMovies, istTodayIso } from "@/lib/newThisWeek";
import { API_VERSION, resolveRequestId } from "@/lib/server/cors";
import type { CatalogMeta, Movie } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DATA_DIR = path.join(process.cwd(), "public", "data");

interface CachedCatalogSnapshot {
  signature: string;
  meta: CatalogMeta;
  combinedMovies: Movie[];
}

let cachedSnapshot: CachedCatalogSnapshot | null = null;

async function fileMtimeSignature(filename: string): Promise<string> {
  try {
    const info = await stat(path.join(DATA_DIR, filename));
    return `${filename}:${info.mtimeMs}:${info.size}`;
  } catch {
    return `${filename}:missing`;
  }
}

async function readJsonFile<T>(filename: string): Promise<T> {
  const fullPath = path.join(DATA_DIR, filename);
  const raw = await readFile(fullPath, "utf-8");
  return JSON.parse(raw) as T;
}

async function loadCachedCatalogSnapshot(): Promise<{ meta: CatalogMeta; combinedMovies: Movie[]; cacheHit: boolean }> {
  const sigParts = await Promise.all([
    fileMtimeSignature("meta.json"),
    fileMtimeSignature("catalog-te.json"),
    fileMtimeSignature("catalog-dubs.json"),
  ]);
  const signature = sigParts.join("|");
  if (cachedSnapshot && cachedSnapshot.signature === signature) {
    return {
      meta: cachedSnapshot.meta,
      combinedMovies: cachedSnapshot.combinedMovies,
      cacheHit: true,
    };
  }

  const [meta, teMovies, dubMovies] = await Promise.all([
    readJsonFile<CatalogMeta>("meta.json"),
    readJsonFile<Movie[]>("catalog-te.json"),
    readJsonFile<Movie[]>("catalog-dubs.json").catch(() => [] as Movie[]),
  ]);

  const byId = new Map<number, Movie>();
  for (const m of [...teMovies, ...dubMovies]) {
    if (!byId.has(m.id)) byId.set(m.id, m);
  }
  const combinedMovies = Array.from(byId.values());
  cachedSnapshot = { signature, meta, combinedMovies };
  return { meta, combinedMovies, cacheHit: false };
}

/**
 * Live read-only freshness endpoint for "New This Week · Telugu & Dubbed".
 * Always responds with `Cache-Control: no-store` so monitoring checks, TV WebViews,
 * and clients can inspect daily 12:00 AM IST freshness status accurately.
 */
export async function GET(request?: NextRequest) {
  const headers = {
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Request-Id": resolveRequestId(request),
    "X-API-Version": API_VERSION,
  } as const;

  try {
    const { meta, combinedMovies, cacheHit } = await loadCachedCatalogSnapshot();
    const todayIst = istTodayIso();

    const result = filterNewThisWeekMovies(combinedMovies, meta, {
      activeLang: "te",
      todayIso: meta.new_this_week_window?.today || meta.build_day || todayIst,
      limit: 30,
    });

    const isFreshToday =
      meta.build_day === todayIst &&
      (meta.new_this_week_window?.today || meta.build_day) === todayIst;

    return NextResponse.json(
      {
        ok: true,
        today_ist: todayIst,
        build_day: meta.build_day,
        is_fresh_today: isFreshToday,
        daily_refresh_at: meta.daily_refresh_at || null,
        daily_refresh_ist: meta.daily_refresh_ist || null,
        new_this_week_window: meta.new_this_week_window || null,
        today_count: result.todayCount,
        this_week_count: result.thisWeekCount,
        telugu_count: result.teluguCount,
        dubbed_count: result.dubbedCount,
        fallback_used: result.fallbackUsed,
        count: result.movies.length,
        items: result.movies.map((m) => ({
          id: m.id,
          title: m.title,
          year: m.year,
          release_date: m.release_date || null,
          ott_first_seen_at: m.ott_first_seen_at || null,
          lang_code: m.lang_code,
          is_dub: Boolean(m.is_dub),
          dub_lang: m.dub_lang || null,
          platforms: m.platforms || [],
          badge: result.badgesById[m.id] || null,
        })),
      },
      { status: 200, headers: { ...headers, "X-Cache": cacheHit ? "HIT" : "MISS" } }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "Unable to load daily New This Week catalog snapshot.",
      },
      { status: 503, headers }
    );
  }
}
