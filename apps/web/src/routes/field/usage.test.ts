import { describe, expect, it } from 'vitest';
import { emptyUsage, type UsageReading } from '@signal/shared';
import { ago, meter, span } from './usage';

const NOW = Date.parse('2026-10-29T14:00:00Z');
const reading = (extra: Partial<UsageReading> = {}): UsageReading => ({
  source: 'statusline',
  host: 'MSI',
  observedAt: '2026-10-29T13:57:00.000Z',
  session: { usedPct: 42.4, resetsAt: '2026-10-29T16:10:00.000Z' },
  week: { usedPct: 78, resetsAt: '2026-11-02T08:00:00.000Z' },
  tiers: {},
  ...extra,
});

describe('meter', () => {
  it('shows no bars, and no number, before the first reading', () => {
    expect(meter(emptyUsage(), NOW)).toEqual({ state: 'none', bars: [], source: null });
  });

  it('shows Session and Week with reset times, and says where the numbers came from', () => {
    const m = meter({ latest: reading(), hours: {} }, NOW);
    expect(m.state).toBe('live');
    expect(m.source).toBe('status line · MSI · 3m ago');
    expect(m.bars).toEqual([
      { key: 'session', label: 'Session', pct: 42.4, tone: 'quiet', note: 'resets 2h 10m' },
      { key: 'week', label: 'Week', pct: 78, tone: 'amber', note: 'resets 3d 18h' },
    ]);
  });

  it('adds a weekly bar per model tier', () => {
    const tiers = { opus: { usedPct: 93, resetsAt: null } };
    const m = meter({ latest: reading({ tiers }), hours: {} }, NOW);
    expect(m.bars[2]).toEqual({
      key: 'week-opus',
      label: 'Week · Opus',
      pct: 93,
      tone: 'red',
      note: '',
    });
  });

  it('goes stale, and drops a number whose window has reset since', () => {
    const later = Date.parse('2026-10-29T17:00:00Z');
    const m = meter({ latest: reading(), hours: {} }, later);
    expect(m.state).toBe('stale');
    expect(m.source).toBe('status line · MSI · 3h ago');
    expect(m.bars[0]).toMatchObject({ pct: null, note: 'reset since' });
    expect(m.bars[1]).toMatchObject({ pct: 78 });
  });
});

describe('span and ago', () => {
  it('reads as a person would say it', () => {
    expect([span(30_000), span(45 * 60_000), span(130 * 60_000), span(76 * 3_600_000)]).toEqual([
      '1m',
      '45m',
      '2h 10m',
      '3d 4h',
    ]);
    expect([ago(5_000), ago(4 * 60_000), ago(2 * 3_600_000), ago(3 * 86_400_000)]).toEqual([
      'just now',
      '4m ago',
      '2h ago',
      '3d ago',
    ]);
  });
});
