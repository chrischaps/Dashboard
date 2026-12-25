import {
  SWEEP_EXECUTE_PATH,
  isSweepExecuted,
  type Run,
  type SweepExecuteRequest,
  type SweepExecuteStarted,
  type SweepExecuted,
  type SweepPhase,
  type SweepProgress,
  type SweepReport,
  worktreesOf,
} from '@signal/shared';
import { signalFetch } from '../../../token';

// Executing a Sweep plan (#29). The panel posts the run, the hash it showed and the ticked ids;
// signald answers with the execution run, whose end arrives in `state.runs` like any other.

/** Asks signald to sweep. Throws with signald's reason when it refuses. */
export async function executeSweep(request: SweepExecuteRequest): Promise<Run> {
  const res = await signalFetch(SWEEP_EXECUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = (await res.json().catch(() => ({}))) as Partial<SweepExecuteStarted> & {
    error?: string;
  };
  if (!res.ok || !body.run) throw new Error(body.error ?? `signald said ${res.status}`);
  return body.run;
}

/**
 * The executions of one plan, newest first. An execution run carries the plan's hash in its
 * argv (`-PlanHash`), so it's found again after a reload without remembering anything.
 */
export function executionsOf(
  runs: Record<string, Run>,
  skillId: string | null,
  planHash: string,
): Run[] {
  return Object.values(runs)
    .filter(
      (r) =>
        r.kind === 'action' &&
        r.skillId === skillId &&
        r.args[r.args.indexOf('-PlanHash') + 1] === planHash &&
        r.args.includes('-PlanHash'),
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

export const isDryRun = (run: Run): boolean => run.args.includes('-DryRun');

/** What one of a phase's items is called, for "worktree 32 of 88" (#303). */
const STEP_NOUN: Record<SweepPhase, string> = {
  checking: 'checking',
  goal: 'folder',
  caches: 'folder',
  targets: 'target/',
  projects: 'folder',
  worktrees: 'worktree',
  branches: 'branch',
  sessions: 'session',
  reporting: '',
};

/**
 * Where a running sweep is within its phase (#303). The executor counts the items before the
 * one in hand, so the one in hand is the next: `worktree 32 of 88` while it removes the 32nd.
 * Between items, or in a phase with none, just how many it has done.
 */
export function stepLine(p: Pick<SweepProgress, 'phase' | 'step' | 'current'>): string {
  const { done, total } = p.step;
  if (total <= 0) return 'in hand';
  const noun = STEP_NOUN[p.phase] ?? p.phase;
  return p.current
    ? `${noun} ${Math.min(done + 1, total)} of ${total}`
    : `${done} of ${total} done`;
}

/** A finished execution's result, if it is one. */
export const executedOf = (run: Run): SweepExecuted | null =>
  run.status === 'done' && isSweepExecuted(run.result) ? run.result : null;

export interface ReportSummary {
  done: number;
  skipped: number;
  failed: number;
  wouldRun: number;
  /** Measured on the drive; never below zero (other writes can outpace a small sweep). */
  freedBytes: number;
  plannedBytes: number;
  ramFreedBytes: number;
  /** Bytes the dry run would free, from the plan's sizes. */
  wouldFreeBytes: number;
  /**
   * The target/ folders cleared from worktrees that stayed (#254), or that would be on a dry run,
   * and how many worktrees they were in: one can have several (#349).
   */
  targets: { count: number; worktrees: number; bytes: number };
  /** The same from main checkouts (#350). */
  mainTargets: { count: number; bytes: number };
  /** The target/ folders that lost only their `incremental/` (#352). */
  trims: { count: number; bytes: number };
  /** The merged branches deleted, or that would be, and how many of them on origin (#337). */
  branches: { count: number; onOrigin: number };
}

export function summaryOf(report: SweepReport): ReportSummary {
  const n = (o: string) => report.results.filter((r) => r.outcome === o).length;
  const cleared = (kind: string) =>
    report.results.filter(
      (r) => r.kind === kind && (r.outcome === 'done' || r.outcome === 'would-run'),
    );
  const bytesOf = (rs: SweepReport['results']) => rs.reduce((s, r) => s + (r.sizeBytes ?? 0), 0);
  const targets = cleared('worktree-target');
  const mainTargets = cleared('repo-target');
  const trims = cleared('target-trim');
  const branches = cleared('branch');
  return {
    done: n('done'),
    skipped: n('skipped'),
    failed: n('failed') + n('refused'),
    wouldRun: n('would-run'),
    freedBytes: Math.max(0, report.freedBytes),
    plannedBytes: report.plannedBytes,
    ramFreedBytes: report.ramFreedBytes ?? 0,
    wouldFreeBytes: report.results
      .filter((r) => r.outcome === 'would-run')
      .reduce((s, r) => s + (r.sizeBytes ?? 0), 0),
    targets: {
      count: targets.length,
      worktrees: worktreesOf(targets),
      bytes: bytesOf(targets),
    },
    mainTargets: { count: mainTargets.length, bytes: bytesOf(mainTargets) },
    trims: { count: trims.length, bytes: bytesOf(trims) },
    branches: {
      count: branches.length,
      onOrigin: branches.filter((r) => r.id.startsWith('branch:origin:')).length,
    },
  };
}
