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

// What a project pane's meta line has room for (#141). The line shares the heading's row with
// the open count, so its room is the pane's inner width less the count's column. The meta face
// is monospaced, so room is counted in characters; the widths below were measured at 11 px.
const INNER: Record<PaneSize, number> = { xs: 108, s: 148, m: 200, l: 284, xl: 394 };
const COUNT_SIZE: Record<PaneSize, number> = { xs: 0, s: 26, m: 32, l: 42, xl: 56 };
const CH = 7.92; // One character, tracking included; ✓ ◆ ⤴ measure the same or less.
const SEP = 19.92; // ` · ` between items.
const BADGE_EDGE = 14; // The review badge's padding and border.
const BADGE_GAP = 8; // Before the badge, which takes no ` · `.
const HEAD_GAP = 12; // Between the heading and the count.
const DIGIT = 0.58; // One Oxanium digit, in ems of the count.
const COUNT_LABEL = 4 * CH; // `OPEN`, wider than one or two digits on most panes.
const MIN_BRANCH = 5; // Fewer characters than this read as noise, so the branch drops instead.
const SLACK = 2; // Sub-pixel rounding.

export interface MetaParts {
  branch: string | null;
  /** `ci ✓` and the like, from `ciLabel`. */
  ci: string | null;
  /** `10 days`, `3h`, from `age`. */
  age: string;
  /** PRs ready for review; the badge is kept whatever else gives way. */
  review: number;
  /** The freshness tag's words when the pane's sources are behind, else null. */
  stale: string | null;
  /** The open count drawn beside the heading; undefined when none is drawn. */
  open: number | undefined;
}

export interface MetaFit {
  /** Whether to draw the branch; CSS truncates it into whatever room is left. */
  branch: boolean;
  ci: string | null;
  age: string | null;
  stale: 'words' | 'glyph' | null;
}

/** Room for the meta line, in pixels, beside a count of `open` (none drawn when undefined). */
export function metaRoom(size: PaneSize, open: number | undefined): number {
  if (open === undefined) return INNER[size];
  const digits = String(Math.max(0, Math.round(open))).length;
  return INNER[size] - HEAD_GAP - Math.max(COUNT_LABEL, digits * DIGIT * COUNT_SIZE[size]);
}

/**
 * The width of a fitted meta line, not counting the branch, which takes what's left. The badge
 * is drawn without a ` · ` before it (its box sets it apart), first on `xs` and after the age
 * on the rest.
 */
export function metaWidth(parts: MetaParts, fit: MetaFit, size?: PaneSize): number {
  const badge = parts.review > 0 ? (2 + String(parts.review).length) * CH + BADGE_EDGE : 0;
  const before = [fit.ci, fit.age].filter(Boolean) as string[];
  const items = [
    ...before.map((t) => t.length * CH),
    ...(fit.stale && parts.stale
      ? [(fit.stale === 'words' ? 2 + parts.stale.length : 1) * CH]
      : []),
  ];
  let width = items.reduce((sum, w) => sum + w, 0) + Math.max(0, items.length - 1) * SEP;
  if (badge > 0 && items.length > 0) {
    // On `xs` the badge leads and the next item takes a dot; otherwise the badge follows CI and
    // the age with a gap, and the freshness tag after it keeps its dot.
    const afterGap = size === 'xs' || before.length === 0 ? SEP : BADGE_GAP;
    width += afterGap;
  }
  return width + badge;
}

const shortAge = (age: string) => age.replace(/^(\d+) days?$/, '$1d');
const shortCi = (ci: string) => ci.replace(/^ci /, '');

/**
 * Fit a project's meta line beside its open count, so it never runs under the count. Things
 * give way in a fixed order: the branch, then the freshness tag's words (its glyph stays and
 * the words are in its tooltip), then the long age (`10 days` → `10d`), then CI's word (`ci ✓`
 * → `✓`), then the freshness glyph (the Field's header still says a source is behind), then
 * the age (depth already shows it), then CI. The review badge never gives way (#78).
 */
export function fitMeta(parts: MetaParts, size: PaneSize | undefined): MetaFit {
  const full: MetaFit = {
    branch: !!parts.branch,
    ci: parts.ci,
    age: parts.age,
    // The smallest pane only ever has room for the glyph.
    stale: parts.stale === null ? null : size === 'xs' ? 'glyph' : 'words',
  };
  if (!size) return full;
  const room = metaRoom(size, parts.open) - SLACK;

  let fit: MetaFit = { ...full, branch: false };
  const used = metaWidth(parts, fit, size);
  const branchMin = Math.min(MIN_BRANCH, parts.branch?.length ?? 0) * CH;
  if (full.branch && used + (used > 0 ? SEP : 0) + branchMin <= room)
    return { ...fit, branch: true };

  const steps: ((f: MetaFit) => MetaFit)[] = [
    (f) => (f.stale ? { ...f, stale: 'glyph' } : f),
    (f) => (f.age ? { ...f, age: shortAge(f.age) } : f),
    (f) => (f.ci ? { ...f, ci: shortCi(f.ci) } : f),
    (f) => ({ ...f, stale: null }),
    (f) => ({ ...f, age: null }),
    (f) => ({ ...f, ci: null }),
  ];
  for (const step of steps) {
    if (metaWidth(parts, fit, size) <= room) break;
    fit = step(fit);
  }
  return fit;
}
