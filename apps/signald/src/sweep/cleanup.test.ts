import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupLine,
  emptySnapshot,
  isCleanupResult,
  reclaimedSince,
  type CleanOnClose,
  type CleanupResult,
  type Snapshot,
  type SweepItem,
  type SweepReport,
  type Worktree,
} from '@signal/shared';
import { contextFor, type Stop } from '../collectors/collector.js';
import { endInterruptedActions } from '../actions/interrupted.js';
import { runsOf } from '../actions/runs.js';
import { validateConfigLayer } from '../registry/config.js';
import { Store } from '../store/store.js';
import { describe as describeEvent } from '../store/describe.js';
import {
  branchCandidates,
  candidates,
  cleanModes,
  cleanupOnClose,
  idsFor,
  pick,
  pickBranch,
  rememberBranches,
  type IssueBranch,
} from './cleanup.js';
import { sweepPlanHash } from './hash.js';

const P = 'chrischaps/flint';
const WT = 'C:/Users/chris/dev/Flint/.claude/worktrees';
const GB = 1024 ** 3;

const worktree = (n: number, extra: Partial<Worktree> = {}): Worktree => ({
  path: `${WT}/signal-${n}-ab12`,
  projectId: P,
  branch: `issue-${n}`,
  issueN: n,
  dirtyCount: 0,
  unmergedCount: 0,
  onDefault: false,
  sizeBytes: null,
  mtime: null,
  ...extra,
});

function fixture(
  issues: Record<number, 'open' | 'closed'>,
  worktrees: Worktree[] = Object.keys(issues).map((n) => worktree(Number(n))),
): Snapshot {
  const s = emptySnapshot();
  for (const [n, state] of Object.entries(issues))
    s.issues[`${P}#${n}`] = {
      projectId: P,
      n: Number(n),
      title: `Living Props ${n}`,
      state,
      labels: [],
      updatedAt: '2026-11-05T00:00:00.000Z',
      claimedBy: null,
      claimedAt: null,
    };
  for (const w of worktrees) s.worktrees[w.path] = w;
  return s;
}

/** A plan item as inventory.ps1 writes one, for a worktree or its target/. */
function item(
  kind: 'worktree' | 'worktree-target',
  n: number,
  verdict: SweepItem['verdict'],
  reason: string,
  sizeBytes: number,
): SweepItem {
  const wt = `${WT}/signal-${n}-ab12`;
  const path = kind === 'worktree' ? wt : `${wt}/target`;
  return {
    id: `${kind}:${path.toLowerCase()}`,
    kind,
    verdict,
    reason,
    label: kind === 'worktree' ? `signal-${n}-ab12` : `signal-${n}-ab12/target`,
    path,
    repo: P,
    issue: { number: n, state: 'CLOSED', closed: true },
    sizeBytes,
    evidence: kind === 'worktree' ? { targetBytes: null } : { worktreePath: wt },
    action: {
      type: kind === 'worktree' ? 'worktree-remove' : 'delete-dir',
      manual: false,
      command: [],
      note: '',
    },
  };
}

/** The same worktree's `engine/target`, which a game repo builds in too (#349). */
function engineItem(n: number, verdict: SweepItem['verdict'], reason: string, bytes: number) {
  const t = item('worktree-target', n, verdict, reason, bytes);
  const at = (s: string) => s.replace(/target$/, 'engine/target');
  return { ...t, id: at(t.id), label: at(t.label), path: at(t.path) };
}

/** A branch item as inventory.ps1 writes one (#337). */
function branchItem(
  where: 'local' | 'origin',
  name: string,
  verdict: SweepItem['verdict'],
  reason: string,
  repo = P,
): SweepItem {
  return {
    id: `branch:${where}:${where === 'origin' ? repo : 'c:/users/chris/dev/flint'}:${name}`,
    kind: 'branch',
    verdict,
    reason,
    label: where === 'origin' ? `origin/${name}` : name,
    path: 'C:/Users/chris/dev/Flint',
    repo,
    issue: null,
    sizeBytes: null,
    evidence: { where, branch: name, head: 'c'.repeat(40) },
    action: { type: 'branch-delete', manual: false, command: ['git'], note: '' },
  };
}

const flint = (): CleanOnClose => 'worktrees';

describe('candidates', () => {
  it('is the worktrees of closed issues, not open ones, and not a project that turned it off', () => {
    const s = fixture({ 218: 'closed', 219: 'open' });
    expect(candidates(s, flint).map((c) => c.issueN)).toEqual([218]);
    expect(candidates(s, () => 'off')).toEqual([]);
    expect(candidates(s, () => 'targets')[0]!.mode).toBe('targets');
  });

  it('waits while a PR from its branch is still open', () => {
    const s = fixture({ 218: 'closed' });
    s.pulls[`${P}#300`] = { projectId: P, n: 300, state: 'open', headRef: 'issue-218' } as never;
    expect(candidates(s, flint)).toEqual([]);
    s.pulls[`${P}#300`] = { projectId: P, n: 300, state: 'merged', headRef: 'issue-218' } as never;
    expect(candidates(s, flint)).toHaveLength(1);
  });

  it('leaves a worktree tied to no issue, and one on the default branch', () => {
    const s = fixture({ 218: 'closed' }, [
      worktree(218, { issueN: null }),
      worktree(218, { path: `${WT}/other`, onDefault: true }),
    ]);
    expect(candidates(s, flint)).toEqual([]);
  });
});

describe("a closed issue's branch (#337)", () => {
  const LAUNCHED = 'worktree-signal-218-ab12';
  const project = { id: P, name: 'Flint', path: 'C:/Users/chris/dev/Flint' };
  const known = (s: Snapshot) => {
    const map = new Map<string, IssueBranch>();
    rememberBranches(s, map);
    return map;
  };
  const setting = (state: 'open' | 'closed' = 'closed') => {
    const s = fixture({ 218: state }, [worktree(218, { branch: LAUNCHED })]);
    s.projects[P] = project as never;
    return s;
  };

  it('waits for its worktree to go, whoever removes it', () => {
    const s = setting();
    const map = known(s);
    expect(branchCandidates(s, flint, map)).toEqual([]);
    s.worktrees = {};
    expect(branchCandidates(s, flint, map)).toEqual([
      { projectId: P, branch: LAUNCHED, issueN: 218, path: `${WT}/signal-218-ab12` },
    ]);
    // Checked out again, somewhere else: held again.
    s.worktrees.x = worktree(218, { path: `${WT}/again`, branch: LAUNCHED });
    expect(branchCandidates(s, flint, map)).toEqual([]);
  });

  it('is left while its issue is open, while an open PR is from it or into it, or by the config', () => {
    const open = setting('open');
    const openMap = known(open);
    open.worktrees = {};
    expect(branchCandidates(open, flint, openMap)).toEqual([]);

    const s = setting();
    const map = known(s);
    s.worktrees = {};
    for (const mode of ['targets', 'off'] as const)
      expect(branchCandidates(s, () => mode, map)).toEqual([]);
    const pr = { projectId: P, n: 300, state: 'open' };
    s.pulls[`${P}#300`] = { ...pr, headRef: LAUNCHED, baseRef: 'main' } as never;
    expect(branchCandidates(s, flint, map)).toEqual([]);
    s.pulls[`${P}#300`] = { ...pr, headRef: 'other', baseRef: LAUNCHED } as never;
    expect(branchCandidates(s, flint, map)).toEqual([]);
    s.pulls[`${P}#300`] = { ...pr, state: 'merged', headRef: LAUNCHED, baseRef: 'main' } as never;
    expect(branchCandidates(s, flint, map)).toHaveLength(1);
  });

  it('never notes the default branch, or a worktree tied to no issue', () => {
    const s = fixture({ 218: 'closed' }, [
      worktree(218, { branch: 'main', onDefault: true }),
      worktree(219, { branch: 'spike', issueN: null }),
    ]);
    expect(known(s).size).toBe(0);
  });

  it("takes only its own branch, only where it's safe", () => {
    const b: IssueBranch = { projectId: P, branch: LAUNCHED, issueN: 218, path: 'x' };
    const plan = {
      items: [
        branchItem('local', LAUNCHED, 'safe', 'Merged into main as pull request #7.'),
        branchItem('origin', LAUNCHED, 'review', '1 commit(s) after the head'),
        branchItem('local', 'issue-9', 'safe', 'Merged into main as pull request #8.'),
        branchItem('origin', LAUNCHED, 'safe', 'Merged.', 'chrischaps/other'),
      ],
    };
    const p = pickBranch(plan, b)!;
    expect(p).toMatchObject({ took: 'branch', verdict: 'safe', branch: LAUNCHED, issueN: 218 });
    expect(idsFor(plan, [p])).toEqual([plan.items[0]!.id]);

    const held = { items: [plan.items[1]!] };
    const kept = pickBranch(held, b)!;
    expect(kept).toMatchObject({ took: null, verdict: 'review' });
    expect(idsFor(held, [kept])).toEqual([]);
    expect(pickBranch({ items: [] }, b)).toBeNull();
  });
});

describe('pick', () => {
  const due = (mode: CleanOnClose, ...ns: number[]) =>
    candidates(fixture(Object.fromEntries(ns.map((n) => [n, 'closed']))), () => mode);

  it("takes a safe worktree whole, and only by Sweep's verdict", () => {
    const plan = {
      items: [
        item(
          'worktree',
          218,
          'safe',
          '#218 is closed; clean, nothing unmerged, no claim, no session.',
          2 * GB,
        ),
        item('worktree', 219, 'review', '3 uncommitted file(s).', GB),
        item('worktree-target', 219, 'safe', 'Git-ignored build output…', 24 * GB),
        item(
          'worktree',
          228,
          'keep',
          'A Claude session is open in it: "Living Props (#228)" (idle).',
          GB,
        ),
        item(
          'worktree-target',
          228,
          'keep',
          'A Claude session is open in it: "Living Props (#228)" (idle).',
          9 * GB,
        ),
      ],
    };
    const picks = pick(plan, due('worktrees', 218, 219, 228));
    expect(picks.map((p) => [p.issueN, p.took])).toEqual([
      [218, 'worktree'],
      [219, 'target'],
      [228, null],
    ]);
    expect(picks[2]!.reason).toMatch(/Claude session is open/);
    expect(idsFor(plan, picks)).toEqual([plan.items[0]!.id, plan.items[2]!.id]);
  });

  it('never takes the worktree when its project keeps worktrees, and says when there is no target/', () => {
    const plan = {
      items: [
        item('worktree', 218, 'safe', 'safe', 2 * GB),
        item(
          'worktree-target',
          218,
          'safe',
          '#218 is closed and its worktree is safe to remove…',
          20 * GB,
        ),
        item('worktree', 219, 'safe', 'safe', GB),
      ],
    };
    const picks = pick(plan, due('targets', 218, 219));
    expect(picks.map((p) => p.took)).toEqual(['target', null]);
    expect(picks[1]!.reason).toMatch(/no target\/ to clean/);
    expect(idsFor(plan, picks)).toEqual([plan.items[1]!.id]);
  });

  it('takes every safe target/ in a worktree, and none held at review (#349)', () => {
    const plan = {
      items: [
        item('worktree', 218, 'review', '3 uncommitted file(s).', GB),
        item('worktree-target', 218, 'safe', '#218 is closed…', 2 * GB),
        engineItem(218, 'safe', '#218 is closed…', 11 * GB),
        // The first is a link, and the engine's is the one to take.
        item('worktree', 219, 'review', '1 commit(s) not in origin/main.', GB),
        item('worktree-target', 219, 'keep', 'Its target/ is a link…', 0),
        engineItem(219, 'safe', '#219 is closed…', 7 * GB),
        // The executor takes review build output by name (#321), so it mustn't be named.
        item('worktree', 220, 'review', '1 commit(s) not in origin/main.', GB),
        item('worktree-target', 220, 'safe', '#220 is closed…', GB),
        engineItem(220, 'review', "Couldn't read the state of #220.", 5 * GB),
        // Both held: nothing goes.
        item('worktree', 221, 'keep', 'A Claude session is open in it.', GB),
        item('worktree-target', 221, 'keep', 'A Claude session is open in it.', GB),
        engineItem(221, 'keep', 'A Claude session is open in it.', 5 * GB),
      ],
    };
    const picks = pick(plan, due('worktrees', 218, 219, 220, 221));
    expect(picks.map((p) => [p.issueN, p.took, p.sizeBytes])).toEqual([
      [218, 'target', 13 * GB],
      [219, 'target', 7 * GB],
      [220, 'target', GB],
      [221, null, null],
    ]);
    expect(idsFor(plan, picks)).toEqual([1, 2, 5, 7].map((i) => plan.items[i]!.id));
  });

  it('keeps a worktree the inventory never listed', () => {
    const [p] = pick({ items: [] }, due('worktrees', 218));
    expect(p).toMatchObject({ took: null, verdict: null });
  });
});

describe('cleanupOnClose', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cleanup-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** A sweep skill on disk, and a powershell that answers as its two scripts do. */
  function setup(items: SweepItem[], state: Snapshot) {
    const skillDir = join(dir, 'skills', 'sweep');
    mkdirSync(join(skillDir, 'scripts'), { recursive: true });
    for (const f of ['inventory.ps1', 'execute.ps1'])
      writeFileSync(join(skillDir, 'scripts', f), '');
    state.skills['global:sweep'] = {
      id: 'global:sweep',
      name: 'sweep',
      source: 'global',
      projectId: null,
      path: join(skillDir, 'SKILL.md').replace(/\\/g, '/'),
      description: null,
      dashboard: null,
    };
    const calls: { script: string; args: string[] }[] = [];
    const arg = (args: readonly string[], name: string) => args[args.indexOf(name) + 1]!;
    const powershell = (args: readonly string[]) => {
      const script = args[args.indexOf('-File') + 1]!;
      calls.push({ script: script.split(/[\\/]/).pop()!, args: [...args] });
      if (script.endsWith('inventory.ps1')) {
        const plan = {
          schema: 'signal.sweep.plan/1',
          generatedAt: '2026-11-05T21:00:00Z',
          host: 'MSI',
          root: dir,
          planHash: sweepPlanHash(items),
          disk: { drive: 'C:', freeBytes: GB, usedBytes: 0, totalBytes: 900 * GB },
          totals: {},
          items,
          warnings: [],
        };
        // As Windows PowerShell writes it: a byte-order mark first.
        writeFileSync(arg(args, '-Out'), '\uFEFF' + JSON.stringify(plan));
      } else {
        const ids = readFileSync(arg(args, '-IdsFile'), 'utf8').split('\n');
        const done = items.filter((i) => ids.includes(i.id));
        const report: SweepReport = {
          schema: 'signal.sweep.report/1',
          planHash: arg(args, '-PlanHash'),
          startedAt: '2026-11-05T21:00:30Z',
          finishedAt: '2026-11-05T21:01:10Z',
          durationMs: 40_000,
          dryRun: false,
          disk: {
            before: { drive: 'C:', freeBytes: GB, usedBytes: 0, totalBytes: 900 * GB },
            after: { drive: 'C:', freeBytes: 27 * GB, usedBytes: 0, totalBytes: 900 * GB },
          },
          freedBytes: 26 * GB,
          plannedBytes: done.reduce((n, i) => n + (i.sizeBytes ?? 0), 0),
          counts: { done: done.length },
          results: done.map((i) => ({
            id: i.id,
            kind: i.kind,
            label: i.label,
            path: i.path,
            outcome: 'done',
            reason: 'Deleted.',
            sizeBytes: i.sizeBytes,
          })),
          closeInApp: [],
        };
        writeFileSync(arg(args, '-Report'), JSON.stringify(report));
      }
      return Promise.resolve({ stdout: '', stderr: '', exitCode: 0 });
    };
    return { calls, powershell };
  }

  /** Runs it until its first pass has finished a run, however slow the machine, then `ms` more. */
  async function runOnce(store: Store, ms: number, start: () => Stop | Promise<Stop>) {
    const stop = await start();
    await vi.waitFor(() => {
      const runs = Object.values(store.snapshot().runs);
      expect(runs.map((r) => r.status)).toEqual(['done']);
    }, 10_000);
    await new Promise((r) => setTimeout(r, ms));
    await stop();
  }

  it("clears a worktree's target/ and its engine/target, and comes back for one held (#349)", async () => {
    const store = Store.open({ path: ':memory:' });
    const state = fixture({ 218: 'closed', 219: 'closed' });
    const items = [
      item('worktree', 218, 'review', '1 commit(s) not in origin/main.', GB),
      item('worktree-target', 218, 'safe', '#218 is closed.', 2 * GB),
      engineItem(218, 'safe', '#218 is closed.', 11 * GB),
      item('worktree', 219, 'review', '1 commit(s) not in origin/main.', GB),
      item('worktree-target', 219, 'keep', 'Its target/ holds 1 file(s) git tracks.', GB),
      engineItem(219, 'safe', '#219 is closed.', 5 * GB),
    ];
    const { calls, powershell } = setup(items, state);
    let clock = new Date('2026-11-05T21:00:00').getTime();
    const stop = await cleanupOnClose({
      mode: flint,
      powershell: async (args) => {
        const out = await powershell(args);
        // What the executor deleted is gone from the next plan.
        if (calls.at(-1)!.script === 'execute.ps1') for (const i of [5, 2, 1]) items.splice(i, 1);
        return out;
      },
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => null,
      intervalMs: 20,
      now: () => new Date(clock),
      log: () => {},
    }).start({ ...contextFor(store, 'cleanup'), snapshot: () => state });
    const runs = () => Object.values(store.snapshot().runs).filter((r) => r.status === 'done');
    await vi.waitFor(() => expect(runs()).toHaveLength(1), 10_000);

    const executed = calls.find((c) => c.script === 'execute.ps1')!;
    const ids = readFileSync(executed.args[executed.args.indexOf('-IdsFile') + 1]!, 'utf8');
    expect(ids.split('\n')).toEqual([
      'worktree-target:' + `${WT}/signal-218-ab12/target`.toLowerCase(),
      'worktree-target:' + `${WT}/signal-218-ab12/engine/target`.toLowerCase(),
      'worktree-target:' + `${WT}/signal-219-ab12/engine/target`.toLowerCase(),
    ]);
    expect(cleanupLine(runs()[0]!.result)).toContain(
      'signal-218-ab12/target, signal-218-ab12/engine/target, signal-219-ab12/engine/target',
    );
    // Three folders, two worktrees.
    expect(reclaimedSince(runs(), new Date(0)).worktrees).toBe(2);

    // Half an hour on, 218 is done with; 219's other folder is named as kept.
    clock += 31 * 60_000;
    await vi.waitFor(() => expect(runs()).toHaveLength(2), 10_000);
    await stop();
    const later = runs().find((r) => (r.result as CleanupResult).executed === null)!;
    expect((later.result as CleanupResult).cleanup.picks).toMatchObject([
      { issueN: 219, took: null, reason: 'Its target/ holds 1 file(s) git tracks.' },
    ]);
    store.close();
  });

  it('a cleanup signald restarted under is finished from its report (#327)', async () => {
    const store = Store.open({ path: ':memory:' });
    const state = fixture({ 218: 'closed' });
    const items = [
      item('worktree', 218, 'review', '1 commit(s) not in origin/main.', GB),
      item('worktree-target', 218, 'safe', 'Git-ignored build output.', 26 * GB),
    ];
    const { calls, powershell } = setup(items, state);
    const vault = join(dir, 'vault');
    mkdirSync(vault);
    const collector = cleanupOnClose({
      mode: flint,
      // The executor finishes and writes its report, but signald is gone before it hears.
      powershell: async (args) => {
        const out = await powershell(args);
        return calls.length === 2 ? new Promise(() => {}) : out;
      },
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => vault,
      log: () => {},
    });
    const stop = await collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state });
    await vi.waitFor(() => expect(calls).toHaveLength(2), 10_000);
    await stop();
    expect(store.liveRuns()).toHaveLength(1);

    const [run] = await endInterruptedActions({
      store,
      runs: runsOf(store),
      vaultDir: () => vault,
      now: () => new Date('2026-11-05T21:00:00'),
    });
    expect(run!.status).toBe('done');
    expect(isCleanupResult(run!.result)).toBe(true);
    expect((run!.result as CleanupResult).cleanup.picks).toMatchObject([{ issueN: 218 }]);
    expect(readdirSync(vault)).toEqual([
      'Sweep on close - reclaimed 26.0 GB, kept 1 with work in it - 2026-11-05.md',
    ]);
    store.close();
  });

  it('a branch cleanup finished after a restart leaves no note either (#327, #337)', async () => {
    const store = Store.open({ path: ':memory:' });
    const LAUNCHED = 'worktree-signal-218-ab12';
    const state = fixture({ 218: 'closed' }, [worktree(218, { branch: LAUNCHED })]);
    state.projects[P] = { id: P, name: 'Flint', path: 'C:/Users/chris/dev/Flint' } as never;
    const items = [
      branchItem('local', LAUNCHED, 'safe', 'Merged into main as pull request #7.'),
      branchItem('origin', LAUNCHED, 'review', '1 commit(s) after the head'),
    ];
    const { calls, powershell } = setup(items, state);
    const vault = join(dir, 'vault');
    mkdirSync(vault);
    let mode = 'off' as CleanOnClose;
    const collector = cleanupOnClose({
      mode: () => mode,
      powershell: async (args) => {
        const out = await powershell(args);
        return calls.length === 2 ? new Promise(() => {}) : out;
      },
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => vault,
      intervalMs: 5,
      log: () => {},
    });
    // The first look notes the branch; then the worktree goes, removed by someone else.
    const stop = await collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state });
    state.worktrees = {};
    mode = 'worktrees';
    await vi.waitFor(() => expect(calls).toHaveLength(2), 10_000);
    await stop();

    const [run] = await endInterruptedActions({
      store,
      runs: runsOf(store),
      vaultDir: () => vault,
      now: () => new Date('2026-11-05T21:00:00'),
    });
    expect(run!.status).toBe('done');
    const result = run!.result as CleanupResult;
    expect(result.cleanup.picks).toMatchObject([{ branch: LAUNCHED, took: 'branch' }]);
    expect(result.executed?.kept.map((k) => k.labels)).toEqual([[`origin/${LAUNCHED}`]]);
    expect(readdirSync(vault)).toEqual([]);
    store.close();
  });

  it('sweeps a closed issue once, by id, and leaves a note in the Vault', async () => {
    const store = Store.open({ path: ':memory:' });
    const state = fixture({ 218: 'closed', 219: 'open' });
    const items = [
      item('worktree', 218, 'review', '1 commit(s) not in origin/main.', GB),
      item(
        'worktree-target',
        218,
        'safe',
        'Git-ignored build output, last written 2 days ago, with nothing using it. The worktree and its work stay.',
        26 * GB,
      ),
      item('worktree', 219, 'keep', 'Issue #219 is open.', GB),
    ];
    const { calls, powershell } = setup(items, state);
    const vault = join(dir, 'vault');
    mkdirSync(vault);
    const collector = cleanupOnClose({
      mode: flint,
      powershell,
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => vault,
      intervalMs: 5,
      now: () => new Date('2026-11-05T21:00:00'),
      log: () => {},
    });
    await runOnce(store, 60, () =>
      collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state }),
    );

    // One inventory and one execution: the second tick finds nothing new to do.
    expect(calls.map((c) => c.script)).toEqual(['inventory.ps1', 'execute.ps1']);
    const idsFile = calls[1]!.args[calls[1]!.args.indexOf('-IdsFile') + 1]!;
    expect(readFileSync(idsFile, 'utf8')).toBe(items[1]!.id);

    const runs = Object.values(store.snapshot().runs);
    expect(runs).toHaveLength(1);
    const result = runs[0]!.result as CleanupResult;
    expect(isCleanupResult(result)).toBe(true);
    expect(runs[0]).toMatchObject({
      kind: 'action',
      status: 'done',
      projectId: P,
      issueN: 218,
      skillId: 'global:sweep',
    });
    expect(result.cleanup.picks).toHaveLength(1);
    expect(result.executed?.report.freedBytes).toBe(26 * GB);
    expect(result.executed?.note?.title).toBe(
      'Sweep on close - reclaimed 26.0 GB, kept 1 with work in it - 2026-11-05',
    );
    const note = readFileSync(join(vault, readdirSync(vault)[0]!), 'utf8');
    expect(note).toContain('Signal ran this sweep itself (#277): #218 closed');
    expect(note).toContain('signal-218-ab12/target');
    // The kept list is this issue's, not the whole plan's: #219's open worktree isn't in it.
    expect(note).not.toContain('signal-219');

    expect(reclaimedSince(runs, new Date('2026-11-05T00:00:00'))).toEqual({
      bytes: 26 * GB,
      worktrees: 1,
      runs: 1,
    });
    const line = describeEvent({ kind: 'run.updated', run: runs[0]! }).summary;
    expect(line).toBe(
      'action global:sweep · cleanup on close · reclaimed 26.0 GB from signal-218-ab12/target · done',
    );
    store.close();
  });

  it('takes the branch once the worktree is gone, here and on origin, without a note (#337)', async () => {
    const store = Store.open({ path: ':memory:' });
    const LAUNCHED = 'worktree-signal-218-ab12';
    const state = fixture({ 218: 'closed' }, [worktree(218, { branch: LAUNCHED })]);
    state.projects[P] = { id: P, name: 'Flint', path: 'C:/Users/chris/dev/Flint' } as never;
    const tree = item('worktree', 218, 'safe', '#218 is closed; clean.', GB);
    const items = [tree];
    const { calls, powershell } = setup(items, state);
    const vault = join(dir, 'vault');
    mkdirSync(vault);
    let clock = new Date('2026-11-05T21:00:00').getTime();
    const collector = cleanupOnClose({
      mode: flint,
      powershell: async (args) => {
        const out = await powershell(args);
        // The worktree goes, and the snapshot hears of it, as the worktrees collector would tell it.
        if (args.some((a) => a.endsWith('execute.ps1')) && items[0] === tree) {
          delete state.worktrees[`${WT}/signal-218-ab12`];
          items.splice(
            0,
            1,
            branchItem('local', LAUNCHED, 'safe', 'Merged into main as pull request #7.'),
            branchItem('origin', LAUNCHED, 'safe', 'Merged into main as pull request #7.'),
          );
        }
        return out;
      },
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => vault,
      intervalMs: 5,
      retryMs: 30 * 60_000,
      now: () => new Date(clock),
      log: () => {},
    });
    const stop = await collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state });
    const ended = () => Object.values(store.snapshot().runs).filter((r) => r.status === 'done');
    await vi.waitFor(() => expect(ended()).toHaveLength(2), 10_000);

    expect(calls.map((c) => c.script)).toEqual([
      'inventory.ps1',
      'execute.ps1',
      'inventory.ps1',
      'execute.ps1',
    ]);
    const arg = (n: number, name: string) => {
      const a = calls[n]!.args;
      return readFileSync(a[a.indexOf(name) + 1]!, 'utf8');
    };
    expect(calls[0]!.args).toContain('-SkipBranches');
    expect(calls[0]!.args).toContain('-SkipProjectCaches');
    expect(arg(2, '-OnlyBranchesFile')).toBe(`C:/Users/chris/dev/Flint\t${LAUNCHED}`);
    expect(arg(3, '-IdsFile').split('\n')).toEqual(items.map((i) => i.id));

    const run = ended().find((r) => r.args.includes(calls[3]!.args.at(-1)!))!;
    const result = run.result as CleanupResult;
    expect(isCleanupResult(result)).toBe(true);
    expect(run).toMatchObject({ projectId: P, issueN: 218 });
    expect(result.executed).toMatchObject({ note: null });
    expect(result.executed?.noteError).toBeUndefined();
    expect(readdirSync(vault)).toHaveLength(1);
    expect(cleanupLine(result)).toBe(
      `cleanup on close · deleted ${LAUNCHED}, origin/${LAUNCHED}, merged`,
    );
    // The day's reclaim is the worktree's alone: a branch frees nothing.
    expect(reclaimedSince(ended(), new Date('2026-11-05T00:00:00'))).toMatchObject({
      worktrees: 1,
      runs: 1,
    });

    // Asked about once more, half an hour on; with nothing left of it, never again.
    items.splice(0);
    clock += 31 * 60_000;
    await vi.waitFor(() => expect(calls).toHaveLength(5), 10_000);
    clock += 31 * 60_000;
    await new Promise((r) => setTimeout(r, 60));
    await stop();
    expect(calls).toHaveLength(5);
    expect(ended()).toHaveLength(2);
    store.close();
  });

  it('names what it keeps, once, and looks again after the retry wait', async () => {
    const store = Store.open({ path: ':memory:' });
    const state = fixture({ 228: 'closed' });
    const items = [
      item(
        'worktree',
        228,
        'keep',
        'A Claude session is open in it: "Living Props (#228)" (idle).',
        GB,
      ),
      item(
        'worktree-target',
        228,
        'keep',
        'A Claude session is open in it: "Living Props (#228)" (idle).',
        9 * GB,
      ),
    ];
    const { calls, powershell } = setup(items, state);
    let clock = new Date('2026-11-05T21:00:00').getTime();
    const collector = cleanupOnClose({
      mode: flint,
      powershell,
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => null,
      intervalMs: 5,
      retryMs: 30 * 60_000,
      now: () => new Date(clock),
      log: () => {},
    });
    const stop = await collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state });
    // Its run says the first look is over. Moving the clock during it would date that look later,
    // and the next would never come due.
    await vi.waitFor(() => expect(Object.keys(store.snapshot().runs)).toHaveLength(1), 10_000);
    expect(calls.map((c) => c.script)).toEqual(['inventory.ps1']);
    // 31 minutes on, still kept for the same reason: looked at again, and nothing new said.
    clock += 31 * 60_000;
    await vi.waitFor(() => expect(calls).toHaveLength(2), 10_000);
    await new Promise((r) => setTimeout(r, 40));
    await stop();
    expect(calls.map((c) => c.script)).toEqual(['inventory.ps1', 'inventory.ps1']);

    const runs = Object.values(store.snapshot().runs);
    expect(runs).toHaveLength(1);
    const result = runs[0]!.result as CleanupResult;
    expect(result.executed).toBeNull();
    expect(result.cleanup.picks[0]).toMatchObject({ took: null, verdict: 'keep' });
    expect(cleanupLine(result)).toBe(
      'cleanup on close · kept signal-228-ab12: A Claude session is open in it: "Living Props (#228)" (idle).',
    );
    expect(existsSync(join(dir, 'vault'))).toBe(false);
    store.close();
  });

  it('asks the inventory for the target/ of a project that keeps its worktrees', async () => {
    const store = Store.open({ path: ':memory:' });
    const state = fixture({ 218: 'closed' });
    const { calls, powershell } = setup([], state);
    const collector = cleanupOnClose({
      mode: () => 'targets',
      powershell,
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => null,
      intervalMs: 1_000,
      log: () => {},
    });
    await runOnce(store, 0, () =>
      collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state }),
    );
    const args = calls[0]!.args;
    expect(readFileSync(args[args.indexOf('-TargetsForFile') + 1]!, 'utf8')).toBe(
      `${WT}/signal-218-ab12`,
    );
    store.close();
  });

  it('takes nothing from a project turned off while the inventory ran, and stays off (#324)', async () => {
    const store = Store.open({ path: ':memory:' });
    const state = fixture({ 218: 'closed' });
    const { calls, powershell } = setup([item('worktree', 218, 'safe', 'closed', GB)], state);
    let mode = 'worktrees' as CleanOnClose;
    const collector = cleanupOnClose({
      mode: () => mode,
      powershell: async (args) => {
        const out = await powershell(args);
        mode = 'off';
        return out;
      },
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => null,
      intervalMs: 5,
      log: () => {},
    });
    const stop = await collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state });
    // However slow the machine, the inventory has run before the wait for what it mustn't do.
    for (let i = 0; i < 1_000 && mode !== 'off'; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 60));
    await stop();
    expect(calls.map((c) => c.script)).toEqual(['inventory.ps1']);
    expect(Object.values(store.snapshot().runs)).toEqual([]);
    store.close();
  });

  it('skips the claude purge dry runs, which it never uses (#304)', async () => {
    const store = Store.open({ path: ':memory:' });
    const state = fixture({ 218: 'closed' });
    const { calls, powershell } = setup([], state);
    const collector = cleanupOnClose({
      mode: () => 'worktrees',
      powershell,
      runs: runsOf(store),
      dir: join(dir, 'sweep'),
      carriedSource: join(dir, 'carried'),
      vaultDir: () => null,
      intervalMs: 1_000,
      log: () => {},
    });
    await runOnce(store, 0, () =>
      collector.start({ ...contextFor(store, 'cleanup'), snapshot: () => state }),
    );
    expect(calls[0]!.args).toContain('-SkipClaudeData');
    store.close();
  });

  // #316: the copy that runs is ~/.claude/skills/sweep, and one from 11 days before ran all day on
  // 2026-11-19, 17 minutes an inventory, with nothing in the Stream.
  describe('when the installed sweep differs from this checkout (#316)', () => {
    const kept = [item('worktree', 228, 'keep', 'A Claude session is open in it.', GB)];

    /** Signal's own copy, beside the installed one `setup` writes; the same until told otherwise. */
    function copies() {
      const source = join(dir, 'carried', 'sweep');
      const installed = join(dir, 'skills', 'sweep');
      mkdirSync(join(source, 'scripts'), { recursive: true });
      const put = (at: string, file: string, text: string) => writeFileSync(join(at, file), text);
      for (const at of [source, installed]) {
        put(at, 'SKILL.md', 'sweep');
        for (const f of ['inventory.ps1', 'execute.ps1']) put(at, join('scripts', f), '# the same');
      }
      return {
        merge: (file: string) => put(source, file, '# a merged fix'),
        update: (file: string) => put(installed, file, '# a merged fix'),
      };
    }

    /** Runs cleanup on a worktree that is always kept, a pass each time `pass` moves the clock. */
    async function passes(store: Store, state: Snapshot, set: ReturnType<typeof setup>) {
      let clock = new Date('2026-11-19T09:00:00').getTime();
      const saidBefore: number[] = [];
      const logged: string[] = [];
      const said = () =>
        store
          .since(0)!
          .filter((p) => p.event.kind === 'skill.behind')
          .map((p) => p.entry.summary);
      const stop = await cleanupOnClose({
        mode: flint,
        powershell: (args) => {
          saidBefore.push(said().length);
          return set.powershell(args);
        },
        runs: runsOf(store),
        dir: join(dir, 'sweep'),
        carriedSource: join(dir, 'carried'),
        vaultDir: () => null,
        intervalMs: 5,
        retryMs: 30 * 60_000,
        now: () => new Date(clock),
        log: (m) => logged.push(m),
      }).start({ ...contextFor(store, 'cleanup'), snapshot: () => state });
      const settled = async (n: number) => {
        await vi.waitFor(() => expect(saidBefore).toHaveLength(n), 10_000);
        // The pass that ran the inventory is over before the clock moves again.
        await new Promise((r) => setTimeout(r, 40));
      };
      await settled(1);
      return {
        said,
        saidBefore,
        logged,
        stop,
        pass: async () => {
          clock += 31 * 60_000;
          await settled(saidBefore.length + 1);
        },
      };
    }

    it('names the files in one Stream line before the inventory, and again only when they change', async () => {
      const store = Store.open({ path: ':memory:' });
      const state = fixture({ 228: 'closed' });
      const set = setup(kept, state);
      const { merge, update } = copies();
      merge('scripts/inventory.ps1');
      const first = await passes(store, state, set);
      const line = (files: string) =>
        `the installed sweep skill differs from this checkout’s: ${files} · ` +
        'cleanup on close runs that copy; update it from the Field’s Skills pane';
      expect(first.saidBefore).toEqual([1]);
      expect(first.said()).toEqual([line('scripts/inventory.ps1')]);

      await first.pass();
      expect(first.said()).toHaveLength(1);

      merge('SKILL.md');
      await first.pass();
      expect(first.said()).toEqual([
        line('scripts/inventory.ps1'),
        line('SKILL.md, scripts/inventory.ps1'),
      ]);
      await first.stop();

      // A restart isn't news either.
      const second = await passes(store, state, set);
      expect(second.said()).toHaveLength(2);

      // Updated: nothing to say. Behind again in the same files: that's a change.
      update('SKILL.md');
      update('scripts/inventory.ps1');
      await second.pass();
      expect(second.said()).toHaveLength(2);
      writeFileSync(join(dir, 'skills', 'sweep', 'SKILL.md'), 'old again');
      await second.pass();
      expect(second.said()).toHaveLength(3);
      await second.stop();
      store.close();
    });

    it('says nothing of a current copy, nor of a project’s own', async () => {
      const store = Store.open({ path: ':memory:' });
      const state = fixture({ 228: 'closed' });
      const set = setup(kept, state);
      const { merge } = copies();
      const current = await passes(store, state, set);
      expect(current.said()).toEqual([]);
      await current.stop();

      merge('scripts/inventory.ps1');
      state.skills['global:sweep'] = { ...state.skills['global:sweep']!, source: 'repo' };
      const own = await passes(store, state, set);
      expect(own.said()).toEqual([]);
      await own.stop();
      store.close();
    });

    it('says to sync when the inventory refuses a flag, as a strict one does', async () => {
      const store = Store.open({ path: ':memory:' });
      const state = fixture({ 228: 'closed' });
      const set = setup(kept, state);
      const refused = await passes(store, state, {
        ...set,
        // As Windows PowerShell says it, wrapped where its console is.
        powershell: () =>
          Promise.resolve({
            stdout: '',
            stderr:
              'C:\\s\\inventory.ps1 : A parameter cannot \r\nbe found that matches parameter name ' +
              "'SkipProjectCaches'.\r\n    + FullyQualifiedErrorId : NamedParameterNotFound,inventory.ps1",
            exitCode: 1,
          }),
      });
      await refused.stop();
      expect(refused.logged.join('\n')).toContain(
        'The installed sweep skill is older than signald',
      );
      store.close();
    });
  });
});

describe('cleanModes (#324)', () => {
  let home: string;
  beforeEach(() => (home = mkdtempSync(join(tmpdir(), 'signal-modes-'))));
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const said: string[] = [];
  function modes() {
    said.length = 0;
    const shared = join(home, 'shared.json');
    writeFileSync(shared, '{}');
    return cleanModes({
      home,
      sharedConfigPath: shared,
      folder: () => 'Flint',
      log: (m) => said.push(m),
    });
  }
  const local = (text: string) => writeFileSync(join(home, 'config.local.json'), text);
  const set = (key: string, mode: CleanOnClose) =>
    local(JSON.stringify({ projects: { [key]: { cleanOnClose: mode } } }));

  it('takes an edit without a restart, by id or by folder', () => {
    const mode = modes();
    expect(mode(P)).toBe('worktrees');
    set(P, 'off');
    expect(mode(P)).toBe('off');
    set('Flint', 'targets');
    expect(mode(P)).toBe('targets');
  });

  it('cleans nothing while a config file is broken, and says so once', () => {
    const mode = modes();
    set(P, 'off');
    expect(mode(P)).toBe('off');
    local('{ "projects": ');
    expect(mode(P)).toBe('off');
    expect(mode('chrischaps/other')).toBe('off');
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/config\.local\.json is not valid JSON/);
    local('{}');
    expect(mode(P)).toBe('worktrees');
  });
});

describe('cleanOnClose', () => {
  it('is worktrees, targets or off', () => {
    const layer = (m: unknown) => validateConfigLayer({ projects: { x: { cleanOnClose: m } } });
    for (const ok of ['worktrees', 'targets', 'off'])
      expect(layer(ok)).toEqual({ ok: true, layer: { projects: { x: { cleanOnClose: ok } } } });
    for (const bad of ['all', true, 1]) expect(layer(bad).ok).toBe(false);
  });
});
