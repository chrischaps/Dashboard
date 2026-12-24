import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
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
import type { Collector } from '../collectors/collector.js';
import type { Runs } from '../actions/runs.js';
import { loadRegistryConfig, projectConfigFor } from '../registry/config.js';
import { key } from '../registry/scan.js';
import type { RunResult } from '../run.js';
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
  /** The Vault folder for the note, or null when there isn't one. */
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
 *   commit merged, no claim, session, process or lock), else its `target/` when that is safe.
 * - `targets`: only the `target/`, which the inventory is asked to list on its own.
 *
 * Whatever Sweep holds back is named, with Sweep's reason, in the run's result and the Stream,
 * and looked at again after `retryMs`: a session the retirer stops, say, frees its worktree. A
 * run that removed anything leaves a note in the Vault, as a sweep from the panel does.
 */
export function cleanupOnClose(options: CleanupOptions): Collector {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message) => console.log(`cleanup: ${message}`));
  const retryMs = options.retryMs ?? RETRY_MS;
  return {
    name: 'cleanup',
    start(ctx) {
      /** When each worktree was last looked at, and what Sweep said, by path key. */
      const seen = new Map<string, { at: number; said: string; finished: boolean }>();
      let busy = false;

      const tick = async () => {
        if (busy) return;
        busy = true;
        try {
          const state = ctx.snapshot();
          const due = candidates(state, options.mode).filter((c) => {
            const s = seen.get(key(c.worktree.path));
            return !s || (!s.finished && now().getTime() - s.at >= retryMs);
          });
          if (due.length === 0) return;
          const script = sweepScripts(state);
          if (!script) {
            log('no sweep skill is installed, so nothing is cleaned on close');
            for (const c of due)
              seen.set(key(c.worktree.path), { at: now().getTime(), said: '', finished: false });
            return;
          }
          await clean(due, script, seen);
        } catch (err) {
          log(`failed: ${(err as Error).message}`);
        } finally {
          busy = false;
        }
      };

      const clean = async (
        asked: Candidate[],
        scripts: { inventory: string; execute: string },
        seen: Map<string, { at: number; said: string; finished: boolean }>,
      ) => {
        await mkdir(options.dir, { recursive: true });
        const stamp = `cleanup-${now().getTime()}`;
        const files = {
          plan: join(options.dir, `${stamp}.plan.json`),
          targetsFor: join(options.dir, `${stamp}.targets.txt`),
          ids: join(options.dir, `${stamp}.ids.txt`),
          report: join(options.dir, `${stamp}.report.json`),
          progress: join(options.dir, `${stamp}.progress.json`),
        };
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
        ];
        log(`#${asked.map((c) => c.issueN).join(', #')} closed: taking an inventory`);
        // Looked at now, whatever happens next: an inventory that fails waits `retryMs` too,
        // rather than running every minute.
        for (const c of asked) {
          const k = key(c.worktree.path);
          seen.set(k, { at: now().getTime(), said: seen.get(k)?.said ?? '', finished: false });
        }
        const inv = await options.powershell(inventoryArgs);
        let plan: SweepPlan;
        try {
          plan = await readSweepPlan(files.plan);
        } catch {
          const said = (inv.stderr || inv.stdout).trim();
          const stale = /TargetsForFile|SkipClaudeData/.test(said)
            ? ' The installed sweep skill is older than signald: sync ~/.claude/skills/sweep from skills/sweep.'
            : '';
          throw new Error(
            `inventory.ps1 wrote no plan (exit ${inv.exitCode}).${stale} ${said.slice(-500)}`,
          );
        }
        if (sweepPlanHash(plan.items) !== plan.planHash)
          throw new Error("the inventory's plan doesn't hash to the hash it carries");

        // The inventory takes minutes, and a project turned off or limited meanwhile is off or
        // limited now (#324). It's looked at afresh on the next tick, under what it says then.
        const due = asked.filter((c) => {
          if (options.mode(c.worktree.projectId) === c.mode) return true;
          seen.delete(key(c.worktree.path));
          return false;
        });
        if (due.length === 0) return;

        const picks = pick(plan, due);
        const at = now().getTime();
        const changed: CleanupPick[] = [];
        for (const p of picks) {
          const k = key(p.path);
          const said = `${p.took ?? 'kept'}|${p.reason}`;
          if (seen.get(k)?.said !== said) changed.push(p);
          seen.set(k, { at, said, finished: p.took !== null });
        }
        const ids = idsFor(plan, picks);
        // Held back for the same reason as last time: nothing new to say.
        if (ids.length === 0 && changed.length === 0) return;

        const single = <T>(values: T[]) => (new Set(values).size === 1 ? values[0]! : null);
        const where = {
          projectId: single(picks.map((p) => p.projectId)),
          issueN: single(picks.map((p) => p.issueN)),
        };
        const skill = Object.values(ctx.snapshot().skills).find((s) => s.name === 'sweep');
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
              if (p) seen.set(key(p.path), { at, said: `skipped|${r.reason}`, finished: false });
            }
          options.runs.finish(
            run.id,
            'done',
            await concludeCleanup({ vaultDir: options.vaultDir, now }, run.id, plan, picks, report),
          );
          log(
            `freed ${Math.round(Math.max(0, report.freedBytes) / 1024 ** 2)} MB: ` +
              report.results.map((r) => `${r.label ?? r.id} ${r.outcome}`).join(', '),
          );
        } catch (e) {
          for (const p of picks)
            if (p.took) seen.set(key(p.path), { at, said: 'failed', finished: false });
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
 * and a note in the Vault when anything went. Also how a restart finishes a cleanup whose report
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
    items: plan.items.filter((i) => mine.has(key(worktreeOf(i) ?? ''))),
  });
  const executed: SweepExecuted = { planRunId: runId, report, kept, note: null };
  const dir = deps.vaultDir();
  if (!dir) executed.noteError = 'there is no Vault folder to write the note to';
  else if (report.results.some((r) => r.outcome === 'done')) {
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

/** The installed sweep skill's two scripts, or null when it isn't there or predates #277. */
function sweepScripts(state: Snapshot): { inventory: string; execute: string } | null {
  const skill = Object.values(state.skills).find((s) => s.name === 'sweep');
  if (!skill) return null;
  const dir = join(dirname(skill.path), 'scripts');
  const inventory = join(dir, 'inventory.ps1');
  const execute = join(dir, 'execute.ps1');
  return existsSync(inventory) && existsSync(execute) ? { inventory, execute } : null;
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

/** The worktree an item belongs to: its own path, or a target/'s worktree. */
function worktreeOf(i: SweepItem): string | null {
  if (i.kind === 'worktree') return i.path;
  if (i.kind === 'worktree-target')
    return typeof i.evidence.worktreePath === 'string' ? i.evidence.worktreePath : null;
  return null;
}

/**
 * What to take from each candidate's worktree, by Sweep's verdicts alone: the worktree if it's
 * safe and the project allows it, else its `target/` if that's safe, else nothing, with the
 * reason the plan gave for keeping it.
 */
export function pick(plan: Pick<SweepPlan, 'items'>, due: Candidate[]): CleanupPick[] {
  return due.map((c) => {
    const at = key(c.worktree.path);
    const wt = plan.items.find((i) => i.kind === 'worktree' && key(i.path) === at);
    const tg = plan.items.find(
      (i) => i.kind === 'worktree-target' && key(worktreeOf(i) ?? '') === at,
    );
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
    if (tg?.verdict === 'safe' && !tg.action.manual)
      return {
        ...base,
        took: 'target',
        verdict: 'safe',
        reason: tg.reason,
        sizeBytes: tg.sizeBytes ?? null,
      };
    // Held back: the target/'s reason when it has one (it's what would have gone), else the worktree's.
    const why = tg ?? wt;
    const reason =
      !tg && wt.verdict === 'safe'
        ? 'It has no target/ to clean, and its project keeps the worktree.'
        : why.reason;
    return { ...base, took: null, verdict: why.verdict, reason, sizeBytes: null };
  });
}

/** The plan items a pick hands to the executor. */
function itemIds(plan: Pick<SweepPlan, 'items'>, p: CleanupPick): string[] {
  const at = key(p.path);
  if (p.took === 'worktree')
    return plan.items.filter((i) => i.kind === 'worktree' && key(i.path) === at).map((i) => i.id);
  if (p.took === 'target')
    return plan.items
      .filter((i) => i.kind === 'worktree-target' && key(worktreeOf(i) ?? '') === at)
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
