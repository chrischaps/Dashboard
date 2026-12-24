import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  DEFAULT_CLEAN_ON_CLOSE,
  issueKey,
  sweepKept,
  type CleanOnClose,
  type CleanupPick,
  type CleanupResult,
  type Snapshot,
  type SweepExecuted,
  type SweepItem,
  type SweepPlan,
  type SweepProgress,
  type SweepReport,
  type Worktree,
} from '@signal/shared';
import type { Collector, CollectorContext } from '../collectors/collector.js';
import type { Runs } from '../actions/runs.js';
import { loadRegistryConfig, projectConfigFor } from '../registry/config.js';
import { key } from '../registry/scan.js';
import type { RunResult } from '../run.js';
import { carriedCopy } from '../skills/carried.js';
import { sweepPlanHash } from './hash.js';
import { sweepNote, writeSweepNote } from './note.js';
import { withProgress } from './progress.js';
import { readSweepPlan, readSweepReport } from './report.js';

export interface CleanupOptions {
  /** A project's `cleanOnClose`, read each time it's asked: `cleanModes`. */
  mode: (projectId: string) => CleanOnClose;
  /** `powershell.exe` with an argument array, never a shell. Tests pass a fake. */
  powershell: (args: readonly string[]) => Promise<RunResult>;
  runs: Runs;
  /** Where the plans, id lists and reports go: `<home>/sweep`. */
  dir: string;
  /** Signal's own `skills/`: what the installed sweep is compared with before it runs (#316). */
  carriedSource: string;
  /** The Vault folder for the note, or null when none is set. */
  vaultDir: () => string | null;
  /** How often to look at the snapshot for newly closed issues. */
  intervalMs?: number;
  /** How long a worktree Sweep held back waits before it's looked at again. */
  retryMs?: number;
  now?: () => Date;
  log?: (message: string) => void;
  /** Where an execution's progress goes (#303): the store's `reportProgress`. */
  progress?: (runId: string, progress: SweepProgress | null) => void;
}

/** A closed issue's worktree to clean, and how far its project lets the cleanup go. */
export interface Candidate {
  worktree: Worktree;
  issueN: number;
  mode: Exclude<CleanOnClose, 'off'>;
}

/** The branch an issue's worktree was on, remembered so it can go once the worktree has (#337). */
export interface IssueBranch {
  projectId: string;
  branch: string;
  issueN: number;
  /** Where its worktree was. */
  path: string;
}

/** What was last looked at, and what Sweep said of it, by `seenKey`. */
type Seen = Map<string, { at: number; said: string; finished: boolean }>;

const RETRY_MS = 30 * 60_000;

/**
 * Cleanup on close (#277): Sweep, run by signald on a closed issue's worktree, so nobody has to
 * remember to run it. Each minute it looks at the snapshot for worktrees whose issue has closed
 * and whose PR isn't open any more. When there are any, it runs Sweep's own inventory, takes the
 * items the plan calls safe for those worktrees and nothing else, and hands them by id to Sweep's
 * own executor, which checks each one against live state again just before it acts. No rule here
 * decides what is safe: Sweep's do, in skills/sweep/scripts/lib.ps1.
 *
 * - `worktrees` (the default): the whole worktree when Sweep calls it safe (closed, clean, every
 *   commit merged, no claim, session, process or lock), else each `target/` in it that is safe:
 *   a game's worktree builds in `engine/target` as well (#349).
 * - `targets`: only the `target/` folders, which the inventory is asked to list on their own.
 *
 * Then the branch (#337). While a worktree has it checked out Sweep keeps it, so signald remembers
 * which branch each issue's worktree was on, and once the worktree is gone, whoever removed it,
 * asks Sweep about that branch alone, here and on origin. Only `worktrees` mode takes branches. A
 * restart forgets the ones still waiting; a sweep from the panel finds those.
 *
 * It runs the installed copy of Sweep, which a merged fix doesn't reach (#205). So before each
 * pass that copy is compared with this checkout's, and when it differs one line in the Stream
 * names the files (#316). The pass still runs: updating is offered, never done here.
 *
 * Whatever Sweep holds back is named, with Sweep's reason, in the run's result and the Stream,
 * and looked at again after `retryMs`: a session the retirer stops, say, frees its worktree. A
 * run that removed anything leaves a note in the Vault, as a sweep from the panel does. One that
 * took only branches leaves none: its run and the Stream keep each branch's name and commit.
 */
export function cleanupOnClose(options: CleanupOptions): Collector {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message) => console.log(`cleanup: ${message}`));
  const retryMs = options.retryMs ?? RETRY_MS;
  return {
    name: 'cleanup',
    start(ctx) {
      const seen: Seen = new Map();
      const known = new Map<string, IssueBranch>();
      let busy = false;

      const tick = async () => {
        if (busy) return;
        busy = true;
        try {
          const state = ctx.snapshot();
          rememberBranches(state, known);
          const isDue = (k: string) => {
            const s = seen.get(k);
            return !s || (!s.finished && now().getTime() - s.at >= retryMs);
          };
          const due = candidates(state, options.mode).filter((c) => isDue(key(c.worktree.path)));
          const branches = branchCandidates(state, options.mode, known).filter((b) =>
            isDue(branchKey(b)),
          );
          if (due.length === 0 && branches.length === 0) return;
          const script = sweepScripts(state);
          if (!script) {
            log('no sweep skill is installed, so nothing is cleaned on close');
            const looked = { at: now().getTime(), said: '', finished: false };
            for (const c of due) seen.set(key(c.worktree.path), looked);
            for (const b of branches) seen.set(branchKey(b), looked);
            return;
          }
          await sayIfBehind(options, ctx, log);
          try {
            if (due.length) await clean(due, script);
          } finally {
            if (branches.length) await cleanBranches(branches, script);
          }
        } catch (err) {
          log(`failed: ${(err as Error).message}`);
        } finally {
          busy = false;
        }
      };

      /** Runs the inventory and reads the plan it wrote. Throws with what it said when it can't. */
      const takeInventory = async (args: string[], planPath: string): Promise<SweepPlan> => {
        const inv = await options.powershell(args);
        let plan: SweepPlan;
        try {
          plan = await readSweepPlan(planPath);
        } catch {
          const said = (inv.stderr || inv.stdout).trim();
          const stale =
            /TargetsForFile|SkipClaudeData|SkipBranches|SkipProjectCaches|OnlyBranchesFile/.test(
              said,
            )
              ? ' The installed sweep skill is older than signald: sync ~/.claude/skills/sweep from skills/sweep.'
              : '';
          throw new Error(
            `inventory.ps1 wrote no plan (exit ${inv.exitCode}).${stale} ${said.slice(-500)}`,
          );
        }
        if (sweepPlanHash(plan.items) !== plan.planHash)
          throw new Error("the inventory's plan doesn't hash to the hash it carries");
        return plan;
      };

      const filesFor = async (stamp: string) => {
        await mkdir(options.dir, { recursive: true });
        const at = (name: string) => join(options.dir, `${stamp}.${name}`);
        return {
          plan: at('plan.json'),
          ids: at('ids.txt'),
          report: at('report.json'),
          progress: at('progress.json'),
          targetsFor: at('targets.txt'),
          branches: at('branches.txt'),
        };
      };

      const clean = async (asked: Candidate[], scripts: Scripts) => {
        const files = await filesFor(`cleanup-${now().getTime()}`);
        const targetsOnly = asked.filter((c) => c.mode === 'targets').map((c) => c.worktree.path);
        await writeFile(files.targetsFor, targetsOnly.join('\n'), 'utf8');
        const inventoryArgs = [
          ...PS,
          '-File',
          scripts.inventory,
          '-Out',
          files.plan,
          '-TargetsForFile',
          files.targetsFor,
          // Cleanup takes only worktrees and their target/, so it skips the `claude purge`
          // dry runs, which took 9-17 minutes of every inventory (#304).
          '-SkipClaudeData',
          // Nor the branches: those are asked about on their own, once their worktree is gone.
          '-SkipBranches',
          // Nor a cold Library or node_modules, which goes only when somebody ticks it (#353).
          '-SkipProjectCaches',
        ];
        log(`#${asked.map((c) => c.issueN).join(', #')} closed: taking an inventory`);
        // Looked at now, whatever happens next: an inventory that fails waits `retryMs` too,
        // rather than running every minute.
        for (const c of asked) {
          const k = key(c.worktree.path);
          seen.set(k, { at: now().getTime(), said: seen.get(k)?.said ?? '', finished: false });
        }
        const plan = await takeInventory(inventoryArgs, files.plan);

        // The inventory takes minutes, and a project turned off or limited meanwhile is off or
        // limited now (#324). It's looked at afresh on the next tick, under what it says then.
        const due = asked.filter((c) => {
          if (options.mode(c.worktree.projectId) === c.mode) return true;
          seen.delete(key(c.worktree.path));
          return false;
        });
        if (due.length === 0) return;

        await carryOut(plan, pick(plan, due), inventoryArgs, files, scripts);
      };

      /**
       * The branches of closed issues whose worktree is gone (#337): an inventory of those
       * branches alone, which takes seconds, and the safe ones to the executor.
       */
      const cleanBranches = async (asked: IssueBranch[], scripts: Scripts) => {
        const projects = ctx.snapshot().projects;
        const files = await filesFor(`cleanup-branches-${now().getTime()}`);
        await writeFile(
          files.branches,
          asked.map((b) => `${projects[b.projectId]!.path}\t${b.branch}`).join('\n'),
          'utf8',
        );
        const args = [
          ...PS,
          '-File',
          scripts.inventory,
          '-Out',
          files.plan,
          '-OnlyBranchesFile',
          files.branches,
        ];
        for (const b of asked) {
          const k = branchKey(b);
          seen.set(k, { at: now().getTime(), said: seen.get(k)?.said ?? '', finished: false });
        }
        const plan = await takeInventory(args, files.plan);
        const picks: CleanupPick[] = [];
        for (const b of asked) {
          if (options.mode(b.projectId) !== 'worktrees') {
            seen.delete(branchKey(b));
            continue;
          }
          const p = pickBranch(plan, b);
          if (p) picks.push(p);
          // Nothing left of it here or on origin, unless something couldn't be read.
          else if (plan.warnings.length === 0) known.delete(branchKey(b));
        }
        await carryOut(plan, picks, args, files, scripts);
      };

      /** Hands what was picked to the executor, by id, and records the run and its report. */
      const carryOut = async (
        plan: SweepPlan,
        picks: CleanupPick[],
        inventoryArgs: string[],
        files: Awaited<ReturnType<typeof filesFor>>,
        scripts: Scripts,
      ) => {
        const at = now().getTime();
        const changed: CleanupPick[] = [];
        for (const p of picks) {
          const k = seenKey(p);
          const said = `${p.took ?? 'kept'}|${p.reason}`;
          if (seen.get(k)?.said !== said) changed.push(p);
          // A branch may have gone from one place and stayed in the other, so it's asked about
          // again until the inventory finds nothing left of it. So is a worktree whose one target/
          // went and whose other was held (#349): next time the held one is what's left to name.
          const heldOne =
            p.took === 'target' && targetsIn(plan, key(p.path)).some((i) => !isSafe(i));
          seen.set(k, { at, said, finished: p.took !== null && !p.branch && !heldOne });
        }
        const ids = idsFor(plan, picks);
        // Held back for the same reason as last time: nothing new to say.
        if (ids.length === 0 && changed.length === 0) return;

        const single = <T>(values: T[]) => (new Set(values).size === 1 ? values[0]! : null);
        const where = {
          projectId: single(picks.map((p) => p.projectId)),
          issueN: single(picks.map((p) => p.issueN)),
        };
        const skill = sweepSkill(ctx.snapshot());
        if (ids.length === 0) {
          const run = options.runs.create({
            kind: 'action',
            args: inventoryArgs,
            status: 'running',
            skillId: skill?.id ?? null,
            ...where,
          });
          const result: CleanupResult = {
            cleanup: { trigger: 'issue-closed', picks },
            executed: null,
          };
          options.runs.finish(run.id, 'done', result);
          log(`kept ${picks.map((p) => `${p.label} (${p.reason})`).join('; ')}`);
          return;
        }

        await writeFile(files.ids, ids.join('\n'), 'utf8');
        const args = [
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
        const run = options.runs.create({
          kind: 'action',
          args,
          status: 'running',
          skillId: skill?.id ?? null,
          // What it's for, for a restart that has to finish this run from its files (#327).
          result: { cleanup: { trigger: 'issue-closed', picks } },
          ...where,
        });
        try {
          const out = await withProgress(
            files.progress,
            (p) => options.progress?.(run.id, p),
            () => options.powershell(args),
          );
          const report = await readSweepReport(files.report).catch(() => {
            throw new Error(
              `execute.ps1 wrote no report (exit ${out.exitCode}): ${(out.stderr || out.stdout).trim().slice(-500)}`,
            );
          });
          // An item the executor skipped (live state moved) is looked at again later.
          for (const r of report.results)
            if (r.outcome !== 'done') {
              const p = picks.find((x) => itemIds(plan, x).includes(r.id));
              if (p) seen.set(seenKey(p), { at, said: `skipped|${r.reason}`, finished: false });
            }
          options.runs.finish(
            run.id,
            'done',
            await concludeCleanup({ vaultDir: options.vaultDir, now }, run.id, plan, picks, report),
          );
          log(
            (onlyBranches(picks)
              ? 'branches: '
              : `freed ${Math.round(Math.max(0, report.freedBytes) / 1024 ** 2)} MB: `) +
              report.results.map((r) => `${r.label ?? r.id} ${r.outcome}`).join(', '),
          );
        } catch (e) {
          for (const p of picks)
            if (p.took) seen.set(seenKey(p), { at, said: 'failed', finished: false });
          options.runs.finish(run.id, 'failed', {
            error: e instanceof Error ? e.message : String(e),
            cleanup: { trigger: 'issue-closed', picks },
          });
          throw e;
        }
      };

      const interval = setInterval(() => void tick(), options.intervalMs ?? 60_000);
      void tick();
      return () => clearInterval(interval);
    },
  };
}

/**
 * A cleanup's result from its executor's report: what stayed of the closed issues' worktrees,
 * and a note in the Vault when anything but a branch went. Also how a restart finishes a cleanup whose report
 * outlived signald (#327).
 */
export async function concludeCleanup(
  deps: { vaultDir: () => string | null; now: () => Date },
  runId: string,
  plan: SweepPlan,
  picks: CleanupPick[],
  report: SweepReport,
): Promise<CleanupResult> {
  const mine = new Set(picks.map((p) => key(p.path)));
  const kept = sweepKept({
    // A plan of branches holds only the ones asked about (#337).
    items: plan.items.filter((i) => i.kind === 'branch' || mine.has(key(worktreeOf(i) ?? ''))),
  });
  const executed: SweepExecuted = { planRunId: runId, report, kept, note: null };
  // No note for branches alone: the run keeps each name, commit and restore command.
  if (onlyBranches(picks)) return { cleanup: { trigger: 'issue-closed', picks }, executed };
  const dir = deps.vaultDir();
  if (dir !== null && !existsSync(dir)) executed.noteError = `there is no Vault folder at ${dir}`;
  else if (dir !== null && report.results.some((r) => r.outcome === 'done')) {
    try {
      const note = sweepNote({
        plan,
        report,
        kept,
        date: deps.now(),
        heading: 'Sweep on close',
        why: whyLines(picks),
      });
      const path = (await writeSweepNote(dir, note)).replace(/\\/g, '/');
      executed.note = {
        title: note.title,
        path,
        obsidian: `obsidian://open?path=${encodeURIComponent(path)}`,
      };
    } catch (e) {
      executed.noteError = e instanceof Error ? e.message : String(e);
    }
  }
  return { cleanup: { trigger: 'issue-closed', picks }, executed };
}

/**
 * Each project's `cleanOnClose`, read from the config files every time it's asked (#324), so
 * turning it off takes effect without a restart. A file that doesn't parse or validate is skipped
 * whole, and an `"off"` in it with it, so while one can't be used nothing is cleaned.
 */
export function cleanModes(options: {
  home: string;
  sharedConfigPath?: string;
  /** A project's folder name, which the config may name it by. */
  folder: (projectId: string) => string | undefined;
  log?: (message: string) => void;
}): (projectId: string) => CleanOnClose {
  const log = options.log ?? ((message) => console.log(`cleanup: ${message}`));
  let said = '';
  return (projectId) => {
    const { config, problems } = loadRegistryConfig(options.home, options.sharedConfigPath);
    const now = problems.join('\n');
    if (now && now !== said) log(`nothing is cleaned until the config can be used: ${now}`);
    said = now;
    if (now) return 'off';
    const project = projectConfigFor(config, projectId, options.folder(projectId));
    return project.cleanOnClose ?? DEFAULT_CLEAN_ON_CLOSE;
  };
}

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

interface Scripts {
  inventory: string;
  execute: string;
}

const sweepSkill = (state: Snapshot) => Object.values(state.skills).find((s) => s.name === 'sweep');

/** The installed sweep skill's two scripts, or null when it isn't there or predates #277. */
function sweepScripts(state: Snapshot): Scripts | null {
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
async function sayIfBehind(
  options: Pick<CleanupOptions, 'dir' | 'carriedSource'>,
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
 * The worktrees to clean: tied to an issue the snapshot knows is closed, in a project that
 * hasn't turned cleanup off, with no open PR from its branch. Sweep decides the rest.
 */
export function candidates(
  state: Snapshot,
  mode: (projectId: string) => CleanOnClose,
): Candidate[] {
  const open = new Set(
    Object.values(state.pulls)
      .filter((p) => p.state === 'open')
      .map((p) => `${p.projectId}|${p.headRef}`),
  );
  const out: Candidate[] = [];
  for (const w of Object.values(state.worktrees)) {
    if (w.issueN == null || w.onDefault) continue;
    if (state.issues[issueKey(w.projectId, w.issueN)]?.state !== 'closed') continue;
    if (w.branch && open.has(`${w.projectId}|${w.branch}`)) continue;
    // Last, as it reads the config files.
    const m = mode(w.projectId);
    if (m === 'off') continue;
    out.push({ worktree: w, issueN: w.issueN, mode: m });
  }
  return out.sort((a, b) => a.worktree.path.localeCompare(b.worktree.path));
}

const branchKey = (b: Pick<IssueBranch, 'projectId' | 'branch'>) =>
  `branch|${b.projectId}|${b.branch}`;

/** What a pick is remembered by: its worktree's path, or its branch. */
const seenKey = (p: CleanupPick) =>
  p.branch ? branchKey({ projectId: p.projectId, branch: p.branch }) : key(p.path);

/** Whether a pass was about branches and no worktree (#337). */
const onlyBranches = (picks: CleanupPick[]) => picks.length > 0 && picks.every((p) => p.branch);

/** Notes the branch of every worktree tied to an issue, for when the worktree is gone (#337). */
export function rememberBranches(state: Snapshot, known: Map<string, IssueBranch>): void {
  for (const w of Object.values(state.worktrees)) {
    if (w.issueN == null || w.onDefault || !w.branch) continue;
    const b = { projectId: w.projectId, branch: w.branch, issueN: w.issueN, path: w.path };
    known.set(branchKey(b), b);
  }
}

/**
 * The remembered branches to ask Sweep about: their worktree is gone, their issue is closed, no
 * open PR is from or into them, and their project lets a cleanup take whole worktrees.
 */
export function branchCandidates(
  state: Snapshot,
  mode: (projectId: string) => CleanOnClose,
  known: ReadonlyMap<string, IssueBranch>,
): IssueBranch[] {
  const held = new Set<string>();
  for (const w of Object.values(state.worktrees))
    if (w.branch) held.add(branchKey({ projectId: w.projectId, branch: w.branch }));
  for (const p of Object.values(state.pulls)) {
    if (p.state !== 'open') continue;
    held.add(branchKey({ projectId: p.projectId, branch: p.headRef }));
    held.add(branchKey({ projectId: p.projectId, branch: p.baseRef }));
  }
  return [...known]
    .filter(
      ([k, b]) =>
        !held.has(k) &&
        state.projects[b.projectId] !== undefined &&
        state.issues[issueKey(b.projectId, b.issueN)]?.state === 'closed' &&
        // Last, as it reads the config files.
        mode(b.projectId) === 'worktrees',
    )
    .map(([, b]) => b)
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** A branch's items in a plan of the branches asked about: this clone's, and origin's. */
const branchItems = (
  plan: Pick<SweepPlan, 'items'>,
  b: Pick<IssueBranch, 'projectId' | 'branch'>,
): SweepItem[] =>
  plan.items.filter(
    (i) =>
      i.kind === 'branch' &&
      i.evidence.branch === b.branch &&
      i.repo?.toLowerCase() === b.projectId.toLowerCase(),
  );

/**
 * What to take of a branch: whichever of its two places Sweep calls safe. Null when the plan has
 * neither, so there is nothing left to take.
 */
export function pickBranch(plan: Pick<SweepPlan, 'items'>, b: IssueBranch): CleanupPick | null {
  const items = branchItems(plan, b);
  if (items.length === 0) return null;
  const safe = items.filter((i) => i.verdict === 'safe' && !i.action.manual);
  const why = safe[0] ?? items.find((i) => i.verdict === 'review') ?? items[0]!;
  return {
    path: b.path,
    label: b.branch,
    projectId: b.projectId,
    issueN: b.issueN,
    mode: 'worktrees',
    branch: b.branch,
    took: safe.length ? 'branch' : null,
    verdict: why.verdict,
    reason: why.reason,
    sizeBytes: null,
  };
}

/** The worktree an item belongs to: its own path, or a target/'s worktree. */
function worktreeOf(i: SweepItem): string | null {
  if (i.kind === 'worktree') return i.path;
  if (i.kind === 'worktree-target')
    return typeof i.evidence.worktreePath === 'string' ? i.evidence.worktreePath : null;
  return null;
}

/**
 * What to take from each candidate's worktree, by Sweep's verdicts alone: the worktree if it's
 * safe and the project allows it, else every `target/` in it that's safe (#349), else nothing,
 * with the reason the plan gave for keeping it.
 */
export function pick(plan: Pick<SweepPlan, 'items'>, due: Candidate[]): CleanupPick[] {
  return due.map((c) => {
    const at = key(c.worktree.path);
    const wt = plan.items.find((i) => i.kind === 'worktree' && key(i.path) === at);
    const targets = targetsIn(plan, at);
    const safe = targets.filter(isSafe);
    const base = {
      path: c.worktree.path,
      label: wt?.label ?? c.worktree.path.split(/[\\/]/).pop() ?? c.worktree.path,
      projectId: c.worktree.projectId,
      issueN: c.issueN,
      mode: c.mode,
    };
    if (!wt)
      return {
        ...base,
        took: null,
        verdict: null,
        reason: "Sweep's inventory didn't list it.",
        sizeBytes: null,
      };
    if (c.mode === 'worktrees' && wt.verdict === 'safe' && !wt.action.manual)
      return {
        ...base,
        took: 'worktree',
        verdict: 'safe',
        reason: wt.reason,
        sizeBytes: (wt.sizeBytes ?? 0) + (num(wt.evidence.targetBytes) ?? 0),
      };
    if (safe.length)
      return {
        ...base,
        took: 'target',
        verdict: 'safe',
        reason: safe[0]!.reason,
        sizeBytes: safe.some((i) => i.sizeBytes != null)
          ? safe.reduce((n, i) => n + (i.sizeBytes ?? 0), 0)
          : null,
      };
    // Held back: the target/'s reason when it has one (it's what would have gone), else the worktree's.
    const why = targets[0] ?? wt;
    const reason =
      !targets.length && wt.verdict === 'safe'
        ? 'It has no target/ to clean, and its project keeps the worktree.'
        : why.reason;
    return { ...base, took: null, verdict: why.verdict, reason, sizeBytes: null };
  });
}

/** Every `target/` item of the worktree at `at`, a `key` (#349). */
const targetsIn = (plan: Pick<SweepPlan, 'items'>, at: string): SweepItem[] =>
  plan.items.filter((i) => i.kind === 'worktree-target' && key(worktreeOf(i) ?? '') === at);

const isSafe = (i: SweepItem) => i.verdict === 'safe' && !i.action.manual;

/**
 * The plan items a pick hands to the executor. Only safe ones: it takes a `target/` at review
 * when it's named by id (#321), and nobody said yes to that here.
 */
function itemIds(plan: Pick<SweepPlan, 'items'>, p: CleanupPick): string[] {
  const at = key(p.path);
  if (p.took === 'branch')
    return branchItems(plan, { projectId: p.projectId, branch: p.branch ?? '' })
      .filter((i) => i.verdict === 'safe' && !i.action.manual)
      .map((i) => i.id);
  if (p.took === 'worktree')
    return plan.items.filter((i) => i.kind === 'worktree' && key(i.path) === at).map((i) => i.id);
  if (p.took === 'target')
    return targetsIn(plan, at)
      .filter(isSafe)
      .map((i) => i.id);
  return [];
}

export const idsFor = (plan: Pick<SweepPlan, 'items'>, picks: CleanupPick[]): string[] =>
  picks.flatMap((p) => itemIds(plan, p));

function whyLines(picks: CleanupPick[]): string[] {
  const issues = [...new Set(picks.map((p) => `#${p.issueN}`))].join(', ');
  return [
    `Signal ran this sweep itself (#277): ${issues} closed, with no PR still open from its branch.`,
    "Only the closed issues' worktrees were looked at, and only what Sweep's plan called safe was handed to its executor.",
  ];
}

const num = (v: unknown) => (typeof v === 'number' ? v : null);
