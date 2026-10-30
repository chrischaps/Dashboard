// The GitHub quota (#181): how much of the account's hourly budget is spent, and how much of it
// was Signal's. The budget is per user, so Signal, every agent session and every machine draw
// on the same 5,000 GraphQL points an hour; this is what makes that shared jar visible.
// signald's github collector reads it from the headers of its own queries and from
// `gh api rate_limit` (free) each minute.

/** One of GitHub's hourly budgets, as the latest steady reading has it. */
export interface QuotaBucket {
  limit: number;
  used: number;
  /** When this window ends and `used` starts again from 0. */
  resetAt: string;
}

/** One reading of the budget. */
export interface GithubQuota {
  /** When signald last read it. */
  observedAt: string;
  /** The GraphQL budget, which Signal's polling spends; null before the first read. */
  graphql: QuotaBucket | null;
  /** The REST (core) budget: separate, and what `gh` falls back to when GraphQL is out. */
  core: QuotaBucket | null;
  /**
   * The points this machine's Signal spent in the GraphQL window, the sum of its queries'
   * `rateLimit.cost`. The rest of `used` is everything else: agents, other machines, Chris.
   */
  signalUsed: number;
  /** The points Signal leaves for everything else: it pauses when fewer remain. */
  reserve: number;
  /** When Signal resumes, while it's paused for the budget; null while it's polling. */
  pausedUntil: string | null;
}

/**
 * Quiet with headroom, amber past 75%, red past 90% or once what's left is inside the reserve
 * (where Signal stops). The same three tones as the usage meter.
 */
export type QuotaTone = 'quiet' | 'amber' | 'red';

export function quotaTone(bucket: QuotaBucket, reserve = 0): QuotaTone {
  const pct = bucket.limit > 0 ? (bucket.used / bucket.limit) * 100 : 0;
  if (pct >= 90 || bucket.limit - bucket.used <= reserve) return 'red';
  return pct >= 75 ? 'amber' : 'quiet';
}

/** Two readings worth telling the Stream about: a new window, a pause, a change of tone. */
export function quotaMoved(held: GithubQuota | null, next: GithubQuota): boolean {
  if (!held) return true;
  const g = (q: GithubQuota) => q.graphql;
  if ((g(held)?.resetAt ?? null) !== (g(next)?.resetAt ?? null)) return true;
  if (held.pausedUntil !== next.pausedUntil) return true;
  const tone = (q: GithubQuota) => (q.graphql ? quotaTone(q.graphql, q.reserve) : null);
  return tone(held) !== tone(next);
}
