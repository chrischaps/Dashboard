import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINK_GRACE_MS, type Run, type RunStatus, type Session } from '@signal/shared';
import { createApp } from '../app.js';
import { contextFor, type Stop } from '../collectors/collector.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';
import { Store } from '../store/store.js';
import type { Claude } from './claude.js';
import { INTERRUPTED_ERROR, endInterruptedActions } from './interrupted.js';
import { CUT_OFF_ERROR, runReconciler } from './reconcile.js';
import { runsOf, type RunStart } from './runs.js';

// Runs left live by a restart or a missed session end (#327). The rows are shaped as Claude Code
// 2.1.358 printed them on 2026-12-24: a finished session keeps its row, with no pid or status,
// and a finished `--worktree` one is listed under the checkout.

const CAP = 'chrischaps/thecapitol';
const ROOT = 'C:/Users/chris/dev/TheCapitol';
const uuidOf = (id: string) => `${id}-0000-4000-8000-000000000000`;
const HOUR = 3_600_000;

interface Row {
  id: string;
  name: string;
  /** `working` has a process; `done` and `stopped` don't. */
  state: 'working' | 'done' | 'stopped';
  cwd?: string;
  startedAt?: number;
}

const print = (rows: Row[]): RunResult => ({
  stdout: JSON.stringify(
    rows.map((r, i) => ({
      id: r.id,
      sessionId: uuidOf(r.id),
      name: r.name,
      cwd: r.cwd ?? ROOT,
      kind: 'background',
      startedAt: r.startedAt ?? Date.now(),
      state: r.state,
      ...(r.state === 'working' ? { pid: 100 + i, status: 'busy' } : {}),
    })),
  ),
  stderr: '',
  exitCode: 0,
});

const project = {
  kind: 'project.upserted' as const,
  project: {
    id: CAP,
    name: 'The Capitol',
    path: ROOT,
    remote: null,
    aliases: [],
    hidden: false,
    links: [],
  },
};

const session = (id: string): Session => ({
  sessionId: uuidOf(id),
  pid: 1,
  projectId: CAP,
  cwd: ROOT,
  kind: 'background',
  name: id,
  status: 'working',
  issueN: null,
  rssBytes: 0,
  startedAt: '2026-12-24T00:00:00Z',
  seenAt: '2026-12-24T00:00:00Z',
});

const stops: Stop[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A reconciler on `store` that answers from `answer()`, and how to wait for its next look. */
async function reconciling(
  store: Store,
  answer: () => RunResult | Promise<RunResult>,
  now = Date.now,
) {
  let reads = 0;
  const said: string[] = [];
  let open!: () => void;
  const claude: Claude = async (args) => {
    expect(args).toEqual(['agents', '--json', '--all']);
    const out = await answer();
    reads++;
    return out;
  };
  stops.push(
    await runReconciler({
      claude,
      runs: runsOf(store),
      ready: new Promise<void>((r) => (open = r)),
      intervalMs: 5,
      now,
      log: (m) => said.push(m),
    }).start(contextFor(store, 'reconcile')),
  );
  return { ready: () => open(), reads: () => reads, said };
}

const settled = () => new Promise((r) => setTimeout(r, 40));

/** A run as it was made `ago` ms back. */
function made(store: Store, start: Partial<RunStart> & { ago?: number } = {}): Run {
  const { ago = HOUR, ...rest } = start;
  return runsOf(store, () => new Date(Date.now() - ago)).create({
    kind: 'agent',
    args: ['--bg', '-n', '#557 Grass'],
    status: 'running',
    target: 'worktree',
    projectId: CAP,
    issueN: 557,
    ...rest,
  });
}

const opened = () => {
  const store = Store.open({ path: ':memory:' });
  store.publish(project);
  return store;
};
const status = (store: Store, r: Run): RunStatus => store.run(r.id)!.status;

describe('a session that ended unheard', () => {
  it('ends the runs whose session is gone or finished, and no other', async () => {
    const store = opened();
    store.publish({ kind: 'session.status', session: session('aaaaaaaa') });
    const linked = (id: string, more: Partial<RunStart> & { ago?: number } = {}) =>
      made(store, { sessionId: uuidOf(id), result: { shortId: id, epic: 9 }, ...more });
    const gone = linked('00000001');
    const finished = linked('00000002');
    const onBoard = linked('aaaaaaaa');
    const unlisted = linked('00000003'); // alive, but the collector hasn't caught up with it
    const young = linked('00000004', { ago: LINK_GRACE_MS - 30_000 }); // or just resumed
    const waiting = [
      linked('00000005', { status: 'paused' }),
      made(store, { status: 'blocked' }),
      made(store, { status: 'queued', result: { queued: { at: 1, name: 'q' } } }),
    ];
    const away = [
      linked('00000006', { target: 'cloud' }),
      linked('00000007', { target: 'laptop' }),
      made(store, { status: 'queued', target: 'cloud' }),
    ];
    const t = await reconciling(store, () =>
      print([
        { id: '00000002', name: 'x', state: 'stopped' },
        { id: '00000003', name: 'x', state: 'working' },
      ]),
    );
    await settled();
    expect(t.reads()).toBe(0); // nothing is judged before the collectors' first pass
    expect(status(store, gone)).toBe('running');

    t.ready();
    await vi.waitFor(() => expect(status(store, gone)).toBe('done'));
    await settled();
    expect(store.run(gone.id)).toMatchObject({
      result: { shortId: '00000001', epic: 9, missedEnd: { session: 'gone' } },
    });
    expect(store.run(gone.id)!.endedAt).not.toBeNull();
    expect(store.run(finished.id)).toMatchObject({
      status: 'done',
      result: { missedEnd: { session: 'finished' } },
    });
    for (const r of [onBoard, unlisted, young]) expect(status(store, r)).toBe('running');
    for (const r of [...waiting, ...away]) expect(store.run(r.id)).toEqual(r);
  });

  it.each([
    ['exits 1', { stdout: '', stderr: 'no', exitCode: 1 }],
    ['exits 1 with a list', { ...print([]), exitCode: 1 }],
    ['prints no JSON', { stdout: 'Starting…', stderr: '', exitCode: 0 }],
    ['prints no list', { stdout: '{}', stderr: '', exitCode: 0 }],
  ])('a read that %s ends nothing, and the next good one does', async (_, bad) => {
    const store = opened();
    const gone = made(store, { sessionId: uuidOf('00000001') });
    const starting = made(store, { status: 'queued' });
    let answer: RunResult = bad;
    const t = await reconciling(store, () => answer);
    t.ready();
    await vi.waitFor(() => expect(t.reads()).toBeGreaterThan(2));
    expect(status(store, gone)).toBe('running');
    expect(status(store, starting)).toBe('queued');
    expect(t.said[0]).toMatch(/no run was ended/);
    answer = print([]);
    await vi.waitFor(() => expect(status(store, gone)).toBe('done'));
  });

  it('judges the runs as they are once claude has answered, not as they were', async () => {
    const store = opened();
    const run = made(store, { sessionId: uuidOf('00000001') });
    let answer!: (r: RunResult) => void;
    const t = await reconciling(store, () => new Promise<RunResult>((r) => (answer = r)));
    t.ready();
    await vi.waitFor(() => expect(answer).toBeDefined());
    // Chris pauses it meanwhile, and its session stops.
    runsOf(store).update(run.id, { status: 'paused' });
    answer(print([]));
    await settled();
    expect(status(store, run)).toBe('paused');
  });

  it("doesn't ask claude while every run is accounted for", async () => {
    const store = opened();
    store.publish({ kind: 'session.status', session: session('aaaaaaaa') });
    made(store, { sessionId: uuidOf('aaaaaaaa') });
    made(store, { status: 'blocked' });
    const t = await reconciling(store, () => print([]));
    t.ready();
    await settled();
    expect(t.reads()).toBe(0);
  });

  it('links a run whose session was never found in time, by its short id', async () => {
    const store = opened();
    const run = made(store, { result: { shortId: '00000001', worktree: 'w' } });
    const t = await reconciling(store, () =>
      print([{ id: '00000001', name: 'x', state: 'working' }]),
    );
    t.ready();
    await vi.waitFor(() => expect(store.run(run.id)!.sessionId).toBe(uuidOf('00000001')));
    expect(store.run(run.id)).toMatchObject({
      status: 'running',
      result: { shortId: '00000001', worktree: 'w' },
    });
  });
});

describe('a launch cut off while starting', () => {
  const at = (path: string) => `http://127.0.0.1:4317${path}`;

  /** Launches #557 against a claude that never answers, then takes signald down under it. */
  async function cutOff() {
    const home = mkdtempSync(join(tmpdir(), 'signal-home-'));
    const config = loadConfig(['--dev'], { SIGNAL_HOME: home });
    const db = join(home, 'signal.db');
    const before = Store.open({ path: db });
    before.publish(project);
    let asked = false;
    const app = createApp(config, {
      store: before,
      claude: () => ((asked = true), new Promise(() => {})),
    });
    void app.request(at('/api/launch'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signal-token': config.token },
      body: JSON.stringify({
        projectId: CAP,
        issues: [557],
        skillId: null,
        brief: '',
        model: 'haiku',
        mode: 'auto',
        target: 'worktree',
        perIssue: true,
        present: false,
      }),
    });
    await vi.waitFor(() => expect(asked).toBe(true));
    const run = before.liveRuns()[0]!;
    before.close();
    const store = Store.open({ path: db });
    expect(run).toMatchObject({ status: 'queued', sessionId: null });
    const name = run.args[run.args.indexOf('-n') + 1]!;
    const worktree = run.args[run.args.indexOf('--worktree') + 1]!;
    const cancel = () =>
      createApp(config, { store }).request(at(`/api/launch/queue/${run.id}/cancel`), {
        method: 'POST',
        headers: { 'x-signal-token': config.token },
      });
    return { store, run, name, worktree, cancel, started: Date.parse(run.startedAt) };
  }

  it('is linked to the session it started, as the launch would have left it', async () => {
    const { store, run, name, worktree, started } = await cutOff();
    const wt = (w: string) => `${ROOT}/.claude/worktrees/${w}`;
    const t = await reconciling(store, () =>
      print([
        { id: '0000000a', name, state: 'done', startedAt: started - HOUR }, // an earlier launch
        {
          id: '0000000b',
          name,
          state: 'working',
          startedAt: started + 50,
          cwd: wt('signal-557-x'),
        },
        { id: '0000000c', name, state: 'working', startedAt: started + 300, cwd: wt(worktree) },
        { id: '0000000d', name: 'another', state: 'working', startedAt: started + 10 },
      ]),
    );
    t.ready();
    await vi.waitFor(() => expect(status(store, run)).toBe('running'));
    expect(store.run(run.id)).toMatchObject({
      sessionId: uuidOf('0000000c'),
      endedAt: null,
      result: { shortId: '0000000c', worktree: join(ROOT, '.claude', 'worktrees', worktree) },
    });
    store.close();
  });

  it("is ended with its session, when that has finished, and never takes another run's", async () => {
    const { store, run, name, started } = await cutOff();
    // Launched again by hand since, and that one's session is its own.
    const again = made(store, { ago: 0, sessionId: uuidOf('0000000a') });
    const t = await reconciling(
      store,
      () =>
        print([
          { id: '0000000a', name, state: 'working', startedAt: started + 100 },
          { id: '0000000b', name, state: 'done', startedAt: started + 200 },
        ]),
      () => started + HOUR,
    );
    t.ready();
    await vi.waitFor(() => expect(status(store, run)).toBe('done'));
    expect(store.run(run.id)!.sessionId).toBe(uuidOf('0000000b'));
    expect(status(store, again)).toBe('running');
    store.close();
  });

  it('with no session, ends failed once the grace is up, so it can be launched again', async () => {
    const { store, run, cancel, started } = await cutOff();
    let now = started + LINK_GRACE_MS - 1;
    const t = await reconciling(
      store,
      () => print([]),
      () => now,
    );
    t.ready();
    await vi.waitFor(() => expect(t.reads()).toBeGreaterThan(1));
    expect(status(store, run)).toBe('queued'); // claude may still be starting it
    expect((await cancel()).status).toBe(409); // what left it stuck: "it is starting"
    now = started + LINK_GRACE_MS;
    await vi.waitFor(() => expect(status(store, run)).toBe('failed'));
    expect(store.run(run.id)!.result).toEqual({ error: CUT_OFF_ERROR });
    expect(store.liveRuns()).toEqual([]);
    store.close();
  });

  it("keeps its epic, and leaves a launch of this signald's own alone", async () => {
    const store = opened();
    const old = made(store, { status: 'queued', result: { epic: 9 } });
    const t = await reconciling(store, () => print([]));
    const own = made(store, { status: 'queued', issueN: 558 });
    t.ready();
    await vi.waitFor(() => expect(status(store, old)).toBe('failed'));
    await settled();
    expect(store.run(old.id)!.result).toEqual({ error: CUT_OFF_ERROR, epic: 9 });
    expect(status(store, own)).toBe('queued');
  });
});

describe('endInterruptedActions', () => {
  it('fails a one-shot action, saying it may have gone through, and leaves other kinds alone', async () => {
    const store = opened();
    const merge = made(store, { kind: 'action', args: ['pr', 'merge', '80'] });
    const agent = made(store);
    const runs = runsOf(store);
    const ended = await endInterruptedActions({ store, runs, vaultDir: () => null });
    expect(ended.map((r) => r.id)).toEqual([merge.id]);
    expect(store.run(merge.id)).toMatchObject({
      status: 'failed',
      result: { error: INTERRUPTED_ERROR },
    });
    expect(status(store, agent)).toBe('running');
  });
});
