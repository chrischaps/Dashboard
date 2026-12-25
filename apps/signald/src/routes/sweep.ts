import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  SWEEP_EXECUTES,
  asSweepPlan,
  sweepKept,
  sweepRuns,
  sweepRunsByYes,
  type SweepExecuteRequest,
  type SweepExecuteStarted,
  type SweepExecuted,
  type SweepPlan,
  type SweepReport,
} from '@signal/shared';
import type { Runs } from '../actions/runs.js';
import type { RunResult } from '../run.js';
import { sweepPlanHash } from '../sweep/hash.js';
import { SWEEPERS, staleSkillHint, type SweepLock } from '../sweep/installed.js';
import { sweepNote, writeSweepNote } from '../sweep/note.js';
import { withProgress, type ProgressSink } from '../sweep/progress.js';
import { readSweepReport } from '../sweep/report.js';
import type { RouteModule } from './index.js';

/** How a sweep runs its executor and where it writes its note. */
export interface SweepDeps {
  /** `powershell.exe` with an argument array, never a shell. Tests pass a fake. */
  powershell: (args: readonly string[]) => Promise<RunResult>;
  /** The Vault folder, or null when none is set. One that's gone gets no note, and the run says so. */
  vaultDir: () => string | null;
  now?: () => Date;
  /** How often to read the executor's progress file (#303); tests make it quick. */
  progressEveryMs?: number;
  /** Shared with signald's own sweeps, cleanup on close and making room (#363). */
  lock: SweepLock;
}

/**
 * Sweep's execution (#29, DESIGN.md §5 and §9).
 *
 *   POST /api/sweep/execute   `SweepExecuteRequest` → 202 `SweepExecuteStarted`. Token required.
 *
 * Only a plan by its hash. The request names a finished `sweep` run and the hash the panel
 * showed; signald takes the plan from that run, never from the request, and recomputes the hash
 * from its items. A plan whose items don't hash to what it says (a verdict changed by a model
 * retyping it, say) is refused, and so is any id that isn't a safe item Sweep runs itself, or
 * review build output (a target/ or cargo cache, #321), which runs only when named like this.
 *
 * Then `execute.ps1` from the skill's own folder, with the plan, the hash and the ids in files:
 * it checks the hash again, re-derives every item's verdict from live state (claims, sessions,
 * git status, unmerged commits, HEAD) and drops whatever changed, before `git worktree remove`,
 * `claude stop` or deleting a cache. While it runs, the progress it writes (#303) reaches the
 * panel as `progress` events: N of M, bytes freed, the item in hand. Its report becomes the
 * run's result, `SweepExecuted`, and a note in the Vault, which the Stream shows as
 * `note.added`.
 *
 * One sweep at a time, signald's own included (#363): a sweep holds the lock they share until its
 * run has ended, and one asked for while the lock is taken is refused with who has it. A dry run
 * takes it too, since what it would list is moving under it otherwise.
 */
export const sweepRoutes: RouteModule = (api, { config, store, actions, sweep }) => {
  let running: string | null = null;

  api.post('/sweep/execute', async (c) => {
    let body: SweepExecuteRequest;
    try {
      body = await c.req.json<SweepExecuteRequest>();
    } catch {
      return c.json({ error: 'the body is not JSON' }, 400);
    }
    if (typeof body?.runId !== 'string' || typeof body.planHash !== 'string')
      return c.json({ error: 'runId and planHash are required' }, 400);
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0 || !ids.every((i) => typeof i === 'string'))
      return c.json({ error: 'ids must name at least one item' }, 400);
    if (new Set(ids).size !== ids.length) return c.json({ error: 'ids repeat an item' }, 400);

    const planRun = store.run(body.runId);
    if (!planRun) return c.json({ error: 'no such run' }, 404);
    const skill = planRun.skillId ? store.snapshot().skills[planRun.skillId] : undefined;
    if (planRun.kind !== 'skill' || !skill || skill.name !== 'sweep')
      return c.json({ error: 'that run is not a sweep' }, 400);
    const plan = asSweepPlan(planRun.result);
    if (planRun.status !== 'done' || !plan)
      return c.json({ error: 'that run has no finished plan' }, 409);

    const recomputed = sweepPlanHash(plan.items);
    if (recomputed !== plan.planHash)
      return c.json(
        { error: `the plan's items hash to ${recomputed}, not the ${plan.planHash} it says` },
        409,
      );
    if (body.planHash !== plan.planHash)
      return c.json({ error: 'that is not the hash of the plan this run holds' }, 409);

    const byId = new Map(plan.items.map((i) => [i.id, i]));
    for (const id of ids) {
      const item = byId.get(id);
      if (!item) return c.json({ error: `the plan has no item ${id}` }, 400);
      if (!(sweepRuns(item) && SWEEP_EXECUTES.includes(item.kind)) && !sweepRunsByYes(item))
        return c.json(
          {
            error: `${item.label} is ${item.verdict}${item.action.manual ? ', by hand' : ''}; Sweep runs only safe items itself, and build output held at review`,
          },
          400,
        );
    }

    const script = join(dirname(skill.path), 'scripts', 'execute.ps1');
    if (!existsSync(script))
      return c.json(
        { error: `the sweep skill at ${dirname(skill.path)} has no scripts/execute.ps1` },
        409,
      );
    // Before the first await, so two requests can't both find it free.
    const unlock = sweep.lock.take('panel');
    if (!unlock) {
      const by = SWEEPERS[sweep.lock.heldBy()!];
      const error = `a sweep is already running: ${by}. Try again when it has finished`;
      return c.json({ error, ...(running ? { runId: running } : {}) }, 409);
    }

    try {
      const dir = join(config.home, 'sweep');
      const stem = plan.planHash.slice('sha256:'.length, 'sha256:'.length + 16);
      const files = {
        plan: join(dir, `${stem}.plan.json`),
        ids: join(dir, `${stem}.ids.txt`),
        report: join(dir, `${stem}-${Date.now()}.report.json`),
        progress: join(dir, `${stem}-${Date.now()}.progress.json`),
      };
      await mkdir(dir, { recursive: true });
      await writeFile(files.plan, JSON.stringify(plan), 'utf8');
      await writeFile(files.ids, ids.join('\n'), 'utf8');

      const args = [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        script,
        '-Plan',
        files.plan,
        '-PlanHash',
        plan.planHash,
        '-IdsFile',
        files.ids,
        '-Report',
        files.report,
        // #303. An installed executor from before it refuses the flag (its [Parameter()] makes it
        // an advanced script, and those reject names they don't declare): see `staleSkillHint`.
        '-Progress',
        files.progress,
        ...(body.dryRun ? ['-DryRun'] : []),
      ];
      const run = actions.runs.create({
        kind: 'action',
        args,
        status: 'running',
        skillId: skill.id,
        // Whose plan it is, for a restart that has to finish this run from its files (#327).
        result: { planRunId: planRun.id },
      });
      running = run.id;
      void execute(
        {
          ...sweep,
          runs: actions.runs,
          progress: (p) => store.reportProgress(run.id, p),
          progressPath: files.progress,
        },
        run.id,
        planRun.id,
        plan,
        args,
        files.report,
        !!body.dryRun,
      ).finally(() => {
        running = null;
        unlock();
      });
      return c.json<SweepExecuteStarted>({ run }, 202);
    } catch (e) {
      // It never started: `execute` itself doesn't throw.
      unlock();
      throw e;
    }
  });
};

/**
 * Runs the executor and ends the run with its report. Never throws: every end is a run update.
 * While it runs, what it writes to `progressPath` goes to `progress` (#303).
 */
export async function execute(
  deps: SweepDeps & { runs: Runs; progress: ProgressSink; progressPath: string },
  id: string,
  planRunId: string,
  plan: SweepPlan,
  args: string[],
  reportPath: string,
  dryRun: boolean,
): Promise<void> {
  const { runs } = deps;
  try {
    const out = await withProgress(
      deps.progressPath,
      deps.progress,
      () => deps.powershell(args),
      deps.progressEveryMs,
    );
    let report: SweepReport;
    try {
      report = await readSweepReport(reportPath);
    } catch {
      const said = (out.stderr || out.stdout).trim();
      const stale = staleSkillHint(said);
      runs.finish(id, 'failed', {
        error:
          `execute.ps1 wrote no report (exit ${out.exitCode}).${stale} ${said.slice(-1500)}`.trim(),
      });
      return;
    }
    runs.finish(id, 'done', await concludeSweep(deps, planRunId, plan, report, dryRun));
  } catch (e) {
    runs.finish(id, 'failed', { error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * A sweep's result from its executor's report: what the plan kept, and the note in the Vault
 * (none on a dry run). Also how a restart finishes a sweep whose report outlived signald (#327).
 */
export async function concludeSweep(
  deps: Pick<SweepDeps, 'vaultDir' | 'now'>,
  planRunId: string,
  plan: SweepPlan,
  report: SweepReport,
  dryRun: boolean,
): Promise<SweepExecuted> {
  const kept = sweepKept(plan, new Set(report.results.map((r) => r.id)));
  const result: SweepExecuted = { planRunId, report, kept, note: null };
  if (dryRun) return result;
  const dir = deps.vaultDir();
  // No Vault is kept: no note, and nothing missing. One that's gone is worth saying.
  if (dir === null) return result;
  if (!existsSync(dir)) return { ...result, noteError: `there is no Vault folder at ${dir}` };
  try {
    const note = sweepNote({ plan, report, kept, date: deps.now?.() ?? new Date() });
    const path = await writeSweepNote(dir, note);
    const slashed = path.replace(/\\/g, '/');
    result.note = {
      title: note.title,
      path: slashed,
      obsidian: `obsidian://open?path=${encodeURIComponent(slashed)}`,
    };
  } catch (e) {
    result.noteError = e instanceof Error ? e.message : String(e);
  }
  return result;
}
