import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  emptySnapshot,
  isRoomResult,
  reclaimedSince,
  type CleanOnClose,
  type KeepFree,
  type RoomResult,
  type Run,
  type Snapshot,
  type SweepItem,
  type SweepReport,
  type SweepVerdict,
} from '@signal/shared';
import { endInterruptedActions } from '../actions/interrupted.js';
import { runsOf } from '../actions/runs.js';
import { contextFor } from '../collectors/collector.js';
import { describe as describeEvent } from '../store/describe.js';
import { Store } from '../store/store.js';
import { sweepPlanHash } from './hash.js';
import { sweepLock } from './installed.js';
import { isOff, roomKeeper, roomSettings, type RoomOptions } from './room.js';

const GB = 1024 ** 3;
const DEV = 'C:/Users/chris/dev';
const NIGHT = '2026-12-24T21:00:00.000Z';

/** A build folder as inventory.ps1 lists one, last written `days` ago. */
function output(
  kind: 'worktree-target' | 'repo-target' | 'cargo-cache',
  name: string,
  days: number,
  sizeGb: number,
  verdict: SweepVerdict = 'safe',
  reason = 'Git-ignored build output, with nothing using it.',
): SweepItem {
  const checkout = `${DEV}/${name}`;
  const path = kind === 'cargo-cache' ? checkout : `${checkout}/target`;
  return {
    id: `${kind}:${path.toLowerCase()}`,
    kind,
    verdict,
    reason,
    label: kind === 'cargo-cache' ? name : `${name}/target`,
    path,
    repo: kind === 'cargo-cache' ? null : `chrischaps/${name}`,
    issue: null,
    sizeBytes: sizeGb * GB,
    evidence: {
      lastWriteAt: new Date(Date.parse(NIGHT) - days * 86_400_000).toISOString(),
      ...(kind === 'cargo-cache' ? { builtFor: [] } : { repoPath: checkout }),
      ...(kind === 'worktree-target' ? { worktreePath: checkout } : {}),
    },
    action: { type: 'delete-dir', manual: false, command: [], note: '' },
  };
}

const worktreeItem = (name: string): SweepItem => ({
  ...output('repo-target', name, 30, 5),
  id: `worktree:${DEV}/${name}`.toLowerCase(),
  kind: 'worktree',
  path: `${DEV}/${name}`,
  action: { type: 'worktree-remove', manual: false, command: [], note: '' },
});

describe('roomKeeper (#351)', () => {
  let dir: string;
  let store: Store;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'room-'));
    mkdirSync(join(dir, 'vault'));
    store = Store.open({ path: ':memory:' });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A drive with `freeGb` free, a sweep skill on disk, and a powershell that answers as its two
   * scripts do: the executor deletes what it was named, oldest write first, until the goal.
   */
  function rig(freeGb: number, items: SweepItem[], more: Partial<RoomOptions> = {}) {
    const scripts = join(dir, 'skills', 'sweep', 'scripts');
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(scripts, 'inventory.ps1'), '');
    writeFileSync(join(scripts, 'execute.ps1'), 'param([double]$UntilFreeGb)');
    const state: Snapshot = emptySnapshot();
    state.skills['global:sweep'] = {
      id: 'global:sweep',
      name: 'sweep',
      source: 'global',
      projectId: null,
      path: join(dir, 'skills', 'sweep', 'SKILL.md').replace(/\\/g, '/'),
      description: null,
      dashboard: null,
    };
    const world = {
      free: freeGb * GB,
      clock: Date.parse(NIGHT),
      settings: { belowGb: 60, untilGb: 150 } as Exclude<KeepFree, 'off'> | null,
      items,
    };
    /** What the disk collector would say of the drive now. */
    const read = () => {
      state.disk = {
        drive: 'C:',
        root: 'C:\\Users\\chris\\dev',
        freeBytes: world.free,
        totalBytes: 952 * GB,
        checkedAt: new Date(world.clock).toISOString(),
        lowBytes: 20 * GB,
      };
    };
    read();
    const drive = () => ({
      drive: 'C:',
      freeBytes: world.free,
      usedBytes: 952 * GB - world.free,
      totalBytes: 952 * GB,
    });
    const calls: { script: string; args: string[]; ids: string[] }[] = [];
    const arg = (args: readonly string[], name: string) => args[args.indexOf(name) + 1]!;
    const powershell = (args: readonly string[]) => {
      const script = arg(args, '-File').split(/[\\/]/).pop()!;
      const ids = args.includes('-IdsFile')
        ? readFileSync(arg(args, '-IdsFile'), 'utf8').split('\n')
        : [];
      calls.push({ script, args: [...args], ids });
      if (script === 'inventory.ps1') {
        const plan = {
          schema: 'signal.sweep.plan/1',
          generatedAt: NIGHT,
          host: 'Legion',
          root: DEV,
          planHash: sweepPlanHash(world.items),
          disk: drive(),
          totals: {},
          items: world.items,
          warnings: [],
        };
        writeFileSync(arg(args, '-Out'), '\uFEFF' + JSON.stringify(plan));
      } else {
        const goal = Number(arg(args, '-UntilFreeGb')) * GB;
        const before = drive();
        const queue = world.items
          .filter((i) => ids.includes(i.id))
          .sort((a, b) =>
            String(a.evidence.lastWriteAt).localeCompare(String(b.evidence.lastWriteAt)),
          );
        const results: SweepReport['results'] = [];
        while (queue.length && world.free < goal) {
          const i = queue.shift()!;
          world.free += i.sizeBytes ?? 0;
          world.items = world.items.filter((x) => x !== i);
          const { id, kind, label, path, sizeBytes } = i;
          results.push({ id, kind, label, path, sizeBytes, outcome: 'done', reason: 'Deleted.' });
        }
        const report: SweepReport = {
          schema: 'signal.sweep.report/1',
          planHash: arg(args, '-PlanHash'),
          startedAt: NIGHT,
          finishedAt: NIGHT,
          durationMs: 90_000,
          dryRun: false,
          disk: { before, after: drive() },
          freedBytes: world.free - before.freeBytes,
          plannedBytes: results.reduce((n, r) => n + (r.sizeBytes ?? 0), 0),
          goal: {
            freeBytes: goal,
            reached: world.free >= goal,
            leftCount: queue.length,
            leftBytes: queue.reduce((n, i) => n + (i.sizeBytes ?? 0), 0),
          },
          counts: { done: results.length },
          results,
          closeInApp: [],
        };
        writeFileSync(arg(args, '-Report'), JSON.stringify(report));
      }
      return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 });
    };
    const logged: string[] = [];
    let ticks = 0;
    const start = (extra: Partial<RoomOptions> = {}) =>
      roomKeeper({
        settings: () => {
          ticks += 1;
          return world.settings;
        },
        mode: () => 'worktrees',
        powershell,
        runs: runsOf(store),
        dir: join(dir, 'sweep'),
        carriedSource: join(dir, 'carried'),
        vaultDir: () => join(dir, 'vault'),
        intervalMs: 5,
        retryMs: 60 * 60_000,
        now: () => new Date(world.clock),
        log: (m) => logged.push(m),
        ...more,
        ...extra,
      }).start({
        ...contextFor(store, 'room'),
        snapshot: () => ({ ...state, runs: store.snapshot().runs }),
      });
    /** Lets it look a few more times, however slow the machine. */
    const looks = async (n = 4) => {
      const from = ticks;
      await vi.waitFor(() => expect(ticks).toBeGreaterThanOrEqual(from + n), 10_000);
    };
    const ran = () => calls.map((c) => c.script);
    return { world, state, calls, ran, logged, powershell, start, looks, read };
  }

  const ended = () =>
    Object.values(store.snapshot().runs)
      .filter((r) => r.endedAt)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const until = (n: number) => vi.waitFor(() => expect(ended()).toHaveLength(n), 10_000);
  const line = (run: Run) => describeEvent({ kind: 'run.updated', run }).summary;

  it('frees safe build output oldest first, and stops at the goal', async () => {
    const r = rig(58, [
      output('repo-target', 'Flint', 9, 40),
      output('repo-target', 'KeepItWarm', 112, 17),
      output('cargo-cache', 'target-45', 60, 45),
      output('worktree-target', 'Soba-804', 20, 35),
      // Never these: a worktree, though it's safe, and what is held at review or keep.
      worktreeItem('Soba-700'),
      output('repo-target', 'Seoul', 3, 50, 'review', 'Written 3 days ago in a main checkout.'),
      output('repo-target', 'Modular', 40, 16, 'keep', 'A Claude session is open in it: "x".'),
    ]);
    const stop = await r.start();
    await until(1);
    // It reads 155 GB now: above the trigger, so nothing more runs.
    r.world.clock += 60_000;
    r.read();
    await r.looks();
    await stop();

    expect(r.ran()).toEqual(['inventory.ps1', 'execute.ps1']);
    const [inventory, execute] = r.calls;
    expect(inventory!.args[inventory!.args.indexOf('-Root') + 1]).toBe('C:\\Users\\chris\\dev');
    expect(inventory!.args).toEqual(
      expect.arrayContaining(['-SkipClaudeData', '-SkipBranches', '-SkipProjectCaches']),
    );
    expect(execute!.args[execute!.args.indexOf('-UntilFreeGb') + 1]).toBe('150');
    expect(execute!.ids.map((i) => i.split('/').slice(4).join('/'))).toEqual([
      'flint/target',
      'keepitwarm/target',
      'target-45',
      'soba-804/target',
    ]);

    const run = ended()[0]!;
    expect(run).toMatchObject({ kind: 'action', status: 'done', skillId: 'global:sweep' });
    expect(isRoomResult(run.result)).toBe(true);
    expect((run.result as RoomResult).room.held).toEqual([]);
    expect(line(run)).toBe(
      'action global:sweep · making room on C: · reclaimed 97.0 GB from KeepItWarm/target, ' +
        'target-45, Soba-804/target, oldest first · 58.0 GB → 155.0 GB free · done',
    );
    expect(reclaimedSince([run], new Date(0))).toMatchObject({ bytes: 97 * GB, runs: 1 });

    const notes = readdirSync(join(dir, 'vault'));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^Sweep to make room - reclaimed 97\.0 GB - 2026-12-2\d\.md$/);
    const note = readFileSync(join(dir, 'vault', notes[0]!), 'utf8');
    expect(note).toContain('C: had 58.0 GB free, under the 60.0 GB');
    expect(note).toContain('It got there with 1 more safe to take (40.0 GB)');
  });

  it('hands over the trims of recent builds, and counts each folder it holds once (#352)', async () => {
    const trimmed = (of: SweepItem, verdict: SweepVerdict, sizeGb: number): SweepItem => ({
      ...of,
      id: of.id.replace('repo-target:', 'target-trim:'),
      kind: 'target-trim',
      verdict,
      reason: 'Its target/ was written 2 h ago, so a build may be using it.',
      label: `${of.label}/*/incremental`,
      sizeBytes: sizeGb * GB,
      evidence: { ...of.evidence, targetId: of.id },
    });
    const why = 'Written 3 days ago in a main checkout.';
    const seoul = output('repo-target', 'Seoul', 3, 50, 'review', why);
    const today = output('repo-target', 'Terrarium', 0.1, 9, 'review', why);
    const r = rig(12, [
      output('repo-target', 'Flint', 9, 40),
      seoul,
      trimmed(seoul, 'safe', 20),
      today,
      trimmed(today, 'keep', 4),
    ]);
    const stop = await r.start();
    await until(1);
    await stop();
    expect(r.calls[1]!.ids.map((i) => i.split(':')[0])).toEqual(['repo-target', 'target-trim']);
    const { held } = (ended()[0]!.result as RoomResult).room;
    expect(held).toEqual([{ why: 'a main checkout built this week', count: 2, bytes: 63 * GB }]);
    const vault = join(dir, 'vault');
    const note = readFileSync(join(vault, readdirSync(vault)[0]!), 'utf8');
    expect(note).toContain('## Recent builds trimmed: 20.0 GB');
  });

  it('runs nothing with room to spare, or turned off', async () => {
    const r = rig(60, [output('repo-target', 'Flint', 9, 40)]);
    const stop = await r.start();
    await r.looks();
    r.world.settings = null;
    r.world.free = 2 * GB;
    r.read();
    await r.looks();
    await stop();
    expect(r.calls).toEqual([]);
    expect(ended()).toEqual([]);
  });

  it('says how far it got and what holds the rest, then waits before it looks again', async () => {
    const r = rig(12, [
      output('repo-target', 'Flint', 9, 40),
      output('repo-target', 'Seoul', 3, 50, 'review', 'Written 3 days ago in a main checkout.'),
      output('repo-target', 'Terrarium', 2, 9, 'review', 'Written 2 days ago in a main checkout.'),
      output(
        'repo-target',
        'Modular',
        40,
        16,
        'keep',
        "Its target/ holds 2 file(s) cargo didn't make.",
      ),
    ]);
    const stop = await r.start();
    await until(1);
    const short = ended()[0]!;
    expect(line(short)).toBe(
      'action global:sweep · making room on C: · reclaimed 40.0 GB from Flint/target, oldest ' +
        'first · 12.0 GB → 52.0 GB free · short of 150.0 GB, and nothing safe is left · held: a ' +
        "main checkout built this week (2, 59.0 GB), files cargo didn't make (1, 16.0 GB) · done",
    );
    const vault = join(dir, 'vault');
    expect(readFileSync(join(vault, readdirSync(vault)[0]!), 'utf8')).toContain('It fell short');

    // Still low, minute after minute: no second inventory.
    for (let i = 0; i < 5; i++) {
      r.world.clock += 60_000;
      r.read();
      await r.looks(2);
    }
    expect(r.ran()).toEqual(['inventory.ps1', 'execute.ps1']);

    // An hour on it looks, finds nothing safe, and has already said so.
    r.world.clock += 60 * 60_000;
    await vi.waitFor(() => expect(r.calls).toHaveLength(3), 10_000);
    await r.looks();
    expect(ended()).toHaveLength(1);

    // Once something is safe again, it goes.
    r.world.items.push(output('cargo-cache', 'target-9', 8, 5));
    r.world.clock += 61 * 60_000;
    await until(2);
    await stop();
    expect(r.calls.at(-1)!.ids).toEqual([`cargo-cache:${DEV}/target-9`.toLowerCase()]);
  });

  it('says once that nothing is safe to take, and a restart neither repeats it nor hurries', async () => {
    const r = rig(12, [
      output('repo-target', 'Seoul', 3, 50, 'review', 'Written 3 days ago in a main checkout.'),
    ]);
    // Runs are stamped by the store's own clock, so this one has to be the same.
    r.world.clock = Date.now();
    r.read();
    let stop = await r.start();
    await until(1);
    await stop();
    expect(line(ended()[0]!)).toBe(
      'action global:sweep · C: has 12.0 GB free, under 60.0 GB, and no build output is safe to ' +
        'take · held: a main checkout built this week (1, 50.0 GB) · done',
    );
    expect(readdirSync(join(dir, 'vault'))).toEqual([]);

    stop = await r.start();
    await r.looks();
    expect(r.calls).toHaveLength(1);
    r.world.clock += 61 * 60_000;
    await vi.waitFor(() => expect(r.calls).toHaveLength(2), 10_000);
    await r.looks();
    await stop();
    expect(ended()).toHaveLength(1);
  });

  it("leaves a project's folders alone when its cleanOnClose is off", async () => {
    const cache = output('cargo-cache', 'target-soba', 90, 30);
    cache.evidence.builtFor = [{ kind: 'worktree', path: `${DEV}\\Soba-804` }];
    const r = rig(12, [
      output('repo-target', 'Soba', 90, 20),
      output('worktree-target', 'Soba-804', 80, 20),
      cache,
      output('repo-target', 'Flint', 9, 40),
    ]);
    const mode = (id: string): CleanOnClose =>
      id === 'chrischaps/Soba' || id === 'chrischaps/Soba-804' ? 'off' : 'worktrees';
    const stop = await r.start({ mode });
    await until(1);
    await stop();
    expect(r.calls[1]!.ids).toEqual([`repo-target:${DEV}/Flint/target`.toLowerCase()]);
    expect((ended()[0]!.result as RoomResult).room.held).toEqual([
      { why: 'its project has cleanOnClose off', count: 3, bytes: 70 * GB },
    ]);
  });

  it('takes nothing once it is turned off, or the space is back, while the inventory ran', async () => {
    const r = rig(12, [output('repo-target', 'Flint', 9, 40)]);
    let then = () => void (r.world.settings = null);
    const stop = await r.start({
      powershell: async (args) => {
        const out = await r.powershell(args);
        then();
        return out;
      },
    });
    await vi.waitFor(() => expect(r.calls).toHaveLength(1), 10_000);
    await r.looks();
    // Back on. This time the plan reads the drive as roomy again.
    then = () => {};
    r.world.free = 300 * GB;
    r.world.settings = { belowGb: 60, untilGb: 150 };
    await vi.waitFor(() => expect(r.calls).toHaveLength(2), 10_000);
    await r.looks();
    await stop();
    expect(r.ran()).toEqual(['inventory.ps1', 'inventory.ps1']);
    expect(ended()).toEqual([]);
  });

  it('waits while cleanup on close is sweeping', async () => {
    const lock = sweepLock();
    const release = lock.take('cleanup')!;
    const r = rig(12, [output('repo-target', 'Flint', 9, 140)], { lock });
    const stop = await r.start();
    await r.looks();
    expect(r.calls).toEqual([]);
    release();
    await until(1);
    await stop();
    expect(lock.heldBy()).toBeNull();
  });

  it('runs no installed sweep that lacks -UntilFreeGb, which could take everything', async () => {
    const r = rig(12, [output('repo-target', 'Flint', 9, 40)]);
    writeFileSync(
      join(dir, 'skills', 'sweep', 'scripts', 'execute.ps1'),
      'param([switch]$AllSafe)',
    );
    const stop = await r.start();
    await r.looks();
    await stop();
    expect(r.calls).toEqual([]);
    expect(r.logged).toHaveLength(1);
    expect(r.logged[0]).toContain('has no -UntilFreeGb');
  });

  it('ends failed when there is no report, and waits before it tries again', async () => {
    const r = rig(12, [output('repo-target', 'Flint', 9, 40)]);
    const stop = await r.start({
      powershell: (args) =>
        args.includes('-UntilFreeGb')
          ? Promise.resolve({ stdout: '', stderr: 'Refusing the plan', exitCode: 1 })
          : r.powershell(args),
    });
    await until(1);
    await r.looks();
    await stop();
    expect(ended()[0]).toMatchObject({ status: 'failed' });
    expect((ended()[0]!.result as { error: string }).error).toContain('Refusing the plan');
    expect(r.ran()).toEqual(['inventory.ps1']);
  });

  it('a run signald restarted under is finished from its report (#327)', async () => {
    const r = rig(12, [output('repo-target', 'Flint', 9, 40)]);
    const stop = await r.start({
      // The executor writes its report, but signald is gone before it hears.
      powershell: async (args) => {
        const out = await r.powershell(args);
        return args.includes('-UntilFreeGb') ? new Promise(() => {}) : out;
      },
    });
    await vi.waitFor(() => expect(r.calls).toHaveLength(2), 10_000);
    await stop();
    const [run] = await endInterruptedActions({
      store,
      runs: runsOf(store),
      vaultDir: () => join(dir, 'vault'),
    });
    expect(run!.status).toBe('done');
    expect(line(run!)).toContain('reclaimed 40.0 GB from Flint/target');
    expect(line(run!)).toContain('short of 150.0 GB');
    expect(readdirSync(join(dir, 'vault'))).toHaveLength(1);
  });
});

describe('isOff', () => {
  const state = emptySnapshot();
  state.projects['chrischaps/soba'] = {
    id: 'chrischaps/soba',
    name: 'Soba',
    path: `${DEV}/Modular`,
  } as never;
  const offFor = (off: string) => (id: string, folder?: string) =>
    [id, folder].some((l) => l?.toLowerCase() === off) ? ('off' as const) : ('worktrees' as const);

  it("goes by the project's id, its repo or its folder, whatever the slashes", () => {
    const item = output('repo-target', 'Modular', 9, 1);
    item.evidence.repoPath = 'C:\\Users\\chris\\dev\\Modular';
    for (const name of ['chrischaps/soba', 'chrischaps/modular', 'modular'])
      expect(isOff(item, { items: [] }, state, offFor(name))).toBe(true);
    expect(isOff(item, { items: [] }, state, offFor('chrischaps/flint'))).toBe(false);
  });

  it('is so for a cache built from any of its checkouts, and not for one that names none', () => {
    const cache = output('cargo-cache', 'target-45', 9, 1);
    const items = [output('worktree-target', 'Modular-45', 9, 1)];
    items[0]!.evidence.repoPath = `${DEV}/Modular`;
    cache.evidence.builtFor = [{ path: `${DEV}/Flint` }, { path: `${DEV}\\Modular-45` }];
    expect(isOff(cache, { items }, state, offFor('chrischaps/soba'))).toBe(true);
    expect(isOff(cache, { items }, state, offFor('chrischaps/seoul'))).toBe(false);
    cache.evidence.builtFor = [];
    expect(isOff(cache, { items }, state, () => 'off')).toBe(false);
  });
});

describe('roomSettings', () => {
  let home: string;
  beforeEach(() => (home = mkdtempSync(join(tmpdir(), 'signal-room-'))));
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it('takes an edit without a restart, and makes no room while a file is broken', () => {
    const said: string[] = [];
    const local = (text: string) => writeFileSync(join(home, 'config.local.json'), text);
    const settings = roomSettings({ home, log: (m) => said.push(m) });
    local('{}');
    expect(settings()).toEqual({ belowGb: 60, untilGb: 150 });
    local('{ "keepFree": { "belowGb": 20, "untilGb": 40 } }');
    expect(settings()).toEqual({ belowGb: 20, untilGb: 40 });
    local('{ "keepFree": "off" }');
    expect(settings()).toBeNull();
    local('{ "keepFree": ');
    expect(settings()).toBeNull();
    expect(settings()).toBeNull();
    expect(said).toHaveLength(1);
  });
});
