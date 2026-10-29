import { lineRef, parsePatch, type DiffLine, type PullFile, type ReviewSpot } from '@signal/shared';

/**
 * The diff's geometry (#79). Every diff row is exactly `ROW` px (pr.css agrees), so a chunk of
 * rows has a known height before it's drawn. That's what lets the pane draw only the rows near
 * the screen: the rest are empty boxes of the right height, so the scrollbar is honest and
 * nothing jumps when they fill in.
 */
export const ROW = 20;
/** Rows drawn (or not) together: one IntersectionObserver target each. */
export const CHUNK = 50;

export interface FileLayout {
  file: PullFile;
  /** The file's rows, parsed once; empty while it's folded. */
  lines: DiffLine[];
  /** Whether its rows are shown: not folded, or unfolded by hand. */
  shown: boolean;
}

export function layoutFiles(files: PullFile[], unfolded: ReadonlySet<string>): FileLayout[] {
  return files.map((file) => {
    const shown = file.patch !== null && (file.collapse === null || unfolded.has(file.path));
    return { file, lines: shown ? parsePatch(file.patch!) : [], shown };
  });
}

/** The index of the last box whose top is at or above `y`; -1 above the first. */
export function fileAt(tops: readonly number[], y: number): number {
  let lo = 0;
  let hi = tops.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid]! <= y) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** `[start, end)` row ranges of `CHUNK` rows. */
export function chunks(rows: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < rows; i += CHUNK) out.push([i, Math.min(rows, i + CHUNK)]);
  return out;
}

// --- Line comments (#81) --------------------------------------------------------------------

/** Rows picked for a comment in one file: `from`..`to` by row index, `anchor` where it began. */
export interface Pick {
  path: string;
  anchor: number;
  from: number;
  to: number;
}

/** The hunk a row belongs to: the index of the nearest `@@` row at or above it. */
export function hunkOf(lines: readonly DiffLine[], index: number): number {
  for (let i = index; i >= 0; i--) if (lines[i]!.t === 'hunk') return i;
  return -1;
}

/**
 * A click on a row's number. A plain click picks that line; a shift-click stretches the pick
 * from where it began, but only inside one hunk, which is as far as GitHub lets a comment
 * reach. A hunk header or a note can't be picked.
 */
export function pickRow(
  was: Pick | null,
  path: string,
  lines: readonly DiffLine[],
  index: number,
  extend: boolean,
): Pick | null {
  const l = lines[index];
  if (!l || l.t === 'hunk' || l.t === 'note') return was;
  if (extend && was && was.path === path && hunkOf(lines, was.anchor) === hunkOf(lines, index))
    return {
      path,
      anchor: was.anchor,
      from: Math.min(was.anchor, index),
      to: Math.max(was.anchor, index),
    };
  return { path, anchor: index, from: index, to: index };
}

/** The spot a pick names: its last line, and its first when it's a range. */
export function pickSpot(lines: readonly DiffLine[], p: Pick): ReviewSpot | null {
  const end = lineRef(p.path, lines[p.to]!);
  const start = lineRef(p.path, lines[p.from]!);
  if (!end || !start) return null;
  return {
    path: p.path,
    side: end.side,
    line: end.line,
    start: p.from === p.to ? null : { side: start.side, line: start.line },
  };
}

/** Where each draft is drawn: under the row its last line is, by `side:line`. */
export function rowIndex(path: string, lines: readonly DiffLine[]): Map<string, number> {
  const out = new Map<string, number>();
  lines.forEach((l, i) => {
    const at = lineRef(path, l);
    if (at) out.set(`${at.side}:${at.line}`, i);
  });
  return out;
}
