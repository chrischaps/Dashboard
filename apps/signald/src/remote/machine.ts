import { hostname } from 'node:os';
import type { Machine, Peer, PeerCounts, Snapshot } from '@signal/shared';
import { fieldCounts } from '@signal/shared/field/counts';

/**
 * Which Signal this is, from the `peers` list (#248). The list may name this machine too, so the
 * same list can go on every machine: the entry whose name this machine answers to is its label.
 */
export function machineOf(
  remoteHosts: readonly string[],
  peers: readonly Peer[],
  host: string = hostname(),
): Machine {
  const here = (p: Peer) => remoteHosts.includes(p.host);
  const label =
    peers.find(here)?.label ??
    remoteHosts[0]?.split('.')[0] ??
    host.split('.')[0]?.toLowerCase() ??
    'signal';
  return { label, peers: peers.filter((p) => !here(p)) };
}

/** A phone asks every few seconds, and a snapshot reads every table: one read serves them all. */
const FRESH_MS = 3_000;

/** This machine's numbers for another machine's switcher, as its own Field bar counts them. */
export function peerCounts(
  snapshot: () => Snapshot,
  now: () => number = Date.now,
): () => PeerCounts {
  let kept: { at: number; counts: PeerCounts } | null = null;
  return () => {
    if (kept && now() - kept.at < FRESH_MS) return kept.counts;
    const { working, needs } = fieldCounts(snapshot());
    kept = { at: now(), counts: { working, waiting: needs } };
    return kept.counts;
  };
}
