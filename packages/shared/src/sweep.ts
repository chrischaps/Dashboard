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
  /**
   * A target/ of a worktree that stays: its build output, decided apart from it (#254). A worktree
   * can have several, such as a game's own and its `engine/target` (#349).
   */
  | 'worktree-target'
  /**
   * The `incremental/` folders of a target/ held at review only because it is recent (#352): an item
   * inside another. The target/'s size leaves its bytes out, and taking the target/ takes both.
   */
  | 'target-trim'
  | 'cargo-cache'
  /** A Unity Library or a node_modules nobody has written to for 60 days; never safe (#353). */
  | 'project-cache'
  /** A branch, in one clone or on origin; safe once a merged pull request proves it (#337). */
  | 'branch'
  /** A target/ of a main checkout, by the same rule as a worktree's (#350). */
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
 * review worktree or session holds work, so Sweep never offers it (skills/sweep/SKILL.md, step
 * 3); review build output it runs only on a yes (`sweepRunsByYes`).
 */
export const sweepRuns = (i: Pick<SweepItem, 'verdict' | 'action'>): boolean =>
  i.verdict === 'safe' && !i.action.manual;

/**
 * The kinds whose review verdict is a rebuild's cost, not a risk of loss (#321): what could lose
 * something or break a build (a link, tracked files, a process or session, a live lock) is
 * `keep`, and what's left at review was written this week, on open or claimed work or in a main
 * checkout (#350). Sweep runs one when the user ticks it, never by default. A cold Unity Library
 * or node_modules (#353) costs a reimport or an install, and is only ever offered this way.
 */
export const SWEEP_BY_YES: readonly SweepKind[] = [
  'worktree-target',
  'repo-target',
  'cargo-cache',
  'project-cache',
];

/** Review build output Sweep runs once the user names it: never ticked to begin with. */
export const sweepRunsByYes = (i: Pick<SweepItem, 'verdict' | 'action' | 'kind'>): boolean =>
  i.verdict === 'review' && !i.action.manual && SWEEP_BY_YES.includes(i.kind);

/** The kinds `execute.ps1` acts on. */
export const SWEEP_EXECUTES: readonly SweepKind[] = [
  'worktree',
  'worktree-target',
  'repo-target',
  'target-trim',
  'cargo-cache',
  'project-cache',
  'session',
  'branch',
];

/** The id of the target/ a trim is part of (#352); null for any other item. */
export const trimOf = (i: Pick<SweepItem, 'kind' | 'evidence'>): string | null =>
  i.kind === 'target-trim' && typeof i.evidence.targetId === 'string' ? i.evidence.targetId : null;

/** Body of `POST /api/sweep/execute`. */
export interface SweepExecuteRequest {
  /** The finished `sweep` skill run whose plan this is. */
  runId: string;
  /** The plan's hash, as the panel showed it. */
  planHash: string;
  /** The ticked items, by id. Each must be one Sweep runs (`sweepRuns` or `sweepRunsByYes`). */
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
  /** A branch's name and commit, and the git command that puts it back (#337). */
  branch?: string;
  commit?: string;
  restore?: string;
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
  /** How a run to a free-space goal ended (#351); null for any other, absent before. */
  goal?: {
    freeBytes: number;
    /** Whether that much was free after the last delete. */
    reached: boolean;
    /** Safe build output it stopped before reaching, which isn't in `results`. */
    leftCount: number;
    leftBytes: number;
  } | null;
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
   * A review worktree or session: someone's uncommitted or unmerged work. So is a branch with
   * commits after the head its pull request merged (#337). Other review items (a cache written
   * today, Claude data for a deleted path) need a look but hold no work.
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
  // Branches (#337), first: a branch's name or folder can hold any of the words below.
  [/^Checked out in /, 'a branch checked out somewhere'],
  [/^The (head|base) of open pull request/, "an open pull request's branch"],
  [/^No merged pull request/, 'a branch no pull request merged'],
  [/^The default branch/, 'the default branch'],
  [/^A claim branch/, 'a claim branch'],
  [/after the head that pull request/, 'commits after the merge'],
  [/^Pull request #\d+ merged it into/, 'merged into another branch'],
  // Project caches (#353), before the words "is open" and "written ... ago" below.
  [/^Its project is open in the Unity editor/, 'open in the Unity editor'],
  [/^A Unity project's imported assets/, 'a cold Unity Library'],
  [/^Installed packages, last written/, 'a cold node_modules'],
  [/uncommitted/i, 'uncommitted files'],
  [/not in origin|commit\(s\) not in|unmerged/i, 'commits not merged'],
  [/live claim/i, 'a live claim'],
  [/Claude session is open/i, 'a Claude session is in it'],
  [/^In use by/i, 'a process is using it'],
  [/cargo didn't make/, "files cargo didn't make"],
  [/locked/i, 'locked'],
  [/^The session is /i, 'the session is working'],
  [/not tied to|has no #N/i, 'not tied to an issue'],
  [/\bis open\b/i, 'its issue is open'],
  [/Couldn't|can't be resolved/i, "couldn't be checked"],
  [/^Written .* in a main checkout/, 'a main checkout built this week'],
  [/Written .* ago/i, 'written in the last day'],
  [/project path no longer exists/i, 'Claude data for a deleted path'],
];

export function keptWhy(reason: string): string {
  for (const [re, why] of WHY) if (re.test(reason)) return why;
  return reason.replace(/\d+/g, 'N').replace(/\.$/, '');
}

/**
 * What the plan held back: work first, then the rest of review, then kept; each by size. Items
 * in `asked`, the ones the sweep was asked to run, have an outcome of their own instead, and so
 * does the trim of a target/ that was asked for whole (#352).
 */
export function sweepKept(
  plan: Pick<SweepPlan, 'items'>,
  asked: ReadonlySet<string> = new Set(),
): SweepKept[] {
  const groups = new Map<string, SweepKept>();
  for (const i of plan.items) {
    if (i.verdict === 'safe' || asked.has(i.id) || asked.has(trimOf(i) ?? '')) continue;
    const why = keptWhy(i.reason);
    const holdsWork =
      i.verdict === 'review' &&
      (i.kind === 'worktree' ||
        i.kind === 'session' ||
        (i.kind === 'branch' && Number(i.evidence.commitsAfter ?? 0) > 0));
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

// --- Progress while a sweep executes (#303) -------------------------------------------------
//
// `execute.ps1 -Progress <path>` rewrites a small JSON there as it goes: which phase, how many
// of the items it has settled, what the drive has gained, and the item in hand. signald reads
// it every second or two and passes it on as the SSE event `progress`, held in memory and never
// written to the event table, so a hundred-item sweep doesn't push the Stream's window out.

/** The executor's phases, in the order it runs them. */
export type SweepPhase =
  | 'checking'
  /** Safe build output, oldest first, until enough is free (#351). It stands in for the rest. */
  | 'goal'
  | 'caches'
  | 'targets'
  | 'projects'
  | 'worktrees'
  | 'branches'
  | 'sessions'
  | 'reporting';

export const SWEEP_PHASE_LABEL: Record<SweepPhase, string> = {
  checking: 're-checking against live state',
  goal: 'making room, oldest build output first',
  caches: 'deleting build caches',
  targets: 'clearing target/ in checkouts that stay',
  projects: 'deleting cold Library and node_modules folders',
  worktrees: 'removing worktrees',
  branches: 'deleting merged branches',
  sessions: 'stopping background sessions',
  reporting: 'measuring the drive',
};

/** What `execute.ps1 -Progress` writes (result.schema.json, `$defs.SweepProgress`). */
export interface SweepProgress {
  schema: 'signal.sweep.progress/1';
  /** When the executor last wrote it: each item, and every few seconds while it waits. */
  at: string;
  phase: SweepPhase;
  /** Items settled, whatever their outcome, of all the sweep was asked to run. */
  done: number;
  total: number;
  /** How far through its own items the phase is. */
  step: { done: number; total: number };
  /** Free space now minus before, measured on the drive. Other writes can make it negative. */
  freedBytes: number;
  /** The item in hand; null between items. */
  current: string | null;
}

export function asSweepProgress(v: unknown): SweepProgress | null {
  const p = v as SweepProgress | null;
  return p &&
    typeof p === 'object' &&
    p.schema === 'signal.sweep.progress/1' &&
    typeof p.at === 'string' &&
    !Number.isNaN(Date.parse(p.at)) &&
    typeof p.done === 'number' &&
    typeof p.total === 'number' &&
    typeof p.phase === 'string'
    ? p
    : null;
}

/** The SSE event `progress`: one run's progress, or null once it has none (it ended). */
export interface ProgressPatch {
  runId: string;
  progress: SweepProgress | null;
}

/** How long an executor may go without writing before the run says it may be hung. */
export const PROGRESS_STALL_MS = 3 * 60_000;
/** How long after the run starts a missing progress file means the executor writes none. */
export const PROGRESS_GRACE_MS = 30_000;

/** What a running sweep can say about itself. */
export type ProgressState =
  | { kind: 'starting' }
  /** No progress came, past the grace: an installed executor from before #303 (#205). */
  | { kind: 'unavailable' }
  | { kind: 'moving'; progress: SweepProgress }
  /** Nothing written for `PROGRESS_STALL_MS`: it may be hung on `progress.current`. */
  | { kind: 'stalled'; progress: SweepProgress; quietMs: number };

export function progressState(
  run: Pick<Run, 'startedAt'>,
  progress: SweepProgress | null | undefined,
  now: number,
): ProgressState {
  if (!progress)
    return now - Date.parse(run.startedAt) < PROGRESS_GRACE_MS
      ? { kind: 'starting' }
      : { kind: 'unavailable' };
  const quietMs = now - Date.parse(progress.at);
  return quietMs >= PROGRESS_STALL_MS
    ? { kind: 'stalled', progress, quietMs }
    : { kind: 'moving', progress };
}
