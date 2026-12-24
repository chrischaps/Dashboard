import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Project, Run, Skill } from '@signal/shared';
import { createApp } from '../app.js';
import { loadConfig } from '../config.js';
import { run } from '../run.js';
import { Store } from '../store/store.js';
import type { Claude } from './claude.js';
import { runProcesses } from './run-processes.js';
import { endOrphanedSkillRuns, RESTARTED_ERROR, runsOf } from './runs.js';
import {
  descendants,
  elapsedMs,
  endTree,
  processTable,
  SLACK_MS,
  type ProcessRow,
} from './tree.js';

const row = (pid: number, ppid: number, createdMs: number, command = 'x'): ProcessRow => ({
  pid,
  ppid,
  createdMs,
  command,
});
const SELF = 1;

describe('descendants (#305)', () => {
  const T = 1_000_000;

  it("walks a live root's tree, parents before children", () => {
    const table = [
      row(10, 1, T),
      row(11, 10, T + 100), // claude's bash
      row(12, 11, T + 200), // powershell -File inventory.ps1
      row(13, 12, T + 300),
      row(20, 1, T + 50), // someone else's
    ];
    expect(descendants(table, { pid: 10, createdMs: T }, SELF)).toEqual([10, 11, 12, 13]);
  });

  it('finds the children of a root that has died, which still name it as parent', () => {
    const table = [row(11, 10, T + 100), row(12, 11, T + 200), row(20, 1, T)];
    expect(descendants(table, { pid: 10, createdMs: T }, SELF)).toEqual([11, 12]);
  });

  it("leaves a later process given the root's pid, and the children it started", () => {
    const later = T + 60_000;
    const table = [
      row(10, 1, later), // the pid, reused
      row(11, 10, T + 100), // our orphan: started before the reuse
      row(14, 10, later + 100), // the new process's own child
    ];
    expect(descendants(table, { pid: 10, createdMs: T }, SELF)).toEqual([11]);
  });

  it('leaves a process that names a parent but started before it', () => {
    // 11 is an older process whose own parent had pid 10, long before our root got it.
    const table = [row(10, 1, T), row(11, 10, T - SLACK_MS - 1)];
    expect(descendants(table, { pid: 10, createdMs: T }, SELF)).toEqual([10]);
  });

  it("never takes claude's background service or the sessions under it", () => {
    const table = [
      row(10, 1, T),
      row(30, 10, T + 10, 'claude.exe daemon run --json-path x --origin transient'),
      row(31, 30, T + 20, 'claude.exe --bg-pty-host \\\\.\\pipe\\cc-daemon-1 200 50 -- claude.exe'),
      row(32, 31, T + 30, 'claude.exe --session-id abc'),
      row(11, 10, T + 40, 'bash.exe -c inventory'),
    ];
    expect(descendants(table, { pid: 10, createdMs: T }, SELF)).toEqual([10, 11]);
  });

  it('never takes signald itself, and survives a loop in the table', () => {
    const table = [row(10, 1, T), row(1, 10, T + 5), row(11, 12, T + 10), row(12, 11, T + 20)];
    expect(descendants(table, { pid: 10, createdMs: T }, SELF)).toEqual([10]);
    expect(
      descendants([row(12, 11, T + 20), row(11, 12, T + 10)], { pid: 11, createdMs: T }, 1),
    ).toEqual(expect.arrayContaining([11, 12]));
  });

  it("reads ps's elapsed times", () => {
    expect(elapsedMs('05')).toBe(5_000);
    expect(elapsedMs('01:05')).toBe(65_000);
    expect(elapsedMs('02:01:05')).toBe(7_265_000);
    expect(elapsedMs('3-02:01:05')).toBe(3 * 86_400_000 + 7_265_000);
  });

  it('looks again for what was started between the look and the kill', async () => {
    const tables = [
      [row(10, 1, T), row(11, 10, T + 1)],
      [row(11, 10, T + 1), row(12, 11, T + 2)], // 11 started 12 as we killed 10
      [],
    ];
    const killed: number[] = [];
    const ended = await endTree(
      { pid: 10, createdMs: T },
      { table: async () => tables.shift() ?? [], kill: (p) => killed.push(p) },
    );
    expect(ended).toEqual([10, 11, 12]);
    expect(killed).toEqual([10, 11, 12]);
  });
});

// The real thing: a fake claude that starts a long-lived inventory, as sweep's Bash tool does.
describe('a skill run ends its whole tree (#305)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'signal-tree-'));
  const marker = `inventory-${process.pid}-${Date.now()}`;
  const windows = process.platform === 'win32';
  // The inventory: inventory.ps1 under powershell on Windows, as sweep runs it; a node loop elsewhere.
  const inventory = join(dir, windows ? `${marker}.ps1` : `${marker}.mjs`);
  writeFileSync(
    inventory,
    windows ? 'Start-Sleep -Seconds 300\n' : 'setInterval(() => {}, 1e6);\n',
  );
  const ANSWER = JSON.stringify({
    type: 'result',
    is_error: false,
    structured_output: { ok: true },
  });
  // A fake `claude -p`: starts the inventory, says it has, then waits (`stay`) or answers. On
  // Windows it is PowerShell, not node: node (libuv) puts its children in a job that dies with
  // it, and claude.exe doesn't, which is why its inventories outlived it.
  const fakeName = windows ? 'claude.ps1' : 'claude.mjs';
  const fakeClaude = join(dir, fakeName);
  writeFileSync(
    fakeClaude,
    windows
      ? `param($Mode, $Ready, $Inventory)
$p = Start-Process powershell.exe -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Inventory) -WindowStyle Hidden -PassThru
Set-Content -Path $Ready -Value $p.Id
if ($Mode -eq 'stay') { Start-Sleep -Seconds 300 } else { '${ANSWER}'; exit 0 }
`
      : `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const [mode, ready, inventory] = process.argv.slice(2);
const child = spawn(process.execPath, [inventory], { stdio: 'ignore' });
writeFileSync(ready, String(child.pid));
if (mode === 'stay') setInterval(() => {}, 1e6);
else {
  process.stdout.write(${JSON.stringify(ANSWER)});
  process.exit(0);
}
`,
  );
  const fakeArgv = (mode: string, ready: string): [string, string[]] =>
    windows
      ? [
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fakeClaude, mode, ready, inventory],
        ]
      : [process.execPath, [fakeClaude, mode, ready, inventory]];

  // The inventories running now (the fake claude's own command line names it too: not that).
  const inventories = async () =>
    (await processTable())
      .filter((p) => p.command.includes(marker) && !p.command.includes(fakeName))
      .map((p) => p.pid);
  const until = async (what: () => Promise<boolean> | boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    while (!(await what())) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  afterAll(async () => {
    // Whatever a failing test left behind.
    for (const pid of await inventories().catch(() => [])) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  });

  const config = loadConfig(['--dev']);
  const project: Project = {
    id: 'chrischaps/dashboard',
    name: 'Dashboard',
    path: dir,
    remote: null,
    aliases: [],
    hidden: false,
    links: [],
  };
  const schema = join(dir, 'schema.json');
  writeFileSync(schema, JSON.stringify({ type: 'object' }));
  const sweep: Skill = {
    id: 'repo:chrischaps/dashboard:fake-sweep',
    name: 'fake-sweep',
    source: 'repo',
    projectId: project.id,
    path: join(dir, 'SKILL.md'),
    description: null,
    dashboard: {
      label: 'Fake sweep',
      scope: 'project',
      icon: 'broom',
      inputs: [],
      result: 'json',
      schema,
    },
  };
  /** An app on a store at `db`, whose claude is the fake, run for real through `run()`. */
  const start = (db: string, mode: 'stay' | 'answer', ready: string) => {
    const store = Store.open({ path: db });
    store.publish({ kind: 'project.upserted', project });
    store.publish({ kind: 'skills.synced', upserted: [sweep], removed: [] });
    const claude: Claude = (_args, opts) => {
      const [file, argv] = fakeArgv(mode, ready);
      const going = run(file, argv, {
        cwd: dir,
        onSpawn: opts?.onSpawn,
      });
      // A signald that restarts or crashes never hears claude end: this one is gone.
      return mode === 'stay' ? new Promise(() => {}) : going;
    };
    const app = createApp(config, { store, claude, resultsDir: join(dir, 'runs') });
    const post = async () => {
      const res = await app.request(`http://127.0.0.1:${config.port}/api/skills/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-signal-token': config.token },
        body: JSON.stringify({ skillId: sweep.id }),
      });
      expect(res.status).toBe(202);
      return ((await res.json()) as { run: Run }).run;
    };
    return { store, post };
  };

  // Windows only: elsewhere an orphan's parent becomes init, so it can't be found (tree.ts).
  it.runIf(windows)(
    'after a restart mid-sweep, no inventory.ps1 is left, and the error still says why',
    { timeout: 90_000 },
    async () => {
      const db = join(dir, 'restart.db');
      const ready = join(dir, 'restart.ready');
      const first = start(db, 'stay', ready);
      const r = await first.post();
      await until(() => {
        try {
          return readFileSync(ready, 'utf8').length > 0;
        } catch {
          return false;
        }
      });
      await until(async () => (await inventories()).length === 1);
      const recorded = runProcesses(first.store.db).get(r.id);
      expect(recorded).not.toBeNull();

      // The restart, as it was on 2026-11-16: the old signald goes, and claude with it (execa
      // kills its child), but not the inventory claude started.
      process.kill(recorded!.pid, 'SIGKILL');
      await until(() => !alive(recorded!.pid));
      first.store.close();
      expect(await inventories()).toHaveLength(1);

      // The next signald, on the same database.
      const store = Store.open({ path: db });
      const ended = await endOrphanedSkillRuns(store, runsOf(store), runProcesses(store.db));
      expect(ended).toEqual([r.id]);
      expect(store.run(r.id)).toMatchObject({
        status: 'failed',
        result: { error: RESTARTED_ERROR },
      });
      expect(RESTARTED_ERROR).toMatch(/signald restarted while this ran/);
      await until(async () => (await inventories()).length === 0, 10_000);
      expect(runProcesses(store.db).runIds()).toEqual([]);
      store.close();
    },
  );

  it('after a crash that left claude running too, both end', { timeout: 90_000 }, async () => {
    const db = join(dir, 'crash.db');
    const ready = join(dir, 'crash.ready');
    const first = start(db, 'stay', ready);
    const r = await first.post();
    await until(async () => (await inventories()).length === 1);
    const recorded = runProcesses(first.store.db).get(r.id)!;
    expect(alive(recorded.pid)).toBe(true);
    // signald crashed: nothing killed anything. The next one finds it all still running.
    first.store.close();

    const store = Store.open({ path: db });
    await endOrphanedSkillRuns(store, runsOf(store), runProcesses(store.db));
    expect(store.run(r.id)!.status).toBe('failed');
    await until(() => !alive(recorded.pid), 10_000);
    await until(async () => (await inventories()).length === 0, 10_000);
    store.close();
  });

  it.runIf(windows)(
    'when claude answers and exits, what it left running ends with the run',
    { timeout: 90_000 },
    async () => {
      const ready = join(dir, 'answer.ready');
      const { store, post } = start(join(dir, 'answer.db'), 'answer', ready);
      const r = await post();
      await until(() => store.run(r.id)!.status !== 'running', 60_000);
      expect(store.run(r.id)).toMatchObject({ status: 'done', result: { ok: true } });
      await until(async () => (await inventories()).length === 0, 10_000);
      expect(runProcesses(store.db).runIds()).toEqual([]);
      store.close();
    },
  );
});
