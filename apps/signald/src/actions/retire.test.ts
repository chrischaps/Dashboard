import { describe, expect, it } from 'vitest';
import { emptySnapshot, type Issue, type Session, type Snapshot } from '@signal/shared';
import { validateConfigLayer } from '../registry/config.js';
import { contextFor } from '../collectors/collector.js';
import { Store } from '../store/store.js';
import { due, retirer, watchIdle } from './retire.js';
import { runsOf } from './runs.js';

const MIN = 60_000;
const P = 'a/signal';

const session = (id: string, extra: Partial<Session> = {}): Session => ({
  sessionId: `${id.padEnd(8, '0')}-0000-4000-8000-000000000000`,
  pid: 1,
  projectId: P,
  cwd: `/dev/signal/.claude/worktrees/${id}`,
  kind: 'background',
  name: id,
  status: 'idle',
  issueN: 27,
  rssBytes: 0,
  startedAt: '2026-10-29T00:00:00.000Z',
  seenAt: '2026-10-29T00:00:00.000Z',
  ...extra,
});

function fixture(sessions: Session[], issue: Partial<Issue> = { state: 'closed' }): Snapshot {
  const s = emptySnapshot();
  s.issues[`${P}#27`] = {
    projectId: P,
    n: 27,
    title: 'sweep',
    state: 'open',
    labels: [],
    updatedAt: '2026-10-29T00:00:00.000Z',
    claimedBy: null,
    claimedAt: null,
    ...issue,
  };
  for (const x of sessions) s.sessions[x.sessionId] = x;
  return s;
}

const thirty = () => 30;
const names = (list: { session: Session }[]) => list.map((d) => d.session.name);
/** Every session in `state` seen idle `minutes` ago. */
const idleFor = (state: Snapshot, minutes: number) => {
  const since = new Map<string, number>();
  watchIdle(state, since, -minutes * MIN);
  return since;
};

describe('due', () => {
  it('retires a background session idle past the limit on a closed issue', () => {
    const s = fixture([session('done')]);
    expect(names(due(s, idleFor(s, 31), thirty, 0))).toEqual(['done']);
    expect(due(s, idleFor(s, 29), thirty, 0)).toEqual([]);
  });

  it('leaves a project that has not opted in', () => {
    const s = fixture([session('done')]);
    expect(due(s, idleFor(s, 999), () => null, 0)).toEqual([]);
  });

  it('never touches an interactive, busy, issue-less or open-issue session', () => {
    const s = fixture([
      session('app', { kind: 'interactive' }),
      session('busy', { status: 'working' }),
      session('loose', { issueN: null }),
    ]);
    expect(due(s, idleFor(s, 999), thirty, 0)).toEqual([]);
    const open = fixture([session('open')], { state: 'open' });
    expect(due(open, idleFor(open, 999), thirty, 0)).toEqual([]);
  });

  it('keeps a session whose worktree has uncommitted files, as Sweep does', () => {
    const s = fixture([session('dirty')]);
    s.worktrees['/dev/signal/.claude/worktrees/dirty'] = {
      path: '/dev/signal/.claude/worktrees/dirty',
      projectId: P,
      branch: 'issue-27',
      issueN: 27,
      dirtyCount: 2,
      unmergedCount: 0,
      onDefault: false,
      sizeBytes: null,
      mtime: null,
    };
    expect(due(s, idleFor(s, 999), thirty, 0)).toEqual([]);
  });
});

describe('watchIdle', () => {
  it('restarts the clock when a session works again, and forgets one that has gone', () => {
    const s = fixture([session('a'), session('b')]);
    const since = idleFor(s, 60);
    s.sessions[session('a').sessionId]!.status = 'working';
    delete s.sessions[session('b').sessionId];
    watchIdle(s, since, 0);
    expect(since.size).toBe(0);
  });
});

describe('retirer', () => {
  it('stops a due session once, with claude stop, recorded as an action run', async () => {
    const store = Store.open({ path: ':memory:' });
    const calls: string[][] = [];
    let clock = 0;
    const rule = retirer({
      after: () => 30,
      claude: (args) => {
        calls.push([...args]);
        return Promise.resolve({ stdout: 'stopped', stderr: '', exitCode: 0 });
      },
      runs: runsOf(store),
      intervalMs: 5,
      now: () => clock,
      log: () => {},
    });
    const state = fixture([session('done')]);
    const ctx = { ...contextFor(store, 'retire'), snapshot: () => state };
    const stopRule = await rule.start(ctx);
    await new Promise((r) => setTimeout(r, 20)); // seen idle at 0, not yet due
    clock = 31 * MIN;
    await new Promise((r) => setTimeout(r, 40)); // due, stopped, and never again
    await stopRule();

    expect(calls).toEqual([['stop', 'done0000']]);
    const runs = Object.values(store.snapshot().runs);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ kind: 'action', status: 'done', issueN: 27 });
    expect(runs[0]!.result).toMatchObject({ verb: 'stop', retired: 'idle 30m on closed #27' });
    store.close();
  });
});

describe('retireAfterMinutes', () => {
  it('is a whole number of minutes', () => {
    const layer = (m: unknown) =>
      validateConfigLayer({ projects: { x: { retireAfterMinutes: m } } });
    expect(layer(60)).toEqual({ ok: true, layer: { projects: { x: { retireAfterMinutes: 60 } } } });
    for (const bad of [0, 1.5, '60', -5]) expect(layer(bad).ok).toBe(false);
  });
});
