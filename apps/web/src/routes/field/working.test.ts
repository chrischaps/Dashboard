import { describe, expect, it } from 'vitest';
import {
  emptySnapshot,
  slotsOf,
  type Issue,
  type Project,
  type Run,
  type Session,
} from '@signal/shared';
import { elapsed, moved, queuedRows, restingLabel, slotsMeta, workingView } from './working';

const NOW = Date.parse('2026-10-29T12:00:00Z');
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
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  sessionId: id,
  pid: 1,
  projectId: 'a/capitol',
  cwd: `C:\\dev\\TheCapitol-${id}`,
  kind: 'background',
  name: id,
  status: 'working',
  issueN: null,
  rssBytes: 0,
  startedAt: '2026-10-29T11:00:00Z',
  seenAt: '2026-10-29T12:00:00Z',
  ...extra,
});
const issue = (projectId: string, n: number, title: string): Issue => ({
  projectId,
  n,
  title,
  state: 'open',
  labels: [],
  updatedAt: '2026-10-29T00:00:00Z',
  claimedBy: null,
  claimedAt: null,
});

describe('workingView', () => {
  const state = emptySnapshot();
  state.projects = {
    'a/capitol': project('a/capitol'),
    'a/signal': project('a/signal', { name: 'Signal' }),
    'a/hidden': project('a/hidden', { hidden: true }),
  };
  state.issues = { 'a/capitol#561': issue('a/capitol', 561, 'Where the money goes') };
  const put = (s: Session) => (state.sessions[s.sessionId] = s);
  put(session('late', { startedAt: '2026-10-29T11:50:00Z', issueN: 561 }));
  put(session('early', { projectId: 'a/signal', startedAt: '2026-10-29T08:30:00Z', issueN: 89 }));
  put(session('asks', { status: 'waiting', startedAt: '2026-10-29T10:00:00Z' }));
  put(session('stray', { projectId: null, cwd: 'C:\\scratch\\spike\\', name: '' }));
  put(session('nap', { status: 'idle', startedAt: '2026-10-27T09:00:00Z' }));
  put(session('broke', { status: 'failed', startedAt: '2026-10-28T09:00:00Z' }));
  // Left out: done (Landed's, #86) and anything in a hidden project.
  put(session('landed', { status: 'done' }));
  put(session('secret', { projectId: 'a/hidden' }));

  const view = workingView(state, NOW);

  it('lists working and waiting sessions, the longest-running first', () => {
    expect(view.busy.map((r) => r.key)).toEqual(['early', 'asks', 'stray', 'late']);
    expect(view.busy[0]!.ms).toBe(3.5 * 3_600_000);
  });

  it('folds idle and failed sessions apart, and leaves done and hidden ones out', () => {
    expect(view.resting.map((r) => r.key)).toEqual(['nap', 'broke']);
    expect(restingLabel(view.resting)).toBe('1 idle · 1 failed');
    const keys = [...view.busy, ...view.resting].map((r) => r.key);
    expect(keys).not.toContain('landed');
    expect(keys).not.toContain('secret');
  });

  it('names the project and the issue, with its title once GitHub has it', () => {
    const late = view.busy.find((r) => r.key === 'late')!;
    expect(late.projectName).toBe('capitol');
    expect(late.issue).toEqual({ n: 561, title: 'Where the money goes' });
    const early = view.busy[0]!;
    expect(early.projectName).toBe('Signal');
    expect(early.issue).toEqual({ n: 89, title: null });
  });

  it('names a session outside any project by its folder, and a nameless one by its id', () => {
    const stray = view.busy.find((r) => r.key === 'stray')!;
    expect(stray.projectId).toBeNull();
    expect(stray.projectName).toBe('spike');
    expect(stray.name).toBe('stray');
  });

  it('counts the projects the busy rows span', () => {
    expect(view.projects).toBe(3);
  });

  it('is empty with nothing running', () => {
    expect(workingView(emptySnapshot(), NOW)).toEqual({ busy: [], resting: [], projects: 0 });
  });
});

describe('restingLabel', () => {
  it('says only what is folded', () => {
    const v = workingView(
      { ...emptySnapshot(), sessions: { a: session('a', { status: 'idle' }) } },
      NOW,
    );
    expect(restingLabel(v.resting)).toBe('1 idle');
  });
});

describe('elapsed', () => {
  it('reads to the minute, then hours, then days', () => {
    expect(elapsed(null)).toBe('—');
    expect(elapsed(30_000)).toBe('<1m');
    expect(elapsed(42 * 60_000)).toBe('42m');
    expect(elapsed(3 * 3_600_000 + 5 * 60_000)).toBe('3h 05m');
    expect(elapsed(2 * 86_400_000 + 4 * 3_600_000 + 59 * 60_000)).toBe('2d 4h');
  });
});

describe('moved', () => {
  it('names sessions that arrived or changed status, not ones that only refreshed', () => {
    const before = {
      a: session('a'),
      b: session('b', { status: 'waiting' }),
      gone: session('gone'),
    };
    const after = {
      a: session('a', { seenAt: '2026-10-29T12:01:00Z', rssBytes: 9 }),
      b: session('b', { status: 'working' }),
      new: session('new'),
    };
    expect([...moved(before, after)].sort()).toEqual(['b', 'new']);
  });
});

describe('the queue in the Working pane (#133)', () => {
  const queued = (id: string, at: number, extra: Partial<Run> = {}): Run => ({
    id,
    kind: 'agent',
    args: [],
    status: 'queued',
    startedAt: new Date(at).toISOString(),
    endedAt: null,
    sessionId: null,
    result: { queued: { at, name: `#${id} waits`, cwd: null, worktree: null } },
    target: 'worktree',
    url: null,
    projectId: 'a/capitol',
    issueN: 7,
    skillId: null,
    ...extra,
  });

  it('lists queued launches oldest first, with their place and how long they have waited', () => {
    const s = emptySnapshot();
    s.projects['a/capitol'] = project('a/capitol', { name: 'The Capitol' });
    s.issues['a/capitol#7'] = issue('a/capitol', 7, 'Grass caps the faucet');
    const runs = [queued('later', NOW - 60_000), queued('first', NOW - 300_000, { issueN: null })];
    const slots = slotsOf({ sessions: [], runs }, 2, NOW);
    expect(queuedRows(slots, s, NOW)).toEqual([
      expect.objectContaining({
        runId: 'first',
        projectName: 'The Capitol',
        issue: null,
        name: '#first waits',
        position: 1,
        ms: 300_000,
      }),
      expect.objectContaining({
        runId: 'later',
        issue: { n: 7, title: 'Grass caps the faucet' },
        position: 2,
        ms: 60_000,
      }),
    ]);
  });

  it('shows used / budget only when a budget is set', () => {
    const sessions = [
      session('a'),
      session('b', { status: 'waiting' }),
      session('c', { status: 'idle' }),
    ];
    expect(slotsMeta(slotsOf({ sessions, runs: [] }, null, NOW))).toBeNull();
    expect(slotsMeta(slotsOf({ sessions, runs: [] }, 3, NOW))).toBe('2 / 3 slots');
    expect(slotsMeta(slotsOf({ sessions, runs: [queued('q', NOW)] }, 2, NOW))).toBe(
      '2 / 2 slots · 1 queued',
    );
  });
});
