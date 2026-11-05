import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DiskState } from '@signal/shared';
import { DiskNoticeView } from './DiskNotice';

const GB = 1024 ** 3;
const disk = (freeGb: number): DiskState => ({
  drive: 'C:',
  root: 'C:/Users/chris/dev',
  freeBytes: freeGb * GB,
  totalBytes: 953 * GB,
  checkedAt: '2026-11-05T21:00:00.000Z',
  lowBytes: 20 * GB,
});
const none = { bytes: 0, worktrees: 0, runs: 0 };
const render = (d: DiskState | null, reclaimed = none) =>
  renderToStaticMarkup(<DiskNoticeView disk={d} reclaimed={reclaimed} />);

describe('DiskNotice (#277)', () => {
  it('is not there with room to spare and nothing reclaimed, or before the first read', () => {
    expect(render(disk(145))).toBe('');
    expect(render(null)).toBe('');
  });

  it('warns below 20 GB, before builds fail, and lights the alarm below 5', () => {
    const html = render(disk(14.2));
    expect(html).toContain('C: 14.2 GB free');
    expect(html).toContain('builds may start failing');
    expect(html).toContain('data-tone="attention"');
    expect(html).toMatch(/width:9[89]\.\d+%/);
    expect(render(disk(0))).toContain('data-tone="alarm"');
  });

  it('shows what cleanup on close reclaimed today', () => {
    const html = render(disk(145), { bytes: 26 * GB, worktrees: 2, runs: 1 });
    expect(html).toContain('↺ 26.0 GB reclaimed today');
    expect(html).not.toContain('builds may start failing');
  });
});
