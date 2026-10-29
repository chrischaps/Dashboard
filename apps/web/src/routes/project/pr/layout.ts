import { parsePatch, type DiffLine, type PullFile } from '@signal/shared';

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
