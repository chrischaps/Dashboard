import { useEffect, useState } from 'react';
import {
  GITHUB_LAG_PATH,
  LAG_MAX_MS,
  LAG_MIN_SAMPLES,
  LAG_SOURCE_LABEL,
  lagText,
  type GithubLag,
  type GithubQuota,
} from '@signal/shared';
import { signalFetch } from '../token';

// The lag meter on the Board (#275): GitHub's source health line says how far Signal trails
// GitHub over the last hour, and warns when a source misses spike #267's target. Hovering it
// lists every source against its target.

export interface LagLine {
  /** `behind by ~40 s (p90 1.6 min)`. */
  text: string;
  /** A target missed over the last hour, and Signal isn't paused for the budget. */
  warn: boolean;
  /** One line per source, for the tooltip. */
  title: string;
}

/** What the line says, or null before signald has measured anything this hour. */
export function lagLine(
  lag: GithubLag | null,
  quota: GithubQuota | null,
  now: number,
): LagLine | null {
  if (!lag || lag.hour.n === 0) return null;
  // #179: a pause for the budget is said in health already; the lag it causes is no news.
  const paused = quota?.pausedUntil ? Date.parse(quota.pausedUntil) > now : false;
  const missed = lag.sources.filter((s) => s.missed);
  const rows = lag.sources
    .filter((s) => s.hour.n > 0)
    .map((s) => {
      const p90 = s.hour.n >= LAG_MIN_SAMPLES ? `p90 ${lagText(s.hour.p90)}` : `${s.hour.n} seen`;
      const mark = s.missed ? `✕ ${s.missed}` : '✓';
      return `${LAG_SOURCE_LABEL[s.source]}: ${p90} of ${lagText(s.targetMs)}, max ${lagText(s.hour.max)} ${mark}`;
    });
  const head = `How far Signal trails GitHub, the last hour (${lag.hour.n} ${lag.hour.n === 1 ? 'change' : 'changes'}). Target: p90 within the time given, never over ${lagText(LAG_MAX_MS)}.`;
  const foot = paused ? 'Signal is paused for the budget, so the wait is expected.' : null;
  return {
    text: `behind by ~${lagText(lag.hour.p50)} (p90 ${lagText(lag.hour.p90)})`,
    warn: missed.length > 0 && !paused,
    title: [head, ...rows, ...(foot ? [foot] : [])].join('\n'),
  };
}

const EVERY_MS = 30_000;

/** `GET /api/github/lag`, every 30 s while mounted; null until the first answer. */
export function useGithubLag(enabled: boolean): GithubLag | null {
  const [lag, setLag] = useState<GithubLag | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const read = async () => {
      const res = await signalFetch(GITHUB_LAG_PATH).catch(() => null);
      if (live && res?.ok) setLag((await res.json()) as GithubLag);
    };
    void read();
    const id = setInterval(() => void read(), EVERY_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [enabled]);
  return lag;
}
