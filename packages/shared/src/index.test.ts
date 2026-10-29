import { describe, expect, it } from 'vitest';
import { SIGNAL_HOST, SIGNAL_PORT } from './index.js';

describe('shared constants', () => {
  it('pins signald to localhost:4317', () => {
    expect(SIGNAL_HOST).toBe('127.0.0.1');
    expect(SIGNAL_PORT).toBe(4317);
  });
});

describe('reduce: notes.synced (#18)', () => {
  it('removes, then upserts, in one patch', async () => {
    const { emptySnapshot, reduce } = await import('./index.js');
    const note = (path: string, title: string) => ({
      path,
      title,
      date: null,
      projectId: null,
      cloudOnly: false,
      mtime: '2026-10-28T00:00:00.000Z',
    });
    const start = { ...emptySnapshot(), notes: { a: note('a', 'A'), b: note('b', 'B') } };
    const next = reduce(start, {
      entry: { id: 1, at: '', kind: 'notes.synced', projectId: null, ref: 'vault', summary: '' },
      event: { kind: 'notes.synced', upserted: [note('c', 'A renamed')], removed: ['a'] },
    });
    expect(Object.keys(next.notes).sort()).toEqual(['b', 'c']);
    expect(start.notes.a).toBeDefined();
  });
});

describe('pull requests (#77)', () => {
  it('reads the issue a branch is named for', async () => {
    const { branchIssue } = await import('./index.js');
    expect(branchIssue('issue-582')).toBe(582);
    expect(branchIssue('claude/issue-77-6d7c41')).toBe(77);
    expect(branchIssue('worktree-signal-28-b46c')).toBeNull();
    expect(branchIssue('reissue-4')).toBeNull();
    expect(branchIssue('main')).toBeNull();
  });

  it('finds the presentation link, preferring the line that says so', async () => {
    const { presentationIn } = await import('./index.js');
    const one = 'https://claude.ai/artifact/AAA';
    const two = 'https://claude.ai/code/artifact/0b2c-77';
    expect(presentationIn(`See ${one} for the spike.\n\n**Presentation:** ${two}`)).toBe(two);
    expect(presentationIn(`Presentation, with captures: [page](${one})`)).toBe(one);
    expect(presentationIn(`Before: ${one}`)).toBe(one);
    expect(presentationIn('Presentation: ~/OneDrive/Documents/Presentations/x.html')).toBeNull();
    expect(presentationIn(null)).toBeNull();
  });

  it('finds the session working on a PR: by #N in its name, else by its worktree', async () => {
    const { pullSession } = await import('./index.js');
    const session = (id: string, extra: object) => ({
      sessionId: id,
      pid: 1,
      projectId: 'a/b',
      cwd: 'C:/x',
      kind: 'background',
      name: id,
      status: 'working' as const,
      issueN: null,
      rssBytes: 0,
      startedAt: '2026-10-29T08:00:00Z',
      seenAt: '2026-10-29T08:00:00Z',
      ...extra,
    });
    const pr = { projectId: 'a/b', n: 76, headRef: 'worktree-x', issueN: 28 } as Parameters<
      typeof pullSession
    >[0];
    const worktree = {
      path: 'C:\\dev\\b\\.claude\\worktrees\\x',
      projectId: 'a/b',
      branch: 'worktree-x',
      issueN: null,
      dirtyCount: 0,
      unmergedCount: 0,
      onDefault: false,
      sizeBytes: null,
      mtime: null,
    };
    const old = session('old', { issueN: 28 });
    const recent = session('new', { issueN: 28, startedAt: '2026-10-29T09:00:00Z' });
    const elsewhere = session('other', { issueN: 28, projectId: 'c/d' });
    const inTree = session('tree', { cwd: 'C:/dev/b/.claude/worktrees/x' });
    expect(pullSession(pr, { old, recent, elsewhere, inTree }, {})?.sessionId).toBe('new');
    expect(pullSession(pr, { inTree }, { [worktree.path]: worktree })?.sessionId).toBe('tree');
    expect(pullSession(pr, { inTree }, {})).toBeNull();
  });
});
