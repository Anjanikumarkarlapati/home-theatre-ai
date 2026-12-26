/**
 * Pure state transition for a resolved social share.
 * Keeps the popular "paste link -> My List" flow testable without React:
 * - add_external: persists TMDB movie metadata in customItems + watchlist
 * - add_catalog: adds the verified catalog movie id to watchlist
 * - confirm: leaves profile untouched (UI opens confirmation modal)
 * - pending: writes metadata-only Pending Share Inbox entry
 */

import { externalMovieFromCanonical } from "./externalMovies";
import {
  addPendingShare,
  ensureWatchlistContains,
  upsertCustomMovieItem,
} from "./profileStore";
import type {
  ShareMatchResolution,
  ShareOutcome,
  ValidatedSharePayload,
} from "./shareMatcher";
import type { Movie, Profile } from "./types";

export type AppliedShareOutcome =
  | {
      kind: "added";
      profile: Profile;
      movie: Movie;
      confidence: number;
      source: "catalog" | "tmdb";
      alreadyInWatchlist: boolean;
    }
  | { kind: "confirm"; profile: Profile; resolution: ShareMatchResolution }
  | { kind: "pending"; profile: Profile; candidateTitle?: string; note?: string }
  | { kind: "reject"; profile: Profile; error: string };

export interface ApplyShareDecisionOptions {
  noteText?: string;
  serverNote?: string;
  serverReason?: string;
  nowMs?: number;
}

export function applyShareDecision(
  profile: Profile,
  outcome: ShareOutcome,
  validated: ValidatedSharePayload,
  options: ApplyShareDecisionOptions = {}
): AppliedShareOutcome {
  const nowMs = options.nowMs ?? Date.now();
  const noteText = (options.noteText || "").trim();

  if (outcome.action === "reject") {
    return { kind: "reject", profile, error: outcome.error };
  }

  if (outcome.action === "confirm") {
    return { kind: "confirm", profile, resolution: outcome.resolution };
  }

  if (outcome.action === "add_external") {
    const { item, movie } = externalMovieFromCanonical(outcome.canonical, validated.url, nowMs);
    const withCustom = upsertCustomMovieItem(profile, item);
    const { profile: updated, added } = ensureWatchlistContains(withCustom, movie.id, nowMs, {
      source: "social_share_tmdb",
      platform: validated.sourcePlatform,
      host: validated.sourceHost,
      url: validated.url,
      title: movie.title,
      year: movie.year,
    });
    return {
      kind: "added",
      profile: updated,
      movie,
      confidence: outcome.canonical.matchConfidence,
      source: "tmdb",
      alreadyInWatchlist: !added,
    };
  }

  if (outcome.action === "add_catalog") {
    const { profile: updated, added } = ensureWatchlistContains(profile, outcome.movie.id, nowMs, {
      source: "social_share",
      platform: validated.sourcePlatform,
      host: validated.sourceHost,
      url: validated.url,
    });
    return {
      kind: "added",
      profile: updated,
      movie: outcome.movie,
      confidence: outcome.candidate.confidence,
      source: "catalog",
      alreadyInWatchlist: !added,
    };
  }

  // pending
  const note =
    noteText ||
    options.serverNote ||
    options.serverReason ||
    undefined;
  const updatedPending = addPendingShare(
    profile,
    {
      url: validated.url,
      sourceHost: validated.sourceHost,
      rawText: validated.rawText || undefined,
      title: validated.title || undefined,
      extractedCandidate: outcome.candidateTitle || undefined,
      note,
    },
    nowMs
  );
  return {
    kind: "pending",
    profile: updatedPending,
    candidateTitle: outcome.candidateTitle,
    note,
  };
}
