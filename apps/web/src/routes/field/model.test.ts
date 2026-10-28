import { describe, expect, it } from 'vitest';
import { emptySnapshot, type Issue, type Project } from '@signal/shared';
import { age, fieldProjects, webUrl } from './model';

const NOW = Date.parse('2026-10-28T12:00:00Z');
const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id,
  path: `/dev/${id}`,
  remote: null,
  aliases: [],
  hidden: false,
  links: [],
  ...extra,
});
const issue = (projectId: string, n: number, extra: Partial<Issue> = {}): Issue => ({
  projectId,
  n,
  title: `#${n}`,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-28T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
  ...extra,
});

describe('fieldProjects', () => {
  const state = emptySnapshot();
  state.projects = {
    busy: project('busy'),
    quiet: project('quiet'),
    hidden: project('hidden', { hidden: true }),
  };
  state.issues = {
    'busy#1': issue('busy', 1),
    'busy#2': issue('busy', 2, { labels: ['needs-decision'] }),
    'busy#3': issue('busy', 3, { state: 'closed' }),
  };
  state.git.quiet = {
    projectId: 'quiet',
    branch: 'main',
    lastCommitAt: '2026-10-10T12:00:00Z',
    lastCommitSubject: 'old',
    dirtyCount: 0,
    weekly: [0, 0, 0, 0, 0, 0, 0, 0],
    weeksFrom: '2026-09-07T00:00:00Z',
  };
  state.sessions.s1 = {
    sessionId: 's1',
    pid: 1,
    projectId: 'quiet',
    cwd: '/dev/quiet',
    kind: 'cli',
    name: 's1',
    status: 'idle',
    issueN: null,
    rssBytes: 0,
    startedAt: '2026-10-28T09:00:00Z',
    seenAt: '2026-10-28T11:00:00Z',
  };

  const [busy, quiet] = fieldProjects(state, NOW);

  it('ranks by open work and leaves hidden repos out', () => {
    expect([busy!.id, quiet!.id]).toEqual(['busy', 'quiet']);
  });

  it('counts open issues and needs-decision ones', () => {
    expect(busy).toMatchObject({ open: 2, needs: 1, size: 'xl' });
    expect(quiet).toMatchObject({ open: 0, size: 'xs' });
  });

  it('takes the last touch from session activity when it is newer than the last commit', () => {
    expect(quiet!.touchedAt).toBe('2026-10-28T11:00:00Z');
    expect(quiet!.depth).toBe(0);
    expect(busy!.depth).toBe(3);
  });
});

describe('age and webUrl', () => {
  it('reads like the mock-up', () => {
    expect(age(0.001)).toBe('now');
    expect(age(8 / 24)).toBe('8h');
    expect(age(13.4)).toBe('13 days');
    expect(age(Infinity)).toBe('untouched');
  });

  it('turns a remote into a page', () => {
    expect(webUrl('https://github.com/chrischaps/Dashboard.git')).toBe(
      'https://github.com/chrischaps/Dashboard',
    );
    expect(webUrl('git@github.com:chrischaps/soba.git')).toBe('https://github.com/chrischaps/soba');
    expect(webUrl(null)).toBeNull();
  });
});
