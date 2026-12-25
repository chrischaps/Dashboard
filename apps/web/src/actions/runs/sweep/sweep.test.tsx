// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CarriedSkillStatus,
  Run,
  Skill,
  SweepExecuted,
  SweepProgress,
  SweepReport,
} from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { SkillRunSlot } from '../SkillRunSlot';
import { useSkillRunStore } from '../skillRun';
import { executionsOf, stepLine, summaryOf } from './execute';
import { SweepPanel, SweepView } from './SweepPanel';
import {
  asPlan,
  branchGroups,
  chipsFor,
  coveredTrims,
  defaultTicks,
  driveBar,
  idsToSweep,
  ramBars,
  rowsOf,
  selectionOf,
  stripsByKind,
  tickable,
  type SweepItem,
  type SweepPlan,
} from './model';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const wt = (label: string, verdict: SweepItem['verdict'], size: number, ev = {}): SweepItem => ({
  id: `worktree:/dev/${label}`,
  kind: 'worktree',
  verdict,
  reason:
    verdict === 'safe' ? 'closed; clean, nothing unmerged, no claim, no session.' : 'work in it',
  label,
  path: `/dev/${label}`,
  repo: 'chrischaps/TheCapitol',
  issue: { number: Number(label.split('-')[1]), state: 'CLOSED', closed: true },
  sizeBytes: size,
  ramBytes: null,
  evidence: {
    exists: true,
    locked: false,
    dirtyCount: 0,
    dirtySample: [],
    unmergedCount: 0,
    claimsKnown: true,
    claim: null,
    usedBy: [],
    liveSessions: [],
    issueNumber: Number(label.split('-')[1]),
    ...ev,
  },
  action: {
    type: 'worktree-remove',
    manual: false,
    command: ['git', '-C', '/dev/TheCapitol', 'worktree', 'remove', `/dev/${label}`],
    note: 'git refuses if anything is uncommitted; the branch is kept.',
  },
});

/** The target/ of a worktree that stays (#254). */
const tg = (label: string, verdict: SweepItem['verdict'], size: number, ev = {}): SweepItem => ({
  id: `worktree-target:/dev/${label}/target`,
  kind: 'worktree-target',
  verdict,
  reason: 'Git-ignored build output, last written 9 days ago, with nothing using it.',
  label: `${label}/target`,
  path: `/dev/${label}/target`,
  repo: 'chrischaps/TheCapitol',
  issue: null,
  sizeBytes: size,
  ramBytes: null,
  evidence: {
    isLink: false,
    ignored: true,
    trackedCount: 0,
    hoursSinceWrite: 216,
    locked: false,
    claimsKnown: true,
    claim: null,
    usedBy: [],
    liveSessions: [],
    worktreeVerdict: 'review',
    ...ev,
  },
  action: {
    type: 'delete-dir',
    manual: false,
    command: ['cmd', '/c', 'rd', '/s', '/q', `/dev/${label}/target`],
    note: 'Only the build output.',
  },
});

const session = (
  label: string,
  verdict: SweepItem['verdict'],
  ram: number,
  ev: Record<string, unknown>,
): SweepItem => ({
  id: `session:${label}`,
  kind: 'session',
  verdict,
  reason: 'Idle, and its issue is closed.',
  label,
  path: '/dev/TheCapitol',
  issue: label.startsWith('#') ? { number: 578, state: 'CLOSED', closed: true } : null,
  sizeBytes: null,
  ramBytes: ram,
  evidence: { status: 'idle', idleHours: 7.6, cwdDirtyCount: 0, ...ev },
  action:
    ev.kind === 'background'
      ? {
          type: 'claude-stop',
          manual: false,
          command: ['claude', 'stop', label],
          note: 'Stops it.',
        }
      : { type: 'close-in-app', manual: true, command: [], note: 'Close it in the Claude app.' },
});

const plan: SweepPlan = {
  schema: 'signal.sweep.plan/1',
  generatedAt: '2026-10-29T07:13:49-05:00',
  host: 'MSI',
  root: '/dev',
  durationMs: 21000,
  planHash: 'sha256:' + 'a'.repeat(64),
  disk: { drive: 'C:', freeBytes: 800 * GB, usedBytes: 1200 * GB, totalBytes: 2000 * GB },
  totals: { sessionRamBytes: 0, executable: { count: 3, bytes: 28 * GB } },
  items: [
    wt('TheCapitol-469', 'safe', 18 * GB),
    wt('TheCapitol-569', 'safe', 10 * GB),
    wt('TheCapitol-216', 'review', 1 * GB, {
      dirtyCount: 1,
      dirtySample: ['?? backend/water-plan.png'],
    }),
    wt('TheCapitol-302', 'keep', 8 * GB, { claim: 'abc123' }),
    {
      id: 'cache:/dev/target-505',
      kind: 'cargo-cache',
      verdict: 'review',
      reason: 'Written 11 h ago; it may still be in use.',
      label: 'target-505',
      path: '/dev/target-505',
      sizeBytes: 11 * GB,
      ramBytes: null,
      evidence: { lastWriteAt: '', hoursSinceWrite: 11.3, usedBy: [] },
      action: { type: 'delete-dir', manual: false, command: ['cmd', '/c', 'rd'], note: 'cache' },
    },
    session('#578 stalls', 'safe', 360 * MB, { kind: 'background', entrypoint: 'cli' }),
    session('#516 input', 'safe', 200 * MB, { kind: 'interactive', entrypoint: 'claude-desktop' }),
    session('#28 sweep panel', 'keep', 550 * MB, {
      kind: 'interactive',
      entrypoint: 'cli',
      status: 'busy',
    }),
    session('orchestration', 'keep', 270 * MB, {
      kind: 'interactive',
      entrypoint: 'claude-desktop',
    }),
  ],
  warnings: [],
};

describe('the Sweep panel (#28)', () => {
  it('takes only a SweepPlan', () => {
    expect(asPlan(plan)).toBe(plan);
    expect(asPlan({ title: 'a haiku' })).toBeNull();
    expect(asPlan(null)).toBeNull();
  });

  it('ticks the safe items Sweep can run, never review, keep or by-hand ones', () => {
    const ticks = defaultTicks(plan);
    expect([...ticks].sort()).toEqual([
      'session:#578 stalls',
      'worktree:/dev/TheCapitol-469',
      'worktree:/dev/TheCapitol-569',
    ]);
    // A review or keep id slipped into the set still counts for nothing.
    const sel = selectionOf(
      plan,
      new Set([...ticks, 'worktree:/dev/TheCapitol-216', 'session:#516 input']),
    );
    expect(sel).toMatchObject({ count: 3, bytes: 28 * GB, ramBytes: 360 * MB, review: 0 });
  });

  it('splits the drive into used, ticked, review and free, and moves "after" with the ticks', () => {
    const all = driveBar(plan, defaultTicks(plan));
    expect(all).toEqual({
      used: 1200 * GB - 28 * GB - 12 * GB,
      ticked: 28 * GB,
      review: 12 * GB,
      free: 800 * GB,
      freeAfter: 828 * GB,
    });
    expect(all.used + all.ticked + all.review + all.free).toBe(plan.disk.totalBytes);
    const one = driveBar(plan, new Set(['worktree:/dev/TheCapitol-569']));
    expect(one.freeAfter).toBe(810 * GB);
    expect(driveBar(plan, new Set()).freeAfter).toBe(800 * GB);
  });

  it('draws reclaimable bytes as strips by kind, biggest first, kept items left out', () => {
    const groups = stripsByKind(plan);
    expect(groups.map((g) => [g.kind, g.count, g.bytes / GB])).toEqual([
      ['worktree', 3, 29],
      ['cargo-cache', 1, 11],
    ]);
    expect(groups[0]!.strips.map((s) => s.label)).toEqual([
      'TheCapitol-469',
      'TheCapitol-569',
      'TheCapitol-216',
    ]);
  });

  it('colours each session by what it is doing', () => {
    expect(ramBars(plan).map((b) => [b.label, b.state, b.manual])).toEqual([
      ['#28 sweep panel', 'working', true],
      ['#578 stalls', 'closed', false],
      ['#516 input', 'closed', true],
      ['orchestration', 'idle', true],
    ]);
  });

  // #324: `git worktree remove` deletes these, and `git status` alone never mentions them.
  it('names the git-ignored files a clean worktree holds', () => {
    const held = wt('TheCapitol-217', 'review', GB, {
      ignoredCount: 2,
      ignoredSample: ['.env', 'renders/'],
    });
    expect(chipsFor(held)).toContainEqual({ text: '2 git-ignored items', tone: 'warn' });
    const result = { ...plan, items: [held] };
    const run = { id: 'r', status: 'done', result } as unknown as Run;
    const html = renderToStaticMarkup(<SweepPanel run={run} skill={null} result={result} />);
    expect(html).toContain('2 git-ignored items');
  });

  it('says the facts behind a verdict as chips, amber where they hold work', () => {
    const text = (i: SweepItem) => chipsFor(i).map((c) => `${c.tone}:${c.text}`);
    expect(text(plan.items[0]!)).toEqual(['ok:#469 closed', 'ok:clean', 'ok:0 unmerged']);
    expect(text(plan.items[2]!)).toEqual([
      'ok:#216 closed',
      'warn:1 uncommitted file',
      'ok:0 unmerged',
    ]);
    expect(text(plan.items[3]!)).toContain('plain:claim held');
    expect(text(plan.items[4]!)).toEqual([
      'ok:cargo cache',
      'warn:written 11 h ago',
      'plain:rebuildable',
    ]);
    expect(text(plan.items[5]!)).toEqual(['ok:#578 closed', 'ok:idle 8 h', 'plain:--bg']);
    expect(text(plan.items[6]!)).toContain('plain:desktop');

    // #256: a lock that holds nothing reads as a fact in its favour, and any other as a lock.
    const locked = (e: Record<string, unknown>) =>
      text({ ...plan.items[0]!, evidence: { ...plan.items[0]!.evidence, locked: true, ...e } });
    expect(locked({ lockPid: 57312, lockPidAlive: false })).toContain('ok:lock of dead pid 57312');
    expect(locked({ lockPid: 57312, lockPidAlive: true })).toContain('plain:locked');
    expect(locked({ lockPid: null, lockPidAlive: null })).toContain('plain:locked');
  });

  // #325: no sessions listed because nobody could look is not the same as none there.
  it('says when the sessions could not be read', () => {
    const text = (i: SweepItem) => chipsFor(i).map((c) => `${c.tone}:${c.text}`);
    expect(text(wt('app-1', 'review', GB, { sessionsKnown: false }))).toContain(
      'warn:sessions unread',
    );
    expect(text(tg('app-1', 'review', GB, { sessionsKnown: false }))).toContain(
      'warn:sessions unread',
    );
    expect(text(wt('app-1', 'safe', GB, { sessionsKnown: true }))).not.toContain(
      'warn:sessions unread',
    );
  });

  it('orders rows safe, review, keep, the biggest first in each', () => {
    expect(rowsOf(plan).map((r) => r.verdict + ':' + r.label)).toEqual([
      'safe:TheCapitol-469',
      'safe:TheCapitol-569',
      'safe:#578 stalls',
      'safe:#516 input',
      'review:target-505',
      'review:TheCapitol-216',
      'keep:TheCapitol-302',
      'keep:#28 sweep panel',
      'keep:orchestration',
    ]);
  });

  it('renders the plan: ticks, disabled review boxes, the headline and the Sweep button', () => {
    const run = { id: 'r', status: 'done', result: plan } as unknown as Run;
    const html = renderToStaticMarkup(<SweepPanel run={run} skill={null} result={plan} />);
    // Three ticked, the review row's box can't be ticked, kept rows are folded away.
    expect(html.match(/checked=""/g)).toHaveLength(3);
    expect(html).toContain('id="sweep-worktree:/dev/TheCapitol-216" type="checkbox" disabled=""');
    expect(html).not.toContain('TheCapitol-302');
    expect(html).toContain('Sweep 3 items · 28.0 GB · 360 MB RAM');
    expect(html).toContain('800 <span aria-hidden="true">→</span> <b class="sweep-after">828</b>');
    expect(html).toContain('close it in the');
    // Not a plan: the JSON fallback.
    expect(renderToStaticMarkup(<SweepPanel run={run} skill={null} result={[1]} />)).toContain(
      'raw result',
    );
  });
});

describe("a kept worktree's target/ (#254)", () => {
  const withTargets: SweepPlan = {
    ...plan,
    items: [
      ...plan.items,
      wt('TheCapitol-700', 'review', 1 * GB, { unmergedCount: 1, targetBytes: 16 * GB }),
      tg('TheCapitol-700', 'safe', 16 * GB),
      tg('TheCapitol-302', 'keep', 7 * GB, { claim: 'abc123', worktreeVerdict: 'keep' }),
      tg('TheCapitol-800', 'review', 3 * GB, { hoursSinceWrite: 2 }),
    ],
  };

  it('starts the safe one ticked, and never a kept or fresh one', () => {
    const ticks = defaultTicks(withTargets);
    expect(ticks.has('worktree-target:/dev/TheCapitol-700/target')).toBe(true);
    expect(ticks.has('worktree-target:/dev/TheCapitol-302/target')).toBe(false);
    expect(ticks.has('worktree-target:/dev/TheCapitol-800/target')).toBe(false);
    expect(ticks.has('worktree:/dev/TheCapitol-700')).toBe(false);
    expect(selectionOf(withTargets, ticks).bytes).toBe(28 * GB + 16 * GB);
  });

  it('counts a target/ once on the drive bar, apart from its worktree', () => {
    const bar = driveBar(withTargets, defaultTicks(withTargets));
    expect(bar.ticked).toBe(44 * GB);
    // The worktree's own 1 GB, not the 17 GB it was with its target/, and the fresh target/.
    expect(bar.review).toBe(12 * GB + 1 * GB + 3 * GB);
    expect(bar.freeAfter).toBe(844 * GB);
    expect(bar.used + bar.ticked + bar.review + bar.free).toBe(plan.disk.totalBytes);
  });

  it('draws them as their own group of strips', () => {
    const group = stripsByKind(withTargets).find((g) => g.kind === 'worktree-target');
    expect(group?.label).toBe('Worktree target/ dirs');
    // The kept one isn't reclaimable, so it isn't drawn.
    expect(group?.strips.map((s) => [s.label, s.verdict])).toEqual([
      ['TheCapitol-700/target', 'safe'],
      ['TheCapitol-800/target', 'review'],
    ]);
  });

  it('says what decided it, and that the worktree stays', () => {
    const text = (i: SweepItem) => chipsFor(i).map((c) => `${c.tone}:${c.text}`);
    expect(text(tg('a-1', 'safe', GB))).toEqual([
      'ok:build output',
      'plain:9 days old',
      'plain:worktree stays',
    ]);
    expect(text(tg('a-1', 'keep', GB, { trackedCount: 2 }))).toEqual([
      'warn:2 tracked files',
      'plain:9 days old',
      'plain:worktree stays',
    ]);
    // #348: films in a target/ are what keeps it, so it isn't called build output.
    const films = { foreignCount: 3, foreignBytes: 17 * GB, foreignSample: ['showcase/a.mkv'] };
    expect(text(tg('a-1', 'keep', 17 * GB, films))).toEqual([
      "warn:3 files cargo didn't make, 17.0 GB",
      'plain:9 days old',
      'plain:worktree stays',
    ]);
    expect(text(tg('a-1', 'safe', GB, { foreignCount: 0, foreignBytes: 0 }))).toContain(
      'ok:build output',
    );
    expect(text(wt('a-1', 'review', GB, films))).toContain(
      "warn:3 files cargo didn't make, 17.0 GB",
    );
    expect(text(tg('a-1', 'keep', GB, { isLink: true, hoursSinceWrite: null }))).toEqual([
      'plain:a link',
      'plain:worktree stays',
    ]);
    expect(text(tg('a-1', 'keep', GB, { ignored: false }))).toContain('warn:not git-ignored');
    expect(text(tg('a-1', 'review', GB, { hoursSinceWrite: 3 }))).toContain('warn:written 3 h ago');
    expect(text(tg('a-1', 'keep', GB, { usedBy: ['cargo.exe (9)'] }))).toContain(
      'plain:1 process in it',
    );
  });

  it('does not say a fresh target/ holds work', () => {
    const run = { id: 'r', status: 'done', result: withTargets } as unknown as Run;
    const html = renderToStaticMarkup(<SweepPanel run={run} skill={null} result={withTargets} />);
    expect(html).toContain('id="sweep-worktree-target:/dev/TheCapitol-800/target"');
    expect(html).toContain('worktree target/ dirs');
    const row = html.slice(html.indexOf('id="sweep-worktree-target:/dev/TheCapitol-800/target"'));
    expect(row.slice(0, row.indexOf('>'))).not.toContain('Holds work');
  });

  it('reports them apart from what it removed', () => {
    const results: SweepReport['results'] = [
      { id: 'a', kind: 'worktree', outcome: 'done', reason: 'git worktree remove', sizeBytes: GB },
      { id: 'b', kind: 'worktree-target', outcome: 'done', reason: 'x', sizeBytes: 16 * GB },
      { id: 'c', kind: 'worktree-target', outcome: 'skipped', reason: 'y', sizeBytes: 9 * GB },
      { id: 'd', kind: 'worktree-target', outcome: 'done', reason: 'x', sizeBytes: 4 * GB },
    ];
    const disk = plan.disk;
    const report: SweepReport = {
      schema: 'signal.sweep.report/1',
      planHash: plan.planHash,
      startedAt: '2026-11-05T08:00:00Z',
      finishedAt: '2026-11-05T08:00:41Z',
      dryRun: false,
      disk: { before: disk, after: disk },
      freedBytes: 21 * GB,
      plannedBytes: 21 * GB,
      counts: { done: 3, skipped: 1 },
      results,
      closeInApp: [],
    };
    const sum = summaryOf(report);
    expect(sum.done).toBe(3);
    expect(sum.targets).toEqual({ count: 2, worktrees: 2, bytes: 20 * GB });
    const executed: SweepExecuted = { planRunId: 'plan', report, kept: [], note: null };
    const run = {
      id: 'x',
      kind: 'action',
      status: 'done',
      startedAt: '2026-11-05T08:00:00Z',
      args: ['-PlanHash', plan.planHash],
      result: executed,
    } as unknown as Run;
    const html = renderToStaticMarkup(
      <SweepView plan={withTargets} run={run} executions={[run]} />,
    );
    expect(html).toContain('cleared the target/ of 2 worktrees · 20.0 GB');

    // A game's worktree has two (#349): two folders, one worktree.
    const both: SweepReport = {
      ...report,
      results: [
        { ...results[1]!, label: 'signal-86-1ee2/target' },
        { ...results[3]!, label: 'signal-86-1ee2/engine/target' },
      ],
    };
    expect(summaryOf(both).targets).toEqual({ count: 2, worktrees: 1, bytes: 20 * GB });
    const again = { ...run, result: { ...executed, report: both } } as unknown as Run;
    expect(
      renderToStaticMarkup(<SweepView plan={withTargets} run={again} executions={[again]} />),
    ).toContain('cleared 2 target/ folders in 1 worktree · 20.0 GB');

    // A main checkout's is counted apart: it isn't a worktree (#350).
    const main: SweepReport = {
      ...report,
      results: [{ ...results[1]!, kind: 'repo-target', label: 'KeepItWarm/engine/target' }],
    };
    expect(summaryOf(main).targets.count).toBe(0);
    expect(summaryOf(main).mainTargets).toEqual({ count: 1, bytes: 16 * GB });
    const third = { ...run, result: { ...executed, report: main } } as unknown as Run;
    const page = renderToStaticMarkup(
      <SweepView plan={withTargets} run={third} executions={[third]} />,
    );
    expect(page).toContain('cleared 1 target/ folder in main checkouts · 16.0 GB');
    expect(page).not.toContain('worktrees ·');
  });

  it('offers a main checkout’s by the same rule (#350)', () => {
    const main = (label: string, verdict: SweepItem['verdict'], hours: number): SweepItem => ({
      ...tg(label, verdict, GB, { hoursSinceWrite: hours }),
      id: `repo-target:/dev/${label}/target`,
      kind: 'repo-target',
    });
    const old = main('KeepItWarm', 'safe', 2700);
    const young = main('Flint', 'review', 80);
    const ticks = defaultTicks({ ...plan, items: [old, young] });
    expect([ticks.has(old.id), ticks.has(young.id)]).toEqual([true, false]);
    expect(tickable(young)).toBe(true);
    const chip = (i: SweepItem) => chipsFor(i).map((c) => `${c.text}|${c.tone}`);
    expect(chip(old)).toContain('main checkout stays|plain');
    expect(chip(old).some((c) => c.endsWith('|warn'))).toBe(false);
    expect(chip(young).some((c) => c.endsWith('|warn'))).toBe(true);
  });
});

describe('a cold Unity Library or node_modules (#353)', () => {
  const cold = (label: string, size: number, reason: string, ev = {}): SweepItem => ({
    id: `project-cache:/dev/${label}`,
    kind: 'project-cache',
    verdict: 'review',
    reason,
    label,
    path: `/dev/${label}`,
    repo: null,
    issue: null,
    sizeBytes: size,
    ramBytes: null,
    evidence: {
      hoursSinceWrite: 316 * 24,
      editorOpen: false,
      usedBy: [],
      sessionsKnown: true,
      liveSessions: [],
      ...ev,
    },
    action: { type: 'delete-dir', manual: false, command: [], note: 'Only when you name it.' },
  });
  const library = cold(
    'Stillwater/Library',
    2 * GB,
    "A Unity project's imported assets, last written 316 days ago.",
    { cache: 'unity-library', unityVersion: '6000.2.14f1' },
  );
  const modules = cold(
    'Isms/web/node_modules',
    GB,
    'Installed packages, last written 79 days ago.',
    { cache: 'node-modules', lockfile: 'pnpm-lock.yaml', pnpm: true, hoursSinceWrite: 79 * 24 },
  );
  const withCold: SweepPlan = { ...plan, items: [...plan.items, library, modules] };

  it('can be ticked, never starts ticked, and is counted apart from build output', () => {
    const ticks = defaultTicks(withCold);
    expect(ticks.has(library.id) || ticks.has(modules.id)).toBe(false);
    const sel = selectionOf(withCold, new Set([...ticks, library.id, modules.id]));
    expect(sel).toMatchObject({ count: 5, bytes: 31 * GB, review: 0, projects: 2 });
  });

  it('says what it is, how old, and when pnpm may free less', () => {
    const text = (i: SweepItem) => chipsFor(i).map((c) => `${c.tone}:${c.text}`);
    expect(text(library)).toEqual(['plain:Unity 6000.2.14f1', 'plain:316 days old']);
    expect(text(modules)).toEqual([
      'plain:pnpm-lock.yaml',
      'plain:79 days old',
      'warn:may free less',
    ]);
    const open = { ...library, evidence: { ...library.evidence, editorOpen: true } };
    expect(text(open)).toContain('plain:open in Unity');
  });

  it('draws them as their own group, and never promises that a rebuild is all it costs', () => {
    expect(stripsByKind(withCold).find((g) => g.kind === 'project-cache')).toMatchObject({
      label: 'Unity and node caches',
      count: 2,
      bytes: 3 * GB,
    });
    const run = { id: 'r', status: 'done', result: withCold } as unknown as Run;
    const html = renderToStaticMarkup(<SweepPanel run={run} skill={null} result={withCold} />);
    const row = html.slice(html.indexOf(`id="sweep-${library.id}"`));
    const box = row.slice(0, row.indexOf('>'));
    expect(box).toContain('Tick it and Sweep deletes it.');
    expect(box).not.toContain('a rebuild is the cost');
    expect(box).not.toContain('disabled');
  });
});

describe('review build output, on a yes (#321)', () => {
  const cache: SweepItem = {
    id: 'cache:/dev/target-45',
    kind: 'cargo-cache',
    verdict: 'review',
    reason:
      'Written 2 h ago; it may still be in use, and no dep-info in it says what it was built for.',
    label: 'target-45',
    path: '/dev/target-45',
    sizeBytes: 9 * GB,
    ramBytes: null,
    evidence: { usedBy: [], hoursSinceWrite: 2 },
    action: {
      type: 'delete-dir',
      manual: false,
      command: ['cmd', '/c', 'rd', '/s', '/q', '/dev/target-45'],
      note: 'A build cache; cargo rebuilds it on the next build.',
    },
  };
  const fresh = tg('TheCapitol-800', 'review', 3 * GB, { hoursSinceWrite: 2 });
  const withReview: SweepPlan = {
    ...plan,
    items: [
      ...plan.items,
      fresh,
      cache,
      tg('TheCapitol-302', 'keep', 7 * GB, { claim: 'abc123', worktreeVerdict: 'keep' }),
    ],
  };
  const ids = { target: fresh.id, cache: cache.id, work: 'worktree:/dev/TheCapitol-216' };

  it('starts them unticked, and counts them once ticked', () => {
    const ticks = defaultTicks(withReview);
    expect(ticks.has(ids.target)).toBe(false);
    expect(ticks.has(ids.cache)).toBe(false);
    const sel = selectionOf(withReview, new Set([...ticks, ids.target, ids.cache]));
    expect(sel).toEqual({
      count: 5,
      bytes: 28 * GB + 12 * GB,
      ramBytes: 360 * MB,
      review: 2,
      projects: 0,
      trims: 0,
      branches: 0,
      onOrigin: 0,
    });
  });

  it('never lets a review worktree or session in, nor a kept target/', () => {
    const sel = selectionOf(
      withReview,
      new Set([ids.work, 'session:#516 input', 'worktree-target:/dev/TheCapitol-302/target']),
    );
    expect(sel.count).toBe(0);
  });

  it('moves a ticked one from the review segment to the ticked one', () => {
    const before = driveBar(withReview, defaultTicks(withReview));
    const after = driveBar(withReview, new Set([...defaultTicks(withReview), ids.cache]));
    expect(after.ticked - before.ticked).toBe(9 * GB);
    expect(before.review - after.review).toBe(9 * GB);
    expect(after.used).toBe(before.used);
  });

  it("draws their boxes unticked but enabled, and a review worktree's disabled", () => {
    const run = { id: 'r', status: 'done', result: withReview } as unknown as Run;
    const html = renderToStaticMarkup(<SweepPanel run={run} skill={null} result={withReview} />);
    const box = (id: string) => {
      const at = html.indexOf(`id="sweep-${id}"`);
      const start = html.lastIndexOf('<input', at);
      return html.slice(start, html.indexOf('>', at));
    };
    expect(box(ids.cache)).not.toContain('disabled');
    expect(box(ids.cache)).not.toContain('checked');
    expect(box(ids.cache)).toContain('a rebuild is the cost');
    expect(box(ids.target)).not.toContain('disabled');
    expect(box(ids.work)).toContain('disabled');
    expect(box(ids.work)).toContain('Holds work');
  });
});

describe('the incremental/ of a recent target/ (#352)', () => {
  const trim = (of: SweepItem, verdict: SweepItem['verdict'], bytes: number): SweepItem => ({
    ...of,
    id: of.id.replace('worktree-target:', 'target-trim:'),
    kind: 'target-trim',
    verdict,
    reason: verdict === 'safe' ? 'Incremental state.' : 'Its target/ was written 2 h ago.',
    label: `${of.label}/*/incremental`,
    sizeBytes: bytes,
    evidence: {
      targetId: of.id,
      folders: ['debug/incremental', 'release/incremental'],
      hoursSinceWrite: of.evidence.hoursSinceWrite,
    },
    action: { type: 'trim-target', manual: false, command: [], note: '' },
  });
  const old = tg('TheCapitol-800', 'review', 3 * GB, { hoursSinceWrite: 72, trimBytes: 5 * GB });
  const today = tg('TheCapitol-801', 'review', 2 * GB, { hoursSinceWrite: 2, trimBytes: GB });
  const oldTrim = trim(old, 'safe', 5 * GB);
  const todayTrim = trim(today, 'keep', GB);
  const withTrims: SweepPlan = { ...plan, items: [old, oldTrim, today, todayTrim] };

  it('starts ticked when it is safe, while its target/ waits for a yes', () => {
    const ticks = defaultTicks(withTrims);
    expect([...ticks]).toEqual([oldTrim.id]);
    expect(tickable(todayTrim)).toBe(false);
    expect(selectionOf(withTrims, ticks)).toMatchObject({ count: 1, trims: 1, bytes: 5 * GB });
  });

  it('goes with its target/ once that is ticked, counted once and not sent', () => {
    for (const ticks of [new Set([old.id, oldTrim.id]), new Set([old.id])]) {
      expect(selectionOf(withTrims, ticks)).toMatchObject({
        count: 1,
        review: 1,
        trims: 0,
        bytes: 8 * GB,
      });
      expect(idsToSweep(withTrims, ticks)).toEqual([old.id]);
      expect([...coveredTrims(withTrims, ticks)]).toEqual([oldTrim.id]);
    }
    // One written today can't be trimmed, but the user may still give up the whole folder.
    expect(selectionOf(withTrims, new Set([today.id])).bytes).toBe(3 * GB);
    // Unticked again, the trim is as it was.
    expect(idsToSweep(withTrims, new Set([oldTrim.id]))).toEqual([oldTrim.id]);
  });

  it('adds up on the drive bar either way', () => {
    const total = (ticks: Set<string>) => {
      const b = driveBar(withTrims, ticks);
      expect(b.used + b.ticked + b.review + b.free).toBe(plan.disk.totalBytes);
      return [b.ticked, b.review];
    };
    expect(total(new Set([oldTrim.id]))).toEqual([5 * GB, 5 * GB]);
    expect(total(new Set([oldTrim.id, old.id]))).toEqual([8 * GB, 2 * GB]);
  });

  it('says what stays, and draws a covered row ticked and locked', () => {
    const chips = chipsFor(oldTrim).map((c) => c.text);
    expect(chips).toEqual(['3 days old', '2 profiles', 'dependencies stay built']);
    expect(chipsFor(old).map((c) => c.text)).toContain('and 5.0 GB of incremental/');
    const ticked = { ...withTrims, items: [{ ...old, verdict: 'safe' as const }, oldTrim] };
    const run = { id: 'r', status: 'done', result: ticked } as unknown as Run;
    const page = (p: SweepPlan) =>
      renderToStaticMarkup(<SweepPanel run={run} skill={null} result={p} />);
    const box = (html: string) => {
      const at = html.indexOf(`id="sweep-${oldTrim.id}"`);
      return html.slice(html.lastIndexOf('<input', at), html.indexOf('>', at));
    };
    expect(box(page(ticked))).toMatch(/disabled/);
    expect(box(page(ticked))).toMatch(/checked/);
    expect(box(page(ticked))).toContain('this goes with it');
    expect(box(page(withTrims))).not.toMatch(/disabled/);
    expect(box(page(withTrims))).toMatch(/checked/);
  });

  it('is reported apart from the folders that went whole', () => {
    const report = {
      results: [
        { id: 'a', kind: 'target-trim', outcome: 'done', reason: 'x', sizeBytes: 5 * GB },
        { id: 'b', kind: 'worktree-target', outcome: 'done', reason: 'x', sizeBytes: GB },
      ],
      freedBytes: 6 * GB,
      plannedBytes: 6 * GB,
    } as unknown as SweepReport;
    expect(summaryOf(report).trims).toEqual({ count: 1, bytes: 5 * GB });
    expect(summaryOf(report).targets.count).toBe(1);
  });
});

describe('merged branches (#337)', () => {
  const br = (
    repo: string,
    where: 'local' | 'origin',
    name: string,
    verdict: SweepItem['verdict'],
    ev: Record<string, unknown> = {},
  ): SweepItem => ({
    id: `branch:${where}:${repo}:${name}`,
    kind: 'branch',
    verdict,
    reason: 'Merged into main as pull request #7, whose head is this very commit.',
    label: where === 'origin' ? `origin/${name}` : name,
    path: `/dev/${repo}`,
    repo: `chrischaps/${repo}`,
    sizeBytes: null,
    ramBytes: null,
    evidence: {
      where,
      branch: name,
      head: 'a'.repeat(40),
      defaultBranch: 'main',
      checkedOutIn: null,
      pullsKnown: true,
      openPull: null,
      mergedPr: { number: 7, headRefOid: 'a'.repeat(40), baseRefName: 'main' },
      exactHead: true,
      inDefault: null,
      commitsAfter: null,
      ...ev,
    },
    action: { type: 'branch-delete', manual: false, command: ['git'], note: 'x' },
  });
  const late = br('Flint', 'local', 'late', 'review', { exactHead: false, commitsAfter: 2 });
  const withBranches: SweepPlan = {
    ...plan,
    items: [
      ...plan.items,
      br('Easel', 'origin', 'one', 'safe'),
      br('Flint', 'local', 'one', 'safe'),
      br('Flint', 'origin', 'one', 'safe'),
      br('Flint', 'origin', 'two', 'safe'),
      late,
      br('Soba', 'local', 'main', 'keep'),
    ],
  };
  const run = { id: 'r', status: 'done', result: withBranches } as unknown as Run;
  const render = () =>
    renderToStaticMarkup(<SweepPanel run={run} skill={null} result={withBranches} />);

  it('are grouped by repo, the most first, without the repos that have nothing to do', () => {
    expect(
      branchGroups(withBranches).map((g) => [g.repo, g.local.length, g.origin.length, g.review]),
    ).toEqual([
      ['chrischaps/Flint', 1, 2, 1],
      ['chrischaps/Easel', 0, 1, 0],
    ]);
  });

  it('start unticked, safe as they are, and are counted by where they go from', () => {
    const ticks = defaultTicks(withBranches);
    expect([...ticks].filter((id) => id.startsWith('branch:'))).toEqual([]);
    expect(ticks).toEqual(defaultTicks(plan));
    const all = withBranches.items.filter((i) => i.kind === 'branch').map((i) => i.id);
    // Neither the review one nor the kept one can be ticked in.
    expect(selectionOf(withBranches, new Set(all))).toMatchObject({
      count: 4,
      branches: 4,
      onOrigin: 3,
      review: 0,
      bytes: 0,
    });
  });

  it('have a card of their own, and leave the rows until asked for', () => {
    const html = render();
    expect(html).toContain('Merged branches · 4');
    expect(html).toContain('aria-label="2 merged branches on GitHub, chrischaps/Flint"');
    expect(html).toContain('1 more need a look');
    expect(html).not.toContain('id="sweep-branch:');
    expect(html).toContain('>branches</button>');
    expect(renderToStaticMarkup(<SweepPanel run={run} skill={null} result={plan} />)).not.toContain(
      'Merged branches',
    );
  });

  it('say why in chips: the pull request, and what came after it', () => {
    const text = (i: SweepItem) => chipsFor(i).map((c) => `${c.text}:${c.tone}`);
    expect(text(br('Flint', 'origin', 'one', 'safe'))).toEqual([
      'on GitHub:plain',
      '#7 merged:ok',
      'at its merged head:ok',
    ]);
    expect(text(late)).toEqual(['this machine:plain', '#7 merged:ok', '2 commits after it:warn']);
    const pr = { number: 5, headRefOid: 'b', baseRefName: 'feature/x' };
    expect(text(br('Flint', 'local', 'f', 'review', { mergedPr: pr }))).toContain(
      '#5 merged into feature/x:warn',
    );
    expect(
      text(br('Flint', 'local', 'u', 'review', { mergedPr: null, pullsKnown: false })),
    ).toContain('GitHub unread:warn');
  });
});

describe('sweeping from the panel (#29)', () => {
  const planRun = {
    id: 'plan',
    kind: 'skill',
    skillId: 'global:sweep',
    status: 'done',
    result: plan,
  } as unknown as Run;
  const report = (dryRun: boolean): SweepReport => ({
    schema: 'signal.sweep.report/1',
    planHash: plan.planHash,
    startedAt: '2026-10-29T08:00:00Z',
    finishedAt: '2026-10-29T08:00:41Z',
    durationMs: 41_000,
    dryRun,
    disk: {
      before: plan.disk,
      after: { ...plan.disk, freeBytes: plan.disk.freeBytes + (dryRun ? 0 : 18.4 * GB) },
    },
    freedBytes: dryRun ? 0 : 18.4 * GB,
    plannedBytes: dryRun ? 0 : 18 * GB,
    ramFreedBytes: 0,
    counts: {},
    results: [
      {
        id: 'worktree:/dev/TheCapitol-469',
        kind: 'worktree',
        label: 'TheCapitol-469',
        outcome: dryRun ? 'would-run' : 'done',
        reason: dryRun ? 'git worktree remove' : 'git worktree remove',
        sizeBytes: 18 * GB,
      },
      {
        id: 'worktree:/dev/TheCapitol-569',
        kind: 'worktree',
        label: 'TheCapitol-569',
        outcome: 'skipped',
        reason: 'Now keep: Issue #569 has a live claim (claim/issue-569).',
        sizeBytes: 10 * GB,
      },
    ],
    closeInApp: [],
  });
  const execution = (id: string, dryRun: boolean, at: string, over: Partial<Run> = {}): Run =>
    ({
      id,
      kind: 'action',
      skillId: 'global:sweep',
      status: 'done',
      startedAt: at,
      args: ['-File', 'execute.ps1', '-PlanHash', plan.planHash, ...(dryRun ? ['-DryRun'] : [])],
      result: {
        planRunId: 'plan',
        report: report(dryRun),
        kept: [
          {
            verdict: 'review',
            holdsWork: true,
            why: 'uncommitted files',
            count: 1,
            bytes: GB,
            labels: ['TheCapitol-216'],
          },
        ],
        note: dryRun
          ? null
          : {
              title: 'Sweep - reclaimed 18.4 GB, kept 1 with work in it - 2026-10-29',
              path: 'C:/Vault/Sweep.md',
              obsidian: 'obsidian://open?path=C%3A%2FVault%2FSweep.md',
            },
      } satisfies SweepExecuted,
      ...over,
    }) as unknown as Run;
  const render = (...executions: Run[]) =>
    renderToStaticMarkup(<SweepView plan={plan} run={planRun} executions={executions} />);

  it("finds a plan's executions by the hash in their argv, newest first", () => {
    const a = execution('a', true, '2026-10-29T08:00:00Z');
    const b = execution('b', false, '2026-10-29T08:05:00Z');
    const other = execution('c', false, '2026-10-29T08:09:00Z', {
      args: ['-PlanHash', 'sha256:' + 'b'.repeat(64)],
    });
    const runs = { a, b, c: other };
    expect(executionsOf(runs, 'global:sweep', plan.planHash).map((r) => r.id)).toEqual(['b', 'a']);
    expect(executionsOf(runs, 'global:other', plan.planHash)).toEqual([]);
  });

  it('offers Sweep and a dry run before anything has run', () => {
    const html = render();
    expect(html).toContain('Sweep 3 items · 28.0 GB · 360 MB RAM');
    expect(html).toContain('Dry run');
    expect(html).toContain('only this plan, by its hash');
  });

  it('shows the report: freed as measured, what was skipped and why, and the Vault note', () => {
    const html = render(execution('b', false, '2026-10-29T08:05:00Z'));
    expect(html).toContain('Swept');
    expect(html).toContain('freed, measured on the drive');
    expect(html).toContain('18.4 <small>GB</small>');
    expect(html).toContain('1 removed · 1 skipped · 0 failed · 1 kept because they hold work');
    expect(html).toContain('Now keep: Issue #569 has a live claim');
    expect(html).toContain('href="obsidian://open?path=C%3A%2FVault%2FSweep.md"');
    // The plan is spent: no second sweep from it.
    expect(html).toContain('this plan has been swept');
    expect(html).not.toContain('Dry run</button>');
  });

  it('keeps Sweep on offer after a dry run, which lists what would run', () => {
    const html = render(execution('a', true, '2026-10-29T08:00:00Z'));
    expect(html).toContain('Dry run · nothing removed');
    expect(html).toContain('1 would run · 1 would be skipped');
    expect(html).toContain('Sweep 3 items');
    expect(summaryOf(report(true)).wouldFreeBytes).toBe(18 * GB);
  });

  it('says so while it runs, and why when it fails', () => {
    expect(
      render(execution('b', false, '2026-10-29T08:05:00Z', { status: 'running', result: null })),
    ).toContain('Sweeping…');
    const html = render(
      execution('b', false, '2026-10-29T08:05:00Z', {
        status: 'failed',
        result: { error: 'execute.ps1 wrote no report (exit 1).' },
      }),
    );
    expect(html).toContain('The sweep failed');
    expect(html).toContain('execute.ps1 wrote no report');
    expect(html).toContain('Sweep 3 items'); // on offer again (#327)
  });

  it("says who has the lock when one of signald's own sweeps is running (#363)", async () => {
    const error =
      'a sweep is already running: signald is making room on the disk. Try again when it has finished';
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error }, { status: 409 })));
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      act(() => root.render(<SweepView plan={plan} run={planRun} executions={[]} />));
      const press = (label: RegExp) =>
        act(async () => {
          [...host.querySelectorAll('button')].find((b) => label.test(b.textContent))!.click();
          await new Promise((r) => setTimeout(r, 0));
        });
      await press(/^Sweep 3 items/);
      await press(/^Remove 3 items/);
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(error);
      // Still on offer, for when the other one has ended.
      expect(host.textContent).toContain('Remove 3 items');
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  // #303: on 2026-11-09 a sweep said `running` and nothing else for 17 minutes and more.
  describe('while it runs (#303)', () => {
    const started = '2026-11-09T19:30:00.000Z';
    const running = execution('r', false, started, { status: 'running', result: null });
    const progress = (over: Partial<SweepProgress> = {}): SweepProgress => ({
      schema: 'signal.sweep.progress/1',
      at: '2026-11-09T19:47:00.000Z',
      phase: 'worktrees',
      done: 41,
      total: 99,
      step: { done: 31, total: 88 },
      freedBytes: 52.3 * GB,
      current: 'Dashboard-251',
      ...over,
    });
    const at = (iso: string, p?: SweepProgress, run = running) => {
      vi.useFakeTimers({ now: Date.parse(iso) });
      try {
        return renderToStaticMarkup(
          <SweepView
            plan={plan}
            run={planRun}
            executions={[run]}
            progress={p ? { [run.id]: p } : {}}
          />,
        );
      } finally {
        vi.useRealTimers();
      }
    };

    it('shows how many are settled of all, what it freed, and the item in hand', () => {
      const html = at('2026-11-09T19:47:02.000Z', progress());
      expect(html).toContain('data-state="moving"');
      expect(html).toContain('Sweeping · removing worktrees');
      expect(html).toContain('aria-valuenow="41"');
      expect(html).toContain('aria-valuemax="99"');
      expect(html).toContain('41 <small>of 99</small>');
      expect(html).toContain('freed so far, measured');
      expect(html).toContain('52.3 <small>GB</small>');
      expect(html).toContain('worktree 32 of 88');
      expect(html).toContain('Dashboard-251');
      expect(html).not.toContain('role="alert"');
    });

    it('says since when, and on what, once the executor has been quiet for minutes', () => {
      const html = at('2026-11-09T19:51:30.000Z', progress());
      expect(html).toContain('data-state="stalled"');
      expect(html).toMatch(/No progress since \d\d:47 \(4 min\), still on Dashboard-251/);
    });

    it('says progress is unavailable, not 0%, when an older executor writes none', () => {
      const html = at('2026-11-09T19:31:00.000Z');
      expect(html).toContain('data-state="unavailable"');
      expect(html).toContain('progress unavailable');
      expect(html).not.toContain('role="progressbar"');
      // Just started: nothing to show yet, and nothing wrong.
      expect(at('2026-11-09T19:30:05.000Z')).toContain('reading the plan');
    });

    it('counts the steps of a phase, and leaves freed bytes off a dry run', () => {
      expect(stepLine({ phase: 'caches', step: { done: 0, total: 6 }, current: 'target-45' })).toBe(
        'folder 1 of 6',
      );
      expect(stepLine({ phase: 'checking', step: { done: 99, total: 99 }, current: null })).toBe(
        '99 of 99 done',
      );
      expect(stepLine({ phase: 'reporting', step: { done: 0, total: 0 }, current: null })).toBe(
        'in hand',
      );
      const dry = execution('d', true, started, { status: 'running', result: null });
      const html = at('2026-11-09T19:47:02.000Z', progress({ phase: 'checking' }), dry);
      expect(html).toContain('Dry run · re-checking against live state');
      expect(html).not.toContain('freed so far');
    });
  });

  // #205: Signal runs ~/.claude/skills/sweep, and a fix merged to skills/sweep never reached it.
  const withInstalled = (installed: Omit<CarriedSkillStatus, 'name'> | null) =>
    renderToStaticMarkup(
      <SweepView plan={plan} run={planRun} executions={[]} installed={installed} />,
    );

  it('says when the installed sweep skill differs from this checkout, and offers the update', () => {
    const html = withInstalled({
      installable: false,
      installed: 'behind',
      behind: ['scripts/execute.ps1', 'scripts/inventory.ps1', 'scripts/lib.ps1'],
    });
    expect(html).toContain('The installed sweep skill is behind Signal’s');
    expect(html).toContain('3 files differ');
    expect(html).toContain('scripts/execute.ps1');
    expect(html).toContain('differs from this checkout’s skills/sweep');
    expect(html).toContain('update from Signal’s copy');
    // Never forced: the plan is still there to sweep.
    expect(html).toContain('Sweep 3 items');
  });

  it('with a current copy, or a project’s own, says nothing about it', () => {
    for (const installed of [
      { installable: false, installed: 'current' as const, behind: [] },
      null,
    ]) {
      const html = withInstalled(installed);
      expect(html).not.toContain('behind Signal’s');
      expect(html).not.toContain('update from Signal’s copy');
    }
  });
});

// #316: run a9ee13e2 stopped at the 20-minute limit on 2026-11-19 because the installed copy was
// 11 days old, and the note that says so showed only beside a finished plan.
describe('the run overlay, with an installed copy that is behind (#316)', () => {
  const skill: Skill = {
    id: 'global:sweep',
    name: 'sweep',
    source: 'global',
    projectId: null,
    path: '/home/.claude/skills/sweep/SKILL.md',
    description: null,
    dashboard: {
      label: 'Sweep',
      scope: 'global',
      icon: 'broom',
      inputs: [],
      result: 'json',
      schema: '/home/.claude/skills/sweep/result.schema.json',
    },
  };
  const timedOut = {
    id: 'a9ee13e2',
    kind: 'skill',
    args: [],
    status: 'failed',
    startedAt: '2026-11-19T09:00:00.000Z',
    endedAt: '2026-11-19T09:20:00.000Z',
    sessionId: null,
    result: { error: 'stopped at the 20-minute limit' },
    target: null,
    url: null,
    projectId: null,
    issueN: null,
    skillId: skill.id,
  } as Run;
  const behind = { installed: 'behind', behind: ['scripts/inventory.ps1', 'scripts/lib.ps1'] };
  const current = { installed: 'current', behind: [] as string[] };

  let host: HTMLDivElement;
  let root: Root;
  let copy: { installed: string; behind: string[] };
  let posts: string[];
  let carried: () => Promise<Response>;
  const before = useSignal.getState().state;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    posts = [];
    carried = async () => Response.json([{ name: 'sweep', installable: false, ...copy }]);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') return carried();
      posts.push(url);
      if (!url.endsWith('/install')) return Response.json({ run: { id: 'started' } });
      copy = current;
      return Response.json({ path: '/skills/sweep', keptAt: '/skill-backups/sweep-1' });
    });
    useSignal.setState({ state: { ...before, skills: { [skill.id]: skill }, runs: {} } });
    host = document.createElement('div');
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    useSkillRunStore.getState().close();
    useSignal.setState({ state: before });
    vi.unstubAllGlobals();
  });

  const settle = () => act(async () => await new Promise((r) => setTimeout(r, 0)));
  const open = async (run?: Run) => {
    if (run) useSignal.setState((s) => ({ state: { ...s.state, runs: { [run.id]: run } } }));
    useSkillRunStore.setState({
      open: { skillId: skill.id, projectId: null, runId: run?.id ?? null },
    });
    act(() => root.render(<SkillRunSlot />));
    await settle();
  };
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  const press = async (label: string) => {
    act(() => button(label)!.click());
    await settle();
  };
  const NOTE = 'The installed sweep skill is behind Signal’s';

  it('says so beside a run that timed out, with the update', async () => {
    copy = behind;
    await open(timedOut);
    expect(host.textContent).toContain('stopped at the 20-minute limit');
    expect(host.textContent).toContain(NOTE);
    expect(host.textContent).toContain('scripts/inventory.ps1, scripts/lib.ps1');
    await press('update from Signal’s copy');
    expect(posts).toEqual(['/api/skills/carried/sweep/install']);
    expect(host.textContent).not.toContain(NOTE);
    expect(host.textContent).toContain('the old copy is kept at /skill-backups/sweep-1');
  });

  it('says so before a run starts, which waits for a press, the update’s not counting', async () => {
    copy = behind;
    await open();
    expect(host.textContent).toContain(NOTE);
    expect(button('run the installed copy anyway')).toBeDefined();
    expect(posts).toEqual([]);

    await press('update from Signal’s copy');
    expect(host.textContent).not.toContain(NOTE);
    expect(posts).toEqual(['/api/skills/carried/sweep/install']);
    await press('run /sweep');
    expect(posts.slice(1)).toEqual(['/api/skills/run']);
  });

  it('never forces the update: the older copy still runs when asked', async () => {
    copy = behind;
    await open();
    await press('run the installed copy anyway');
    expect(posts).toEqual(['/api/skills/run']);
  });

  it('with a current copy, says nothing and runs on the click, as it did', async () => {
    copy = current;
    await open();
    expect(posts).toEqual(['/api/skills/run']);
    expect(host.textContent).not.toContain(NOTE);
    await open(timedOut);
    expect(host.textContent).toContain('stopped at the 20-minute limit');
    expect(host.textContent).not.toContain(NOTE);
  });

  it('runs all the same when signald can’t say how the copy stands', async () => {
    carried = async () => new Response('{}', { status: 500 });
    await open();
    expect(posts).toEqual(['/api/skills/run']);
  });

  it('says so above an answer that is no plan', async () => {
    copy = behind;
    await open({ ...timedOut, status: 'done', result: { title: 'a haiku' } });
    expect(host.textContent).toContain(NOTE);
    expect(host.textContent).toContain('a haiku');
  });
});
