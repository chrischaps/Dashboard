import { describe, expect, it } from 'vitest';
import { PANE_SIZES, type PaneSize } from '../../ui/encodings';
import { fitActivity, fitMeta, metaRoom, metaWidth, type MetaParts, type PaneFit } from './fit';

// Lines each size has room for, measured in the Kitchen's Busy row (#130).
const ROOM = { xs: 0, s: 1, m: 2, l: 4, xl: 6 };
const lines = (f: PaneFit<unknown, unknown>, perRow: number) =>
  f.traces.length +
  (f.count ? 1 : 0) +
  Math.ceil((f.ticks.length + (f.ticksMore > 0 ? 1 : 0)) / perRow) +
  f.subjectLines;
const PER_ROW = { xs: 1, s: 3, m: 4, l: 6, xl: 8 };

const busy = {
  traces: ['a', 'b', 'c'],
  idle: 11,
  claims: [27, 28, 68, 102, 103, 104, 120, 130],
};

describe('fitActivity', () => {
  it('never asks a pane for more lines than it has, at any size', () => {
    for (const size of PANE_SIZES) {
      for (const traces of [0, 1, 2, 3, 5]) {
        for (const idle of [0, 11]) {
          for (const claims of [0, 1, 3, 8, 12]) {
            const f = fitActivity(
              {
                traces: busy.traces.concat(['d', 'e']).slice(0, traces),
                idle,
                claims: Array.from({ length: claims }, (_, i) => i + 1),
              },
              size,
            );
            expect(
              lines(f, PER_ROW[size]),
              `${size} ${traces}/${idle}/${claims}`,
            ).toBeLessThanOrEqual(ROOM[size]);
          }
        }
      }
    }
  });

  it('counts whatever it leaves out', () => {
    for (const size of PANE_SIZES) {
      const f = fitActivity(busy, size);
      const live = f.traces.length + (f.count?.live ?? 0);
      const claims = f.ticks.length + f.ticksMore + (f.count?.claims ?? 0);
      if (size === 'xs') continue; // The smallest pane draws no body at all.
      expect(live, size).toBe(3);
      expect(claims, size).toBe(8);
      expect(f.count?.idle, size).toBe(11);
    }
  });

  it('keeps the busy project to one count line on an s pane', () => {
    expect(fitActivity(busy, 's')).toEqual({
      traces: [],
      count: { live: 3, more: false, idle: 11, claims: 8 },
      ticks: [],
      ticksMore: 0,
      subjectLines: 0,
    });
  });

  it('draws one trace and counts the rest on an m pane', () => {
    const f = fitActivity(busy, 'm');
    expect(f.traces).toEqual(['a']);
    expect(f.count).toEqual({ live: 2, more: true, idle: 11, claims: 8 });
    expect(f.subjectLines).toBe(0);
  });

  it('gives an xl pane every trace, the ticks and a line of the last commit', () => {
    const f = fitActivity(busy, 'xl');
    expect(f.traces).toEqual(['a', 'b', 'c']);
    expect(f.count).toEqual({ live: 0, more: true, idle: 11, claims: 0 });
    expect(f.ticks).toHaveLength(8);
    expect(f.subjectLines).toBe(1);
  });

  it('leaves a quiet pane its trace and the last commit', () => {
    expect(fitActivity({ traces: ['a'], idle: 0, claims: [] }, 's')).toMatchObject({
      traces: ['a'],
      count: null,
      subjectLines: 0,
    });
    expect(fitActivity({ traces: [], idle: 0, claims: [] }, 'm').subjectLines).toBe(2);
  });

  it('puts overflowing claims behind a +N in the last tick slot', () => {
    const f = fitActivity({ traces: [], idle: 0, claims: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] }, 'm');
    // m: no count line needed, so both lines go to ticks: 2 rows of 4, the last slot +3.
    expect(f.ticks).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(f.ticksMore).toBe(3);
    expect(f.count).toBeNull();
  });

  it('keeps the old caps when the pane fills its container', () => {
    const f = fitActivity({ ...busy, traces: ['a', 'b', 'c', 'd'] }, undefined);
    expect(f.traces).toHaveLength(3);
    expect(f.ticks).toHaveLength(8);
    expect(f.subjectLines).toBe(2);
  });
});

// #141: WINDOWSILL's line with everything showing at once, as ProjectPane passes it at a size.
const crowded = (size: PaneSize | undefined): MetaParts => ({
  branch: size === 'xs' || size === 's' ? null : 'issue-141-meta-line',
  ci: size === 'xs' ? null : 'ci ✓',
  age: '10 days',
  review: 1,
  stale: '40 min old',
  open: size === 'xs' ? undefined : 10,
});

describe('fitMeta', () => {
  it('never runs the meta line under the open count, at any size', () => {
    for (const size of PANE_SIZES) {
      for (const open of [undefined, 0, 5, 10, 99, 100, 999]) {
        for (const ci of [null, 'ci ✓', 'ci …', 'ci cancelled']) {
          for (const age of ['now', '3h', '1 day', '10 days', '365 days', 'untouched']) {
            for (const review of [0, 1, 12]) {
              for (const stale of [null, '40 min old', 'as of 3 h ago', 'signald not heard']) {
                const parts = { ...crowded(size), ci, age, review, stale, open };
                const fit = fitMeta(parts, size);
                const label = `${size} ${open} ${ci} ${age} ${review} ${stale}`;
                const room = metaRoom(size, open);
                expect(metaWidth(parts, fit, size), label).toBeLessThanOrEqual(room);
                // The branch is drawn only with room for a dot and a readable piece of it.
                if (fit.branch)
                  expect(room - metaWidth(parts, fit, size), label).toBeGreaterThanOrEqual(
                    19.92 + 5 * 7.92,
                  );
              }
            }
          }
        }
      }
    }
  });

  it("keeps WINDOWSILL's badge at every size, giving way in order", () => {
    const at = (size: PaneSize) => fitMeta(crowded(size), size);
    expect(at('xs')).toEqual({ branch: false, ci: null, age: '10d', stale: null });
    expect(at('s')).toEqual({ branch: false, ci: '✓', age: '10d', stale: null });
    expect(at('m')).toEqual({ branch: false, ci: '✓', age: '10d', stale: 'glyph' });
    expect(at('l')).toEqual({ branch: false, ci: 'ci ✓', age: '10 days', stale: 'glyph' });
    expect(at('xl')).toEqual({ branch: false, ci: 'ci ✓', age: '10 days', stale: 'words' });
  });

  it('gives a long branch what room is left once the rest fits', () => {
    const fresh = { ...crowded('xl'), stale: null };
    expect(fitMeta(fresh, 'xl')).toEqual({
      branch: true,
      ci: 'ci ✓',
      age: '10 days',
      stale: null,
    });
  });

  it('draws the whole line when the pane fills its container', () => {
    expect(fitMeta(crowded(undefined), undefined)).toEqual({
      branch: true,
      ci: 'ci ✓',
      age: '10 days',
      stale: 'words',
    });
  });

  it('leaves a quiet line alone', () => {
    const quiet = { ...crowded('l'), branch: 'main', review: 0, stale: null };
    expect(fitMeta(quiet, 'l')).toEqual({ branch: true, ci: 'ci ✓', age: '10 days', stale: null });
  });
});
