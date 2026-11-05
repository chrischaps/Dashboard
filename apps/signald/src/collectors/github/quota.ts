import type { GithubQuota, QuotaBucket } from '@signal/shared';
import type { GhResponse } from './response.js';

/**
 * How far apart two reset times can be and still name the same window. GitHub's two counters
 * (below) reset some seconds apart; a new window resets an hour later.
 */
const SAME_WINDOW_MS = 60_000;

/** One budget's current window, and the number the meter shows for it. */
export interface BucketTrack {
  limit: number;
  resetMs: number;
  /** The highest reading this window. */
  used: number;
}

/**
 * Adds one reading. GitHub keeps two GraphQL counters for one account, and a reading comes from
 * either. Measured on 2026-10-30: GraphQL responses read 4,443, 4,443, 1,395, 4,450 in a row,
 * `gh api rate_limit` read 1,399 every time, and the two reset 14 seconds apart. The high one
 * is what GitHub enforces: 1,399 points 57 minutes in is less than Signal alone spends in that
 * time (about 35 a minute). So a window's number is its highest reading and never falls. A lower
 * reading (the 137 after 423 seen that morning) leaves the meter where it was. A reading of a
 * window already over is dropped; a later reset starts afresh.
 */
export function trackBucket(
  held: BucketTrack | null,
  limit: number,
  used: number,
  resetMs: number,
): BucketTrack {
  if (!held || resetMs > held.resetMs + SAME_WINDOW_MS) return { limit, resetMs, used };
  if (resetMs < held.resetMs - SAME_WINDOW_MS || used <= held.used) return held;
  return { limit, resetMs: held.resetMs, used };
}

/** Signal's own GraphQL spend in one window: the sum of its queries' `rateLimit.cost`. */
export interface SpendTrack {
  resetMs: number;
  points: number;
}

export function addSpend(held: SpendTrack | null, cost: number, resetMs: number): SpendTrack {
  if (!held || resetMs > held.resetMs + SAME_WINDOW_MS) return { resetMs, points: cost };
  if (resetMs < held.resetMs - SAME_WINDOW_MS) return held;
  return { resetMs: held.resetMs, points: held.points + cost };
}

/** What `gh api rate_limit` prints, as far as the meter reads it. */
interface RateLimitBody {
  resources?: Record<string, { limit?: number; used?: number; reset?: number } | undefined>;
}

export interface QuotaTracker {
  /**
   * One of Signal's GraphQL responses: its `X-RateLimit-*` headers are a reading of the GraphQL
   * budget, and its `rateLimit.cost` is what Signal spent on it. A REST probe's (#268), marked
   * `X-RateLimit-Resource: core`, is a reading of the core budget instead.
   */
  observe(res: GhResponse): void;
  /** `gh api rate_limit`'s output, which reads both budgets and costs nothing. */
  observeRateLimit(stdout: string): boolean;
  /** The reading for the meter at `now`; null until something was read. */
  reading(now: Date, pausedUntilMs: number): GithubQuota | null;
}

/** The GitHub quota (#181), as Signal sees it from its own queries and the free read. */
export function quotaTracker(options: { reserve: number; now: () => Date }): QuotaTracker {
  let graphql: BucketTrack | null = null;
  let core: BucketTrack | null = null;
  let spend: SpendTrack | null = null;
  let observedAt: Date | null = null;
  const seen = () => (observedAt = options.now());

  return {
    observe(res) {
      const h = res.headers;
      const resource = h['x-ratelimit-resource'];
      const limit = Number(h['x-ratelimit-limit']);
      const resetMs = Number(h['x-ratelimit-reset']) * 1000;
      const used = h['x-ratelimit-used']
        ? Number(h['x-ratelimit-used'])
        : limit - Number(h['x-ratelimit-remaining']);
      if ((!resource || resource === 'graphql') && [limit, used, resetMs].every(Number.isFinite)) {
        graphql = trackBucket(graphql, limit, used, resetMs);
        seen();
      }
      // #268: a probe's answer is a reading of the REST budget, which its 200s spend from.
      if (resource === 'core' && [limit, used, resetMs].every(Number.isFinite)) {
        core = trackBucket(core, limit, used, resetMs);
        seen();
      }
      const rate = res.body?.data?.rateLimit;
      const spentReset = rate ? Date.parse(rate.resetAt) : NaN;
      if (rate && Number.isFinite(rate.cost) && Number.isFinite(spentReset))
        spend = addSpend(spend, rate.cost, spentReset);
    },
    observeRateLimit(stdout) {
      let body: RateLimitBody;
      try {
        body = JSON.parse(stdout) as RateLimitBody;
      } catch {
        return false;
      }
      const read = (held: BucketTrack | null, name: string) => {
        const r = body.resources?.[name];
        if (!r || ![r.limit, r.used, r.reset].every(Number.isFinite)) return held;
        return trackBucket(held, r.limit!, r.used!, r.reset! * 1000);
      };
      if (!body.resources?.graphql && !body.resources?.core) return false;
      graphql = read(graphql, 'graphql');
      core = read(core, 'core');
      seen();
      return true;
    },
    reading(now, pausedUntilMs) {
      if (!observedAt || (!graphql && !core)) return null;
      const bucket = (t: BucketTrack | null): QuotaBucket | null =>
        t && { limit: t.limit, used: t.used, resetAt: new Date(t.resetMs).toISOString() };
      const sameWindow =
        graphql && spend && Math.abs(spend.resetMs - graphql.resetMs) <= SAME_WINDOW_MS;
      return {
        observedAt: observedAt.toISOString(),
        graphql: bucket(graphql),
        core: bucket(core),
        signalUsed: sameWindow ? spend!.points : 0,
        reserve: options.reserve,
        pausedUntil: pausedUntilMs > now.getTime() ? new Date(pausedUntilMs).toISOString() : null,
      };
    },
  };
}
