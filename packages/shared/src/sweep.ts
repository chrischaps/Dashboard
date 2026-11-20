// --- Sweep: safe execution and the Vault report (#29) --------------------------------------
//
// A Sweep run (#26, #28) ends with a `SweepPlan` in `run.result`. Executing it is a POST that
// names that run and the plan's hash, the one the panel showed. signald recomputes the hash from
// the plan it holds, refuses anything but safe items Sweep runs itself, and hands the plan to
// the skill's `execute.ps1`, which re-checks every item against live state before it acts. The
// report comes back as the execution run's result, and as a note in the Vault (DESIGN.md §9).

import type { Run } from './actions.ts';

/** Where the UI asks for a sweep (token required). */
export const SWEEP_EXECUTE_PATH = '/api/sweep/execute';

export type SweepVerdict = 'safe' | 'review' | 'keep';
export type SweepKind =
  | 'session'
  | 'worktree'
  /** The target/ of a worktree that stays: its build output, decided apart from it (#254). */
  | 'worktree-target'
  | 'cargo-cache'
  | 'repo-target'
  | 'claude-data';

/** One item of a plan (skills/sweep/result.schema.json, `$defs.Item`). */
export interface SweepItem {
  id: string;
  kind: SweepKind;
  verdict: SweepVerdict;
  reason: string;
  label: string;
  path: string;
  repo?: string | null;
  issue?: { number: number; state: string; closed: boolean; title?: string } | null;
  sizeBytes?: number | null;
  ramBytes?: number | null;
  evidence: Record<string, unknown>;
  action: { type: string; manual: boolean; command: string[]; note: string };
}

export interface SweepDisk {
  drive: string;
  freeBytes: number;
  usedBytes: number;
  totalBytes: number;
}

/** What the inventory prints: the `sweep` skill's result. */
export interface SweepPlan {
  schema: 'signal.sweep.plan/1';
  generatedAt: string;
  host: string;
  root: string;
  durationMs?: number;
  /** How long each phase of the inventory took, in order; absent from plans before #257. */
  phases?: { name: string; ms: number }[];
  planHash: string;
  disk: SweepDisk;
  totals: { sessionRamBytes: number; executable: { count: number; bytes: number } };
  items: SweepItem[];
  warnings: string[];
}

export function asSweepPlan(v: unknown): SweepPlan | null {
  const p = v as SweepPlan | null;
  return p &&
    typeof p === 'object' &&
    p.schema === 'signal.sweep.plan/1' &&
    Array.isArray(p.items) &&
    typeof p.planHash === 'string' &&
    p.disk
    ? p
    : null;
}

/**
 * An item Sweep itself runs: safe, and not one the user does by hand (a desktop session). A
 * review item holds work, so Sweep never offers it (skills/sweep/SKILL.md, step 3).
 */
export const sweepRuns = (i: Pick<SweepItem, 'verdict' | 'action'>): boolean =>
  i.verdict === 'safe' && !i.action.manual;

/** The kinds `execute.ps1` acts on. */
export const SWEEP_EXECUTES: readonly SweepKind[] = [
  'worktree',
  'worktree-target',
  'cargo-cache',
  'session',
];

/** Body of `POST /api/sweep/execute`. */
export interface SweepExecuteRequest {
  /** The finished `sweep` skill run whose plan this is. */
  runId: string;
  /** The plan's hash, as the panel showed it. */
  planHash: string;
  /** The ticked items, by id. Each must be one Sweep runs (`sweepRuns`). */
  ids: string[];
  /** Re-check and list what would run, removing nothing. */
  dryRun?: boolean;
}

/** Response of `POST /api/sweep/execute`: 202 and the execution run, `running`. */
export interface SweepExecuteStarted {
  run: Run;
}

export type SweepOutcome = 'done' | 'skipped' | 'failed' | 'refused' | 'manual' | 'would-run';

/** One item's end, as `execute.ps1` reports it. */
export interface SweepResult {
  id: string;
  kind: string;
  label?: string;
  path?: string;
  outcome: SweepOutcome;
  reason: string;
  sizeBytes?: number | null;
  ramBytes?: number | null;
  ms?: number;
  /** Of `ms`, the live re-check right before the delete or remove (#302); null where none. */
  checkMs?: number | null;
}

/** What `execute.ps1` writes (result.schema.json, `$defs.SweepReport`). */
export interface SweepReport {
  schema: 'signal.sweep.report/1';
  planHash: string;
  planGeneratedAt?: string;
  startedAt: string;
  finishedAt: string;
  durationMs?: number;
  dryRun: boolean;
  disk: { before: SweepDisk; after: SweepDisk };
  /** Free space after minus before, measured on the drive. */
  freedBytes: number;
  /** The plan's sizes for the items that were done. */
  plannedBytes: number;
  ramFreedBytes?: number;
  counts: Partial<
    Record<'done' | 'skipped' | 'failed' | 'refused' | 'manual' | 'wouldRun', number>
  >;
  results: SweepResult[];
  closeInApp: { sessionId?: string; name?: string; ramBytes?: number | null; reason?: string }[];
  /** How long a repo's claims and issue states stayed trusted once read (#302). */
  repoTtlSeconds?: number;
  /** Each phase's time and how many of each live read it made; absent before #302. */
  phases?: { name: string; ms: number; reads?: Record<string, number> }[];
}

/** Items the plan held back, gathered under one reason. */
export interface SweepKept {
  verdict: 'review' | 'keep';
  /**
   * A review worktree or session: someone's uncommitted or unmerged work. Other review items
   * (a cache written today, Claude data for a deleted path) need a look but hold no work.
   */
  holdsWork: boolean;
  /** `uncommitted files`, `a live claim`… */
  why: string;
  count: number;
  bytes: number;
  labels: string[];
}

/** A finished execution run's `result`. */
export interface SweepExecuted {
  /** The `sweep` skill run whose plan ran. */
  planRunId: string;
  report: SweepReport;
  /** What the plan kept and why, for the report. */
  kept: SweepKept[];
  /** The Vault note it wrote; null on a dry run, or with `noteError` when writing failed. */
  note: { title: string; path: string; obsidian: string } | null;
  noteError?: string;
}

export function isSweepExecuted(result: unknown): result is SweepExecuted {
  const r = result as SweepExecuted | null;
  return (
    typeof r === 'object' &&
    r !== null &&
    typeof r.planRunId === 'string' &&
    r.report?.schema === 'signal.sweep.report/1'
  );
}

// Reasons name issues, sessions and counts; these say what kind of reason each one is, so 82
// kept items read as a handful of lines. Anything else keeps its own reason, digits folded.
const WHY: [RegExp, string][] = [
  [/uncommitted/i, 'uncommitted files'],
  [/not in origin|commit\(s\) not in|unmerged/i, 'commits not merged'],
  [/live claim/i, 'a live claim'],
  [/Claude session is open/i, 'a Claude session is in it'],
  [/^In use by/i, 'a process is using it'],
  [/locked/i, 'locked'],
  [/^The session is /i, 'the session is working'],
  [/not tied to|has no #N/i, 'not tied to an issue'],
  [/\bis open\b/i, 'its issue is open'],
  [/Couldn't|can't be resolved/i, "couldn't be checked"],
  [/Written .* ago/i, 'written in the last day'],
  [/project path no longer exists/i, 'Claude data for a deleted path'],
];

export function keptWhy(reason: string): string {
  for (const [re, why] of WHY) if (re.test(reason)) return why;
  return reason.replace(/\d+/g, 'N').replace(/\.$/, '');
}

/** What the plan held back: work first, then the rest of review, then kept; each by size. */
export function sweepKept(plan: Pick<SweepPlan, 'items'>): SweepKept[] {
  const groups = new Map<string, SweepKept>();
  for (const i of plan.items) {
    if (i.verdict === 'safe') continue;
    const why = keptWhy(i.reason);
    const holdsWork = i.verdict === 'review' && (i.kind === 'worktree' || i.kind === 'session');
    const key = `${i.verdict}|${holdsWork}|${why}`;
    const g = groups.get(key) ?? {
      verdict: i.verdict,
      holdsWork,
      why,
      count: 0,
      bytes: 0,
      labels: [],
    };
    g.count += 1;
    g.bytes += i.sizeBytes ?? 0;
    g.labels.push(i.label);
    groups.set(key, g);
  }
  const rank = (k: SweepKept) => (k.holdsWork ? 0 : k.verdict === 'review' ? 1 : 2);
  return [...groups.values()].sort(
    (a, b) => rank(a) - rank(b) || b.bytes - a.bytes || b.count - a.count,
  );
}

/** How many items the plan held back because they hold work. */
export const workKept = (kept: readonly SweepKept[]): number =>
  kept.filter((k) => k.holdsWork).reduce((n, k) => n + k.count, 0);
