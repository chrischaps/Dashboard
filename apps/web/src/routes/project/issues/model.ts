import { epicStage, type Issue, type Snapshot, type SubIssues } from '@signal/shared';

// The Issues tab's data (#15): one row per issue, then filter and sort. Everything here is pure,
// so the table is a function of the snapshot and the view, and the tests can pin it down.

/**
 * Where an issue stands for someone picking work. `decide` is an open issue labelled
 * `needs-decision` (it waits on a person, not an agent); `working` has a live session on it;
 * `claimed` has a claim branch but nothing running; `ready` is open and free.
 *
 * An epic (#134) is never picked itself, so it never reads `ready`: `epic` while its sub-issues
 * are open, `closeout` once they're all closed and its own Done-when wants checking end to end.
 */
export type IssueStatus =
  'decide' | 'working' | 'closeout' | 'claimed' | 'ready' | 'epic' | 'closed';

/** Its word and glyph, so the state never rests on color alone. */
export const STATUS_TEXT: Record<IssueStatus, string> = {
  decide: '◆ decide',
  working: '● working',
  closeout: '◈ close out',
  claimed: '○ claimed',
  ready: 'ready',
  epic: '◇ epic',
  closed: '✓ closed',
};

/** The order a status sort uses: what needs a person first, what's done last. */
const STATUS_RANK: Record<IssueStatus, number> = {
  decide: 0,
  closeout: 1,
  working: 2,
  claimed: 3,
  ready: 4,
  epic: 5,
  closed: 6,
};

export const DECIDE_LABEL = 'needs-decision';

export interface IssueRow {
  n: number;
  title: string;
  labels: string[];
  status: IssueStatus;
  updatedAt: string;
  claimedBy: string | null;
  /** An epic's sub-issues, for the "3/7" beside its status. */
  subIssues: SubIssues | null;
  /** What search looks in: `#n`, the title and the labels, lower-cased. */
  haystack: string;
}

export function statusOf(issue: Issue, working: ReadonlySet<number>): IssueStatus {
  if (issue.state === 'closed') return 'closed';
  if (issue.labels.includes(DECIDE_LABEL)) return 'decide';
  if (working.has(issue.n)) return 'working';
  const epic = epicStage(issue);
  // Ahead of a claim: an epic's claim is often a stale one from whoever filed or tracked it.
  if (epic === 'closeout') return 'closeout';
  if (issue.claimedBy) return 'claimed';
  return epic === 'tracking' ? 'epic' : 'ready';
}

/**
 * Rows already made, by the issue they came from. `reduce()` keeps an unchanged issue's object,
 * so a patch that touches one issue yields one new row, and the table's memoized rows let the
 * other ninety be.
 */
const made = new WeakMap<Issue, IssueRow>();

/** This project's issues as rows, in no particular order (`sortRows` gives one). */
export function issueRows(state: Snapshot, projectId: string): IssueRow[] {
  const working = new Set<number>();
  for (const s of Object.values(state.sessions))
    if (s.projectId === projectId && s.status === 'working' && s.issueN != null)
      working.add(s.issueN);
  return Object.values(state.issues)
    .filter((i) => i.projectId === projectId)
    .map((i) => {
      const status = statusOf(i, working);
      const had = made.get(i);
      if (had?.status === status) return had;
      const row: IssueRow = {
        n: i.n,
        title: i.title,
        labels: i.labels,
        status,
        updatedAt: i.updatedAt,
        claimedBy: i.claimedBy,
        subIssues: i.subIssues ?? null,
        haystack: `#${i.n} ${i.title} ${i.labels.join(' ')}`.toLowerCase(),
      };
      made.set(i, row);
      return row;
    });
}

/** Open, closed, or both. The snapshot holds every open issue and the recently closed ones. */
export type StateFilter = 'open' | 'closed' | 'all';

export interface IssueFilter {
  state: StateFilter;
  /** Show rows carrying any of these labels; empty shows every row. */
  labels: string[];
  /** Words to find, all of them, anywhere in `#n`, the title or the labels. */
  query: string;
}

export const DEFAULT_FILTER: IssueFilter = { state: 'open', labels: [], query: '' };

const inState = (r: IssueRow, s: StateFilter) =>
  s === 'all' || (s === 'closed') === (r.status === 'closed');

export function filterRows(rows: readonly IssueRow[], f: IssueFilter): IssueRow[] {
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean);
  const labels = new Set(f.labels);
  return rows.filter(
    (r) =>
      inState(r, f.state) &&
      (labels.size === 0 || r.labels.some((l) => labels.has(l))) &&
      words.every((w) => r.haystack.includes(w)),
  );
}

/**
 * The labels worth offering as filters: those on rows in the current state, most used first,
 * with how many rows carry each. Labels already chosen stay listed (at 0 if need be), so a
 * chip never vanishes from under the pointer.
 */
export function labelFacets(
  rows: readonly IssueRow[],
  f: Pick<IssueFilter, 'state' | 'labels'>,
): { label: string; count: number }[] {
  const counts = new Map<string, number>(f.labels.map((l) => [l, 0]));
  for (const r of rows) {
    if (!inState(r, f.state)) continue;
    for (const l of r.labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export type SortKey = 'n' | 'title' | 'status' | 'updated';
export interface IssueSort {
  key: SortKey;
  dir: 'asc' | 'desc';
}

/** Newest number first, as GitHub lists them. */
export const DEFAULT_SORT: IssueSort = { key: 'n', dir: 'desc' };

/** The way a column sorts on its first click: numbers and times newest first, words A→Z. */
export const FIRST_DIR: Record<SortKey, IssueSort['dir']> = {
  n: 'desc',
  title: 'asc',
  status: 'asc',
  updated: 'desc',
};

/** Click a header: the same column flips, another column starts in its natural direction. */
export const nextSort = (s: IssueSort, key: SortKey): IssueSort =>
  s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: FIRST_DIR[key] };

const COMPARE: Record<SortKey, (a: IssueRow, b: IssueRow) => number> = {
  n: (a, b) => a.n - b.n,
  title: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }),
  status: (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status],
  updated: (a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0),
};

/** A new sorted array. Ties fall back to newest number first, so the order is always total. */
export function sortRows(rows: readonly IssueRow[], s: IssueSort): IssueRow[] {
  const sign = s.dir === 'asc' ? 1 : -1;
  const by = COMPARE[s.key];
  return [...rows].sort((a, b) => sign * by(a, b) || b.n - a.n);
}

/**
 * The cursor after j (+1) or k (-1): the next visible row, clamped at the ends. A cursor that
 * a filter hid starts again from the top.
 */
export function moveCursor(order: readonly number[], cursor: number | null, step: 1 | -1) {
  if (order.length === 0) return null;
  const i = cursor === null ? -1 : order.indexOf(cursor);
  if (i < 0) return order[0]!;
  return order[Math.min(order.length - 1, Math.max(0, i + step))]!;
}
