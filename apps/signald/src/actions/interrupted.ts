import type { CleanupPick, RoomResult, Run } from '@signal/shared';
import { RequestRecords } from '../requests/record.js';
import { concludeSweep } from '../routes/sweep.js';
import type { Store } from '../store/store.js';
import { concludeCleanup } from '../sweep/cleanup.js';
import { readSweepPlan, readSweepReport } from '../sweep/report.js';
import { concludeRoom } from '../sweep/room.js';
import type { Runs } from './runs.js';

export interface InterruptedDeps {
  store: Store;
  runs: Runs;
  /** The Vault folder for a recovered sweep's note, or null when there isn't one. */
  vaultDir: () => string | null;
  now?: () => Date;
}

/** What an action's error says when signald stopped under it: a merge, a claim, a session verb. */
export const INTERRUPTED_ERROR =
  "signald restarted while this ran, so how it ended isn't known. It may have gone through: check before trying again";
export const INTERRUPTED_FILING = 'signald restarted while it was being filed';
export const INTERRUPTED_SWEEP =
  'signald restarted while this sweep ran. Its executor may have carried on, and left no report ' +
  "Signal can read, so what it removed isn't known. Run Sweep again for a fresh plan";
export const INTERRUPTED_DRY_RUN =
  'signald restarted during this dry run. Nothing was removed; run it again';

/**
 * Ends the `action` runs the last signald left live (#327), at startup, before anything new can
 * start. Each was a promise in that process, so nothing would ever finish it, and a live one
 * locks what it belongs to: the proposal's File button, the sweep's panel. They end `failed`,
 * saying so, with two that can say more:
 *
 * - a filing keeps how far it got, and its record is marked failed, so File the rest carries on;
 * - a sweep's executor is a process of its own that can outlive signald. If it wrote its report,
 *   the run ends as it would have, note in the Vault and all; if not, it says what isn't known.
 *
 * Never throws for one run's sake: signald has to start. Returns the runs as they ended.
 */
export async function endInterruptedActions(deps: InterruptedDeps): Promise<Run[]> {
  const live = deps.store.liveRuns().filter((r) => r.kind === 'action');
  const ended: Run[] = [];
  for (const run of live) {
    if (run.args.includes('-PlanHash')) ended.push(await endSweep(run, deps));
    else if (run.args[0] === 'request-work' && run.args[1] === 'file')
      ended.push(endFiling(run, deps));
    else ended.push(deps.runs.finish(run.id, 'failed', { error: INTERRUPTED_ERROR }));
  }
  return ended;
}

/** `[…, file, projectId, hash]`: the run's `RequestFiling` so far, with why it stopped. */
function endFiling(run: Run, { store, runs, now }: InterruptedDeps): Run {
  const records = new RequestRecords(store.db, now);
  const hash = run.args[3];
  const row = hash ? records.get(hash) : null;
  if (row?.status === 'filing' && row.runId === run.id)
    records.end(row.hash, 'failed', INTERRUPTED_FILING);
  return runs.finish(run.id, 'failed', { ...fields(run), error: INTERRUPTED_FILING });
}

async function endSweep(run: Run, deps: InterruptedDeps): Promise<Run> {
  const { runs, vaultDir } = deps;
  const now = deps.now ?? (() => new Date());
  const dryRun = run.args.includes('-DryRun');
  const { planRunId, cleanup, room } = fields(run) as {
    planRunId?: string;
    cleanup?: { picks: CleanupPick[] };
    room?: RoomResult['room'];
  };
  try {
    const report = await readSweepReport(argAfter(run.args, '-Report'));
    const plan = await readSweepPlan(argAfter(run.args, '-Plan'));
    if (report.planHash !== argAfter(run.args, '-PlanHash')) throw new Error('not its report');
    const result = cleanup
      ? await concludeCleanup({ vaultDir, now }, run.id, plan, cleanup.picks, report)
      : room
        ? await concludeRoom({ vaultDir, now }, run.id, plan, room, report)
        : await concludeSweep({ vaultDir, now }, planRunId ?? run.id, plan, report, dryRun);
    return runs.finish(run.id, 'done', result);
  } catch {
    // No report, half of one, or no plan to read it against.
    return runs.finish(run.id, 'failed', {
      ...(cleanup ? { cleanup } : {}),
      ...(room ? { room } : {}),
      error: dryRun ? INTERRUPTED_DRY_RUN : INTERRUPTED_SWEEP,
    });
  }
}

const fields = (run: Run): Record<string, unknown> =>
  run.result && typeof run.result === 'object' ? (run.result as Record<string, unknown>) : {};

const argAfter = (args: readonly string[], flag: string): string => {
  const i = args.indexOf(flag);
  return i >= 0 ? (args[i + 1] ?? '') : '';
};
