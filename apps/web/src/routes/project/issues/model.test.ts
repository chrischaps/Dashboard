import { describe, expect, it } from 'vitest';
import { emptySnapshot, type Issue, type Session, type Snapshot } from '@signal/shared';
import {
  DEFAULT_FILTER,
  filterRows,
  issueRows,
  labelFacets,
  moveCursor,
  nextSort,
  sortRows,
  type IssueRow,
} from './model';
import { getIssueSelection, useSelectionStore } from './selection';

const issue = (n: number, over: Partial<Issue> = {}): Issue => ({
  projectId: 'me/a',
  n,
  title: `issue ${n}`,
  state: 'open',
  labels: [],
  updatedAt: `2026-10-${String(n).padStart(2, '0')}T00:00:00Z`,
  claimedBy: null,
  claimedAt: null,
  ...over,
});

const session = (issueN: number, status: Session['status']): Session => ({
  sessionId: `s${issueN}`,
  pid: null,
  projectId: 'me/a',
  cwd: '',
  kind: '',
  name: '',
  status,
  issueN,
  rssBytes: 0,
  startedAt: '',
  seenAt: '',
});

function snapshot(issues: Issue[], sessions: Session[] = []): Snapshot {
  const s = emptySnapshot();
  s.issues = Object.fromEntries(issues.map((i) => [`${i.projectId}#${i.n}`, i]));
  s.sessions = Object.fromEntries(sessions.map((x) => [x.sessionId, x]));
  return s;
}

const ns = (rows: IssueRow[]) => rows.map((r) => r.n);

describe('issueRows', () => {
  it("takes only this project's issues and gives each its status", () => {
    const s = snapshot(
      [
        issue(1, { labels: ['needs-decision'], claimedBy: 'x' }),
        issue(2, { claimedBy: 'x' }),
        issue(3, { claimedBy: 'x' }),
        issue(4),
        issue(5, { state: 'closed' }),
        issue(6, { projectId: 'me/b' }),
      ],
      [session(2, 'working'), session(3, 'idle')],
    );
    const rows = issueRows(s, 'me/a');
    expect(Object.fromEntries(rows.map((r) => [r.n, r.status]))).toEqual({
      1: 'decide', // a decision outranks a claim
      2: 'working',
      3: 'claimed', // its session is idle
      4: 'ready',
      5: 'closed',
    });
  });
});

describe('issueRows: epics (#134)', () => {
  it('never offers an epic as ready, and marks one with every sub-issue closed', () => {
    const s = snapshot(
      [
        issue(101, { labels: ['epic'], subIssues: { total: 7, completed: 7 }, claimedBy: 'x' }),
        issue(131, { labels: ['epic'], subIssues: { total: 2, completed: 0 } }),
        issue(132, { labels: ['epic'] }), // nothing linked yet
        issue(133, { subIssues: { total: 1, completed: 1 } }), // no label: still an epic
        issue(134, { labels: ['epic'], subIssues: { total: 2, completed: 2 }, state: 'closed' }),
        issue(135, { labels: ['epic'], subIssues: { total: 3, completed: 1 }, claimedBy: 'y' }),
      ],
      [session(133, 'working')],
    );
    const rows = issueRows(s, 'me/a');
    expect(Object.fromEntries(rows.map((r) => [r.n, r.status]))).toEqual({
      101: 'closeout', // ahead of its (stale) claim
      131: 'epic',
      132: 'epic',
      133: 'working', // someone is closing it out
      134: 'closed',
      135: 'claimed',
    });
    expect(rows.find((r) => r.n === 131)!.subIssues).toEqual({ total: 2, completed: 0 });
    expect(rows.find((r) => r.n === 132)!.subIssues).toBeNull();
  });

  it('sorts close-out right after decisions, and tracking epics after ready work', () => {
    const s = snapshot([
      issue(1),
      issue(2, { labels: ['epic'], subIssues: { total: 2, completed: 1 } }),
      issue(3, { labels: ['epic'], subIssues: { total: 2, completed: 2 } }),
      issue(4, { labels: ['needs-decision'] }),
    ]);
    expect(ns(sortRows(issueRows(s, 'me/a'), { key: 'status', dir: 'asc' }))).toEqual([4, 3, 1, 2]);
  });
});

describe('issueRows identity', () => {
  it('keeps the row of an unchanged issue, so memoized rows skip a patch', () => {
    const s = snapshot([issue(1), issue(2)], [session(2, 'idle')]);
    const a = issueRows(s, 'me/a');
    const b = issueRows({ ...s, issues: { ...s.issues } }, 'me/a');
    expect(b[0]).toBe(a[0]);
    // A session starting on #2 changes its status, so #2 gets a new row.
    const c = issueRows({ ...s, sessions: { s2: session(2, 'working') } }, 'me/a');
    expect(c.find((r) => r.n === 2)).not.toBe(a.find((r) => r.n === 2));
    expect(c.find((r) => r.n === 1)).toBe(a.find((r) => r.n === 1));
  });
});

describe('filterRows', () => {
  const rows = issueRows(
    snapshot([
      issue(1, { title: 'Grass caps the faucet', labels: ['economy'] }),
      issue(2, { title: 'Console: the mint', labels: ['devtools', 'economy'] }),
      issue(3, { title: 'Station packing', labels: ['client'] }),
      issue(4, { title: 'An old one', labels: ['economy'], state: 'closed' }),
    ]),
    'me/a',
  );

  it('shows open issues by default', () => {
    expect(ns(filterRows(rows, DEFAULT_FILTER))).toEqual([1, 2, 3]);
  });

  it('filters by state', () => {
    expect(ns(filterRows(rows, { ...DEFAULT_FILTER, state: 'closed' }))).toEqual([4]);
    expect(ns(filterRows(rows, { ...DEFAULT_FILTER, state: 'all' }))).toEqual([1, 2, 3, 4]);
  });

  it('keeps rows carrying any chosen label', () => {
    expect(ns(filterRows(rows, { ...DEFAULT_FILTER, labels: ['devtools', 'client'] }))).toEqual([
      2, 3,
    ]);
  });

  it('searches the number, title and labels, every word, ignoring case', () => {
    const q = (query: string) => ns(filterRows(rows, { ...DEFAULT_FILTER, query }));
    expect(q('GRASS')).toEqual([1]);
    expect(q('#3')).toEqual([3]);
    expect(q('economy mint')).toEqual([2]);
    expect(q('  ')).toEqual([1, 2, 3]);
    expect(q('nothing')).toEqual([]);
  });
});

describe('labelFacets', () => {
  const rows = issueRows(
    snapshot([
      issue(1, { labels: ['economy'] }),
      issue(2, { labels: ['devtools', 'economy'] }),
      issue(3, { labels: ['zeta'], state: 'closed' }),
    ]),
    'me/a',
  );

  it('counts labels in the current state, most used first', () => {
    expect(labelFacets(rows, { state: 'open', labels: [] })).toEqual([
      { label: 'economy', count: 2 },
      { label: 'devtools', count: 1 },
    ]);
  });

  it('keeps a chosen label listed even when no row in this state has it', () => {
    expect(labelFacets(rows, { state: 'open', labels: ['zeta'] })).toContainEqual({
      label: 'zeta',
      count: 0,
    });
  });
});

describe('sortRows', () => {
  const rows = issueRows(
    snapshot([
      issue(3, { title: 'banana', updatedAt: '2026-10-01T00:00:00Z' }),
      issue(1, { title: 'Apple', labels: ['needs-decision'], updatedAt: '2026-10-03T00:00:00Z' }),
      issue(2, { title: 'cherry', claimedBy: 'x', updatedAt: '2026-10-02T00:00:00Z' }),
      issue(4, { title: 'apple', updatedAt: '2026-10-02T00:00:00Z' }),
    ]),
    'me/a',
  );

  it('sorts by number, title, status and update time', () => {
    expect(ns(sortRows(rows, { key: 'n', dir: 'desc' }))).toEqual([4, 3, 2, 1]);
    expect(ns(sortRows(rows, { key: 'n', dir: 'asc' }))).toEqual([1, 2, 3, 4]);
    // Case-insensitive, ties broken newest number first.
    expect(ns(sortRows(rows, { key: 'title', dir: 'asc' }))).toEqual([4, 1, 3, 2]);
    expect(ns(sortRows(rows, { key: 'status', dir: 'asc' }))).toEqual([1, 2, 4, 3]);
    expect(ns(sortRows(rows, { key: 'updated', dir: 'desc' }))).toEqual([1, 4, 2, 3]);
  });

  it('does not touch its input', () => {
    const before = ns(rows);
    sortRows(rows, { key: 'n', dir: 'asc' });
    expect(ns(rows)).toEqual(before);
  });

  it('flips a column on a second click, starts a new one in its natural direction', () => {
    expect(nextSort({ key: 'n', dir: 'desc' }, 'n')).toEqual({ key: 'n', dir: 'asc' });
    expect(nextSort({ key: 'n', dir: 'desc' }, 'title')).toEqual({ key: 'title', dir: 'asc' });
    expect(nextSort({ key: 'n', dir: 'asc' }, 'updated')).toEqual({ key: 'updated', dir: 'desc' });
  });
});

describe('moveCursor', () => {
  const order = [9, 7, 5];
  it('starts at the top, moves one row, and stops at the ends', () => {
    expect(moveCursor(order, null, 1)).toBe(9);
    expect(moveCursor(order, 9, 1)).toBe(7);
    expect(moveCursor(order, 5, 1)).toBe(5);
    expect(moveCursor(order, 9, -1)).toBe(9);
  });
  it('starts again from the top when the cursor row was filtered away', () => {
    expect(moveCursor(order, 42, 1)).toBe(9);
  });
  it('has nowhere to go in an empty table', () => {
    expect(moveCursor([], 9, 1)).toBeNull();
  });
});

describe('the selection store', () => {
  const { toggle, set, clear } = useSelectionStore.getState();

  it('starts empty for any project', () => {
    expect(getIssueSelection('nobody/here')).toEqual([]);
  });

  it('keeps each project apart, in the order picked', () => {
    toggle('me/a', 557);
    toggle('me/a', 562);
    toggle('me/b', 1);
    expect(getIssueSelection('me/a')).toEqual([557, 562]);
    expect(getIssueSelection('me/b')).toEqual([1]);
    toggle('me/a', 557);
    expect(getIssueSelection('me/a')).toEqual([562]);
  });

  it('sets without duplicates and clears', () => {
    set('me/a', [3, 1, 3]);
    expect(getIssueSelection('me/a')).toEqual([3, 1]);
    clear('me/a');
    expect(getIssueSelection('me/a')).toEqual([]);
  });
});
