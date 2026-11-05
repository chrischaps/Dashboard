import { describe, expect, it } from 'vitest';
import { lagMissed, type GithubLag, type GithubQuota, type LagStats } from '@signal/shared';
import { lagLine } from './lag';

const stats = (n: number, p50: number, p90: number, max: number): LagStats => ({
  n,
  p50,
  p90,
  max,
});
const none = stats(0, 0, 0, 0);

function lag(here: LagStats, chris: LagStats): GithubLag {
  const row = (source: 'here' | 'chris', hour: LagStats, targetMs: number) => ({
    source,
    hour: hour.n ? hour : { n: 0, p50: null, p90: null, max: null },
    day: hour,
    targetMs,
    missed: hour.n ? lagMissed(hour, targetMs) : null,
  });
  return {
    at: '2026-11-05T21:00:00Z',
    since: '2026-11-05T16:40:00Z',
    hour: stats(here.n + chris.n, 40_000, 96_000, Math.max(here.max ?? 0, chris.max ?? 0)),
    day: none,
    sources: [row('here', here, 30_000), row('chris', chris, 90_000)],
    kinds: {},
  };
}

const NOW = Date.parse('2026-11-05T21:00:00Z');
const quota = (pausedUntil: string | null) => ({ pausedUntil }) as GithubQuota;

describe('the lag on the Board (#275)', () => {
  it('says how far behind GitHub, quietly while every target holds', () => {
    const line = lagLine(
      lag(stats(6, 8_000, 20_000, 25_000), stats(5, 30_000, 60_000, 70_000)),
      null,
      NOW,
    )!;
    expect(line.text).toBe('behind by ~40 s (p90 1.6 min)');
    expect(line.warn).toBe(false);
    expect(line.title).toContain('an agent here: p90 20 s of 30 s, max 25 s ✓');
    expect(line.title).toContain('Chris (merges): p90 60 s of 1.5 min, max 70 s ✓');
  });

  it('warns when a source misses its target over the hour, and names it', () => {
    const line = lagLine(
      lag(stats(6, 20_000, 114_000, 120_000), stats(5, 30_000, 60_000, 70_000)),
      null,
      NOW,
    )!;
    expect(line.warn).toBe(true);
    expect(line.title).toContain(
      'an agent here: p90 1.9 min of 30 s, max 2.0 min ✕ p90 1.9 min, over 30 s',
    );
  });

  it('defers to a pause for the budget, which health already says', () => {
    const line = lagLine(
      lag(stats(6, 20_000, 114_000, 120_000), none),
      quota('2026-11-05T21:20:00Z'),
      NOW,
    )!;
    expect(line.warn).toBe(false);
    expect(line.title).toMatch(/paused for the budget/);
  });

  it('counts a source with too few changes, without judging its p90', () => {
    const line = lagLine(lag(stats(2, 50_000, 60_000, 60_000), none), null, NOW)!;
    expect(line.warn).toBe(false);
    expect(line.title).toContain('an agent here: 2 seen of 30 s, max 60 s ✓');
  });

  it('says nothing before anything changed this hour', () => {
    expect(lagLine(lag(none, none), null, NOW)).toBeNull();
    expect(lagLine(null, null, NOW)).toBeNull();
  });
});
