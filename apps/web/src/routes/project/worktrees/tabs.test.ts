import { describe, expect, it } from 'vitest';
import { emptySnapshot, type CiRun, type Issue, type Session, type Worktree } from '@signal/shared';
import { ciRows, formatDuration } from '../ci/model';
import { formatBytes, issueStatus, sessionsView } from '../sessions/model';
import { worktreesView } from './model';

// The Sessions, Worktrees and CI tabs (#16), on the shapes the Capitol had on 2026-10-28.

const P = 'chrischaps/thecapitol';

const issue = (n: number, more: Partial<Issue> = {}): Issue => ({
  projectId: P,
  n,
  title: `issue ${n}`,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-28T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
  ...more,
});

const worktree = (path: string, more: Partial<Worktree> = {}): Worktree => ({
  path,
  projectId: P,
  branch: null,
  issueN: null,
  dirtyCount: 0,
  unmergedCount: 0,
  onDefault: false,
  sizeBytes: null,
  mtime: null,
  ...more,
});

const session = (id: string, more: Partial<Session> = {}): Session => ({
  sessionId: id,
  pid: 1,
  projectId: P,
  cwd: 'C:\\Users\\chris\\dev\\TheCapitol',
  kind: 'interactive',
  name: id,
  status: 'idle',
  issueN: null,
  rssBytes: 0,
  startedAt: '2026-10-28T10:00:00Z',
  seenAt: '2026-10-28T12:00:00Z',
  ...more,
});

function capitol() {
  const s = emptySnapshot();
  s.projects[P] = {
    id: P,
    name: 'The Capitol',
    path: 'C:/Users/chris/dev/TheCapitol',
    remote: 'https://github.com/chrischaps/TheCapitol.git',
    aliases: [],
    hidden: false,
    links: [],
  };
  s.issues = {
    [`${P}#302`]: issue(302, { claimedBy: 'chris', claimedAt: '2026-10-27T00:00:00Z' }),
    [`${P}#557`]: issue(557, { labels: ['needs-decision'] }),
    [`${P}#545`]: issue(545, { state: 'closed', closedAt: '2026-10-28T08:00:00Z' }),
  };
  for (const w of [
    worktree('C:/Users/chris/dev/TheCapitol', { branch: 'master', onDefault: true }),
    worktree('C:/Users/chris/dev/TheCapitol-219', {
      branch: 'issue-219',
      issueN: 219,
      dirtyCount: 1,
    }),
    worktree('C:/Users/chris/dev/TheCapitol-216', {
      branch: 'issue-216',
      issueN: 216,
      dirtyCount: 1,
      sizeBytes: 2 * 1024 ** 3,
    }),
    worktree('C:/Users/chris/dev/TheCapitol-302', {
      branch: 'issue-302',
      issueN: 302,
      unmergedCount: 4,
    }),
  ])
    s.worktrees[w.path] = w;
  return s;
}

describe('issueStatus', () => {
  it('reads open, claimed, decide and closed from the snapshot', () => {
    const s = capitol();
    expect(issueStatus(s, P, 302)).toMatchObject({ text: 'claimed', inferred: false });
    expect(issueStatus(s, P, 557)).toMatchObject({ text: 'decide', tone: 'attention' });
    expect(issueStatus(s, P, 545)).toMatchObject({ text: 'closed', inferred: false });
    expect(issueStatus(s, P, null)).toBeNull();
  });

  it('calls an issue GitHub no longer lists open closed, but only once GitHub has reported', () => {
    expect(issueStatus(capitol(), P, 216)).toMatchObject({ text: 'closed', inferred: true });
    expect(issueStatus(emptySnapshot(), P, 216)).toMatchObject({ text: 'unknown' });
  });
});

describe('worktreesView', () => {
  it('flags the dirty ones and sorts the main checkout first, then by number', () => {
    const v = worktreesView(capitol(), P);
    expect(v.rows.map((r) => [r.name, r.flag])).toEqual([
      ['TheCapitol', null],
      ['TheCapitol-216', 'dirty'],
      ['TheCapitol-219', 'dirty'],
      ['TheCapitol-302', 'unmerged'],
    ]);
    expect(v.rows[0]!.main).toBe(true);
    expect(v.rows[1]!.issue).toMatchObject({ n: 216, text: 'closed' });
    expect(v).toMatchObject({ dirty: 2, unmerged: 1, measured: 1, measuredBytes: 2 * 1024 ** 3 });
  });

  it('counts the live sessions in each worktree', () => {
    const s = capitol();
    s.sessions = {
      a: session('a', { cwd: 'C:\\Users\\chris\\dev\\TheCapitol-302', status: 'working' }),
      b: session('b', { cwd: 'C:\\Users\\chris\\dev\\TheCapitol-302', status: 'done' }),
    };
    expect(worktreesView(s, P).rows.find((r) => r.name === 'TheCapitol-302')!.sessions).toBe(1);
  });
});

describe('sessionsView', () => {
  it('puts sessions waiting for you first and marks idle ones on closed issues', () => {
    const s = capitol();
    s.sessions = {
      a: session('a', { status: 'idle', issueN: 545, rssBytes: 300 * 1024 ** 2 }),
      b: session('b', { status: 'working', issueN: 302, rssBytes: 500 * 1024 ** 2 }),
      c: session('c', { status: 'waiting', rssBytes: 200 * 1024 ** 2 }),
      d: session('d', { projectId: 'someone/else' }),
    };
    const v = sessionsView(s, P);
    expect(v.rows.map((r) => r.session.sessionId)).toEqual(['c', 'b', 'a']);
    expect(v.rows.map((r) => r.stale)).toEqual([false, false, true]);
    expect(v).toMatchObject({ stale: 1, staleBytes: 300 * 1024 ** 2, rssBytes: 1000 * 1024 ** 2 });
    expect(v.rows[0]!.where).toBe('TheCapitol');
  });
});

describe('ciRows', () => {
  it('words each run and times the finished ones', () => {
    const run = (id: number, more: Partial<CiRun>): CiRun => ({
      projectId: P,
      id,
      workflow: 'CI',
      runNumber: id,
      status: 'completed',
      conclusion: 'success',
      sha: 'abcdef1234',
      url: `https://github.com/x/${id}`,
      createdAt: '2026-10-28T10:00:00Z',
      updatedAt: '2026-10-28T10:04:12Z',
      ...more,
    });
    const s = capitol();
    s.ci[P] = [
      run(3, { status: 'in_progress', conclusion: null }),
      run(2, { conclusion: 'failure' }),
      run(1, {}),
    ];
    expect(ciRows(s, P).map((r) => [r.text, r.tone, formatDuration(r.durationMs)])).toEqual([
      ['running', 'live', '—'],
      ['failure', 'attention', '4m 12s'],
      ['success', 'live', '4m 12s'],
    ]);
    expect(ciRows(s, 'nobody')).toEqual([]);
  });
});

describe('formatBytes', () => {
  it('reads like du -h', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(340 * 1024 ** 2)).toBe('340 MB');
    expect(formatBytes(23.8 * 1024 ** 3)).toBe('23.8 GB');
  });
});
