import { describe, expect, it } from 'vitest';
import { emptySnapshot, type Issue, type Project, type Session } from '@signal/shared';
import { fieldCounts } from './counts';

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id.split('/').pop()!,
  path: `/dev/${id}`,
  remote: `https://github.com/${id}.git`,
  aliases: [],
  hidden: false,
  links: [],
  ...extra,
});
const session = (id: string, status: Session['status']): Session => ({
  sessionId: id,
  pid: 1,
  projectId: 'a/x',
  cwd: `C:\\dev\\x-${id}`,
  kind: 'background',
  name: id,
  status,
  issueN: null,
  rssBytes: 0,
  startedAt: '2026-10-29T11:00:00Z',
  seenAt: '2026-10-29T12:00:00Z',
});
const issue = (projectId: string, n: number, extra: Partial<Issue> = {}): Issue => ({
  projectId,
  n,
  title: `#${n}`,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-29T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
  ...extra,
});

describe('fieldCounts', () => {
  it('counts nothing on an empty snapshot', () => {
    expect(fieldCounts(emptySnapshot())).toEqual({
      open: 0,
      sessions: 0,
      working: 0,
      claims: 0,
      needs: 0,
    });
  });

  it('counts working sessions and the decisions waiting, as the Field bar does', () => {
    const state = emptySnapshot();
    state.projects = { 'a/x': project('a/x'), 'a/hid': project('a/hid', { hidden: true }) };
    state.sessions = {
      s1: session('s1', 'working'),
      s2: session('s2', 'working'),
      s3: session('s3', 'waiting'),
      s4: session('s4', 'done'),
      s5: session('s5', 'failed'),
      // Nor its sessions (#154): the Working pane leaves them out.
      s6: { ...session('s6', 'working'), projectId: 'a/hid' },
      s7: { ...session('s7', 'working'), projectId: null },
    };
    state.issues = {
      'a/x#1': issue('a/x', 1, { labels: ['needs-decision'] }),
      'a/x#2': issue('a/x', 2, { claimedBy: 'MSI-1' }),
      'a/x#3': issue('a/x', 3, { labels: ['needs-decision'], state: 'closed' }),
      // A hidden project's issues aren't on the Field, so they don't count, open or claimed.
      'a/hid#4': issue('a/hid', 4, { labels: ['needs-decision'] }),
      'a/hid#5': issue('a/hid', 5, { claimedBy: 'MSI-2' }),
    };
    expect(fieldCounts(state)).toEqual({
      open: 2,
      sessions: 4,
      working: 3,
      claims: 1,
      needs: 1,
    });
  });
});
