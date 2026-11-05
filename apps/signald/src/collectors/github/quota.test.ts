import { describe, expect, it } from 'vitest';
import { addSpend, quotaTracker, trackBucket, type BucketTrack } from './quota.js';
import { parseGhOutput } from './response.js';

const RESET = 1793381497; // 2026-10-30T17:31:37Z, as GitHub sends it
const RESET_MS = RESET * 1000;
const NOW = new Date(RESET_MS - 30 * 60_000);

/** A GraphQL response as `gh api graphql -i` printed it on 2026-10-30, trimmed to what's read. */
function recorded(used: number, cost: number, reset = RESET): string {
  return [
    'HTTP/2.0 200 OK',
    'Content-Type: application/json; charset=utf-8',
    'X-Ratelimit-Limit: 5000',
    `X-Ratelimit-Remaining: ${5000 - used}`,
    `X-Ratelimit-Reset: ${reset}`,
    'X-Ratelimit-Resource: graphql',
    `X-Ratelimit-Used: ${used}`,
    '',
    JSON.stringify({
      data: {
        rateLimit: {
          cost,
          remaining: 5000 - used,
          resetAt: new Date(reset * 1000).toISOString().replace('.000', ''),
        },
        repository: null,
      },
    }),
  ].join('\r\n');
}

/** `gh api rate_limit` as it printed then, without the budgets the meter doesn't read. */
const RATE_LIMIT = JSON.stringify({
  resources: {
    core: { limit: 5000, used: 33, remaining: 4967, reset: 1793383515 },
    search: { limit: 30, used: 0, remaining: 30, reset: 1793381384 },
    graphql: { limit: 5000, used: 1373, remaining: 3627, reset: 1793381511 },
  },
  rate: { limit: 5000, used: 33, remaining: 4967, reset: 1793383515 },
});

const shown = (readings: number[]) => {
  let t: BucketTrack | null = null;
  return readings.map((used) => (t = trackBucket(t, 5000, used, RESET_MS)).used);
};

describe('trackBucket', () => {
  it("doesn't jump back for a reading below the last (75, 423, 137 on 2026-10-30)", () => {
    expect(shown([75, 423, 137])).toEqual([75, 423, 423]);
  });

  it('follows the higher of the two counters as they alternate', () => {
    expect(shown([4443, 4443, 1395, 4450, 1399, 4460])).toEqual([
      4443, 4443, 4443, 4450, 4450, 4460,
    ]);
  });

  it('takes the two counters, 14 seconds apart in their resets, as one window', () => {
    let t = trackBucket(null, 5000, 4538, RESET_MS);
    t = trackBucket(t, 5000, 1422, RESET_MS + 14_000);
    expect(t).toEqual({ limit: 5000, resetMs: RESET_MS, used: 4538 });
  });

  it('starts afresh when the window resets, and drops a late reading of the old one', () => {
    let t = trackBucket(null, 5000, 4538, RESET_MS);
    t = trackBucket(t, 5000, 12, RESET_MS + 3_600_000);
    expect(t.used).toBe(12);
    t = trackBucket(t, 5000, 1430, RESET_MS + 14_000);
    expect(t).toEqual({ limit: 5000, resetMs: RESET_MS + 3_600_000, used: 12 });
  });
});

describe('addSpend', () => {
  it("sums one window's costs and starts again in the next", () => {
    let s = addSpend(null, 4, RESET_MS);
    s = addSpend(s, 6, RESET_MS);
    expect(s.points).toBe(10);
    s = addSpend(s, 5, RESET_MS + 3_600_000);
    expect(s).toEqual({ resetMs: RESET_MS + 3_600_000, points: 5 });
    // A query answered in the old window, read late, isn't this window's.
    expect(addSpend(s, 9, RESET_MS)).toBe(s);
  });
});

describe('quotaTracker', () => {
  const tracker = () => quotaTracker({ reserve: 200, now: () => NOW });

  it("counts Signal's share as the sum of its queries' cost, from recorded responses", () => {
    const q = tracker();
    const responses = [
      recorded(4399, 1),
      recorded(4405, 4),
      recorded(1395, 6), // the low counter: its cost is still Signal's
      recorded(4420, 5),
      recorded(4426, 1),
    ];
    for (const r of responses) q.observe(parseGhOutput(r));
    const reading = q.reading(NOW, 0)!;
    expect(reading.signalUsed).toBe(1 + 4 + 6 + 5 + 1);
    expect(reading.graphql).toEqual({
      limit: 5000,
      used: 4426,
      resetAt: '2026-10-30T17:31:37.000Z',
    });
  });

  it('reads both budgets from `gh api rate_limit`', () => {
    const q = tracker();
    expect(q.observeRateLimit(RATE_LIMIT)).toBe(true);
    const reading = q.reading(NOW, 0)!;
    expect(reading.graphql?.used).toBe(1373);
    expect(reading.core).toEqual({ limit: 5000, used: 33, resetAt: '2026-10-30T18:05:15.000Z' });
    expect(reading.signalUsed).toBe(0);
    expect(reading.observedAt).toBe(NOW.toISOString());
  });

  it("keeps the GraphQL responses' higher count over the free read's", () => {
    const q = tracker();
    q.observe(parseGhOutput(recorded(4399, 3)));
    q.observeRateLimit(RATE_LIMIT);
    expect(q.reading(NOW, 0)!.graphql?.used).toBe(4399);
  });

  it("doesn't read output it can't parse, or a 403's missing body, as spend", () => {
    const q = tracker();
    expect(q.observeRateLimit('gh: not signed in')).toBe(false);
    expect(q.reading(NOW, 0)).toBeNull();
    q.observe(
      parseGhOutput(
        [
          'HTTP/2.0 403 Forbidden',
          'X-Ratelimit-Limit: 5000',
          'X-Ratelimit-Remaining: 0',
          `X-Ratelimit-Reset: ${RESET}`,
          'X-Ratelimit-Resource: graphql',
          'X-Ratelimit-Used: 5000',
          '',
          '{"message":"API rate limit exceeded"}',
        ].join('\r\n'),
      ),
    );
    expect(q.reading(NOW, 0)).toMatchObject({ graphql: { used: 5000 }, signalUsed: 0 });
  });

  it('says when Signal resumes while it waits, and nothing once the wait is over', () => {
    const q = tracker();
    q.observe(parseGhOutput(recorded(4850, 2)));
    expect(q.reading(NOW, RESET_MS)!.pausedUntil).toBe('2026-10-30T17:31:37.000Z');
    expect(q.reading(NOW, NOW.getTime() - 1)!.pausedUntil).toBeNull();
    expect(q.reading(NOW, RESET_MS)!.reserve).toBe(200);
  });

  it("reads a REST response (a probe's, #268) as the core budget, never GraphQL's", () => {
    const q = tracker();
    q.observe(
      parseGhOutput(
        [
          'HTTP/2.0 200 OK',
          'X-Ratelimit-Limit: 5000',
          'X-Ratelimit-Reset: 1793383515',
          'X-Ratelimit-Resource: core',
          'X-Ratelimit-Used: 33',
          '',
          '{}',
        ].join('\r\n'),
      ),
    );
    expect(q.reading(NOW, 0)).toMatchObject({
      graphql: null,
      core: { limit: 5000, used: 33 },
      signalUsed: 0,
    });
  });
});
