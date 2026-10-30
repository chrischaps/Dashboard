import { describe, expect, it } from 'vitest';
import { quotaMoved, quotaTone, type GithubQuota } from './quota.ts';

const bucket = (used: number) => ({ limit: 5000, used, resetAt: '2026-10-30T17:31:37.000Z' });
const quota = (used: number, extra: Partial<GithubQuota> = {}): GithubQuota => ({
  observedAt: '2026-10-30T17:00:00.000Z',
  graphql: bucket(used),
  core: null,
  signalUsed: 0,
  reserve: 200,
  pausedUntil: null,
  ...extra,
});

describe('quotaTone', () => {
  it('is quiet with headroom, amber past 75%, red past 90% or inside the reserve', () => {
    expect(quotaTone(bucket(3000), 200)).toBe('quiet');
    expect(quotaTone(bucket(3750), 200)).toBe('amber');
    expect(quotaTone(bucket(4500), 200)).toBe('red');
    // A reserve bigger than the last 10% turns it red sooner (#179's bigger reserve).
    expect(quotaTone(bucket(4000), 1000)).toBe('red');
  });
});

describe('quotaMoved', () => {
  it('moves on the first reading, a new window, a pause and a change of tone; not on numbers', () => {
    expect(quotaMoved(null, quota(10))).toBe(true);
    expect(quotaMoved(quota(1000), quota(1400))).toBe(false);
    expect(quotaMoved(quota(1000), quota(3800))).toBe(true);
    expect(
      quotaMoved(quota(4000), quota(12, { graphql: { ...bucket(12), resetAt: 'later' } })),
    ).toBe(true);
    expect(quotaMoved(quota(4810), quota(4810, { pausedUntil: '2026-10-30T17:31:37Z' }))).toBe(
      true,
    );
  });
});
