// --- Cleanup on close (#277) -----------------------------------------------------------------
//
// Signal starts each issue's session in a worktree of its own, and each one keeps its build
// output: Flint's run from 2 to 26 GB apiece. On 2026-11-05 ten worktrees of closed issues held
// 145 GB between them and the drive reached 0 MB free mid-build. So when an issue closes,
// signald runs Sweep on that issue's worktree itself: Sweep's inventory, Sweep's verdicts, and
// Sweep's executor, which checks each item against live state again before it removes anything.
// Nobody has to remember to run Sweep.

import {
  isSweepExecuted,
  type SweepExecuted,
  type SweepResult,
  type SweepVerdict,
} from './sweep.ts';
import type { Run } from './actions.ts';
import { isRoomResult } from './room.ts';

/**
 * What a project lets signald clean when one of its issues closes (`cleanOnClose` in the
 * config). `worktrees`, the default: the whole worktree when Sweep calls it safe, otherwise
 * just its `target/` when that is safe; and once the worktree is gone, its branch, here and on
 * origin, when Sweep calls that safe (#337). `targets`: only ever the `target/`, so the worktree
 * stays. `off`: nothing; Sweep is still there to run by hand.
 */
export type CleanOnClose = 'worktrees' | 'targets' | 'off';
export const CLEAN_ON_CLOSE: readonly CleanOnClose[] = ['worktrees', 'targets', 'off'];
export const DEFAULT_CLEAN_ON_CLOSE: CleanOnClose = 'worktrees';

/**
 * #310: how many minutes a background session may sit idle on a closed issue before signald's
 * retirer stops it, for a project that doesn't set `retireAfterMinutes` (a number, or `"off"`).
 * Its work is done once the issue closes; idle, it still held ~0.4 of a core.
 */
export const DEFAULT_RETIRE_AFTER_MINUTES = 30;

/** One closed issue's worktree, or its branch, and what the cleanup made of it. */
export interface CleanupPick {
  /** The worktree's folder; for a branch, where its worktree was. */
  path: string;
  label: string;
  projectId: string;
  issueN: number;
  mode: Exclude<CleanOnClose, 'off'>;
  /** The branch this pick is about, once its worktree is gone (#337); absent for a worktree. */
  branch?: string;
  /** What went to the executor: the whole worktree, its build output, its branch, or nothing. */
  took: 'worktree' | 'target' | 'branch' | null;
  /** Sweep's verdict on what it took, or on what held it back. */
  verdict: SweepVerdict | null;
  /** Sweep's reason, as the plan gave it: why it's safe, or why it stays. */
  reason: string;
  sizeBytes: number | null;
}

/** An automatic cleanup's `run.result`: the picks, and the executor's report when one ran. */
export interface CleanupResult {
  cleanup: { trigger: 'issue-closed'; picks: CleanupPick[] };
  /** Null when Sweep held every worktree back, so nothing ran. */
  executed: SweepExecuted | null;
}

export function isCleanupResult(result: unknown): result is CleanupResult {
  const r = result as CleanupResult | null;
  return (
    typeof r === 'object' &&
    r !== null &&
    Array.isArray(r.cleanup?.picks) &&
    (r.executed === null || isSweepExecuted(r.executed))
  );
}

/** What the cleanup freed, measured on the drive. Zero for one that ran nothing. */
export const cleanupFreed = (r: Pick<CleanupResult, 'executed'>): number =>
  Math.max(0, r.executed?.report.freedBytes ?? 0);

/**
 * How many worktrees these results are about: one that lost its `target/` and its `engine/target`
 * is two results (#349). A label starts with its worktree's folder name.
 */
export const worktreesOf = (results: readonly Pick<SweepResult, 'id' | 'label'>[]): number =>
  new Set(results.map((r) => (r.label ?? r.id).split('/')[0])).size;

/**
 * The sweeps signald ran by itself that ended since a moment, on close (#277) or to make room
 * (#351), and what they freed between them.
 */
export function reclaimedSince(
  runs: Iterable<Run>,
  since: Date,
): { bytes: number; worktrees: number; runs: number } {
  let bytes = 0;
  let worktrees = 0;
  let count = 0;
  for (const run of runs) {
    if (run.status !== 'done' || !run.endedAt) continue;
    if (!isCleanupResult(run.result) && !isRoomResult(run.result)) continue;
    if (new Date(run.endedAt) < since) continue;
    // A branch frees no space, and what the drive gained meanwhile isn't its doing (#337).
    const done =
      run.result.executed?.report.results.filter(
        (x) => x.outcome === 'done' && x.kind !== 'branch',
      ) ?? [];
    if (done.length === 0) continue;
    count += 1;
    bytes += cleanupFreed(run.result);
    worktrees += worktreesOf(done);
  }
  return { bytes, worktrees, runs: count };
}

/** The Stream's line for a cleanup run: what it took and what it kept. */
export function cleanupLine(result: unknown): string | null {
  if (!isCleanupResult(result)) return null;
  const results = result.executed?.report.results ?? [];
  const done = results.filter((x) => x.outcome === 'done');
  const late = results.filter((x) => x.outcome !== 'done');
  const kept = result.cleanup.picks.filter((p) => !p.took);
  const parts: string[] = [];
  const branches = done.filter((x) => x.kind === 'branch');
  const folders = done.filter((x) => x.kind !== 'branch');
  if (branches.length)
    parts.push(
      `deleted ${branches.map((x) => `${x.label}${x.commit ? ` at ${x.commit.slice(0, 8)}` : ''}`).join(', ')}, merged`,
    );
  if (result.executed && (folders.length || !branches.length))
    parts.push(
      `reclaimed ${gb(cleanupFreed(result))} from ${folders.map((x) => x.label).join(', ') || 'nothing'}`,
    );
  for (const x of late) parts.push(`${x.outcome} ${x.label}: ${x.reason}`);
  for (const p of kept) parts.push(`kept ${p.label}: ${p.reason}`);
  return `cleanup on close · ${parts.join(' · ')}`;
}

/** Free space below this on the drive the worktrees are on is a warning on the Field (#277). */
export const LOW_DISK_BYTES = 20 * 1024 ** 3;

/** The drive the worktrees live on, as the disk collector last read it. */
export interface DiskState {
  /** `C:`, or the mount point elsewhere. */
  drive: string;
  /** The folder it was read for: the first root Signal scans. */
  root: string;
  freeBytes: number;
  totalBytes: number;
  checkedAt: string;
  /** Below this is low (`LOW_DISK_BYTES` unless the config says otherwise). */
  lowBytes: number;
}

export const diskLow = (d: DiskState | null): boolean => !!d && d.freeBytes < d.lowBytes;

/** `14.2 GB`, `512 MB`. */
export function gb(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}
