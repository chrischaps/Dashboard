import { describe, expect, it } from 'vitest';
import { RUN_WINDOW, emptySnapshot, reduce, type Patch } from '@signal/shared';
import { liveEpicRun } from '@signal/shared/field/epicRuns';
import { SCHEMA_VERSION } from '../store/migrations.js';
import { Store } from '../store/store.js';
import { claudeCli, parseClaudeJson, permissionDenials, slashPrompt } from './claude.js';
import { finishEndedRuns } from './launch.js';
import { endOrphanedSkillRuns, runsOf } from './runs.js';

describe('claude.ts', () => {
  it('spawns the binary with the argument array, untouched', async () => {
    const calls: unknown[] = [];
    const claude = claudeCli({
      bin: 'claude-test',
      spawn: (file, args, opts) => {
        calls.push({ file, args, opts });
        return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 });
      },
    });
    const brief = 'fix it && rm -rf / | more "quoted"';
    await claude(['-p', slashPrompt('next-issue', brief)], { cwd: '/repo' });
    expect(calls).toEqual([
      {
        file: 'claude-test',
        args: ['-p', `/next-issue ${brief}`],
        opts: { cwd: '/repo', timeoutMs: null },
      },
    ]);
  });

  it('really runs without a shell: shell syntax arrives as one argument', async () => {
    const node = claudeCli({ bin: process.execPath });
    const hostile = '/sweep a && echo pwned | more';
    const res = await node(['-e', 'console.log(process.argv[1])', hostile]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe(hostile);
  });

  it('refuses a skill name that is not one', () => {
    expect(() => slashPrompt('sweep; rm')).toThrow();
    expect(slashPrompt('engineering:debug')).toBe('/engineering:debug');
  });

  it('reads claude -p JSON envelopes', () => {
    expect(parseClaudeJson('{"result":"{\\"a\\":1}"}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseClaudeJson('{"structured_output":{"b":2},"result":"x"}')).toEqual({
      ok: true,
      value: { b: 2 },
    });
    expect(parseClaudeJson('{"is_error":true,"result":"nope"}')).toEqual({
      ok: false,
      error: 'nope',
    });
    expect(parseClaudeJson('')).toMatchObject({ ok: false });
  });

  it('lists the tool calls an envelope says were denied (#90)', () => {
    expect(permissionDenials('{"result":"x"}')).toEqual([]);
    expect(permissionDenials('{"permission_denials":[]}')).toEqual([]);
    expect(permissionDenials('not json')).toEqual([]);
    expect(
      permissionDenials(
        JSON.stringify({
          permission_denials: [
            { tool_name: 'Bash', tool_input: { command: 'ls', description: 'list' } },
            { tool_name: 'Edit', tool_input: { file_path: 'a.ts' } },
            { tool_name: 'WebFetch', tool_input: { url: 'https://x' } },
            {},
          ],
        }),
      ),
    ).toEqual([
      { tool: 'Bash', input: 'ls' },
      { tool: 'Edit', input: 'a.ts' },
      { tool: 'WebFetch', input: '{"url":"https://x"}' },
      { tool: 'a tool', input: 'null' },
    ]);
  });
});

describe('runs.ts and migration 6', () => {
  it('is at schema 6 with the M4 run columns, and checks the target', () => {
    const store = Store.open({ path: ':memory:' });
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(6);
    const cols = (store.db.pragma('table_info(run)') as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(
      expect.arrayContaining(['target', 'url', 'project_id', 'issue_n', 'skill_id']),
    );
    const insert = store.db.prepare(
      `INSERT INTO run (id, kind, args_json, status, started_at, target)
       VALUES ('x', 'agent', '[]', 'queued', '', ?)`,
    );
    expect(() => insert.run('mars')).toThrow();
    expect(() => insert.run('cloud')).not.toThrow();
    store.close();
  });

  it('creates, moves and finishes a run, and the snapshot and reduce() agree', () => {
    let t = 0;
    const store = Store.open({ path: ':memory:' });
    const patches: Patch[] = [];
    store.subscribe((p) => patches.push(p));
    const runs = runsOf(store, () => new Date(Date.UTC(2026, 9, 28, 12, 0, t++)));

    const run = runs.create({
      kind: 'agent',
      args: ['--bg', '-n', '#557 Grass caps the faucet'],
      target: 'worktree',
      projectId: 'chrischaps/TheCapitol',
      issueN: 557,
      skillId: 'repo:chrischaps/TheCapitol:next-issue',
    });
    expect(run.status).toBe('queued');
    runs.update(run.id, { status: 'running', sessionId: 's-1' });
    const done = runs.finish(run.id, 'done', { ok: true });
    expect(done).toMatchObject({ status: 'done', sessionId: 's-1', result: { ok: true } });
    expect(done.endedAt).not.toBeNull();
    expect(() => runs.update('nope', { status: 'failed' })).toThrow();

    const snap = store.snapshot();
    expect(snap.runs[run.id]).toEqual(done);
    let replayed = emptySnapshot();
    for (const p of patches) replayed = reduce(replayed, p);
    expect(replayed.runs).toEqual(snap.runs);
    expect(snap.stream[0]!.summary).toBe('agent repo:chrischaps/TheCapitol:next-issue · done');
    store.close();
  });

  it('keeps the newest RUN_WINDOW runs, in the snapshot and in reduce()', () => {
    const store = Store.open({ path: ':memory:' });
    let t = 0;
    const runs = runsOf(store, () => new Date(Date.UTC(2026, 0, 1) + 1000 * t++));
    let state = emptySnapshot();
    store.subscribe((p) => (state = reduce(state, p)));
    for (let i = 0; i < RUN_WINDOW + 5; i++)
      runs.create({ kind: 'action', args: [String(i)], status: 'done' });
    expect(Object.keys(store.snapshot().runs)).toHaveLength(RUN_WINDOW);
    expect(Object.keys(state.runs).sort()).toEqual(Object.keys(store.snapshot().runs).sort());
    store.close();
  });

  it('keeps every live run however old, beside the newest RUN_WINDOW ended (#290)', () => {
    const store = Store.open({ path: ':memory:' });
    let t = 0;
    const runs = runsOf(store, () => new Date(Date.UTC(2026, 10, 6, 16, 46) + 1000 * t++));
    let state = emptySnapshot();
    store.subscribe((p) => (state = reduce(state, p)));
    // flint#260's close-out, blocked at launch; then a busy day: 150 runs start and end.
    const P = 'chrischaps/flint';
    const held = runs.create({
      kind: 'agent',
      args: ['--bg', '/next-issue 260'],
      status: 'blocked',
      projectId: P,
      issueN: 260,
      result: { epic: 260, blockedBy: [274, 275], closeOut: true },
    });
    const day = Array.from({ length: 150 }, (_, i) =>
      runs.create({ kind: 'action', args: [String(i)], status: 'done' }),
    );
    const snap = store.snapshot();
    expect(snap.runs[held.id]).toEqual(held);
    expect(Object.keys(snap.runs)).toHaveLength(RUN_WINDOW + 1);
    expect(snap.runs[day[149]!.id]).toBeDefined();
    expect(snap.runs[day[49]!.id]).toBeUndefined(); // the 101st newest ended run
    expect(Object.keys(state.runs).sort()).toEqual(Object.keys(snap.runs).sort());
    expect(liveEpicRun(snap, P, 260)).toMatchObject({ waiting: 1 });
    expect(liveEpicRun(state, P, 260)).toMatchObject({ waiting: 1 });

    // Once it ends it's one of the ended runs, and the oldest of them: it goes.
    runs.finish(held.id, 'stopped', { epic: 260, epicCancelled: true });
    expect(store.snapshot().runs[held.id]).toBeUndefined();
    expect(state.runs[held.id]).toBeUndefined();
    expect(liveEpicRun(state, P, 260)).toBeNull();
    store.close();
  });

  it('ends a run older than the window when its session ends (#290)', () => {
    const store = Store.open({ path: ':memory:' });
    let t = 0;
    const runs = runsOf(store, () => new Date(Date.UTC(2026, 9, 30) + 1000 * t++));
    const old = runs.create({
      kind: 'agent',
      args: ['--bg'],
      status: 'running',
      sessionId: 's-old',
    });
    for (let i = 0; i < RUN_WINDOW + 50; i++)
      runs.create({ kind: 'action', args: [String(i)], status: 'done' });
    finishEndedRuns(store.liveRuns(), 's-old', runs);
    expect(store.run(old.id)!.status).toBe('done');
    store.close();
  });
});

describe('endOrphanedSkillRuns (#113)', () => {
  it('fails the skill runs a restart killed, and leaves the rest alone', async () => {
    const store = Store.open({ path: ':memory:' });
    const runs = runsOf(store);
    const sweep = runs.create({
      kind: 'skill',
      args: ['-p', '/sweep'],
      status: 'running',
      skillId: 'global:sweep',
    });
    const done = runs.create({
      kind: 'skill',
      args: ['-p', '/sweep'],
      status: 'running',
      skillId: 'global:sweep',
    });
    runs.finish(done.id, 'done', { ok: true });
    const launch = runs.create({ kind: 'agent', args: ['--bg'], status: 'running' });

    expect(await endOrphanedSkillRuns(store, runs)).toEqual([sweep.id]);
    expect(store.run(sweep.id)).toMatchObject({ status: 'failed' });
    expect(store.run(sweep.id)!.endedAt).not.toBeNull();
    expect(String((store.run(sweep.id)!.result as { error: string }).error)).toMatch(/restarted/);
    expect(store.run(done.id)).toMatchObject({ status: 'done', result: { ok: true } });
    expect(store.run(launch.id)!.status).toBe('running');
    // Nothing left to end the second time.
    expect(await endOrphanedSkillRuns(store, runs)).toEqual([]);
  });
});
