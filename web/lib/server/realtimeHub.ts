/**
 * Lightweight Real-Time Sync & TV Pairing Notification Hub.
 *
 * Bridges:
 * 1. Instant same-instance SSE push via EventEmitter (<50ms latency for TV QR approval & profile deltas).
 * 2. Cross-instance distributed revision tracking via `distributedStore` (Upstash Redis -> Neon -> L1)
 *    so serverless deployments detect profile changes & remote commands across cold starts.
 */

import { EventEmitter } from "node:events";
import { distributedGetJson, distributedPutJson } from "./distributedStore";

export interface ProfileRevSignal {
  profileId: string;
  syncRev: number;
  updatedAt: number;
  sourceDevice?: string;
}

export interface TvPairSignal {
  code: string;
  status: "approved" | "expired";
  ts: number;
}

export interface RemoteRelayCommand {
  command_id: string;
  code: string;
  type: "voice_query" | "share_link";
  query: string;
  share_url?: string;
  ts: number;
  source: "remote" | "agentphone";
}

const REV_TTL_MS = 24 * 60 * 60 * 1000;
const RELAY_TTL_MS = 5 * 60 * 1000;
const MAX_QUEUED_COMMANDS = 20;

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

function revKey(profileId: string): string {
  return `sync_rev:${profileId.toLowerCase().slice(0, 120)}`;
}

function relayKey(code: string): string {
  return `remote_relay:${code.trim().toUpperCase().slice(0, 8)}`;
}

export async function bumpProfileSyncRev(
  profileId: string,
  opts?: { sourceDevice?: string; explicitRev?: number }
): Promise<ProfileRevSignal> {
  const existing = await distributedGetJson<ProfileRevSignal>(revKey(profileId));
  const nextRev =
    typeof opts?.explicitRev === "number" && opts.explicitRev > (existing?.syncRev ?? 0)
      ? opts.explicitRev
      : (existing?.syncRev ?? 0) + 1;
  const signal: ProfileRevSignal = {
    profileId,
    syncRev: nextRev,
    updatedAt: Date.now(),
    ...(opts?.sourceDevice ? { sourceDevice: opts.sourceDevice.slice(0, 64) } : {}),
  };
  await distributedPutJson(revKey(profileId), signal, REV_TTL_MS);
  emitter.emit(`rev:${profileId.toLowerCase()}`, signal);
  return signal;
}

export async function readProfileSyncRev(profileId: string): Promise<ProfileRevSignal> {
  const existing = await distributedGetJson<ProfileRevSignal>(revKey(profileId));
  if (existing && typeof existing.syncRev === "number") {
    return existing;
  }
  return { profileId, syncRev: 0, updatedAt: 0 };
}

export function subscribeProfileRev(
  profileId: string,
  listener: (signal: ProfileRevSignal) => void
): () => void {
  const channel = `rev:${profileId.toLowerCase()}`;
  emitter.on(channel, listener);
  return () => {
    emitter.off(channel, listener);
  };
}

export function publishTvPairSignal(code: string, status: "approved" | "expired"): void {
  const clean = code.trim().toUpperCase();
  const signal: TvPairSignal = { code: clean, status, ts: Date.now() };
  emitter.emit(`tvpair:${clean}`, signal);
}

export function subscribeTvPairSignal(
  code: string,
  listener: (signal: TvPairSignal) => void
): () => void {
  const channel = `tvpair:${code.trim().toUpperCase()}`;
  emitter.on(channel, listener);
  return () => {
    emitter.off(channel, listener);
  };
}

export async function enqueueRemoteRelayCommand(cmd: RemoteRelayCommand): Promise<void> {
  const key = relayKey(cmd.code);
  const existing = (await distributedGetJson<RemoteRelayCommand[]>(key)) ?? [];
  const deduped = existing.filter((c) => c.command_id !== cmd.command_id);
  deduped.push(cmd);
  const trimmed = deduped.slice(-MAX_QUEUED_COMMANDS);
  await distributedPutJson(key, trimmed, RELAY_TTL_MS);
  emitter.emit(`relay:${cmd.code.trim().toUpperCase()}`, cmd);
}

export async function drainRemoteRelayCommands(
  code: string,
  sinceTs = 0
): Promise<RemoteRelayCommand[]> {
  const key = relayKey(code);
  const existing = (await distributedGetJson<RemoteRelayCommand[]>(key)) ?? [];
  if (existing.length === 0) return [];
  const matching = existing.filter((c) => c.ts > sinceTs);
  return matching;
}
