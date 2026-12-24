import { describe, expect, it } from 'vitest';
import type { DiskState } from '@signal/shared';
import { Store } from '../store/store.js';
import { describe as describeEvent } from '../store/describe.js';
import { contextFor } from './collector.js';
import { diskCollector, diskMoved } from './diskspace.js';

const GB = 1024 ** 3;
const at = (freeGb: number): DiskState => ({
  drive: 'C:',
  root: 'C:/Users/chris/dev',
  freeBytes: freeGb * GB,
  totalBytes: 953 * GB,
  checkedAt: '2026-11-05T21:00:00.000Z',
  lowBytes: 20 * GB,
});

describe('diskMoved', () => {
  it('says so on the first read, a GB either way, and crossing the low mark', () => {
    expect(diskMoved(null, at(100))).toBe(true);
    expect(diskMoved(at(100), at(100.5))).toBe(false);
    expect(diskMoved(at(100), at(98.9))).toBe(true);
    expect(diskMoved(at(20.2), at(19.8))).toBe(true);
  });
});

describe('diskCollector', () => {
  it('publishes the drive the worktrees are on, and the Stream warns when it runs low', async () => {
    const store = Store.open({ path: ':memory:' });
    // statfs's numbers on 2026-11-05, as Flint #246 began: 0 MB free.
    let free = 0;
    const windows = process.platform === 'win32';
    const drive = windows ? 'C:' : '/';
    const collector = diskCollector({
      root: windows ? 'C:\\Users\\you\\dev' : '/home/you/dev',
      read: () => Promise.resolve({ bavail: free, blocks: 953 * 262_144, bsize: 4096 }),
      pollMs: 5,
      log: () => {},
    });
    const stop = await collector.start(contextFor(store, 'disk'));
    await new Promise((r) => setTimeout(r, 15));
    const low = store.snapshot().disk!;
    expect(low).toMatchObject({ drive, freeBytes: 0, lowBytes: 20 * GB });
    expect(describeEvent({ kind: 'disk.checked', disk: low }).summary).toBe(
      `disk: 0 MB free of 953.0 GB on ${drive} · under 20.0 GB, builds may start failing`,
    );
    free = 145 * 262_144; // the 145 GB the closed worktrees held
    await new Promise((r) => setTimeout(r, 15));
    await stop();
    expect(store.snapshot().disk!.freeBytes).toBe(145 * GB);
    const logged = store.since(0)!.filter((p) => p.event.kind === 'disk.checked');
    expect(logged).toHaveLength(2);
    store.close();
  });
});
