import { describe, expect, it } from 'vitest';
import { emptySnapshot, type Snapshot } from '@signal/shared';
import { tabCounts } from './model';
import { PROJECT_TAB_KEYS } from './route';
import { IssueFocusSlot, PROJECT_TABS } from './seams';

describe('PROJECT_TABS', () => {
  it('has one entry per tab key, in the order of DESIGN.md §4', () => {
    expect(PROJECT_TABS.map((t) => t.key)).toEqual([...PROJECT_TAB_KEYS]);
    expect(PROJECT_TABS.map((t) => t.label)).toEqual([
      'Board',
      'Issues',
      'Sessions',
      'Vault',
      'Worktrees',
      'CI',
    ]);
  });

  it('gives every tab a component', () => {
    for (const t of PROJECT_TABS) expect(typeof t.Tab).toBe('function');
  });

  it('names the Issue focus slot', () => {
    expect(typeof IssueFocusSlot).toBe('function');
  });
});

describe('tabCounts', () => {
  it('counts only this project: open issues, live sessions, notes, worktrees', () => {
    const s: Snapshot = emptySnapshot();
    const issue = (projectId: string, n: number, state: 'open' | 'closed') => ({
      projectId,
      n,
      title: '',
      state,
      labels: [],
      updatedAt: '',
      claimedBy: null,
      claimedAt: null,
    });
    s.issues = {
      a1: issue('me/a', 1, 'open'),
      a2: issue('me/a', 2, 'closed'),
      b1: issue('me/b', 1, 'open'),
    };
    const session = (id: string, projectId: string, status: 'working' | 'done') => ({
      sessionId: id,
      pid: null,
      projectId,
      cwd: '',
      kind: '',
      name: '',
      status,
      issueN: null,
      rssBytes: 0,
      startedAt: '',
      seenAt: '',
    });
    s.sessions = { s1: session('s1', 'me/a', 'working'), s2: session('s2', 'me/a', 'done') };
    s.notes = {
      n1: { path: 'n1', title: '', date: null, projectId: 'me/a', cloudOnly: false, mtime: '' },
    };
    expect(tabCounts(s, 'me/a')).toEqual({ issues: 1, sessions: 1, vault: 1, worktrees: 0 });
    expect(tabCounts(s, 'me/b')).toEqual({ issues: 1, sessions: 0, vault: 0, worktrees: 0 });
  });
});
