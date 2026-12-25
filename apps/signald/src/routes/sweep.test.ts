import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SWEEP_EXECUTES,
  isSweepExecuted,
  keptWhy,
  progressState,
  workKept,
  sweepKept,
  sweepRuns,
  sweepRunsByYes,
  type ProgressPatch,
  type Run,
  type SweepProgress,
  type Skill,
  type SweepItem,
  type SweepPlan,
  type SweepReport,
  type Snapshot,
} from '@signal/shared';
import {
  INTERRUPTED_DRY_RUN,
  INTERRUPTED_SWEEP,
  endInterruptedActions,
} from '../actions/interrupted.js';
import { runsOf } from '../actions/runs.js';
import { createApp } from '../app.js';
import { contextFor } from '../collectors/collector.js';
import { cleanupOnClose } from '../sweep/cleanup.js';
import { staleSkillHint, sweepLock, type Powershell, type SweepLock } from '../sweep/installed.js';
import { roomKeeper } from '../sweep/room.js';
import { loadConfig } from '../config.js';
import { run as spawn } from '../run.js';
import { Store } from '../store/store.js';
import { sweepPlanHash } from '../sweep/hash.js';
import { sweepNote } from '../sweep/note.js';

// How many times each file has been read to the end. A half-written progress file is read and
// passed over without a word, so counting is the only way to know the reader has met it.
const reads = vi.hoisted(() => new Map<unknown, number>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const readFile = async (...args: Parameters<typeof real.readFile>) => {
    const text = await real.readFile(...args);
    reads.set(args[0], (reads.get(args[0]) ?? 0) + 1);
    return text;
  };
  return { ...real, readFile };
});

// The repo's own skill: its execute.ps1 must exist for the route to accept a sweep.
const SKILL_MD = fileURLToPath(new URL('../../../../skills/sweep/SKILL.md', import.meta.url));
const SCRIPTS = fileURLToPath(new URL('../../../../skills/sweep/scripts/', import.meta.url));
const GB = 1024 ** 3;

const sweepSkill: Skill = {
  id: 'global:sweep',
  name: 'sweep',
  source: 'global',
  projectId: null,
  path: SKILL_MD.replace(/\\/g, '/'),
  description: null,
  dashboard: null,
};

const item = (
  over: Partial<SweepItem> & Pick<SweepItem, 'id' | 'kind' | 'verdict'>,
): SweepItem => ({
  reason: 'because',
  label: over.id.split(/[/:]/).pop()!,
  path: over.id.split(':').slice(1).join(':'),
  evidence: {},
  action: {
    type: 'worktree-remove',
    manual: false,
    command: ['git', 'worktree', 'remove'],
    note: '',
  },
  ...over,
});

const ITEMS: SweepItem[] = [
  item({
    id: 'worktree:c:/dev/app-11',
    kind: 'worktree',
    verdict: 'safe',
    reason: '#11 is closed; clean.',
    sizeBytes: 4 * GB,
  }),
  item({
    id: 'cache:c:/dev/target-old',
    kind: 'cargo-cache',
    verdict: 'safe',
    reason: 'A rebuildable cargo cache — 7 days old.',
    sizeBytes: 9 * GB,
  }),
  item({
    id: 'worktree:c:/dev/app-12',
    kind: 'worktree',
    verdict: 'review',
    reason: '1 uncommitted file(s).',
    sizeBytes: 2 * GB,
  }),
  item({
    id: 'worktree:c:/dev/app-13',
    kind: 'worktree',
    verdict: 'review',
    reason: '2 commit(s) not in origin/main.',
    sizeBytes: GB,
  }),
  item({
    id: 'worktree:c:/dev/app-14',
    kind: 'worktree',
    verdict: 'keep',
    reason: 'Issue #14 has a live claim (claim/issue-14).',
  }),
  item({
    id: 'worktree:c:/dev/app-15',
    kind: 'worktree',
    verdict: 'keep',
    reason: 'A Claude session is open in it: "Fix (#15)" (busy).',
  }),
  item({
    id: 'claude-data:c:/dev/gone',
    kind: 'claude-data',
    verdict: 'review',
    reason: 'The project path no longer exists. Purging deletes its transcripts for good.',
    action: { type: 'claude-purge', manual: true, command: [], note: '' },
  }),
  item({
    id: 'session:desk',
    kind: 'session',
    verdict: 'safe',
    reason: 'Idle, and #9 is closed.',
    ramBytes: GB / 2,
    action: { type: 'close-in-app', manual: true, command: [], note: 'A desktop session.' },
  }),
];

const FRESH_TARGET = item({
  id: 'worktree-target:c:/dev/app-20/target',
  kind: 'worktree-target',
  verdict: 'review',
  label: 'app-20/target',
  reason: 'Issue #20 is open, so a rebuild may cost whoever comes back to it.',
  sizeBytes: 5 * GB,
  action: { type: 'delete-dir', manual: false, command: ['cmd', '/c', 'rd'], note: '' },
});

const planOf = (items = ITEMS): SweepPlan => ({
  schema: 'signal.sweep.plan/1',
  generatedAt: '2026-10-29T09:00:00.000Z',
  host: 'MSI',
  root: 'C:\\Users\\chris\\dev',
  planHash: sweepPlanHash(items),
  disk: { drive: 'C:', freeBytes: 200 * GB, usedBytes: 1600 * GB, totalBytes: 1800 * GB },
  totals: { sessionRamBytes: GB, executable: { count: 2, bytes: 13 * GB } },
  items,
  warnings: [],
});

const REPORT = (planHash: string): SweepReport => ({
  schema: 'signal.sweep.report/1',
  planHash,
  planGeneratedAt: '2026-10-29T09:00:00.000Z',
  startedAt: '2026-10-29T09:05:00.000Z',
  finishedAt: '2026-10-29T09:05:41.000Z',
  durationMs: 41_000,
  dryRun: false,
  disk: {
    before: { drive: 'C:', freeBytes: 200 * GB, usedBytes: 1600 * GB, totalBytes: 1800 * GB },
    after: { drive: 'C:', freeBytes: 209.2 * GB, usedBytes: 1590.8 * GB, totalBytes: 1800 * GB },
  },
  freedBytes: 9.2 * GB,
  plannedBytes: 9 * GB,
  ramFreedBytes: 0,
  counts: { done: 1, skipped: 1 },
  results: [
    {
      id: 'cache:c:/dev/target-old',
      kind: 'cargo-cache',
      label: 'target-old',
      outcome: 'done',
      reason: 'Deleted.',
      sizeBytes: 9 * GB,
    },
    {
      id: 'worktree:c:/dev/app-11',
      kind: 'worktree',
      label: 'app-11',
      outcome: 'skipped',
      reason: 'Now keep: Issue #11 has a live claim (claim/issue-11).',
      sizeBytes: 4 * GB,
    },
  ],
  closeInApp: [{ sessionId: 'desk', name: 'desk', ramBytes: GB / 2 }],
});

describe('sweepPlanHash', () => {
  it('changes when any verdict or reason does', () => {
    const base = sweepPlanHash(ITEMS);
    expect(base).toMatch(/^sha256:[0-9a-f]{64}$/);
    const flipped = ITEMS.map((i, n) => (n === 2 ? { ...i, verdict: 'safe' as const } : i));
    expect(sweepPlanHash(flipped)).not.toBe(base);
    const reworded = ITEMS.map((i, n) => (n === 0 ? { ...i, reason: i.reason + ' ' } : i));
    expect(sweepPlanHash(reworded)).not.toBe(base);
  });

  it.skipIf(process.platform !== 'win32')(
    'is the hash Get-PlanHash in lib.ps1 computes, non-ASCII reasons and all',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sweep-hash-'));
      const file = join(dir, 'items.json');
      writeFileSync(file, JSON.stringify(ITEMS), 'utf8');
      const script = [
        `. '${join(SCRIPTS, 'lib.ps1')}'`,
        `$items = @([IO.File]::ReadAllText('${file}', [Text.Encoding]::UTF8) | ConvertFrom-Json | ForEach-Object { $_ })`,
        'Get-PlanHash $items',
      ].join('; ');
      const out = await spawn('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        // As signald runs it: a machine whose policy blocks scripts can't load lib.ps1 otherwise.
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        script,
      ]);
      expect(out.stdout.trim()).toBe(sweepPlanHash(ITEMS));
    },
    60_000,
  );
});

describe('sweepKept', () => {
  it('gathers what the plan held back under a few reasons, work first', () => {
    const kept = sweepKept(planOf());
    expect(kept.map((k) => [k.verdict, k.holdsWork, k.why, k.count])).toEqual([
      ['review', true, 'uncommitted files', 1],
      ['review', true, 'commits not merged', 1],
      // Review, but no one's work: it doesn't count toward "kept N with work in them".
      ['review', false, 'Claude data for a deleted path', 1],
      ['keep', false, 'a live claim', 1],
      ['keep', false, 'a Claude session is in it', 1],
    ]);
    expect(workKept(kept)).toBe(2);
    expect(keptWhy('Issue #302 is open.')).toBe('its issue is open');
    expect(keptWhy('Something new about #12.')).toBe('Something new about #N');
  });
});

describe('sweepNote', () => {
  it('says what it freed, measured, what it skipped and what it kept', () => {
    const plan = planOf();
    const note = sweepNote({
      plan,
      report: REPORT(plan.planHash),
      kept: sweepKept(plan),
      date: new Date(2026, 9, 29, 10, 5),
    });
    expect(note.title).toBe('Sweep - reclaimed 9.2 GB, kept 2 with work in them - 2026-10-29');
    expect(note.filename).toBe(`${note.title}.md`);
    expect(note.markdown).toContain(
      '**9.2 GB** on C:, measured: 200.0 GB free before, 209.2 GB after',
    );
    expect(note.markdown).toContain('| target-old | cargo-cache | 9.0 GB | Deleted. |');
    expect(note.markdown).toContain('- **app-11**: Now keep: Issue #11 has a live claim');
    expect(note.markdown).toContain('**2 hold work** (review)');
    expect(note.markdown).toContain('- 1 · uncommitted files · 2.0 GB: app-12');
    expect(note.markdown).toContain('**1 need a look** (review), though they hold no work:');
    expect(note.markdown).toContain('- 1 · a live claim: app-14');
    expect(note.markdown).toContain('## Close these yourself');
  });
});

describe("a kept worktree's target/ (#254)", () => {
  const target = item({
    id: 'worktree-target:c:/dev/app-13/target',
    kind: 'worktree-target',
    verdict: 'safe',
    label: 'app-13/target',
    reason: 'Git-ignored build output, last written 7 days ago, with nothing using it.',
    sizeBytes: 16 * GB,
    action: { type: 'delete-dir', manual: false, command: ['cmd', '/c', 'rd'], note: '' },
  });

  it('is one Sweep runs, as a main checkout’s is (#350), and Claude data is not', () => {
    expect(sweepRuns(target) && SWEEP_EXECUTES.includes(target.kind)).toBe(true);
    expect(SWEEP_EXECUTES).toContain('repo-target');
    expect(SWEEP_EXECUTES).not.toContain('claude-data');
  });

  it('is told from a main checkout’s in the note and in what was kept (#350)', () => {
    const main = item({
      id: 'repo-target:c:/dev/keepitwarm/engine/target',
      kind: 'repo-target',
      verdict: 'safe',
      label: 'KeepItWarm/engine/target',
      sizeBytes: 17 * GB,
      action: { type: 'delete-dir', manual: false, command: [], note: '' },
    });
    const young = item({
      ...main,
      id: 'repo-target:c:/dev/flint/target',
      verdict: 'review',
      label: 'Flint/target',
      reason:
        'Written 3 days ago in a main checkout, so a rebuild may cost whoever is working there.',
    });
    const plan = planOf([...ITEMS, main, young]);
    const report = REPORT(plan.planHash);
    report.results = [
      ...report.results,
      { ...main, outcome: 'done', reason: 'Deleted the build output; the checkout stays.' },
    ];
    const kept = sweepKept(plan);
    expect(kept.find((k) => k.labels.includes('Flint/target'))).toMatchObject({
      holdsWork: false,
      why: 'a main checkout built this week',
    });
    const { markdown } = sweepNote({ plan, report, kept, date: new Date(2026, 11, 24, 10, 5) });
    expect(markdown).toContain('0 worktree target/ cleared, 1 main checkout target/ cleared');
    expect(markdown).toContain('## Build output cleared, main checkouts kept: 17.0 GB');
    expect(markdown).toContain('| KeepItWarm/engine/target | 17.0 GB |');
    expect(markdown).not.toContain('worktrees kept:');
  });

  it('is grouped by its reason, and never counts as work kept', () => {
    const fresh = item({
      id: 'worktree-target:c:/dev/app-20/target',
      kind: 'worktree-target',
      verdict: 'review',
      reason: 'Issue #20 is open, so a rebuild may cost whoever comes back to it.',
      sizeBytes: GB,
    });
    const kept = sweepKept(planOf([fresh]));
    expect(kept.map((k) => [k.verdict, k.holdsWork, k.why])).toEqual([
      ['review', false, 'its issue is open'],
    ]);
    expect(workKept(kept)).toBe(0);
  });

  it('is listed in the note apart from what was removed', () => {
    const plan = planOf([...ITEMS, target]);
    const report = REPORT(plan.planHash);
    report.results = [
      ...report.results,
      {
        id: target.id,
        kind: 'worktree-target',
        label: 'app-13/target',
        outcome: 'done',
        reason: 'Deleted the build output; the worktree stays.',
        sizeBytes: 16 * GB,
      },
    ];
    const { markdown } = sweepNote({
      plan,
      report,
      kept: sweepKept(plan),
      date: new Date(2026, 10, 5, 10, 5),
    });
    expect(markdown).toContain('1 removed, 1 worktree target/ cleared, 1 skipped');
    expect(markdown).toContain('## Build output cleared, worktrees kept: 16.0 GB');
    expect(markdown).toContain('| app-13/target | 16.0 GB |');
    const removed = markdown.slice(
      markdown.indexOf('## Removed'),
      markdown.indexOf('## Build output'),
    );
    expect(removed).toContain('target-old');
    expect(removed).not.toContain('app-13');
  });
});

describe('a trim (#352)', () => {
  const trim: SweepItem = {
    ...FRESH_TARGET,
    id: FRESH_TARGET.id.replace('worktree-target:', 'target-trim:'),
    kind: 'target-trim',
    verdict: 'keep',
    reason: 'Its target/ was written 2 h ago, so a build may be using it.',
    label: `${FRESH_TARGET.label}/*/incremental`,
    evidence: { targetId: FRESH_TARGET.id },
  };

  it('is never one to say yes to: safe, or not at all', () => {
    expect(sweepRunsByYes({ ...trim, verdict: 'review' })).toBe(false);
    expect(sweepRuns({ ...trim, verdict: 'safe' })).toBe(true);
  });

  it("isn't named as kept when its whole target/ was asked for", () => {
    const labels = (asked?: Set<string>) =>
      sweepKept(planOf([FRESH_TARGET, trim]), asked).flatMap((k) => k.labels);
    expect(labels()).toContain(trim.label);
    expect(labels(new Set([FRESH_TARGET.id]))).toEqual([]);
  });

  it('has a table of its own in the note, which says what it costs', () => {
    const plan = planOf([...ITEMS, trim]);
    const report = REPORT(plan.planHash);
    report.results = [
      ...report.results,
      { ...trim, outcome: 'done', reason: 'Deleted incremental/.', sizeBytes: 5 * 1024 ** 3 },
    ];
    const { markdown } = sweepNote({ plan, report, kept: [], date: new Date(2026, 11, 24) });
    expect(markdown).toContain('1 removed, 0 worktree target/ cleared, 1 target/ trimmed, ');
    expect(markdown).toContain('## Recent builds trimmed: 5.0 GB');
    expect(markdown).toContain('Every dependency is still built');
  });
});

describe('staleSkillHint', () => {
  // What a #304-era executor said when #303's signald passed it -Progress, verbatim.
  const PROGRESS_REFUSED = [
    'C:\\Users\\chris\\.claude\\skills\\sweep\\scripts\\execute.ps1 : A parameter cannot be found that matches parameter name ',
    "'Progress'.",
    '    + CategoryInfo          : InvalidArgument: (:) [execute.ps1], ParentContainsErrorRecordException',
    '    + FullyQualifiedErrorId : NamedParameterNotFound,execute.ps1',
  ].join('\n');

  it('names the flag an out-of-date executor refused, and says to sync the skill', () => {
    // Wrapped where the console's width fell: right before the name.
    expect(staleSkillHint(PROGRESS_REFUSED)).toMatch(
      /has no -Progress: sync ~\/\.claude\/skills\/sweep/,
    );
    expect(
      staleSkillHint("A parameter cannot be found that matches parameter name 'Progress'."),
    ).toContain('has no -Progress');
    expect(
      staleSkillHint("A parameter cannot be found that matches parameter name 'PlanHash'."),
    ).toContain('has no -PlanHash');
  });

  it('says nothing about the skill when the executor failed some other way', () => {
    expect(staleSkillHint('')).toBe('');
    expect(staleSkillHint('The plan hash does not match its items.')).toBe('');
  });
});

describe('POST /api/sweep/execute', () => {
  const setup = (
    options: {
      result?: unknown;
      status?: Run['status'];
      report?: 'write' | 'none';
      /** #303: what the fake executor does before it writes its report, given its flags. */
      during?: (at: (flag: string) => string) => Promise<void>;
      /** #363: the lock signald's own sweeps take. */
      lock?: SweepLock;
    } = {},
  ) => {
    const home = mkdtempSync(join(tmpdir(), 'signal-sweep-'));
    const vault = mkdtempSync(join(tmpdir(), 'signal-vault-'));
    const config = loadConfig(['--dev'], { ...process.env, SIGNAL_HOME: home });
    const store = Store.open({ path: ':memory:' });
    store.publish({ kind: 'skills.synced', upserted: [sweepSkill], removed: [] });
    const plan = planOf();
    const planRun: Run = {
      id: 'plan-run',
      kind: 'skill',
      args: [],
      status: options.status ?? 'done',
      startedAt: '2026-10-29T09:00:00.000Z',
      endedAt: '2026-10-29T09:02:00.000Z',
      sessionId: null,
      result: options.result ?? plan,
      target: null,
      url: null,
      projectId: null,
      issueN: null,
      skillId: sweepSkill.id,
    };
    store.publish({ kind: 'run.updated', run: planRun });

    const calls: string[][] = [];
    let settle!: () => void;
    const settled = new Promise<void>((r) => (settle = r));
    const powershell = async (args: readonly string[]) => {
      calls.push([...args]);
      const at = (flag: string) => args[args.indexOf(flag) + 1]!;
      try {
        await options.during?.(at);
        if (options.report !== 'none')
          writeFileSync(at('-Report'), JSON.stringify(REPORT(at('-PlanHash'))), 'utf8');
      } finally {
        setTimeout(settle, 0); // also when `during` throws, so the test says why, not "timed out"
      }
      return {
        stdout: '',
        stderr:
          options.report === 'none'
            ? "A parameter cannot be found that matches parameter name 'Progress'."
            : '',
        exitCode: options.report === 'none' ? 1 : 0,
      };
    };
    const app = createApp(config, {
      store,
      sweep: {
        powershell,
        vaultDir: () => vault,
        now: () => new Date(2026, 9, 29, 10, 5),
        progressEveryMs: 5,
        lock: options.lock,
      },
    });
    const post = (body: unknown, token: string | null = config.token) =>
      app.request(`http://127.0.0.1:${config.port}/api/sweep/execute`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { 'x-signal-token': token } : {}),
        },
        body: JSON.stringify(body),
      });
    // After execute.ps1 settles, the route still reads the report and writes the Vault note: a
    // fixed pause lost that race on a slow CI runner, so wait for the run to leave `running`.
    const ended = async (id: string) => {
      await settled;
      for (let waited = 0; store.run(id)?.status === 'running' && waited < 5000; waited += 10)
        await new Promise((r) => setTimeout(r, 10));
      return store.run(id)!;
    };
    return { post, calls, ended, plan, vault, home, store };
  };
  const SAFE = ['worktree:c:/dev/app-11', 'cache:c:/dev/target-old'];

  it('needs the token', async () => {
    const { post, plan, calls } = setup();
    expect(
      (await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE }, null)).status,
    ).toBe(403);
    expect(calls).toEqual([]);
  });

  it('runs execute.ps1 on the plan the run holds, by its hash, and writes the report to the Vault', async () => {
    const { post, plan, calls, ended, vault, home } = setup();
    const res = await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE });
    expect(res.status).toBe(202);
    const { run } = (await res.json()) as { run: Run };
    expect(run).toMatchObject({ kind: 'action', status: 'running', skillId: 'global:sweep' });

    expect(calls).toHaveLength(1);
    const args = calls[0]!;
    expect(args.slice(0, 5)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
    ]);
    expect(args[5]!.replace(/\\/g, '/')).toMatch(/skills\/sweep\/scripts\/execute\.ps1$/);
    expect(args[args.indexOf('-PlanHash') + 1]).toBe(plan.planHash);
    expect(args).not.toContain('-AllSafe');
    expect(args).not.toContain('-DryRun');
    // The plan on disk is the run's, and the ids file names only what was asked for.
    const written = JSON.parse(readFileSync(args[args.indexOf('-Plan') + 1]!, 'utf8')) as SweepPlan;
    expect(written).toEqual(plan);
    expect(readFileSync(args[args.indexOf('-IdsFile') + 1]!, 'utf8').split('\n')).toEqual(SAFE);
    expect(args[args.indexOf('-Plan') + 1]!.startsWith(join(home, 'sweep'))).toBe(true);

    const done = await ended(run.id);
    expect(done.status).toBe('done');
    expect(isSweepExecuted(done.result)).toBe(true);
    const result = done.result as { planRunId: string; note: { title: string; path: string } };
    expect(result.planRunId).toBe('plan-run');
    expect(result.note.title).toBe(
      'Sweep - reclaimed 9.2 GB, kept 2 with work in them - 2026-10-29',
    );
    expect(readdirSync(vault)).toEqual([`${result.note.title}.md`]);
    expect(readFileSync(join(vault, `${result.note.title}.md`), 'utf8')).toContain(
      '## Kept, and why',
    );
  });

  describe('a restart mid-sweep (#327)', () => {
    // The executor is a process of its own: signald goes down waiting on it, and it carries on.
    // Let go after each test, so no reader of its progress outlives it to slow the ones below.
    const hung: (() => void)[] = [];
    afterEach(() => hung.splice(0).forEach((release) => release()));
    const cutOff = async (o: { report?: string; dryRun?: boolean } = {}) => {
      const t = setup({
        during: (at) => {
          if (o.report !== undefined) writeFileSync(at('-Report'), o.report, 'utf8');
          return new Promise<void>((release) => hung.push(release));
        },
      });
      const ask = { runId: 'plan-run', planHash: t.plan.planHash, ids: SAFE, dryRun: o.dryRun };
      const { run } = (await (await t.post(ask)).json()) as { run: Run };
      expect(t.store.run(run.id)!.status).toBe('running');
      const deps = {
        store: t.store,
        runs: runsOf(t.store),
        vaultDir: () => t.vault,
        now: () => new Date(2026, 9, 29, 10, 5),
      };
      expect((await endInterruptedActions(deps)).map((r) => r.id)).toEqual([run.id]);
      expect(await endInterruptedActions(deps)).toEqual([]);
      return { ...t, run: t.store.run(run.id)! };
    };

    it('reads the report the executor wrote, and ends as the sweep would have', async () => {
      const { run, vault } = await cutOff({ report: JSON.stringify(REPORT(planOf().planHash)) });
      expect(run.status).toBe('done');
      expect(isSweepExecuted(run.result)).toBe(true);
      expect(run.result).toMatchObject({ planRunId: 'plan-run', report: { freedBytes: 9.2 * GB } });
      expect(readdirSync(vault)).toEqual([
        'Sweep - reclaimed 9.2 GB, kept 2 with work in them - 2026-10-29.md',
      ]);
    });

    it.each([
      ['no report', undefined],
      ['half a report', '{"schema":"signal.sweep.re'],
      ["another plan's report", JSON.stringify(REPORT('sha256:other'))],
    ])(
      'with %s, unlocks the panel and says the executor may have carried on',
      async (_, report) => {
        const { run, vault } = await cutOff({ report });
        expect(run).toMatchObject({ status: 'failed', result: { error: INTERRUPTED_SWEEP } });
        expect(INTERRUPTED_SWEEP).toContain('may have carried on');
        expect(readdirSync(vault)).toEqual([]);
      },
    );

    it('says a dry run removed nothing', async () => {
      const { run } = await cutOff({ dryRun: true });
      expect(run).toMatchObject({ status: 'failed', result: { error: INTERRUPTED_DRY_RUN } });
    });
  });

  it('writes no note on a dry run', async () => {
    const { post, plan, calls, ended, vault } = setup();
    const res = await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE, dryRun: true });
    const { run } = (await res.json()) as { run: Run };
    expect(calls[0]).toContain('-DryRun');
    const done = await ended(run.id);
    expect(done.status).toBe('done');
    expect((done.result as { note: unknown }).note).toBeNull();
    expect(readdirSync(vault)).toEqual([]);
  });

  it('refuses a hash other than the plan the run holds', async () => {
    const { post, calls } = setup();
    const res = await post({ runId: 'plan-run', planHash: `sha256:${'0'.repeat(64)}`, ids: SAFE });
    expect(res.status).toBe(409);
    expect(calls).toEqual([]);
  });

  it("refuses a plan whose items don't hash to the hash it carries", async () => {
    // What a model retyping the plan could hand back: a verdict changed, the old hash kept.
    const plan = planOf();
    const forged = {
      ...plan,
      items: plan.items.map((i, n) => (n === 2 ? { ...i, verdict: 'safe' } : i)),
    };
    const { post, calls } = setup({ result: forged });
    const res = await post({
      runId: 'plan-run',
      planHash: plan.planHash,
      ids: [...SAFE, 'worktree:c:/dev/app-12'],
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/hash to sha256:/);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a review item (it holds work)', 'worktree:c:/dev/app-12', /review; Sweep runs only safe/],
    ['a kept item', 'worktree:c:/dev/app-14', /keep; Sweep runs only safe/],
    ['a desktop session, which is closed by hand', 'session:desk', /safe, by hand/],
    ['an id the plan does not have', 'worktree:c:/elsewhere', /no item/],
  ])('refuses %s', async (_what, id, why) => {
    const { post, plan, calls } = setup();
    const res = await post({ runId: 'plan-run', planHash: plan.planHash, ids: [SAFE[0], id] });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(why);
    expect(calls).toEqual([]);
  });

  it('runs review build output when it is named by id (#321)', async () => {
    const plan = planOf([...ITEMS, FRESH_TARGET]);
    const { post, calls, ended } = setup({ result: plan });
    const ids = [...SAFE, FRESH_TARGET.id];
    const res = await post({ runId: 'plan-run', planHash: plan.planHash, ids });
    expect(res.status).toBe(202);
    const args = calls[0]!;
    expect(args).not.toContain('-AllSafe');
    expect(readFileSync(args[args.indexOf('-IdsFile') + 1]!, 'utf8').split('\n')).toEqual(ids);
    const { run } = (await res.json()) as { run: Run };
    expect((await ended(run.id)).status).toBe('done');
  });

  it('refuses a run that is not a finished sweep, and empty or repeated ids', async () => {
    const running = setup({ status: 'running' });
    expect(
      (await running.post({ runId: 'plan-run', planHash: running.plan.planHash, ids: SAFE }))
        .status,
    ).toBe(409);
    const { post, plan, calls } = setup();
    expect((await post({ runId: 'nope', planHash: plan.planHash, ids: SAFE })).status).toBe(404);
    expect((await post({ runId: 'plan-run', planHash: plan.planHash, ids: [] })).status).toBe(400);
    expect(
      (await post({ runId: 'plan-run', planHash: plan.planHash, ids: [SAFE[0], SAFE[0]] })).status,
    ).toBe(400);
    expect(calls).toEqual([]);
    expect(running.calls).toEqual([]);
  });

  it('fails the run, and says to sync the skill, when execute.ps1 writes no report', async () => {
    const { post, plan, ended, vault } = setup({ report: 'none' });
    const { run } = (await (
      await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE })
    ).json()) as { run: Run };
    const done = await ended(run.id);
    expect(done.status).toBe('failed');
    expect((done.result as { error: string }).error).toMatch(
      /has no -Progress: sync ~\/\.claude\/skills\/sweep/,
    );
    expect(readdirSync(vault)).toEqual([]);
  });

  // #303: a 40-minute sweep said `running` and nothing else until it ended.
  it("passes the executor's progress on as it moves, without logging a row for each", async () => {
    const step = (done: number, current: string | null, freedGb: number): SweepProgress => ({
      schema: 'signal.sweep.progress/1',
      at: new Date(Date.UTC(2026, 10, 9, 19, 30, done)).toISOString(),
      phase: done < 2 ? 'caches' : 'worktrees',
      done,
      total: 2,
      step: { done: done % 2, total: 1 },
      freedBytes: freedGb * GB,
      current,
    });
    const steps = [step(0, 'target-old', 0), step(1, 'app-11', 9.2), step(2, null, 9.2)];
    // The reader may miss a reading that's overwritten before its next look, so the executor waits
    // for each to be met, however late a busy runner's timers come (#354).
    const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 5 });
    const seen: ProgressPatch[] = [];
    let progressFile = '';
    let midway: Record<string, SweepProgress> | undefined;
    const { post, plan, calls, ended, store, home } = setup({
      during: async (at) => {
        progressFile = at('-Progress');
        for (const [n, p] of steps.entries()) {
          // PowerShell 5.1's UTF-8 can lead with a BOM; the reader takes it either way.
          writeFileSync(progressFile, (n === 1 ? '\uFEFF' : '') + JSON.stringify(p), 'utf8');
          await until(() => expect(seen.at(-1)?.progress).toEqual(p));
          if (n === 1) {
            // Caught mid-write: not new, and the last good reading stands. Two reads, as the first
            // to finish may have begun before this write; they never overlap, so the second didn't.
            writeFileSync(progressFile, '{"schema":"signal.sweep.prog', 'utf8');
            const before = reads.get(progressFile) ?? 0;
            await until(() => expect(reads.get(progressFile)).toBeGreaterThanOrEqual(before + 2));
            midway = store.snapshot().progress;
          }
        }
      },
    });
    store.subscribeProgress((p) => seen.push(p));

    const { run } = (await (
      await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE })
    ).json()) as { run: Run };
    const done = await ended(run.id);
    expect(done).toMatchObject({ status: 'done', result: { planRunId: 'plan-run' } });

    // Asked for beside the report, under <home>/sweep.
    expect(calls[0]).toContain('-Progress');
    expect(progressFile.startsWith(join(home, 'sweep'))).toBe(true);
    // Each reading once and in order, then null as the run ends; all of them this run's.
    expect(seen.map((p) => p.progress)).toEqual([...steps, null]);
    expect(seen.every((p) => p.runId === run.id)).toBe(true);
    expect(midway).toEqual({ [run.id]: steps[1] });
    expect(store.snapshot().progress).toEqual({});
    // The run itself was logged twice, started and ended: progress never reaches the Stream.
    const logged = (store.since(0) ?? []).filter(
      (p) => p.event.kind === 'run.updated' && p.event.run.id === run.id,
    );
    expect(logged).toHaveLength(2);
    expect(existsSync(progressFile)).toBe(false);
  });

  // #363: signald's own sweeps and the panel's can want the same target/, so they take turns.
  describe.each([
    ['cleanup on close', 'signald is cleaning up after a closed issue'],
    ['making room', 'signald is making room on the disk'],
  ] as const)('beside %s', (own, says) => {
    /** That watcher, with something to do on every tick, over a store holding the sweep skill. */
    const watch = (store: Store, home: string, lock: SweepLock, powershell: Powershell) => {
      const state = (): Snapshot => ({
        ...store.snapshot(),
        disk: {
          drive: 'C:',
          root: 'C:/dev',
          freeBytes: 12 * GB,
          totalBytes: 952 * GB,
          checkedAt: new Date().toISOString(),
          lowBytes: 20 * GB,
        },
        issues: { 'o/app#11': { projectId: 'o/app', n: 11, state: 'closed' } as never },
        worktrees: {
          'C:/dev/app-11': { projectId: 'o/app', path: 'C:/dev/app-11', issueN: 11 } as never,
        },
      });
      let looks = 0;
      const options = {
        mode: () => 'worktrees' as const,
        settings: () => ({ belowGb: 60, untilGb: 150 }),
        powershell,
        runs: runsOf(store),
        dir: join(home, 'own'),
        carriedSource: join(SCRIPTS, '../..'),
        vaultDir: () => null,
        lock,
        intervalMs: 5,
        log: () => {},
      };
      const watcher = own === 'making room' ? roomKeeper(options) : cleanupOnClose(options);
      const stop = watcher.start({
        ...contextFor(store, watcher.name),
        snapshot: () => {
          looks += 1;
          return state();
        },
      });
      return { stop, looks: () => looks };
    };
    /** A powershell that waits to be let go, then fails: what it did is for the other tests. */
    const held = () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const powershell = vi.fn<Powershell>(async () => {
        await gate;
        return { stdout: '', stderr: 'let go', exitCode: 1 };
      });
      return { powershell, release };
    };

    it("waits while the panel's sweep runs, then takes its turn", async () => {
      const lock = sweepLock();
      let finish!: () => void;
      const { post, plan, ended, store, home } = setup({
        lock,
        during: () => new Promise<void>((r) => (finish = r)),
      });
      const res = await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE });
      expect(res.status).toBe(202);
      const { run } = (await res.json()) as { run: Run };
      expect(lock.heldBy()).toBe('panel');

      const { powershell, release } = held();
      release();
      const watcher = watch(store, home, lock, powershell);
      const from = watcher.looks();
      await vi.waitFor(() => expect(watcher.looks()).toBeGreaterThan(from + 3), 10_000);
      expect(powershell).not.toHaveBeenCalled();

      finish();
      expect((await ended(run.id)).status).toBe('done');
      await vi.waitFor(() => expect(powershell).toHaveBeenCalled(), 10_000);
      await (
        await watcher.stop
      )();
      await vi.waitFor(() => expect(lock.heldBy()).toBeNull(), 10_000);
    });

    it('refuses the panel while it runs, and says who has the lock', async () => {
      const lock = sweepLock();
      const { post, plan, calls, ended, store, home } = setup({ lock });
      const { powershell, release } = held();
      const watcher = watch(store, home, lock, powershell);
      await vi.waitFor(() => expect(powershell).toHaveBeenCalled(), 10_000);

      const ask = { runId: 'plan-run', planHash: plan.planHash, ids: SAFE };
      const refused = await post(ask);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toEqual({
        error: `a sweep is already running: ${says}. Try again when it has finished`,
      });
      expect(calls).toEqual([]);

      await (
        await watcher.stop
      )();
      release();
      await vi.waitFor(() => expect(lock.heldBy()).toBeNull(), 10_000);
      const res = await post(ask);
      expect(res.status).toBe(202);
      await ended(((await res.json()) as { run: Run }).run.id);
    });
  });

  it('runs one panel sweep at a time, even when two are asked for at once', async () => {
    let finish!: () => void;
    const { post, plan, calls, ended } = setup({
      during: () => new Promise<void>((r) => (finish = r)),
    });
    const ask = { runId: 'plan-run', planHash: plan.planHash, ids: SAFE };
    const both = await Promise.all([post(ask), post(ask)]);
    expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(calls).toHaveLength(1);
    const { run } = (await both.find((r) => r.status === 202)!.json()) as { run: Run };
    const third = await post(ask);
    expect(await third.json()).toMatchObject({
      error: expect.stringContaining('it was started from the panel') as string,
      runId: run.id,
    });
    finish();
    await ended(run.id);
  });

  it("lets go of the lock when the sweep can't start", async () => {
    const lock = sweepLock();
    const { post, plan, calls, home } = setup({ lock });
    // Where its folder would go.
    writeFileSync(join(home, 'sweep'), '');
    const res = await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE });
    expect(res.status).toBe(500);
    expect(calls).toEqual([]);
    expect(lock.heldBy()).toBeNull();
  });

  it('ends with no progress when the executor writes none (an installed copy before #303)', async () => {
    const { post, plan, ended, store } = setup();
    const seen: ProgressPatch[] = [];
    store.subscribeProgress((p) => seen.push(p));
    const { run } = (await (
      await post({ runId: 'plan-run', planHash: plan.planHash, ids: SAFE })
    ).json()) as { run: Run };
    expect((await ended(run.id)).status).toBe('done');
    // Nothing to say, and nothing said: no null for a run that never had progress.
    expect(seen).toEqual([]);
  });
});

describe('progressState (#303)', () => {
  const run = { startedAt: '2026-11-09T19:30:00.000Z' };
  const at = (iso: string) => Date.parse(iso);
  const p: SweepProgress = {
    schema: 'signal.sweep.progress/1',
    at: '2026-11-09T19:40:00.000Z',
    phase: 'worktrees',
    done: 40,
    total: 99,
    step: { done: 31, total: 88 },
    freedBytes: 50 * GB,
    current: 'Dashboard-251',
  };

  it('is starting until the grace runs out with no progress, then unavailable', () => {
    expect(progressState(run, undefined, at('2026-11-09T19:30:10.000Z')).kind).toBe('starting');
    expect(progressState(run, null, at('2026-11-09T19:31:00.000Z')).kind).toBe('unavailable');
  });

  it('is moving while the executor writes, and stalled after a quiet few minutes', () => {
    expect(progressState(run, p, at('2026-11-09T19:41:00.000Z'))).toEqual({
      kind: 'moving',
      progress: p,
    });
    expect(progressState(run, p, at('2026-11-09T19:44:00.000Z'))).toEqual({
      kind: 'stalled',
      progress: p,
      quietMs: 4 * 60_000,
    });
  });
});

// A flag the script doesn't know is an error, never dropped (#316): signald runs the installed
// copy, and an older one that ignored -SkipClaudeData did the work it was told to skip.
describe.skipIf(process.platform !== 'win32')('strict parameters', () => {
  it.each([
    ['inventory.ps1', []],
    ['execute.ps1', ['-Plan', 'none.json', '-PlanHash', 'sha256:0']],
  ])(
    '%s refuses a flag it does not know',
    async (script, args) => {
      const out = await spawn('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(SCRIPTS, script),
        ...args,
        '-NoSuchFlag',
      ]);
      expect(out.exitCode).not.toBe(0);
      // The words before the name wrap wherever the path's length puts them.
      expect(out.stderr.replace(/\s+/g, ' ')).toContain('A parameter cannot be found');
      expect(out.stderr).toContain("'NoSuchFlag'");
      expect(staleSkillHint(out.stderr)).toContain('has no -NoSuchFlag');
    },
    60_000,
  );
});

// The executor itself, end to end, against a throwaway repo: a dirty worktree, an unmerged
// commit, a live claim and a busy session are never removed, even from a plan forged to call
// them safe (skills/sweep/scripts/execute.test.ps1). Windows only: Sweep is.
describe.skipIf(process.platform !== 'win32')('execute.ps1', () => {
  it('never removes work, whatever the plan says', async () => {
    const test = join(SCRIPTS, 'execute.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 600_000);

  // Only a folder cargo marked is ever a cache, and only the folder named is deleted, whatever
  // is in its name (skills/sweep/scripts/cache-folders.test.ps1, #326).
  it('deletes only what cargo made, and nothing beside it', async () => {
    const test = join(SCRIPTS, 'cache-folders.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);

  // What a target/ holds that cargo didn't make is found and named, and cargo's own never is
  // (skills/sweep/scripts/foreign-files.test.ps1, #348).
  it("tells a person's files from cargo's in a target/", async () => {
    const test = join(SCRIPTS, 'foreign-files.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);

  // A cold Unity Library or node_modules is offered, never safe, and goes only when it is named
  // (skills/sweep/scripts/project-caches.test.ps1, #353).
  it('takes a Unity Library or node_modules only when it is named', async () => {
    const test = join(SCRIPTS, 'project-caches.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);

  // A failed issue-state read names its cause, retries, and never makes a worktree safe
  // (skills/sweep/scripts/issue-states.test.ps1, #257).
  it('says why it could not read an issue state, and retries', async () => {
    const test = join(SCRIPTS, 'issue-states.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);
});

// A failed `claude agents` is never "no sessions", and a session that went back to work is never
// stopped (skills/sweep/scripts/sessions.test.ps1, #325).
describe.skipIf(process.platform !== 'win32')("Sweep's read of the sessions", () => {
  it('fails closed, and is made again right before a stop', async () => {
    const test = join(SCRIPTS, 'sessions.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);
});

// Every target/ in a worktree is found and deleted by its own path, and clones a folder below the
// root are listed (skills/sweep/scripts/nested-targets.test.ps1, #349).
describe.skipIf(process.platform !== 'win32')("Sweep's nested build output", () => {
  it('is listed in worktrees and in clones one folder down, and only it goes', async () => {
    const test = join(SCRIPTS, 'nested-targets.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);
});

// A main checkout's build output goes after a week with nobody in it, by the same rule as a
// worktree's (skills/sweep/scripts/idle-targets.test.ps1, #350).
describe.skipIf(process.platform !== 'win32')("Sweep's idle build output", () => {
  it('goes from a main checkout after a week, and stays while anyone is in it', async () => {
    const test = join(SCRIPTS, 'idle-targets.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);
});

// A run to a free-space goal takes the oldest safe build output first, and only enough
// (skills/sweep/scripts/until-free.test.ps1, #351).
describe.skipIf(process.platform !== 'win32')("Sweep's run to a free-space goal", () => {
  it('takes the oldest first, stops at the goal, and says when it falls short', async () => {
    const test = join(SCRIPTS, 'until-free.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);
});

// Only incremental/ goes from a recent build, never under a running one, and cargo rebuilds no
// dependency after it (skills/sweep/scripts/trim.test.ps1, #352).
describe.skipIf(process.platform !== 'win32')("Sweep's trim of recent builds", () => {
  it('takes incremental/ alone, a day after the last write, and after every whole folder', async () => {
    const test = join(SCRIPTS, 'trim.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);
});

// Only a branch a pull request merged is ever deleted, and only at the commit it merged; and one
// worktree's work is proved merged or named (skills/sweep/scripts/branches.test.ps1, #337).
describe.skipIf(process.platform !== 'win32')("Sweep's branches", () => {
  it('go only on proof, here and on origin, and stay when they move', async () => {
    const test = join(SCRIPTS, 'branches.test.ps1');
    expect(existsSync(test)).toBe(true);
    const out = await spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      test,
    ]);
    if (out.exitCode !== 0) console.log(out.stdout, out.stderr);
    expect(out.stdout).toMatch(/\d+ passed\s*$/);
    expect(out.exitCode).toBe(0);
  }, 300_000);
});

/** A branch item as inventory.ps1 writes one (#337). */
const branchItem = (
  where: 'local' | 'origin',
  name: string,
  verdict: SweepItem['verdict'],
  reason: string,
  evidence: Record<string, unknown> = {},
): SweepItem =>
  item({
    id: `branch:${where}:${where === 'origin' ? 'chris/app' : 'c:/dev/app'}:${name}`,
    kind: 'branch',
    verdict,
    reason,
    label: where === 'origin' ? `origin/${name}` : name,
    path: 'C:/dev/app',
    repo: 'chris/app',
    sizeBytes: null,
    evidence: { where, branch: name, head: 'a'.repeat(40), commitsAfter: null, ...evidence },
    action: { type: 'branch-delete', manual: false, command: ['git'], note: '' },
  });

describe('merged branches (#337)', () => {
  it('run when safe and never at review, which can hold commits', () => {
    const safe = branchItem('origin', 'done', 'safe', 'Merged into main as pull request #7.');
    const late = branchItem('local', 'late', 'review', '2 commit(s) after the head', {
      commitsAfter: 2,
    });
    expect(sweepRuns(safe) && SWEEP_EXECUTES.includes(safe.kind)).toBe(true);
    expect(sweepRuns(late) || sweepRunsByYes(late)).toBe(false);
  });

  it('are kept under what they are, and only commits after the merge count as work', () => {
    const kept = sweepKept({
      items: [
        branchItem('local', 'main', 'keep', 'The default branch.'),
        // A folder's name can hold a word another reason goes by.
        branchItem('local', 'x', 'keep', 'Checked out in C:/dev/locked-uncommitted.'),
        branchItem('local', 'y', 'keep', 'No merged pull request has it as its head.'),
        branchItem('origin', 'z', 'keep', 'The base of open pull request #9.'),
        branchItem(
          'local',
          'late',
          'review',
          '2 commit(s) after the head that pull request #4 merged.',
          { commitsAfter: 2 },
        ),
        branchItem('local', 'f', 'review', 'Pull request #5 merged it into feature/x, not main.'),
        branchItem('local', 'u', 'review', "Couldn't read its pull requests from GitHub."),
      ],
    });
    expect(kept.map((k) => [k.why, k.holdsWork]).sort()).toEqual(
      [
        ['a branch checked out somewhere', false],
        ['a branch no pull request merged', false],
        ["an open pull request's branch", false],
        ['commits after the merge', true],
        ["couldn't be checked", false],
        ['merged into another branch', false],
        ['the default branch', false],
      ].sort(),
    );
    expect(workKept(kept)).toBe(1);
  });

  it('go in a table of their own in the note, with the command that puts each back', () => {
    const plan = planOf([branchItem('origin', 'done', 'safe', 'Merged.')]);
    const restore = `git push origin ${'a'.repeat(40)}:refs/heads/done`;
    const report = {
      ...REPORT(plan.planHash),
      results: [
        {
          id: 'branch:origin:chris/app:done',
          kind: 'branch',
          label: 'origin/done',
          outcome: 'done' as const,
          reason: 'Deleted.',
          branch: 'done',
          commit: 'a'.repeat(40),
          restore,
        },
      ],
    };
    const note = sweepNote({ plan, report, kept: [], date: new Date('2026-12-24T12:00:00') });
    expect(note.markdown).toContain('## Merged branches deleted: 1');
    expect(note.markdown).toContain(`| origin/done | \`${restore}\` |`);
    expect(note.markdown).not.toContain('## Removed');
  });
});

describe('a cold Unity Library or node_modules (#353)', () => {
  const cold = item({
    id: 'project-cache:c:/dev/stillwater/library',
    kind: 'project-cache',
    verdict: 'review',
    reason: "A Unity project's imported assets, last written 316 days ago. Unity 6000.2.14f1…",
    label: 'Stillwater/Library',
    sizeBytes: 2 * GB,
    action: { type: 'delete-dir', manual: false, command: [], note: '' },
  });

  it('runs on a yes, and never by itself', () => {
    expect(sweepRunsByYes(cold)).toBe(true);
    expect(sweepRuns(cold)).toBe(false);
    expect(SWEEP_EXECUTES).toContain('project-cache');
  });

  it('is grouped by what it is: not work, not a day old, and no open issue', () => {
    const why = (reason: string, verdict: SweepItem['verdict'] = 'review') =>
      sweepKept(planOf([{ ...cold, reason, verdict }])).map((k) => [k.holdsWork, k.why]);
    expect(why(cold.reason)).toEqual([[false, 'a cold Unity Library']]);
    expect(why('Installed packages, last written 97 days ago. `npm ci` brings…')).toEqual([
      [false, 'a cold node_modules'],
    ]);
    expect(why('Its project is open in the Unity editor.', 'keep')).toEqual([
      [false, 'open in the Unity editor'],
    ]);
  });
});

describe('review build output, on a yes (#321)', () => {
  it('is build output at review, never work, a kept item or one done by hand', () => {
    expect(sweepRunsByYes(FRESH_TARGET)).toBe(true);
    expect(sweepRunsByYes({ ...FRESH_TARGET, kind: 'cargo-cache' })).toBe(true);
    // Not by default: it isn't one Sweep runs on its own.
    expect(sweepRuns(FRESH_TARGET)).toBe(false);
    for (const i of ITEMS) if (i.verdict === 'review') expect(sweepRunsByYes(i)).toBe(false);
    expect(sweepRunsByYes({ ...FRESH_TARGET, verdict: 'keep' })).toBe(false);
    expect(sweepRunsByYes({ ...FRESH_TARGET, verdict: 'safe' })).toBe(false);
    // A main checkout's too (#350), but never what only the user can do.
    expect(sweepRunsByYes({ ...FRESH_TARGET, kind: 'repo-target' })).toBe(true);
    expect(sweepRunsByYes({ ...FRESH_TARGET, kind: 'claude-data' })).toBe(false);
    expect(
      sweepRunsByYes({ ...FRESH_TARGET, action: { ...FRESH_TARGET.action, manual: true } }),
    ).toBe(false);
  });

  it('leaves what the sweep was asked to run out of what it kept', () => {
    const plan = planOf([...ITEMS, FRESH_TARGET]);
    const labels = (asked?: Set<string>) => sweepKept(plan, asked).flatMap((k) => k.labels);
    expect(labels()).toContain('app-20/target');
    expect(labels(new Set([FRESH_TARGET.id]))).not.toContain('app-20/target');
    expect(labels(new Set([FRESH_TARGET.id]))).toContain('app-12');
  });
});
