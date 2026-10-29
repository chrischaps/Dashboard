import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SignalEvent, UsageReading } from '@signal/shared';
import { Store } from '../store/store.js';
import { contextFor } from './collector.js';
import { changed, newestReading, usageCollector } from './usage.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'signal-usage-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The fake source: what the status-line hook leaves, the input as it came, written at `at`. */
function hookWrites(host: string, session: number, week: number, at: Date) {
  const path = join(dir, `${host}.json`);
  const input = {
    session_id: 'abc',
    workspace: { current_dir: '/x' },
    rate_limits: {
      five_hour: { used_percentage: session, resets_at: 1793300400 },
      seven_day: { used_percentage: week, resets_at: 1793602800 },
    },
  };
  writeFileSync(path, JSON.stringify(input));
  utimesSync(path, at, at);
}

describe('newestReading', () => {
  it('takes the newest file, whichever machine wrote it', () => {
    hookWrites('MSI', 40, 60, new Date('2026-10-29T14:00:00Z'));
    hookWrites('laptop', 55, 62, new Date('2026-10-29T14:10:00Z'));
    expect(newestReading(dir)).toMatchObject({
      host: 'laptop',
      observedAt: '2026-10-29T14:10:00.000Z',
      session: { usedPct: 55, resetsAt: '2026-10-29T19:00:00.000Z' },
      week: { usedPct: 62 },
    });
  });

  it("passes over a half-written file, one without rate_limits, and the hook's temp files", () => {
    hookWrites('MSI', 40, 60, new Date('2026-10-29T14:00:00Z'));
    writeFileSync(join(dir, 'laptop.json'), '{"rate_limits": {"five_h');
    writeFileSync(join(dir, 'vm.json'), '{"model": {}}');
    writeFileSync(join(dir, '.MSI.json.1234'), '{}');
    expect(newestReading(dir)?.host).toBe('MSI');
  });

  it('says what to do when there is no reading', () => {
    const said: string[] = [];
    expect(newestReading(join(dir, 'missing'), (m) => said.push(m))).toBeNull();
    expect(newestReading(dir, (m) => said.push(m))).toBeNull();
    expect(said[0]).toMatch(/usage-hook\.sh/);
    expect(said[1]).toMatch(/no reading/);
  });
});

describe('changed', () => {
  const r = (at: string, pct: number): UsageReading => ({
    source: 'statusline',
    host: 'h',
    observedAt: at,
    session: { usedPct: pct, resetsAt: null },
    week: null,
    tiers: {},
  });

  it('publishes a move in a number, or the same numbers once they are 5 minutes newer', () => {
    const held = r('2026-10-29T14:00:00.000Z', 10);
    expect(changed(null, held, 300_000)).toBe(true);
    expect(changed(held, r('2026-10-29T14:01:00.000Z', 11), 300_000)).toBe(true);
    expect(changed(held, r('2026-10-29T14:01:00.000Z', 10), 300_000)).toBe(false);
    expect(changed(held, r('2026-10-29T14:05:00.000Z', 10), 300_000)).toBe(true);
    expect(changed(held, r('2026-10-29T13:59:00.000Z', 50), 300_000)).toBe(false);
  });
});

describe('usageCollector', () => {
  it('publishes the reading at start and again when the hook writes a new one', async () => {
    hookWrites('MSI', 40, 60, new Date(Date.now() - 60_000));
    const store = Store.open({ path: ':memory:' });
    const seen: SignalEvent[] = [];
    store.subscribe((p) => seen.push(p.event));
    const stop = await usageCollector({ dir, debounceMs: 10, pollMs: 50, log: () => {} }).start(
      contextFor(store, 'usage'),
    );
    expect(store.snapshot().usage.latest?.session?.usedPct).toBe(40);

    hookWrites('MSI', 47, 61, new Date());
    await expect.poll(() => store.snapshot().usage.latest?.session?.usedPct).toBe(47);
    await stop();
    expect(seen.map((e) => e.kind)).toEqual(['usage.reading', 'usage.reading']);
  });
});
