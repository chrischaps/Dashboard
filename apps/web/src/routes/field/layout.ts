// Free-form placement for the Field (DESIGN.md §3). Each pane has a home seeded by its project
// id, so the Field looks the same on every visit; a pane the user dragged keeps their spot as a
// pin. Panes never overlap: each one lands on the free spot nearest its home.

export interface LayoutItem {
  id: string;
  w: number;
  h: number;
  /** Where the user dropped it, as fractions of the free room (0..1 on each axis). */
  pin?: Pin;
}

export interface Pin {
  u: number;
  v: number;
  /** When it was dropped (ms). The latest drop is placed first, so it wins its spot. */
  at: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FieldLayout {
  rects: Record<string, Rect>;
  /** At least the height asked for; more when the panes didn't fit. */
  height: number;
}

export interface LayoutOptions {
  /** Clear space between panes. Covers the few px a tilted pane's near edge grows by. */
  gap?: number;
  /** Space kept clear along the bottom (the legend sits there). */
  reserveBottom?: number;
}

/** FNV-1a: a small, stable hash so a project's home never moves between visits. */
export function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Two numbers in 0..1 from a project id. */
export function seed(id: string): { u: number; v: number } {
  const a = hash(id);
  const b = hash(`${id}\u0000v`);
  return { u: a / 0xffffffff, v: b / 0xffffffff };
}

const overlaps = (a: Rect, b: Rect, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * Places every pane inside `width` × `height` without overlap. Pins go first (latest drop
 * first), then the rest from the largest down, so big panes get the spots nearest their homes.
 * Big panes' homes are drawn toward the middle; small ones drift out to the edges.
 */
export function layoutField(
  items: readonly LayoutItem[],
  width: number,
  height: number,
  { gap = 16, reserveBottom = 0 }: LayoutOptions = {},
): FieldLayout {
  // Whole pixels throughout, so every candidate spot is exact and gaps never round away.
  width = Math.floor(width);
  const maxArea = Math.max(1, ...items.map((i) => i.w * i.h));
  const order = [...items].sort((a, b) => {
    if (a.pin && b.pin) return b.pin.at - a.pin.at || a.id.localeCompare(b.id);
    if (a.pin || b.pin) return a.pin ? -1 : 1;
    return b.w * b.h - a.w * a.h || a.id.localeCompare(b.id);
  });

  let room = Math.max(Math.floor(height) - reserveBottom, ...items.map((i) => i.h));
  for (;;) {
    const placed = place(order, width, room, gap, maxArea);
    if (placed) return { rects: placed, height: room + reserveBottom };
    // Didn't fit: grow by a row of the tallest pane and try again from scratch.
    room += Math.ceil(Math.max(...items.map((i) => i.h)) / 2) + gap;
  }
}

function place(
  order: readonly LayoutItem[],
  width: number,
  room: number,
  gap: number,
  maxArea: number,
): Record<string, Rect> | null {
  const rects: Record<string, Rect> = {};
  const done: Rect[] = [];
  for (const item of order) {
    const w = Math.min(item.w, width);
    const freeX = Math.max(0, width - w);
    const freeY = Math.max(0, room - item.h);
    let { u, v } = item.pin ?? seed(item.id);
    if (!item.pin) {
      const pull = 0.55 * Math.sqrt((item.w * item.h) / maxArea);
      u += (0.5 - u) * pull;
      v += (0.4 - v) * pull;
    }
    const home = { x: Math.round(clamp(u, 0, 1) * freeX), y: Math.round(clamp(v, 0, 1) * freeY) };

    // Candidate spots: home, the walls, and flush against every placed pane. Any free spot can
    // slide left and up until it touches one of these, so if a spot exists, one is listed.
    const xs = new Set([home.x, 0, freeX]);
    const ys = new Set([home.y, 0, freeY]);
    for (const r of done) {
      xs.add(r.x + r.w + gap).add(r.x - gap - w);
      ys.add(r.y + r.h + gap).add(r.y - gap - item.h);
    }

    let best: Rect | null = null;
    let bestD = Infinity;
    for (const x of xs) {
      if (x < 0 || x > freeX) continue;
      for (const y of ys) {
        if (y < 0 || y > freeY) continue;
        const d = (x - home.x) ** 2 + (y - home.y) ** 2;
        if (d >= bestD) continue;
        const r = { x, y, w, h: item.h };
        if (done.some((o) => overlaps(r, o, gap))) continue;
        best = r;
        bestD = d;
      }
    }
    if (!best) return null;
    rects[item.id] = best;
    done.push(best);
  }
  return rects;
}

/** The pin for a pane dropped at (x, y), as fractions of the free room. */
export function pinFor(rect: Rect, width: number, height: number, at: number): Pin {
  const freeX = Math.max(1, width - rect.w);
  const freeY = Math.max(1, height - rect.h);
  return { u: clamp(rect.x / freeX, 0, 1), v: clamp(rect.y / freeY, 0, 1), at };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
