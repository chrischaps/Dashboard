import type { GithubQuota, SignalEvent, SourceName, SourceProblem } from '@signal/shared';
import type { Store } from '../store/store.js';

/**
 * What a collector gets: a way to publish, and a read of what the store already holds so it
 * can skip events that change nothing. It never touches SQLite directly.
 */
export interface CollectorContext {
  /** Applies events in one transaction and streams them to every client. */
  publish(...events: SignalEvent[]): void;
  /** The store's current picture, e.g. to diff a fresh scan against. */
  snapshot: Store['snapshot'];
  /**
   * How a read went (#31), for a collector that feeds the screen: `ok()` after a good read,
   * `fail()` with what's wrong and the fix. `everyMs` is how often it reads when well.
   */
  health(source: SourceName, everyMs: number): SourceReporter;
  /** A reading of GitHub's hourly budget (#181), for the Field's meter. */
  quota(reading: GithubQuota): void;
}

export interface SourceReporter {
  ok(): void;
  fail(problem: SourceProblem): void;
}

/**
 * A source of events (DESIGN.md §6): the project registry, git, GitHub, sessions, the Vault.
 * `start` begins its work and returns how to stop it.
 */
export interface Collector {
  name: string;
  start(ctx: CollectorContext): Stop | Promise<Stop>;
}

export type Stop = () => void | Promise<void>;

export function contextFor(store: Store, name: string): CollectorContext {
  return {
    publish: (...events) => {
      try {
        store.publishAll(events);
      } catch (err) {
        console.error(`collector ${name}: publish failed`, err);
      }
    },
    snapshot: () => store.snapshot(),
    health: (source, everyMs) => ({
      ok: () => store.reportSource(source, everyMs, null),
      fail: (problem) => store.reportSource(source, everyMs, problem),
    }),
    quota: (reading) => {
      try {
        store.reportQuota(reading);
      } catch (err) {
        console.error(`collector ${name}: quota failed`, err);
      }
    },
  };
}

/** Starts every collector against the store. Returns one function that stops them all. */
export async function startCollectors(store: Store, collectors: Collector[]): Promise<Stop> {
  const stops = await Promise.all(collectors.map((c) => c.start(contextFor(store, c.name))));
  return async () => {
    await Promise.all(stops.map((stop) => stop()));
  };
}
