/**
 * Canonical entity deduplication for dubbed vs. original releases.
 *
 * Parity with `recommender.py::canonical_entity_id` & `dedupe_canonical_entities`:
 * - Strips parenthetical/bracketed dub & language qualifiers ("(Hindi)", "[Telugu Dub]", etc.)
 * - Normalizes punctuation and whitespace
 * - Preserves release year so distinct remakes (e.g., "Don" 2006 vs. "Don" 2022) NEVER collapse
 * - Aggregates available `audio_langs` onto the surviving canonical card
 */

import type { Movie } from "./types";

const DUB_QUALIFIER_RE =
  /\s*[\(\[]\s*(?:hindi|telugu|tamil|malayalam|kannada|english|dubbed|dub|hindi\s+dub(?:bed)?|telugu\s+dub(?:bed)?|tamil\s+dub(?:bed)?|malayalam\s+dub(?:bed)?|kannada\s+dub(?:bed)?|english\s+dub(?:bed)?)\s*[\)\]]/gi;

const TRAILING_DUB_RE =
  /\s*[-–:]\s*(?:hindi|telugu|tamil|malayalam|kannada|english)\s*(?:dub(?:bed)?|version)\s*$/i;

export function normalizeCanonicalTitle(title: string): string {
  return (title || "")
    .replace(DUB_QUALIFIER_RE, " ")
    .replace(TRAILING_DUB_RE, " ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function canonicalEntityId(movie: Pick<Movie, "title" | "original_title" | "year" | "entity_id">): string {
  if (typeof movie.entity_id === "string" && movie.entity_id.trim().length > 0) {
    return movie.entity_id.trim().toLowerCase();
  }
  const baseTitle = normalizeCanonicalTitle(movie.title || movie.original_title || "");
  const yearNum = parseInt(String(movie.year || "").slice(0, 4), 10);
  const yearPart = Number.isFinite(yearNum) && yearNum >= 1900 ? String(yearNum) : "0000";
  return `${baseTitle}::${yearPart}`;
}

export function dedupeCanonicalEntities(
  movies: Movie[],
  preferredLang?: string | null
): Movie[] {
  const pref = (preferredLang || "").trim().toLowerCase();
  const groups = new Map<string, Movie[]>();
  const order: string[] = [];

  for (const mv of movies) {
    const eid = canonicalEntityId(mv);
    if (!groups.has(eid)) {
      groups.set(eid, []);
      order.push(eid);
    }
    groups.get(eid)!.push(mv);
  }

  const out: Movie[] = [];
  for (const eid of order) {
    const bucket = groups.get(eid)!;
    const langs = new Set<string>();
    for (const item of bucket) {
      if (item.lang_code) langs.add(item.lang_code.toLowerCase());
      if (Array.isArray(item.audio_langs)) {
        for (const l of item.audio_langs) {
          if (l) langs.add(String(l).toLowerCase());
        }
      }
    }

    // Choose winning canonical entry: prefer non-dub, then preferred language, then highest bayesian_quality
    const sorted = [...bucket].sort((a, b) => {
      const aDub = a.is_dub ? 1 : 0;
      const bDub = b.is_dub ? 1 : 0;
      if (aDub !== bDub) return aDub - bDub;

      if (pref) {
        const aPref = (a.lang_code || "").toLowerCase() === pref ? 1 : 0;
        const bPref = (b.lang_code || "").toLowerCase() === pref ? 1 : 0;
        if (aPref !== bPref) return bPref - aPref;
      }

      const qDiff = (b.bayesian_quality || 0) - (a.bayesian_quality || 0);
      if (Math.abs(qDiff) > 1e-6) return qDiff;
      return a.id - b.id;
    });

    const winner = sorted[0];
    out.push({
      ...winner,
      entity_id: eid,
      audio_langs: Array.from(langs).sort(),
    });
  }

  return out;
}
