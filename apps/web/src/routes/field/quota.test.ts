import { describe, expect, it } from 'vitest';
import type { GithubQuota } from '@signal/shared';
import { quotaMeter } from './quota';

const NOW = Date.parse('2026-10-30T17:19:37Z');
const quota = (extra: Partial<GithubQuota> = {}): GithubQuota => ({
  observedAt: '2026-10-30T17:19:17.000Z',
  graphql: { limit: 5000, used: 4399, resetAt: '2026-10-30T17:31:37.000Z' },
  core: { limit: 5000, used: 33, resetAt: '2026-10-30T18:05:15.000Z' },
  signalUsed: 1900,
  reserve: 200,
  pausedUntil: null,
  ...extra,
});

describe('quotaMeter', () => {
  it('says there is no reading before the first', () => {
    expect(quotaMeter(null, NOW)).toMatchObject({ state: 'none', graphql: null, source: null });
  });

  it("splits the hour into Signal's share and everything else, with the reserve marked", () => {
    const m = quotaMeter(quota(), NOW);
    expect(m.state).toBe('live');
    expect(m.graphql).toEqual({
      used: 4399,
      limit: 5000,
      signal: 1900,
      others: 2499,
      reserve: 200,
      reservePct: 96,
      tone: 'amber',
      note: 'resets 12m',
    });
    expect(m.core).toEqual({ used: 33, limit: 5000, tone: 'quiet' });
    expect(m.paused).toBeNull();
    expect(m.source).toBe('read just now');
  });

  it("never gives Signal more than was used, when its count runs ahead of GitHub's", () => {
    const m = quotaMeter(quota({ signalUsed: 5200 }), NOW);
    expect(m.graphql).toMatchObject({ signal: 4399, others: 0 });
  });

  it('shows a spent hour in red, and when Signal resumes', () => {
    const m = quotaMeter(
      quota({
        graphql: { limit: 5000, used: 5000, resetAt: '2026-10-30T17:31:37.000Z' },
        pausedUntil: '2026-10-30T17:31:37.000Z',
      }),
      NOW,
    );
    expect(m.graphql).toMatchObject({ used: 5000, tone: 'red', note: 'resets 12m' });
    expect(m.paused).toMatch(/^Signal paused · resumes /);
  });

  it('drops the number once the window has reset, and calls an old reading stale', () => {
    const later = Date.parse('2026-10-30T17:40:00Z');
    const m = quotaMeter(quota(), later);
    expect(m.graphql).toBeNull();
    expect(m.graphqlNote).toBe('reset since');
    expect(m.state).toBe('stale');
    expect(m.source).toBe('read 20m ago');
  });
});
