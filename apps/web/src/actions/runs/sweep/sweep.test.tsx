import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Run } from '@signal/shared';
import { SweepPanel } from './SweepPanel';
import {
  asPlan,
  chipsFor,
  defaultTicks,
  driveBar,
  ramBars,
  rowsOf,
  selectionOf,
  stripsByKind,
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
    expect(sel).toEqual({ count: 3, bytes: 28 * GB, ramBytes: 360 * MB });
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
