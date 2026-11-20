import { randomUUID } from 'node:crypto';
import { isRunLive, type Run, type RunKind, type RunStatus, type RunTarget } from '@signal/shared';
import type { Store } from '../store/store.js';
import type { RunProcesses } from './run-processes.js';

/**
 * The `run` rows M4 writes (DESIGN.md §7, #24's seam). Every launch (#22), skill run (#26) and
 * session action (#23) is a run: created here, moved along here, and each change published as
 * one `run.updated`, which lands in SQLite, the Stream and every client's `state.runs` at once.
 * Nothing else writes the `run` table.
 */
export interface Runs {
  /** A new run, `queued` unless `status` says otherwise (`blocked` for an epic's, #165). */
  create(start: RunStart): Run;
  /** Changes what's given and republishes the row. Throws for an unknown id. */
  update(id: string, change: RunChange): Run;
  /** Ends a run: `done`, `failed` or `stopped`, with its result, and stamps `endedAt`. */
  finish(
    id: string,
    status: Exclude<RunStatus, 'blocked' | 'queued' | 'running' | 'paused'>,
    result?: unknown,
  ): Run;
  get(id: string): Run | null;
}

export interface RunStart {
  kind: RunKind;
  /** The argv after the binary, as it was (or will be) spawned. */
  args: readonly string[];
  status?: RunStatus;
  target?: RunTarget | null;
  projectId?: string | null;
  issueN?: number | null;
  skillId?: string | null;
  sessionId?: string | null;
  url?: string | null;
  /** What it carries from the start: a queued launch's place in the queue (#132). */
  result?: unknown;
}

/** `startedAt` moves once, when a queued launch finally starts (#132). */
export type RunChange = Partial<
  Pick<Run, 'status' | 'sessionId' | 'url' | 'result' | 'endedAt' | 'args' | 'target' | 'startedAt'>
>;

export function runsOf(store: Store, now: () => Date = () => new Date()): Runs {
  const publish = (run: Run) => {
    store.publish({ kind: 'run.updated', run });
    return run;
  };
  const must = (id: string) => {
    const run = store.run(id);
    if (!run) throw new Error(`no run ${id}`);
    return run;
  };
  return {
    create: (s) =>
      publish({
        id: randomUUID(),
        kind: s.kind,
        args: [...s.args],
        status: s.status ?? 'queued',
        startedAt: now().toISOString(),
        endedAt: null,
        sessionId: s.sessionId ?? null,
        result: s.result ?? null,
        target: s.target ?? null,
        url: s.url ?? null,
        projectId: s.projectId ?? null,
        issueN: s.issueN ?? null,
        skillId: s.skillId ?? null,
      }),
    update: (id, change) => publish({ ...must(id), ...change }),
    finish: (id, status, result) =>
      publish({
        ...must(id),
        status,
        endedAt: now().toISOString(),
        ...(result !== undefined ? { result } : {}),
      }),
    get: (id) => store.run(id),
  };
}

/** What a skill run's error says when signald stopped or restarted under it (#113). */
export const RESTARTED_ERROR = 'signald restarted while this ran, which ended it; run it again';

/**
 * Ends the skill runs a signald leaves live (#113): at startup, those the last one left, and at
 * a clean stop, its own. A skill run is this daemon's `claude -p` child; left `running`, it
 * would hold the skill forever, since a click reattaches to it and the route refuses a second
 * run (#98). Each is marked failed first, so the route's own ending of it (claude exiting as we
 * kill it) can't overwrite why, and then its whole process tree is killed (#305): claude, and
 * what claude started, which outlives it (an inventory ran on for 18 minutes beside its retry).
 * Then every process still on record is ended, live run or not. Launches and session actions
 * aren't touched: a `--bg` session carries on without us. Returns the ids it marked failed.
 */
export async function endOrphanedSkillRuns(
  store: Store,
  runs: Runs,
  processes?: RunProcesses,
): Promise<string[]> {
  const orphans = Object.values(store.snapshot().runs).filter(
    (r) => r.kind === 'skill' && isRunLive(r),
  );
  for (const r of orphans) runs.finish(r.id, 'failed', { error: RESTARTED_ERROR });
  await processes?.endAll();
  return orphans.map((r) => r.id);
}
