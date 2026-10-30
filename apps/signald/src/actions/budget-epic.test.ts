import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { LaunchAnswer, LaunchBody, Session } from '@signal/shared';
import {
  RESUME_PROMPT,
  pauseSessionPath,
  pausedOf,
  queueOf,
  queuedPlace,
  reorderQueuedPath,
  resumePausedPath,
  slotsUsed,
} from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import type { RunResult } from '../run.js';
import { Store } from '../store/store.js';
import type { Claude } from './claude.js';

// The agent budget epic (#131), end to end through its four tickets at once: the budget and the
// queue (#132), a reorder (#150, #151), a pause and a resume (#152, #153), and a signald restart
// in the middle. Each ticket tests its own piece; this is the close-out's live run
// (docs/probes/agent-budget-closeout.md) replayed against a store on disk, so the seams the
// tickets share (`slotsUsed`, `drain`, `settle`, `finishEndedRuns`) stay tried together.

const CAP = 'chrischaps/thecapitol';
const ROOT = 'C:/Users/chris/dev/TheCapitol';
const shortId = (i: number) => (0x30000000 + i).toString(16);
const uuidOf = (id: string) => `${id}-0000-4000-8000-000000000000`;
const ok = (stdout: string): RunResult => ({ stdout, stderr: '', exitCode: 0 });
const bgOut = (id: string, name: string) => `backgrounded \u00b7 ${id} \u00b7 ${name}\n`;

/** A claude that launches into worktrees, stops, and wakes a stopped session on `--resume`. */
function fakeClaude() {
  const rows: { id: string; sessionId: string; name: string; cwd: string; pid: number | null }[] =
    [];
  const calls: { args: readonly string[]; cwd?: string }[] = [];
  const claude: Claude = (args, o) => {
    calls.push({ args, cwd: o?.cwd });
    if (args[0] === 'agents')
      return Promise.resolve(
        ok(
          JSON.stringify(
            rows.map((r) => ({
              ...(r.pid ? { pid: r.pid, status: 'busy' } : {}),
              id: r.id,
              sessionId: r.sessionId,
              cwd: r.cwd,
              kind: 'background',
              name: r.name,
              state: r.pid ? 'working' : 'done',
            })),
          ),
        ),
      );
    if (args[0] === 'stop') {
      const row = rows.find((r) => r.id === args[1]);
      if (row) row.pid = null;
      return Promise.resolve(ok(`stopped ${args[1]}`));
    }
    if (args[1] === '--resume') {
      const row = rows.find((r) => r.sessionId === args[2])!;
      row.pid = 9900;
      return Promise.resolve(ok(bgOut(row.id, row.name)));
    }
    const name = args[args.indexOf('-n') + 1]!;
    const id = shortId(rows.length);
    const cwd = `${ROOT}/.claude/worktrees/${args[args.indexOf('--worktree') + 1]}`;
    rows.push({ id, sessionId: uuidOf(id), name, cwd, pid: 9000 + rows.length });
    return Promise.resolve(ok(bgOut(id, name)));
  };
  return { claude, calls, rows };
}

function seeded(store: Store) {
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
    ...[601, 602, 603, 604, 605].map((n) => ({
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
  brief: 'ping and stop',
  model: 'haiku',
  mode: 'auto',
  target: 'worktree',
  perIssue: true,
  present: false,
});

/** A background session as the sessions collector publishes it. */
const listed = (
  row: { sessionId: string; cwd: string; name: string },
  status: Session['status'],
) => ({
  kind: 'session.status' as const,
  session: {
    sessionId: row.sessionId,
    pid: 7000,
    projectId: CAP,
    cwd: row.cwd,
    kind: 'background' as const,
    name: row.name,
    status,
    issueN: Number(/#(\d+)/.exec(row.name)?.[1]) || null,
    rssBytes: 1,
    startedAt: '2026-10-30T00:00:00Z',
    seenAt: '2026-10-30T00:00:00Z',
  },
});

it('budget → queue → reorder → pause → restart → resume, through the routes, never past the budget', async () => {
  const home = mkdtempSync(join(tmpdir(), 'signal-budget-epic-'));
  writeFileSync(join(home, 'config.local.json'), JSON.stringify({ agentBudget: 2 }));
  const config = { ...loadConfig(['--port', '4353'], { SIGNAL_HOME: home }), port: 4353 };
  const dbPath = join(home, 'signal.db');
  const fake = fakeClaude();
  const post = async (app: ReturnType<typeof createApp>, path: string, json: unknown = {}) => {
    const res = await app.request(`http://127.0.0.1:4353${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signal-token': config.token },
      body: JSON.stringify(json),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as never };
  };
  /** The slots held, checked against the budget at every step that should keep to it. */
  const held = (store: Store) => {
    const used = slotsUsed({ sessions: store.sessions(), runs: store.liveRuns() }, Date.now());
    expect(used).toBeLessThanOrEqual(2);
    return used;
  };
  const queue = (store: Store) => queueOf(store.liveRuns()).map((r) => r.issueN);
  const row = (n: number) => fake.rows.find((r) => r.name.startsWith(`#${n} `))!;
  /** A folder as signald stores it: `join` gives Windows separators on Windows. */
  const slashes = (p: string | null | undefined) => p?.replaceAll('\\', '/');

  // 1. The budget: two of five launches start, three wait in the order they came.
  let store = seeded(Store.open({ path: dbPath }));
  let app = createApp(config, { store, claude: fake.claude });
  const answer = (await (
    await app.request('http://127.0.0.1:4353/api/launch', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signal-token': config.token },
      body: JSON.stringify(body([601, 602, 603, 604, 605])),
    })
  ).json()) as LaunchAnswer;
  expect(answer.outcomes.map((o) => o.queued?.position ?? null)).toEqual([null, null, 1, 2, 3]);
  const id = Object.fromEntries(answer.outcomes.map((o) => [o.run.issueN!, o.run.id]));
  await expect.poll(() => store.run(id[601]!)!.sessionId).toBe(row(601).sessionId);
  await expect.poll(() => store.run(id[602]!)!.sessionId).toBe(row(602).sessionId);
  store.publishAll([listed(row(601), 'working'), listed(row(602), 'working')]);
  expect(held(store)).toBe(2);
  expect(queue(store)).toEqual([603, 604, 605]);

  // 2. A reorder: the last one moves to the front.
  expect(await post(app, reorderQueuedPath(id[605]!), { position: 1 })).toMatchObject({
    status: 200,
  });
  expect(queue(store)).toEqual([605, 603, 604]);

  // 3. A pause of a busy session waits for its turn to end; "now" frees its slot at once, and
  //    the drain starts the run that was moved to the front, not the oldest.
  expect(await post(app, pauseSessionPath(row(601).sessionId))).toMatchObject({
    status: 200,
    json: { pausing: true },
  });
  expect(await post(app, pauseSessionPath(row(602).sessionId), { now: true })).toMatchObject({
    status: 200,
    json: { pausing: false, run: { status: 'paused' } },
  });
  await expect.poll(() => store.run(id[605]!)!.status).toBe('running');
  expect(queue(store)).toEqual([603, 604]);
  // The stopped session drops off `claude agents`: its run stays paused, not done.
  store.publish({ kind: 'session.ended', sessionId: row(602).sessionId });
  await expect.poll(() => store.run(id[605]!)!.sessionId).toBe(row(605).sessionId);
  store.publish(listed(row(605), 'working'));
  expect(store.run(id[602]!)).toMatchObject({ status: 'paused', endedAt: null });
  expect(held(store)).toBe(2);

  // 4. signald restarts: the pause, the pending pause and the queue's order all come back.
  store.close();
  store = Store.open({ path: dbPath });
  let ready!: () => void;
  app = createApp(config, {
    store,
    claude: fake.claude,
    ready: new Promise<void>((r) => (ready = r)),
  });
  ready();
  expect(pausedOf(store.run(id[602]!)!)!.sessionId).toBe(row(602).sessionId);
  expect(slashes(pausedOf(store.run(id[602]!)!)!.worktree)).toBe(row(602).cwd);
  expect(store.run(id[601]!)!.result).toHaveProperty('pausing');
  expect(queue(store)).toEqual([603, 604]);

  // 5. Resume the paused one ahead of everything waiting. The busy one reaches the end of its
  //    turn: the pause it was asked for is made, and its slot brings the paused one back, the
  //    same session in its own worktree, before the two that were already waiting.
  expect(await post(app, resumePausedPath(id[602]!), { when: 'next' })).toMatchObject({
    status: 200,
    json: { run: { status: 'queued' } },
  });
  expect(queue(store)).toEqual([602, 603, 604]);
  expect(queuedPlace(store.run(id[602]!)!)!.resume).toMatchObject({
    sessionId: row(602).sessionId,
  });
  store.publish(listed(row(601), 'idle'));
  await expect.poll(() => store.run(id[601]!)!.status).toBe('paused');
  await expect.poll(() => store.run(id[602]!)!.status).toBe('running');
  const resumed = fake.calls.filter((c) => c.args[1] === '--resume');
  expect(resumed.map((c) => c.args)).toEqual([
    ['--bg', '--resume', row(602).sessionId, RESUME_PROMPT],
  ]);
  expect(slashes(resumed[0]!.cwd)).toBe(row(602).cwd);
  expect(store.run(id[602]!)!.sessionId).toBe(row(602).sessionId);
  expect(queue(store)).toEqual([603, 604]);
  expect(held(store)).toBe(2);
  // Five launches, one resume: nothing was launched twice.
  expect(fake.calls.filter((c) => c.args[0] === '--bg' && c.args[1] !== '--resume')).toHaveLength(
    3,
  );
  store.close();
});
