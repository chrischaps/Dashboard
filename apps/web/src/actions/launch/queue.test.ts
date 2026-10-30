import { afterEach, describe, expect, it, vi } from 'vitest';
import type { QueuedPlace, Run, Session, Slots, Snapshot } from '@signal/shared';
import { pausedRows, queuedRows, workingView } from '../../routes/field/working';
import { reorderQueued, useQueueMoves } from './budget';
import { stageOf } from './model';
import { moveLabel, movesAt, refusedMove, withMoves } from './queue';

// Rearranging the queue (#151) and the paused state (#153), as the views draw them.

const run = (id: string, over: Partial<Run> = {}): Run => ({
  id,
  kind: 'agent',
  args: [],
  status: 'queued',
  startedAt: '2026-10-30T10:00:00Z',
  endedAt: null,
  sessionId: null,
  result: null,
  target: 'worktree',
  url: null,
  projectId: 'p',
  issueN: null,
  skillId: null,
  ...over,
});

const place = (at: number, name: string): QueuedPlace => ({ at, name, cwd: null, worktree: null });

/** A, B, C queued in that order. */
const queue = (): Slots['queue'] =>
  ['A', 'B', 'C'].map((id, i) => ({
    run: run(id, { result: { queued: place(i + 1, `#${id}`) } }),
    place: place(i + 1, `#${id}`),
    position: i + 1,
  }));
const order = (q: Slots['queue']) => q.map((e) => `${e.run.id}${e.position}`).join(' ');

describe('the queue’s row model (#151)', () => {
  it('next sends a run to the front', () => {
    expect(order(withMoves(queue(), [{ runId: 'C', to: movesAt(3, 3).next! }]))).toBe('C1 A2 B3');
  });

  it('up and down move one place, and renumber every row', () => {
    expect(order(withMoves(queue(), [{ runId: 'B', to: movesAt(2, 3).up! }]))).toBe('B1 A2 C3');
    expect(order(withMoves(queue(), [{ runId: 'B', to: movesAt(2, 3).down! }]))).toBe('A1 C2 B3');
  });

  it('applies moves in flight in the order they were asked, and drops a run that left', () => {
    const moves = [
      { runId: 'C', to: 1 },
      { runId: 'A', to: 3 },
      { runId: 'gone', to: 1 },
    ];
    expect(order(withMoves(queue(), moves))).toBe('C1 B2 A3');
  });

  it('offers no move that goes nowhere', () => {
    expect(movesAt(1, 3)).toEqual({ next: null, up: null, down: 2 });
    expect(movesAt(2, 3)).toEqual({ next: 1, up: 1, down: 3 });
    expect(movesAt(3, 3)).toEqual({ next: 1, up: 2, down: null });
    expect(movesAt(1, 1)).toEqual({ next: null, up: null, down: null });
  });

  it('labels name the run and its place, as cancel’s does', () => {
    expect(moveLabel('next', '#559 Pause', 3, 3)).toBe('Run #559 Pause next, now 3rd of 3');
    expect(moveLabel('up', '#559 Pause', 2, 3)).toBe('Move #559 Pause up one place, now 2nd of 3');
    expect(refusedMove(409, 'it is starting, so it’s no longer queued')).toMatch(
      /^It already started, so it can’t move/,
    );
    expect(refusedMove(404, 'no such launch')).toBe('no such launch');
  });
});

describe('a move on screen (#151)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useQueueMoves.setState({ pending: [], refused: {} });
  });

  it('moves at once, then settles; a 409 puts the row back and says it already started', async () => {
    let answer!: (r: Response) => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((r) => (answer = r)));
    const sent = reorderQueued('C', 1);
    // Drawn before signald has answered.
    expect(order(withMoves(queue(), useQueueMoves.getState().pending))).toBe('C1 A2 B3');
    answer(
      new Response(JSON.stringify({ error: 'it is starting, so it’s no longer queued' }), {
        status: 409,
      }),
    );
    expect(await sent).toMatch(/already started/);
    // Back where it was, and the refusal is kept for the view that drew it.
    expect(order(withMoves(queue(), useQueueMoves.getState().pending))).toBe('A1 B2 C3');
    expect(useQueueMoves.getState().refused.C).toMatch(/already started/);
  });

  it('an accepted move asks for the place it was drawn at', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      bodies.push([url, JSON.parse(init.body as string)]);
      return Promise.resolve(new Response('{}', { status: 200 }));
    });
    expect(await reorderQueued('B', 3)).toBeNull();
    expect(bodies).toEqual([['/api/launch/queue/B/move', { position: 3 }]]);
    expect(useQueueMoves.getState().pending).toEqual([]);
  });
});

describe('a paused session on screen (#153)', () => {
  const session = (sessionId: string, status: Session['status']): Session => ({
    sessionId,
    pid: 1,
    projectId: 'p',
    cwd: 'C:/dev/p/.claude/worktrees/x',
    kind: 'background',
    name: `#7 ${sessionId}`,
    status,
    issueN: 7,
    rssBytes: 0,
    startedAt: '2026-10-30T09:00:00Z',
    seenAt: '2026-10-30T10:00:00Z',
  });
  const pause = {
    sessionId: 's1',
    worktree: 'C:/dev/p/x',
    name: '#7 s1',
    at: '2026-10-30T10:00:00Z',
  };
  const state = (runs: Run[], sessions: Session[]) =>
    ({
      projects: { p: { id: 'p', name: 'P', hidden: false } },
      issues: {},
      sessions: Object.fromEntries(sessions.map((s) => [s.sessionId, s])),
      runs: Object.fromEntries(runs.map((r) => [r.id, r])),
    }) as unknown as Snapshot;

  it('is drawn from its run, not twice from a session row that still reads working', () => {
    const paused = run('r1', { status: 'paused', sessionId: 's1', issueN: 7, result: { pause } });
    const s = state([paused], [session('s1', 'working'), session('s2', 'working')]);
    const now = Date.parse('2026-10-30T10:05:00Z');
    expect(workingView(s, now).busy.map((r) => r.session.sessionId)).toEqual(['s2']);
    expect(pausedRows(s, now)).toMatchObject([
      { runId: 'r1', name: '#7 s1', ms: 300_000, error: null, issue: { n: 7 } },
    ]);
  });

  it('a pause asked of a busy session shows as pausing on its row', () => {
    const asked = run('r2', {
      status: 'running',
      sessionId: 's2',
      result: { pausing: '2026-10-30T10:00:00Z' },
    });
    const view = workingView(state([asked], [session('s2', 'working')]));
    expect(view.busy[0]!.pausing).toBe(true);
  });

  it('the launch form says paused, distinct from queued and from done', () => {
    const paused = run('r1', { status: 'paused', sessionId: 's1', result: { pause } });
    const outcome = { run: paused, name: '#7', ok: true, error: null };
    expect(stageOf(outcome, paused, { sessions: {} }, new Map(), 0).stage).toBe('paused');
  });

  it('a queued resume is marked as one in the queue', () => {
    const q = [
      { run: run('r1'), place: { ...place(1, '#7'), resume: pause }, position: 1 },
      { run: run('r3'), place: place(2, '#8'), position: 2 },
    ];
    expect(queuedRows({ queue: q }, state([], [])).map((r) => r.resumes)).toEqual([true, false]);
  });
});
