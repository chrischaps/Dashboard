import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LaunchAnswer, LaunchBody, Session } from '@signal/shared';
import {
  RESUME_PROMPT,
  pauseSessionPath,
  pausedOf,
  queueOf,
  queuedPlace,
  resumePausedPath,
  slotsUsed,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';
import { Store } from '../store/store.js';
import type { Claude } from './claude.js';
import { RESUME_GRACE_MS, finishEndedRuns, launcher } from './launch.js';
import { runsOf } from './runs.js';

// Pausing a session to free its slot (#153), on what #152 measured (docs/spikes/claude-pause.md):
// `claude stop` then `claude --bg --resume <uuid> "<prompt>"` wakes the same session in its own
// worktree. The fake claude below keeps a table of sessions as `claude agents --json --all`
// lists them, and plays stop and resume as the spike saw them, the copy trap included.

const CAP = 'chrischaps/thecapitol';
const ROOT = 'C:/Users/chris/dev/TheCapitol';
const wt = (name: string) => `${ROOT}/.claude/worktrees/${name}`;
const shortId = (i: number) => (0x20000000 + i).toString(16);
const uuidOf = (id: string) => `${id}-0000-4000-8000-000000000000`;

const ok = (stdout: string): RunResult => ({ stdout, stderr: '', exitCode: 0 });
const bgOut = (id: string, name: string) => `backgrounded \u00b7 ${id} \u00b7 ${name}\n`;

interface Row {
  id: string;
  sessionId: string;
  name: string;
  cwd: string;
  pid: number | null;
}

/**
 * A claude that launches, lists, stops and resumes. A resume of a session that's still running,
 * or with `copies` set, starts a copy with a new id, as `claude --bg --resume` does (spike §5).
 */
function fakeClaude() {
  const rows: Row[] = [];
  const calls: { args: readonly string[]; cwd?: string }[] = [];
  const opts = { copies: false, refuseStop: false };
  const add = (name: string, cwd: string) => {
    const id = shortId(rows.length);
    rows.push({ id, sessionId: uuidOf(id), name, cwd, pid: 9000 + rows.length });
    return id;
  };
  const claude: Claude = (args, o) => {
    calls.push({ args, cwd: o?.cwd });
    if (args[0] === 'agents')
      return Promise.resolve(
        ok(
          JSON.stringify(
            rows.map((r) => ({
              ...(r.pid ? { pid: r.pid, status: 'idle' } : {}),
              id: r.id,
              sessionId: r.sessionId,
              cwd: r.cwd,
              kind: 'background',
              name: r.name,
              state: 'done',
            })),
          ),
        ),
      );
    if (args[0] === 'stop') {
      if (opts.refuseStop) return Promise.resolve({ stdout: '', stderr: 'no', exitCode: 1 });
      const row = rows.find((r) => r.id === args[1]);
      if (row) row.pid = null;
      return Promise.resolve(ok(`stopped ${args[1]}`));
    }
    if (args[0] === '--bg' && args[1] === '--resume') {
      const row = rows.find((r) => r.sessionId === args[2]);
      if (!row || row.pid || opts.copies) {
        const id = add(row?.name ?? 'a copy', o?.cwd ?? ROOT);
        return Promise.resolve(ok(bgOut(id, row?.name ?? 'a copy')));
      }
      row.pid = 9500;
      return Promise.resolve(ok(bgOut(row.id, row.name)));
    }
    const name = args[args.indexOf('-n') + 1]!;
    const w = args.includes('--worktree') ? wt(args[args.indexOf('--worktree') + 1]!) : ROOT;
    return Promise.resolve(ok(bgOut(add(name, w), name)));
  };
  return { claude, calls, rows, opts };
}

function seeded(store = Store.open({ path: ':memory:' })) {
  store.publishAll([
    {
      kind: 'project.upserted',
      project: {
        id: CAP,
        name: 'The Capitol',
        path: ROOT,
        remote: null,
        aliases: [],
        hidden: false,
        links: [],
      },
    },
    ...[557, 558, 559].map((n) => ({
      kind: 'issue.updated' as const,
      issue: {
        projectId: CAP,
        n,
        title: `issue ${n}`,
        state: 'open' as const,
        labels: [],
        updatedAt: '2026-10-30T00:00:00Z',
        claimedBy: null,
        claimedAt: null,
      },
    })),
  ]);
  return store;
}

const body = (issues: number[]): LaunchBody => ({
  projectId: CAP,
  issues,
  skillId: null,
  brief: 'work on it',
  model: 'haiku',
  mode: 'auto',
  target: 'worktree',
  perIssue: true,
  present: false,
});

/** A background session as the sessions collector would publish it. */
const listed = (
  sessionId: string,
  status: Session['status'],
  cwd: string,
  issueN: number | null = null,
) => ({
  kind: 'session.status' as const,
  session: {
    sessionId,
    pid: 7000,
    projectId: CAP,
    cwd,
    kind: 'background' as const,
    name: `#${issueN ?? '?'} session`,
    status,
    issueN,
    rssBytes: 1,
    startedAt: '2026-10-30T00:00:00Z',
    seenAt: '2026-10-30T00:00:00Z',
  },
});

const launcherFor = (store: Store, claude: Claude, budget: number | null) =>
  launcher({
    claude,
    runs: runsOf(store),
    snapshot: () => store.snapshot(),
    laptop: () => null,
    agentBudget: () => budget,
    occupancy: () => ({ sessions: store.sessions(), runs: store.liveRuns() }),
    sleep: () => Promise.resolve(),
    linkTimeoutMs: 0,
  });

/**
 * `agentBudget: 2`, two sessions Signal launched (#557, #558) now working, and #559 queued
 * behind them. Each running run knows its session (as `link` would have put it there).
 */
async function full(store = seeded()) {
  const fake = fakeClaude();
  const l = launcherFor(store, fake.claude, 2);
  const runs = runsOf(store);
  const started = await l.launch(body([557, 558]));
  for (const o of started.outcomes) {
    const row = fake.rows.find((r) => r.name === o.name)!;
    runs.update(o.run.id, { sessionId: row.sessionId });
    store.publish(listed(row.sessionId, 'working', row.cwd, o.run.issueN));
  }
  const queued = await l.launch(body([559]));
  expect(queued.outcomes[0]!.queued).toEqual({ position: 1 });
  const [a, b] = started.outcomes.map((o) => store.run(o.run.id)!);
  return { store, l, fake, a: a!, b: b!, queued: queued.outcomes[0]!.run };
}

/** The worktree a launched run recorded (`launchBg`), which a pause keeps. */
const worktreeOf = (run: { result: unknown }) => (run.result as { worktree: string }).worktree;

const occupancy = (store: Store) => ({ sessions: store.sessions(), runs: store.liveRuns() });

describe('pausing a session (#153)', () => {
  it('budget 2, two working and one queued: pausing one starts the queued run', async () => {
    const { store, l, fake, a, queued } = await full();
    expect(slotsUsed(occupancy(store), Date.now())).toBe(2);
    expect(l.drain().runs).toEqual([]);

    // Between turns: the session is idle, so the pause is made at once.
    store.publish(listed(a.sessionId!, 'idle', wt('x'), 557));
    store.publish(listed(a.sessionId!, 'working', fake.rows[0]!.cwd, 557)); // and busy again
    const pausedNow = await l.pause(a.sessionId!, true);
    expect(pausedNow).toMatchObject({ ok: true, pausing: false });
    expect(fake.calls.at(-1)!.args).toEqual(['stop', a.sessionId!.slice(0, 8)]);

    const paused = store.run(a.id)!;
    expect(paused.status).toBe('paused');
    expect(pausedOf(paused)).toMatchObject({
      sessionId: a.sessionId,
      worktree: worktreeOf(a),
      name: expect.stringContaining('#557'),
    });
    // The collector still lists it working for a poll or two after the stop (spike §1); the
    // slot is free from the pause all the same.
    expect(store.snapshot().sessions[a.sessionId!]!.status).toBe('working');
    expect(slotsUsed(occupancy(store), Date.now())).toBe(1);

    const drained = l.drain();
    expect(drained.runs.map((r) => r.id)).toEqual([queued.id]);
    await drained.started;
    expect(store.run(queued.id)!.status).toBe('running');
    store.close();
  });

  it('a paused run is not finished when its session ends', async () => {
    const { store, l, a } = await full();
    store.publish(listed(a.sessionId!, 'idle', wt('x'), 557));
    await l.pause(a.sessionId!);
    store.publish({ kind: 'session.ended', sessionId: a.sessionId! });
    finishEndedRuns(store.liveRuns(), a.sessionId!, runsOf(store));
    expect(store.run(a.id)!.status).toBe('paused');
    expect(store.run(a.id)!.endedAt).toBeNull();
    store.close();
  });

  it('a busy session waits for its next idle or waiting, then pauses', async () => {
    const { store, l, fake, a } = await full();
    const asked = await l.pause(a.sessionId!);
    expect(asked).toMatchObject({ ok: true, pausing: true, run: { status: 'running' } });
    expect(fake.calls.some((c) => c.args[0] === 'stop')).toBe(false);
    // Asking twice doesn't move the time it was asked.
    const again = await l.pause(a.sessionId!);
    expect(again.ok && again.run.result).toEqual(asked.ok && asked.run.result);
    // Still working: nothing yet.
    expect(l.settle()).toEqual([]);
    expect(store.run(a.id)!.status).toBe('running');

    store.publish(listed(a.sessionId!, 'waiting', fake.rows[0]!.cwd, 557));
    expect(l.settle().map((r) => [r.id, r.status])).toEqual([[a.id, 'paused']]);
    await Promise.resolve();
    expect(fake.calls.filter((c) => c.args[0] === 'stop')).toHaveLength(1);
    // A second settle finds nothing pausing.
    expect(l.settle()).toEqual([]);
    store.close();
  });

  it('calls off a pending pause, and a refused stop leaves the session running', async () => {
    const { store, l, fake, a, b } = await full();
    await l.pause(a.sessionId!);
    const off = await l.resume(a.id, 'last');
    expect(off).toMatchObject({ ok: true, run: { status: 'running' } });
    expect(store.run(a.id)!.result).not.toHaveProperty('pausing');
    store.publish(listed(a.sessionId!, 'idle', fake.rows[0]!.cwd, 557));
    expect(l.settle()).toEqual([]);

    fake.opts.refuseStop = true;
    const refused = await l.pause(b.sessionId!, true);
    expect(refused).toMatchObject({ ok: false, status: 502 });
    expect(store.run(b.id)!.status).toBe('running');
    store.close();
  });

  it('refuses what it can’t pause: unknown, interactive, already paused', async () => {
    const { store, l, a } = await full();
    expect(await l.pause('nope')).toMatchObject({ ok: false, status: 404 });
    store.publish({
      ...listed('i', 'idle', ROOT),
      session: { ...listed('i', 'idle', ROOT).session, kind: 'interactive' },
    });
    expect(await l.pause('i')).toMatchObject({ ok: false, status: 409 });
    store.publish(listed(a.sessionId!, 'idle', wt('x'), 557));
    await l.pause(a.sessionId!);
    expect(await l.pause(a.sessionId!)).toMatchObject({
      ok: false,
      status: 409,
      error: 'it is already paused',
    });
    store.close();
  });

  it('a session started from a terminal gets a run, so the queue can bring it back', async () => {
    const store = seeded();
    const fake = fakeClaude();
    const id = fake.rows.length;
    fake.rows.push({
      id: shortId(id),
      sessionId: uuidOf(shortId(id)),
      name: 'by hand',
      cwd: wt('by-hand'),
      pid: 1,
    });
    store.publish(listed(uuidOf(shortId(id)), 'idle', wt('by-hand'), 558));
    const l = launcherFor(store, fake.claude, 2);
    const done = await l.pause(uuidOf(shortId(id)));
    expect(done).toMatchObject({
      ok: true,
      run: { status: 'paused', target: 'worktree', issueN: 558, projectId: CAP },
    });
    expect(pausedOf(done.ok ? done.run : (null as never))!.worktree).toBe(wt('by-hand'));
    store.close();
  });
});

describe('resuming a paused session (#153)', () => {
  /** #557 paused, #559 started in its slot: the budget is full again. */
  async function pausedOne() {
    const f = await full();
    f.store.publish(listed(f.a.sessionId!, 'idle', f.fake.rows[0]!.cwd, 557));
    await f.l.pause(f.a.sessionId!);
    f.store.publish({ kind: 'session.ended', sessionId: f.a.sessionId! });
    await f.l.drain().started;
    const third = f.fake.rows.find((r) => r.name.includes('#559'))!;
    f.store.publish(listed(third.sessionId, 'working', third.cwd, 559));
    return f;
  }

  it('queued at the back, it resumes in its own worktree when a slot frees', async () => {
    const { store, l, fake, a, b } = await pausedOne();
    const back = await l.resume(a.id, 'last');
    expect(back).toMatchObject({ ok: true, run: { status: 'queued' } });
    expect(queuedPlace(store.run(a.id)!)!.resume).toMatchObject({ sessionId: a.sessionId });
    expect(l.drain().runs).toEqual([]); // the budget is full

    store.publish({ kind: 'session.ended', sessionId: b.sessionId! });
    finishEndedRuns(store.liveRuns(), b.sessionId!, runsOf(store));
    const drained = l.drain();
    expect(drained.runs.map((r) => r.id)).toEqual([a.id]);
    const [outcome] = await drained.started;
    expect(outcome).toMatchObject({ ok: true });

    // Resumed, not relaunched: the full uuid, the prompt, and the worktree it was paused in.
    const resume = fake.calls.find((c) => c.args[1] === '--resume')!;
    expect(resume.args).toEqual(['--bg', '--resume', a.sessionId, RESUME_PROMPT]);
    expect(resume.cwd).toBe(worktreeOf(a));
    expect(store.run(a.id)).toMatchObject({
      status: 'running',
      sessionId: a.sessionId,
      result: { shortId: a.sessionId!.slice(0, 8), resumed: { at: expect.any(String) } },
    });
    store.close();
  });

  it('“resume now” starts it at once, past a full budget', async () => {
    const { store, l, fake, a } = await pausedOne();
    expect(slotsUsed(occupancy(store), Date.now())).toBe(2);
    const now = await l.resume(a.id, 'now');
    expect(now).toMatchObject({ ok: true, run: { status: 'running' } });
    expect(fake.rows[0]!.pid).not.toBeNull();
    store.close();
  });

  it('“next” puts it ahead of everything waiting', async () => {
    const { store, l, a } = await pausedOne();
    const waiting = await l.launch(body([558]));
    expect(waiting.outcomes[0]!.queued).toEqual({ position: 1 });
    await l.resume(a.id, 'next');
    expect(queueOf(store.liveRuns()).map((r) => r.id)).toEqual([a.id, waiting.outcomes[0]!.run.id]);
    // Asked again for the back, it moves behind.
    await l.resume(a.id, 'last');
    expect(queueOf(store.liveRuns()).map((r) => r.id)).toEqual([waiting.outcomes[0]!.run.id, a.id]);
    store.close();
  });

  it('a copy is stopped at once, and the run stays paused saying why', async () => {
    const { store, l, fake, a } = await pausedOne();
    fake.opts.copies = true;
    const r = await l.resume(a.id, 'now');
    expect(r.ok && r.started).toMatchObject({ ok: false, error: expect.stringMatching(/copy/) });
    const copy = fake.rows.at(-1)!;
    expect(fake.calls.at(-1)!.args).toEqual(['stop', copy.id]);
    expect(store.run(a.id)!.status).toBe('paused');
    expect(pausedOf(store.run(a.id)!)!.error).toMatch(/started a copy/);
    store.close();
  });

  it('a session a promptless wake left running is stopped before the resume', async () => {
    const { store, l, fake, a } = await pausedOne();
    fake.rows[0]!.pid = 4242;
    const from = fake.calls.length;
    await l.resume(a.id, 'now');
    expect(fake.calls.slice(from).map((c) => c.args.slice(0, 2))).toEqual([
      ['agents', '--json'],
      ['stop', a.sessionId!.slice(0, 8)],
      ['--bg', '--resume'],
      ['agents', '--json'], // the link, putting it on the Board at once
    ]);
    expect(store.run(a.id)!.status).toBe('running');
    store.close();
  });

  it('the stop catching up with the collector doesn’t end a just-resumed run', async () => {
    const { store, l, a } = await pausedOne();
    await l.resume(a.id, 'now');
    finishEndedRuns(store.liveRuns(), a.sessionId!, runsOf(store));
    expect(store.run(a.id)!.status).toBe('running');
    // Past the grace, a session that never came back ends it.
    finishEndedRuns(store.liveRuns(), a.sessionId!, runsOf(store), Date.now() + RESUME_GRACE_MS);
    expect(store.run(a.id)!.status).toBe('done');
    store.close();
  });

  it('cancelling a queued resume puts it back paused; cancelling a paused run forgets it', async () => {
    const { store, l, a } = await pausedOne();
    await l.resume(a.id, 'last');
    expect(l.cancel(a.id)).toMatchObject({ ok: true, run: { status: 'paused' } });
    expect(l.cancel(a.id)).toMatchObject({ ok: true, run: { status: 'stopped' } });
    expect(await l.resume(a.id, 'now')).toMatchObject({ ok: false, status: 409 });
    store.close();
  });
});

describe('a pause through the route and a store on disk (#153)', () => {
  const at = (path: string) => `http://127.0.0.1:4351${path}`;
  const call = async (
    app: ReturnType<typeof createApp>,
    token: string | null,
    path: string,
    json: unknown = {},
  ) => {
    const res = await app.request(at(path), {
      method: 'POST',
      headers: {
        ...(token ? { 'x-signal-token': token } : {}),
        'content-type': 'application/json',
      },
      body: JSON.stringify(json),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
  };

  it('pause frees the slot, survives a restart, and resumes when a slot frees', async () => {
    const home = mkdtempSync(join(tmpdir(), 'signal-pause-'));
    writeFileSync(join(home, 'config.local.json'), JSON.stringify({ agentBudget: 2 }));
    const config = { ...loadConfig(['--port', '4351'], { SIGNAL_HOME: home }), port: 4351 };
    const dbPath = join(home, 'signal.db');

    const before = seeded(Store.open({ path: dbPath }));
    const fake = fakeClaude();
    const app = createApp(config, { store: before, claude: fake.claude });
    const launch = async (issues: number[]) => {
      const res = await app.request(at('/api/launch'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-signal-token': config.token },
        body: JSON.stringify(body(issues)),
      });
      return (await res.json()) as LaunchAnswer;
    };
    const two = await launch([557, 558]);
    for (const o of two.outcomes) {
      const row = fake.rows.find((r) => r.name === o.name)!;
      runsOf(before).update(o.run.id, { sessionId: row.sessionId });
      before.publish(listed(row.sessionId, 'working', row.cwd, o.run.issueN));
    }
    const third = (await launch([559])).outcomes[0]!;
    expect(third.queued).toEqual({ position: 1 });
    const [a] = two.outcomes.map((o) => before.run(o.run.id)!);

    const path = pauseSessionPath(a!.sessionId!);
    expect((await call(app, null, path)).status).toBe(403);
    // Busy: pausing, and nothing drains yet.
    expect(await call(app, config.token, path)).toMatchObject({
      status: 200,
      json: { pausing: true },
    });
    expect(before.run(third.run.id)!.status).toBe('queued');
    // It reaches a safe moment: the next sessions tick pauses it, and the drain fills the slot.
    before.publish(listed(a!.sessionId!, 'idle', fake.rows[0]!.cwd, 557));
    await expect.poll(() => before.run(a!.id)!.status).toBe('paused');
    await expect.poll(() => before.run(third.run.id)!.status).toBe('running');
    expect((await call(app, config.token, path)).status).toBe(409);
    before.close();

    // signald restarts: the paused run is in the run table, and still remembers its session.
    const after = Store.open({ path: dbPath });
    const back = after.liveRuns().find((r) => r.id === a!.id)!;
    expect(back.status).toBe('paused');
    expect(pausedOf(back)).toMatchObject({ sessionId: a!.sessionId, worktree: worktreeOf(a!) });
    let ready!: () => void;
    const app2 = createApp(config, {
      store: after,
      claude: fake.claude,
      ready: new Promise<void>((r) => (ready = r)),
    });
    ready();

    const resume = resumePausedPath(a!.id);
    expect((await call(app2, config.token, resume, { when: 'soon' })).status).toBe(400);
    expect((await call(app2, config.token, resumePausedPath('nope'))).status).toBe(404);
    expect(await call(app2, config.token, resume, { when: 'last' })).toMatchObject({
      status: 200,
      json: { run: { status: 'queued' } },
    });
    // Two working sessions hold both slots: it waits. One ends, and it comes back.
    const third2 = fake.rows.find((r) => r.name.includes('#559'))!;
    after.publish(listed(third2.sessionId, 'working', third2.cwd, 559));
    expect(after.run(a!.id)!.status).toBe('queued');
    after.publish({ kind: 'session.ended', sessionId: third2.sessionId });
    await expect.poll(() => after.run(a!.id)!.status).toBe('running');
    expect(fake.calls.filter((c) => c.args[1] === '--resume')).toHaveLength(1);
    after.close();
  });
});
