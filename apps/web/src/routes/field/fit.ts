import type { PaneSize } from '../../ui/encodings';

// What a project pane has room for below its heading and above its footer (#130). Room is
// counted in lines: a trace, the count line, a row of claim ticks and a line of the last
// commit each take one. The numbers come from measuring each size with the sparkline in the
// footer. A pane without a size fills its container and isn't short of room.
const LINES: Record<PaneSize, number> = { xs: 0, s: 1, m: 2, l: 4, xl: 6 };
// Claim ticks that fit across one row at each width, three-digit issue numbers assumed.
const TICKS_PER_ROW: Record<PaneSize, number> = { xs: 0, s: 3, m: 4, l: 6, xl: 8 };
const MAX_TRACES = 3;
const MAX_TICKS = 8;
const MAX_TICK_ROWS = 2;
const MAX_SUBJECT_LINES = 2;

export interface PaneActivity<T, C> {
  /** Sessions working or waiting, in the order they should be drawn. */
  traces: readonly T[];
  idle: number;
  /** Open claims, lowest issue first. */
  claims: readonly C[];
}

/** The count line: one short line of what wasn't drawn, so it fits even the `s` pane. */
export interface PaneCount {
  /** Sessions working or waiting with no trace drawn. */
  live: number;
  /** True when some traces were drawn, so `live` reads `+N more`. */
  more: boolean;
  idle: number;
  /** Claims held with no tick drawn. */
  claims: number;
}

export interface PaneFit<T, C> {
  traces: T[];
  /** Null when there's nothing to count. */
  count: PaneCount | null;
  ticks: C[];
  /** Claims held beyond the ticks drawn, shown as `+N` at the end of the tick row. */
  ticksMore: number;
  /** Lines left for the last commit's subject. */
  subjectLines: number;
}

/**
 * Fit a project's activity into its pane, in a fixed order of importance: traces of agents at
 * work, then the count line, then claim ticks, then the last commit. Whatever doesn't fit is
 * counted on the count line, never dropped silently; the project page keeps the full lists.
 */
export function fitActivity<T, C>(
  { traces, idle, claims }: PaneActivity<T, C>,
  size: PaneSize | undefined,
): PaneFit<T, C> {
  let room = size ? LINES[size] : Infinity;
  const perRow = size ? TICKS_PER_ROW[size] : MAX_TICKS;
  // The `xs` pane keeps only its name and age; its project page has the rest.
  if (room === 0) return { traces: [], count: null, ticks: [], ticksMore: 0, subjectLines: 0 };

  // Traces first, keeping a line back for the count whenever there'd be anything to count.
  const wanted = Math.min(traces.length, MAX_TRACES);
  const counted = (shown: number) => traces.length > shown || idle > 0 || claims.length > 0;
  let shown = Math.min(wanted, room);
  if (shown > 0 && counted(shown) && shown >= room) shown = room - 1;
  shown = Math.max(0, shown);
  room -= shown;

  // Claim ticks need a row of their own and a line still free for the count, if any.
  const moreWorking = traces.length - shown;
  const countLine = moreWorking > 0 || idle > 0;
  let ticks: C[] = [];
  let ticksMore = 0;
  const tickRoom = room - (countLine ? 1 : 0);
  if (claims.length > 0 && tickRoom >= 1 && perRow > 0) {
    const rows = Math.min(tickRoom, MAX_TICK_ROWS, Math.ceil(claims.length / perRow));
    const slots = Math.min(rows * perRow, MAX_TICKS);
    // Overflow takes the last slot for its `+N`.
    const fit = claims.length <= slots ? claims.length : slots - 1;
    ticks = claims.slice(0, fit);
    ticksMore = claims.length - fit;
    room -= rows;
  }
  const claimsCounted = ticks.length === 0 ? claims.length : 0;

  const count =
    moreWorking > 0 || idle > 0 || claimsCounted > 0
      ? { live: moreWorking, more: shown > 0, idle, claims: claimsCounted }
      : null;
  if (count) room -= 1;

  return {
    traces: traces.slice(0, shown),
    count,
    ticks,
    ticksMore,
    subjectLines: Math.max(0, Math.min(MAX_SUBJECT_LINES, room)),
  };
}
