import { randomUUID } from 'node:crypto';
import type { Run, RunKind, RunStatus, RunTarget } from '@signal/shared';
import type { Store } from '../store/store.js';

/**
 * The `run` rows M4 writes (DESIGN.md §7, #24's seam). Every launch (#22), skill run (#26) and
 * session action (#23) is a run: created here, moved along here, and each change published as
 * one `run.updated`, which lands in SQLite, the Stream and every client's `state.runs` at once.
 * Nothing else writes the `run` table.
 */
export interface Runs {
  /** A new run, `queued` unless `status` says otherwise. */
  create(start: RunStart): Run;
  /** Changes what's given and republishes the row. Throws for an unknown id. */
  update(id: string, change: RunChange): Run;
  /** Ends a run: `done`, `failed` or `stopped`, with its result, and stamps `endedAt`. */
  finish(id: string, status: Exclude<RunStatus, 'queued' | 'running'>, result?: unknown): Run;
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
}

export type RunChange = Partial<
  Pick<Run, 'status' | 'sessionId' | 'url' | 'result' | 'endedAt' | 'args' | 'target'>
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
        result: null,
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
