import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Snapshot, SweepPlan, SweepProgress, SweepReport } from '@signal/shared';
import type { CollectorContext } from '../collectors/collector.js';
import type { RunResult } from '../run.js';
import { carriedCopy } from '../skills/carried.js';
import { sweepPlanHash } from './hash.js';
import { withProgress } from './progress.js';
import { readSweepPlan, readSweepReport } from './report.js';

// The installed Sweep skill, as signald runs it by itself: for cleanup on close (cleanup.ts) and
// for making room when the disk runs low (room.ts).

/** `powershell.exe` with an argument array, never a shell. Tests pass a fake. */
export type Powershell = (args: readonly string[]) => Promise<RunResult>;

export const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

export interface Scripts {
  inventory: string;
  execute: string;
}

export const sweepSkill = (state: Snapshot) =>
  Object.values(state.skills).find((s) => s.name === 'sweep');

/** The installed sweep skill's two scripts, or null when it isn't there or predates #277. */
export function sweepScripts(state: Snapshot): Scripts | null {
  const skill = sweepSkill(state);
  if (!skill) return null;
  const dir = join(dirname(skill.path), 'scripts');
  const inventory = join(dir, 'inventory.ps1');
  const execute = join(dir, 'execute.ps1');
  return existsSync(inventory) && existsSync(execute) ? { inventory, execute } : null;
}

/**
 * One Stream line when the installed sweep differs from this checkout's, naming the files (#316).
 * What was last said is kept in a file, so a restart doesn't say it again: only a list that
 * changed does. Never throws: a comparison that fails mustn't stop a cleanup.
 */
export async function sayIfBehind(
  options: { dir: string; carriedSource: string },
  ctx: Pick<CollectorContext, 'snapshot' | 'publish'>,
  log: (message: string) => void,
): Promise<void> {
  try {
    const skill = sweepSkill(ctx.snapshot());
    // A project's own copy isn't Signal's to update, and the panel says nothing of it either.
    if (skill?.source !== 'global') return;
    const { behind } = await carriedCopy(join(options.carriedSource, 'sweep'), dirname(skill.path));
    const saidPath = join(options.dir, 'skill-behind.txt');
    const now = behind.join('\n');
    if (now === (await readFile(saidPath, 'utf8').catch(() => ''))) return;
    if (behind.length) {
      ctx.publish({ kind: 'skill.behind', name: 'sweep', behind });
      log(`the installed sweep skill differs from this checkout's: ${behind.join(', ')}`);
    }
    await mkdir(options.dir, { recursive: true });
    await writeFile(saidPath, now, 'utf8');
  } catch (e) {
    log(`couldn't compare the installed sweep skill: ${(e as Error).message}`);
  }
}

/**
 * What to tell Chris when `execute.ps1` refuses a flag signald passes. signald runs the
 * installed copy in `~/.claude/skills/sweep`, which installing never overwrites, so it falls
 * behind whenever the executor gains a flag: #29's -PlanHash and -IdsFile, #303's -Progress.
 * PowerShell names the flag it didn't know (NamedParameterNotFound), and so does the hint.
 */
export function staleSkillHint(said: string): string {
  if (!/NamedParameterNotFound|parameter cannot be found that matches parameter name/.test(said))
    return '';
  // PowerShell wraps its error to the console's width, often right before the quoted name.
  const flag = /matches\s+parameter\s+name\s+'([^']+)'/.exec(said)?.[1];
  return (
    ` The installed sweep skill is older than signald${flag ? ` and has no -${flag}` : ''}:` +
    ' sync ~/.claude/skills/sweep from skills/sweep.'
  );
}

/** The files one pass writes, named by `stamp`, in `dir`. */
export async function sweepFiles(dir: string, stamp: string) {
  await mkdir(dir, { recursive: true });
  const at = (name: string) => join(dir, `${stamp}.${name}`);
  return {
    plan: at('plan.json'),
    ids: at('ids.txt'),
    report: at('report.json'),
    progress: at('progress.json'),
    targetsFor: at('targets.txt'),
    branches: at('branches.txt'),
  };
}
export type SweepFiles = Awaited<ReturnType<typeof sweepFiles>>;

/** Runs the inventory and reads the plan it wrote. Throws with what it said when it can't. */
export async function takeInventory(
  powershell: Powershell,
  args: string[],
  planPath: string,
): Promise<SweepPlan> {
  const inv = await powershell(args);
  let plan: SweepPlan;
  try {
    plan = await readSweepPlan(planPath);
  } catch {
    const said = (inv.stderr || inv.stdout).trim();
    throw new Error(
      `inventory.ps1 wrote no plan (exit ${inv.exitCode}).${staleSkillHint(said)} ${said.slice(-500)}`,
    );
  }
  if (sweepPlanHash(plan.items) !== plan.planHash)
    throw new Error("the inventory's plan doesn't hash to the hash it carries");
  return plan;
}

/** The executor's arguments for the items named in `files.ids`, by the plan's hash. */
export const executeArgs = (scripts: Scripts, files: SweepFiles, plan: SweepPlan): string[] => [
  ...PS,
  '-File',
  scripts.execute,
  '-Plan',
  files.plan,
  '-PlanHash',
  plan.planHash,
  '-IdsFile',
  files.ids,
  '-Report',
  files.report,
  '-Progress',
  files.progress,
];

/** Runs the executor, passing its progress on, and reads its report. Throws when there is none. */
export async function runExecutor(
  powershell: Powershell,
  args: string[],
  files: SweepFiles,
  progress: (p: SweepProgress | null) => void,
): Promise<SweepReport> {
  const out = await withProgress(files.progress, progress, () => powershell(args));
  return readSweepReport(files.report).catch(() => {
    const said = (out.stderr || out.stdout).trim();
    throw new Error(
      `execute.ps1 wrote no report (exit ${out.exitCode}).${staleSkillHint(said)} ${said.slice(-500)}`,
    );
  });
}

/** Who can hold the lock, in the words the panel says it with. */
export const SWEEPERS = {
  cleanup: 'signald is cleaning up after a closed issue',
  room: 'signald is making room on the disk',
  panel: 'it was started from the panel',
} as const;
export type Sweeper = keyof typeof SWEEPERS;

/**
 * One sweep at a time: cleanup on close, making room (#351) and a sweep from the panel (#363) can
 * all want the same `target/`. signald's own look again at their next tick when it's taken; the
 * panel's is refused, and told who has it.
 */
export interface SweepLock {
  /** What releases it, or null when it's taken. */
  take: (by: Sweeper) => (() => void) | null;
  heldBy: () => Sweeper | null;
}

export function sweepLock(): SweepLock {
  let holder: Sweeper | null = null;
  return {
    take: (by) => {
      if (holder) return null;
      holder = by;
      return () => (holder = null);
    },
    heldBy: () => holder,
  };
}
