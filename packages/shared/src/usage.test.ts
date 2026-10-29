import { describe, expect, it } from 'vitest';
import {
  emptyUsage,
  parseStatusLine,
  usageFreshness,
  usageSparkline,
  usageTone,
  windowView,
  withReading,
  type UsageReading,
} from './usage.ts';

const AT = '2026-10-29T14:00:00.000Z';

describe('parseStatusLine', () => {
  it('reads the documented rate_limits block, resets_at in epoch seconds', () => {
    const input = {
      session_id: 'x',
      rate_limits: {
        five_hour: { used_percentage: 23.5, resets_at: 1738425600 },
        seven_day: { used_percentage: 41.2, resets_at: 1738857600 },
      },
    };
    expect(parseStatusLine(input, 'MSI', AT)).toEqual({
      source: 'statusline',
      host: 'MSI',
      observedAt: AT,
      session: { usedPct: 23.5, resetsAt: '2025-02-01T16:00:00.000Z' },
      week: { usedPct: 41.2, resetsAt: '2025-02-06T16:00:00.000Z' },
      tiers: {},
    });
  });

  it('keeps a per-tier weekly window, and a window Claude Code dropped is null', () => {
    const r = parseStatusLine(
      {
        rate_limits: {
          seven_day: { used_percentage: 10 },
          seven_day_opus: { used_percentage: 80, resets_at: 1738857600 },
        },
      },
      'h',
      AT,
    );
    expect(r?.session).toBeNull();
    expect(r?.week).toEqual({ usedPct: 10, resetsAt: null });
    expect(r?.tiers.opus?.usedPct).toBe(80);
  });

  it('has no reading without rate_limits, or with nothing usable in it', () => {
    expect(parseStatusLine({ model: {} }, 'h', AT)).toBeNull();
    expect(parseStatusLine(null, 'h', AT)).toBeNull();
    expect(
      parseStatusLine({ rate_limits: { five_hour: { used_percentage: 'lots' } } }, 'h', AT),
    ).toBeNull();
    // spend_limit is a gateway's dollars, not a plan window.
    expect(
      parseStatusLine({ rate_limits: { spend_limit: { used_percentage: 5 } } }, 'h', AT),
    ).toBeNull();
  });
});

const reading = (observedAt: string, session: number): UsageReading => ({
  source: 'statusline',
  host: 'h',
  observedAt,
  session: { usedPct: session, resetsAt: null },
  week: null,
  tiers: {},
});

describe('the meter', () => {
  it('is quiet with headroom, amber past 75%, red past 90%', () => {
    expect([10, 74.9, 75, 89.9, 90, 100].map(usageTone)).toEqual([
      'quiet',
      'quiet',
      'amber',
      'amber',
      'red',
      'red',
    ]);
  });

  it('never shows a number for a window that has reset since the reading', () => {
    const now = Date.parse(AT);
    expect(windowView({ usedPct: 95, resetsAt: '2026-10-29T13:59:00.000Z' }, now)).toEqual({
      state: 'reset',
    });
    expect(windowView({ usedPct: 95, resetsAt: '2026-10-29T15:30:00.000Z' }, now)).toEqual({
      state: 'ok',
      usedPct: 95,
      tone: 'red',
      resetsInMs: 90 * 60_000,
    });
    expect(windowView(null, now)).toEqual({ state: 'none' });
  });

  it('says none before any reading, stale once 15 minutes old', () => {
    const now = Date.parse(AT);
    expect(usageFreshness(emptyUsage(), now)).toBe('none');
    const usage = withReading(emptyUsage(), reading('2026-10-29T13:50:00.000Z', 1));
    expect(usageFreshness(usage, now)).toBe('live');
    expect(usageFreshness(usage, now + 6 * 60_000)).toBe('stale');
  });

  it('draws a week of hourly peaks ending at this hour', () => {
    let usage = withReading(emptyUsage(), reading('2026-10-29T12:10:00.000Z', 30));
    usage = withReading(usage, reading('2026-10-29T14:05:00.000Z', 50));
    const line = usageSparkline(usage, Date.parse('2026-10-29T14:30:00.000Z'));
    expect(line).toHaveLength(168);
    expect(line.slice(-3)).toEqual([30, null, 50]);
  });
});
