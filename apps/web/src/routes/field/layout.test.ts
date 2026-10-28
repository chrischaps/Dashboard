import { describe, expect, it } from 'vitest';
import { layoutField, pinFor, seed, type LayoutItem, type Rect } from './layout';
import { PANE_PX } from './model';
import type { PaneSize } from '../../ui/encodings';

// The workshop as it stood on 2026-10-28: 18 projects, sized by their open issues.
const WORKSHOP: [string, PaneSize][] = [
  ['chrischaps/thecapitol', 'xl'],
  ['chrischaps/soba', 'l'],
  ['chrischaps/dashboard', 'l'],
  ['chrischaps/flint', 'm'],
  ['chrischaps/terrarium', 'm'],
  ['chrischaps/windowsill', 'm'],
  ['chrischaps/housingdata', 's'],
  ['chrischaps/chaps-dev', 's'],
  ['capitol', 'xs'],
  ['chrischaps/docs.chaps.dev', 'xs'],
  ['chrischaps/egui_node_graph2', 'xs'],
  ['chrischaps/egui-baseview', 'xs'],
  ['chrischaps/emily', 'xs'],
  ['chrischaps/marbleworks', 'xs'],
  ['chrischaps/seoul', 'xs'],
  ['chrischaps/stillwater', 'xs'],
  ['chrischaps/taskman', 'xs'],
  ['chrischaps/vets', 'xs'],
];

const items = (list = WORKSHOP): LayoutItem[] =>
  list.map(([id, size]) => ({ id, ...PANE_PX[size] }));

const GAP = 16;

function expectClean(rects: Record<string, Rect>, width: number, height: number) {
  const all = Object.entries(rects);
  for (const [id, r] of all) {
    expect(r.x, `${id} left`).toBeGreaterThanOrEqual(0);
    expect(r.y, `${id} top`).toBeGreaterThanOrEqual(0);
    expect(r.x + r.w, `${id} right`).toBeLessThanOrEqual(width);
    expect(r.y + r.h, `${id} bottom`).toBeLessThanOrEqual(height);
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const [ia, a] = all[i]!;
      const [ib, b] = all[j]!;
      const apart =
        a.x + a.w + GAP <= b.x ||
        b.x + b.w + GAP <= a.x ||
        a.y + a.h + GAP <= b.y ||
        b.y + b.h + GAP <= a.y;
      expect(apart, `${ia} and ${ib} overlap`).toBe(true);
    }
  }
}

describe('layoutField', () => {
  // The stage is the viewport less 48 px of gutter, and less 316 px more once #11 and #12 add
  // the side column; heights run from a short laptop window to a tall monitor.
  const widths: number[] = [];
  for (let vw = 1280; vw <= 2560; vw += 40) widths.push(vw - 48, vw - 48 - 316);

  it('never overlaps a pane, at every width from 1280 to 2560 px', () => {
    for (const width of widths) {
      for (const height of [560, 700, 1100]) {
        const { rects, height: used } = layoutField(items(), width, height, {
          gap: GAP,
          reserveBottom: 32,
        });
        expect(Object.keys(rects)).toHaveLength(WORKSHOP.length);
        expectClean(rects, width, used - 32);
      }
    }
  });

  it('grows taller rather than overlap when the panes do not fit', () => {
    const crowd = items([...Array(40)].map((_, i) => [`repo-${i}`, 'l'] as [string, PaneSize]));
    const { rects, height } = layoutField(crowd, 1232, 700, { gap: GAP });
    expect(height).toBeGreaterThan(700);
    expectClean(rects, 1232, height);
  });

  it('puts every pane in the same place on every visit', () => {
    const a = layoutField(items(), 1600, 800);
    const b = layoutField(items().reverse(), 1600, 800);
    expect(b).toEqual(a);
  });

  it('moves only a little when another project appears', () => {
    const before = layoutField(items(), 1600, 800).rects;
    const after = layoutField(
      [...items(), { id: 'chrischaps/new', ...PANE_PX.xs }],
      1600,
      800,
    ).rects;
    const moved = Object.keys(before).filter(
      (id) => before[id]!.x !== after[id]!.x || before[id]!.y !== after[id]!.y,
    );
    expect(moved.length).toBeLessThanOrEqual(3);
  });

  it('keeps a dragged pane where it was dropped', () => {
    const width = 1600;
    const height = 800;
    const drop = { x: 40, y: 400, ...PANE_PX.xl };
    const pin = pinFor(drop, width, height, 1);
    const list = items().map((i) => (i.id === 'chrischaps/thecapitol' ? { ...i, pin } : i));
    const { rects } = layoutField(list, width, height);
    expect(rects['chrischaps/thecapitol']).toEqual(drop);
    expectClean(rects, width, height);
  });

  it('lets the latest drop win when two pins want the same spot', () => {
    const at = { u: 0.5, v: 0.5 };
    const list: LayoutItem[] = [
      { id: 'a', ...PANE_PX.m, pin: { ...at, at: 1 } },
      { id: 'b', ...PANE_PX.m, pin: { ...at, at: 2 } },
    ];
    const { rects } = layoutField(list, 1000, 600);
    expect(rects.b).toEqual({ x: 382, y: 218, ...PANE_PX.m });
    expect(rects.a).not.toEqual(rects.b);
  });

  it('seeds each project from its id', () => {
    expect(seed('chrischaps/soba')).toEqual(seed('chrischaps/soba'));
    expect(seed('chrischaps/soba')).not.toEqual(seed('chrischaps/seoul'));
  });
});
