import { quotaTone, type GithubQuota, type QuotaBucket, type QuotaTone } from '@signal/shared';
import { ago, span } from './usage';

/** signald reads the budget every minute; a reading this old means it has stopped reading. */
export const QUOTA_STALE_MS = 5 * 60_000;

/** The GraphQL bar of the GitHub meter (#181): one jar, split by who spent it. */
export interface GraphqlBar {
  used: number;
  limit: number;
  /** This machine's Signal's points, never more than `used`. */
  signal: number;
  /** Everything else: agents, other machines' Signals, Chris. */
  others: number;
  /** The points Signal leaves for everything else, and where that is as a % of the bar. */
  reserve: number;
  reservePct: number;
  tone: QuotaTone;
  /** "resets 12m". */
  note: string;
}

export interface CoreBar {
  used: number;
  limit: number;
  tone: QuotaTone;
}

export interface QuotaMeter {
  state: 'none' | 'stale' | 'live';
  /** Null when there's no honest number: no reading yet, or the window reset since. */
  graphql: GraphqlBar | null;
  /** Said instead of a GraphQL bar: "reset since", "no reading". */
  graphqlNote: string;
  core: CoreBar | null;
  /** While Signal waits for the budget: "Signal paused · resumes 15:31". */
  paused: string | null;
  /** "read just now", "read 4m ago". */
  source: string | null;
}

/** What the GitHub meter shows at `now`. */
export function quotaMeter(q: GithubQuota | null, now: number): QuotaMeter {
  if (!q)
    return {
      state: 'none',
      graphql: null,
      graphqlNote: 'no reading',
      core: null,
      paused: null,
      source: null,
    };
  const age = now - Date.parse(q.observedAt);
  const g = live(q.graphql, now);
  const graphql: GraphqlBar | null = g && {
    used: g.used,
    limit: g.limit,
    signal: Math.min(q.signalUsed, g.used),
    others: g.used - Math.min(q.signalUsed, g.used),
    reserve: q.reserve,
    reservePct: g.limit > 0 ? ((g.limit - q.reserve) / g.limit) * 100 : 100,
    tone: quotaTone(g, q.reserve),
    note: `resets ${span(Date.parse(g.resetAt) - now)}`,
  };
  const c = live(q.core, now);
  const resumes = q.pausedUntil ? Date.parse(q.pausedUntil) : 0;
  return {
    state: age > QUOTA_STALE_MS ? 'stale' : 'live',
    graphql,
    graphqlNote: graphql ? '' : q.graphql ? 'reset since' : 'no reading',
    core: c && { used: c.used, limit: c.limit, tone: quotaTone(c) },
    paused: resumes > now ? `Signal paused · resumes ${clock(resumes)}` : null,
    source: `read ${ago(age)}`,
  };
}

/** A bucket whose window is still running; null once it has reset, since its count is gone. */
function live(b: QuotaBucket | null, now: number): QuotaBucket | null {
  return b && Date.parse(b.resetAt) > now ? b : null;
}

/** "1,146", "5,000". */
export const points = (n: number) => n.toLocaleString('en-US');

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
