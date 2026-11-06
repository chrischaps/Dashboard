// The lag meter (#275): how far Signal trails GitHub, per source, as it runs. Each GitHub event
// Signal applies is one sample: when Signal saw the change minus when GitHub says it happened.
// Spike #267 (docs/spikes/github-lag.md) set the rules and the targets; signald keeps an hour
// and a day of samples in memory and serves them at GITHUB_LAG_PATH.

export const GITHUB_LAG_PATH = '/api/github/lag';

/** What changed, the spike's kinds (`pr.checks` needs a GitHub read of its own, so it isn't here). */
export type LagKind =
  | 'pr.opened'
  | 'pr.merged'
  | 'ci.started'
  | 'ci.finished'
  | 'claim.taken'
  | 'issue.filed'
  | 'issue.claimed'
  | 'issue.closed'
  | 'issue.edited';

/**
 * Where the change came from, as the spike reads it off the event:
 *   here       an agent on this machine (a claim this host holds, or a PR closing its issue)
 *   elsewhere  an agent on another machine
 *   unknown    an agent, machine unknown (a chore PR with no claim)
 *   chris      a merge, and the issue close it causes
 *   ci         GitHub itself: Actions runs
 *   request    an issue filed through Request Work
 *   other      any other issue edit, by an agent or Chris
 */
export type LagSource = 'here' | 'elsewhere' | 'unknown' | 'chris' | 'ci' | 'request' | 'other';

export const LAG_SOURCES: readonly LagSource[] = [
  'here',
  'elsewhere',
  'unknown',
  'chris',
  'ci',
  'request',
  'other',
];

export const LAG_SOURCE_LABEL: Record<LagSource, string> = {
  here: 'an agent here',
  elsewhere: 'an agent elsewhere',
  unknown: 'an agent, machine unknown',
  chris: 'Chris (merges)',
  ci: 'CI',
  request: 'Request Work',
  other: 'other issue edits',
};

/** Never over 15 minutes, whatever the source, while Signal runs (#265). */
export const LAG_MAX_MS = 15 * 60_000;

/**
 * The spike's targets, as p90 over a working hour: this machine's own changes within 30 s
 * (#269 asks for a read on a push), everything else within 90 s.
 */
export const LAG_TARGET_P90_MS: Record<LagSource, number> = {
  here: 30_000,
  elsewhere: 90_000,
  unknown: 90_000,
  chris: 90_000,
  ci: 90_000,
  request: 90_000,
  other: 90_000,
};

/** A p90 of fewer samples than this is noise: the target isn't judged on it. */
export const LAG_MIN_SAMPLES = 5;

/** The rules' bounds: a lag this far below 0 is clock skew, this far above a first read. */
export const LAG_FLOOR_MS = -5_000;
export const LAG_CEILING_MS = 2 * 3_600_000;

export interface LagStats {
  n: number;
  p50: number | null;
  p90: number | null;
  max: number | null;
}

export interface LagSourceReport {
  source: LagSource;
  hour: LagStats;
  day: LagStats;
  /** The p90 it should be within, in ms. */
  targetMs: number;
  /** What it missed over the last hour, in words ("p90 2.1 min, over 30 s"), or null. */
  missed: string | null;
}

/** `GET /api/github/lag`. */
export interface GithubLag {
  /** When signald worked it out. */
  at: string;
  /** Since when it has measured: signald's start, or the machine's last wake. */
  since: string;
  /** Every source together. */
  hour: LagStats;
  day: LagStats;
  sources: LagSourceReport[];
  kinds: Partial<Record<LagKind, { hour: LagStats; day: LagStats }>>;
}

/** The spike's quantile, so the meter and `github-lag.mjs` agree to the sample. */
export function quantile(sorted: readonly number[], f: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(f * sorted.length) - 1))]!;
}

export function lagStats(lags: readonly number[]): LagStats {
  const s = [...lags].sort((a, b) => a - b);
  return { n: s.length, p50: quantile(s, 0.5), p90: quantile(s, 0.9), max: s.at(-1) ?? null };
}

/** A lag in words, as the spike prints it: `40 s`, `1.6 min`, `2.0 h`. */
export function lagText(ms: number | null): string {
  if (ms === null) return '–';
  const s = Math.max(0, ms) / 1000;
  if (s < 90) return `${s.toFixed(0)} s`;
  if (s < 5400) return `${(s / 60).toFixed(1)} min`;
  return `${(s / 3600).toFixed(1)} h`;
}

/** What a source missed over the hour, or null while it's within its targets. */
export function lagMissed(hour: LagStats, targetMs: number): string | null {
  if (hour.max !== null && hour.max > LAG_MAX_MS)
    return `max ${lagText(hour.max)}, over ${lagText(LAG_MAX_MS)}`;
  if (hour.n >= LAG_MIN_SAMPLES && hour.p90 !== null && hour.p90 > targetMs)
    return `p90 ${lagText(hour.p90)}, over ${lagText(targetMs)}`;
  return null;
}
