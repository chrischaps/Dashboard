import { join } from 'node:path';
import {
  LINK_GRACE_MS,
  epicOf,
  queuedPlace,
  runsHere,
  type Run,
  type Snapshot,
} from '@signal/shared';
import type { Collector } from '../collectors/collector.js';
import { parseAgents, projectFor } from '../collectors/sessions.js';
import type { Claude } from './claude.js';
import type { Runs } from './runs.js';

export interface ReconcileOptions {
  claude: Claude;
  runs: Runs;
  /** Settles once every collector has made its first pass; nothing is judged before it. */
  ready: Promise<void>;
  /** How often to look for a run whose session isn't listed, start to start. */
  intervalMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/** What a launch's error says when signald stopped while claude was starting it. */
export const CUT_OFF_ERROR =
  'signald restarted while this was starting, and claude lists no session of it; launch it again';

/**
 * Agent runs and `claude agents`, brought back together (#327). A run follows its session by
 * events: `link` ties the two, `finishEndedRuns` ends the one with the other. An event that
 * never came (signald was down, or the session ended before the collector ever listed it) was
 * never made up, so the run stayed `running` for ever, and a launch cut off while starting
 * stayed `queued` with no place in the queue.
 *
 * Once the collectors have looked, and each minute after, this finds the runs here whose session
 * the sessions collector doesn't list. Only when there are any does it ask `claude agents --json
 * --all`, and by that answer each is linked to its session, ended, or left. So a run ends only
 * when two reads agree its session is gone, and only LINK_GRACE_MS after it (re)started, which
 * is longer than a link or a resume takes to show. A read that failed says nothing, and ends
 * nothing: the next minute asks again. Paused, blocked and queued runs wait on purpose, and
 * cloud and laptop sessions aren't in this machine's list, so none of those is touched.
 */
export function runReconciler(options: ReconcileOptions): Collector {
  const log = options.log ?? ((message) => console.log(`reconcile: ${message}`));
  return {
    name: 'reconcile',
    start(ctx) {
      // Taken before this signald can launch anything: a launch of its own that is starting has
      // code waiting on claude's answer, and is left to it.
      const cutOff = new Set(
        Object.values(ctx.snapshot().runs)
          .filter(isStarting)
          .map((r) => r.id),
      );
      let busy = false;
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;
      const tick = async () => {
        if (busy) return;
        busy = true;
        try {
          await reconcileRuns({
            claude: options.claude,
            runs: options.runs,
            snapshot: ctx.snapshot,
            cutOff,
            now: options.now ?? Date.now,
            stopped: () => stopped,
            log,
          });
        } catch (err) {
          log(`failed: ${(err as Error).message}`);
        } finally {
          busy = false;
        }
      };
      // Not awaited: `ready` waits for every collector to start, this one included.
      void options.ready.then(() => {
        if (stopped) return;
        void tick();
        timer = setInterval(() => void tick(), options.intervalMs ?? 60_000);
      });
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },
  };
}

interface Pass extends Pick<ReconcileOptions, 'claude' | 'runs'> {
  snapshot: () => Snapshot;
  cutOff: ReadonlySet<string>;
  now: () => number;
  stopped: () => boolean;
  log: (message: string) => void;
}

/** One look. Reads `claude agents` only when some run's session isn't accounted for. */
async function reconcileRuns(p: Pass): Promise<void> {
  if (unaccounted(p.snapshot(), p.cutOff).length === 0) return;
  const read = await p.claude(['agents', '--json', '--all']);
  if (p.stopped()) return;
  const listed = read.exitCode === 0 ? parseAgents(read.stdout) : null;
  if (!listed) {
    p.log("`claude agents --json --all` failed, so no run was ended; it's asked again");
    return;
  }
  // `parseAgents` keeps the sessions with a process, or about to have one.
  const alive = new Set(listed.map((s) => s.sessionId));
  const rows = (JSON.parse(read.stdout) as Row[]).filter((r) => typeof r?.sessionId === 'string');
  // The runs as they are now: one may have been linked, paused or ended while claude answered.
  for (const run of unaccounted(p.snapshot(), p.cutOff)) settle(run, rows, alive, p);
}

/** One row of `claude agents --json --all`. Finished sessions have no pid; terminals no `id`. */
interface Row {
  id?: string;
  sessionId: string;
  name?: string;
  cwd?: string;
  startedAt?: number;
}

/** Taken off the queue, or never on it, with no answer from claude yet. */
const isStarting = (r: Run): boolean =>
  r.kind === 'agent' && runsHere(r.target) && r.status === 'queued' && !queuedPlace(r);

/** The runs here that say they have a session, or are getting one, which nothing lists. */
function unaccounted(state: Snapshot, cutOff: ReadonlySet<string>): Run[] {
  return Object.values(state.runs).filter((r) => {
    if (isStarting(r)) return cutOff.has(r.id);
    if (r.kind !== 'agent' || !runsHere(r.target) || r.status !== 'running') return false;
    return r.sessionId ? !state.sessions[r.sessionId] : shortIdOf(r) !== null;
  });
}

function settle(run: Run, rows: Row[], alive: ReadonlySet<string>, p: Pass): void {
  const state = p.snapshot();
  const what = `${run.projectId ?? 'a run'} ${run.issueN === null ? run.id.slice(0, 8) : `#${run.issueN}`}`;
  const settling = p.now() - Date.parse(run.startedAt) < LINK_GRACE_MS;
  const row = rowOf(run, rows, state);

  if (!row && run.status === 'queued') {
    // The claude the last signald started may still be on its way.
    if (settling) return;
    const epic = epicOf(run);
    p.runs.finish(run.id, 'failed', { error: CUT_OFF_ERROR, ...(epic === null ? {} : { epic }) });
    p.log(`${what} was cut off while starting, and has no session; its run ended failed`);
    return;
  }
  if (row && !run.sessionId) {
    p.runs.update(run.id, {
      status: 'running',
      sessionId: row.sessionId,
      ...(run.status === 'queued' ? { result: startedResult(run, row, state) } : {}),
    });
    p.log(`${what} is linked to its session, ${row.sessionId.slice(0, 8)}`);
  }
  if ((row && alive.has(row.sessionId)) || settling) return;
  // As its session's end would have ended it (`finishEndedRuns`), keeping what it ran as. When
  // the session really ended isn't known, so `endedAt` is now, and this says so.
  p.runs.finish(run.id, 'done', {
    ...(p.runs.get(run.id)!.result as object | null),
    missedEnd: { at: new Date(p.now()).toISOString(), session: row ? 'finished' : 'gone' },
  });
  p.log(`${what}'s session is ${row ? 'finished' : 'gone'}; its run ended`);
}

/** The run's session among the rows: by its uuid, by its 8-hex id, or as the launch it was. */
function rowOf(run: Run, rows: Row[], state: Snapshot): Row | undefined {
  // A session can be listed twice (opened in the desktop app); either row names it.
  if (run.sessionId) return rows.find((r) => r.sessionId === run.sessionId);
  const shortId = shortIdOf(run);
  if (shortId) return rows.find((r) => r.id === shortId || r.sessionId.startsWith(`${shortId}-`));
  return launched(run, rows, state);
}

/**
 * The session a cut-off launch started, though claude's answer never arrived: the first with the
 * launch's name to start after it, that no other run has. Its folder can only rule it out, not
 * in: a finished `--worktree` session is listed under the checkout, not its worktree.
 */
function launched(run: Run, rows: Row[], state: Snapshot): Row | undefined {
  const name = argAfter(run.args, '-n');
  const worktree = argAfter(run.args, '--worktree');
  const since = Date.parse(run.startedAt) - 1_000; // less a second for the clocks
  const others = Object.values(state.runs).filter((r) => r.id !== run.id);
  const taken = (r: Row) =>
    others.some((o) => o.sessionId === r.sessionId || (!!r.id && shortIdOf(o) === r.id));
  const elsewhere = (cwd: string) => {
    const project = projectFor(cwd, state);
    const folder = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/.exec(cwd)?.[1];
    return (
      (project !== null && project !== run.projectId) ||
      (!!worktree && !!folder && folder.toLowerCase() !== worktree.toLowerCase())
    );
  };
  return rows
    .filter((r) => !!r.id && !!name && r.name === name && (r.startedAt ?? 0) >= since)
    .filter((r) => !taken(r) && !elsewhere(r.cwd ?? ''))
    .sort((a, b) => a.startedAt! - b.startedAt!)[0];
}

/** What `launchBg` would have put on the run, had claude's answer reached it. */
function startedResult(run: Run, row: Row, state: Snapshot): Record<string, unknown> {
  const worktree = argAfter(run.args, '--worktree');
  const project = run.projectId ? state.projects[run.projectId] : undefined;
  const queuedAt = (run.result as { queuedAt?: string } | null)?.queuedAt;
  const epic = epicOf(run);
  return {
    shortId: row.id,
    ...(worktree && project
      ? { worktree: join(project.path, '.claude', 'worktrees', worktree) }
      : {}),
    ...(queuedAt ? { queuedAt } : {}),
    ...(epic === null ? {} : { epic }),
  };
}

const shortIdOf = (run: Run): string | null => {
  const id = (run.result as { shortId?: unknown } | null)?.shortId;
  return typeof id === 'string' ? id : null;
};

const argAfter = (args: readonly string[], flag: string): string | null => {
  const i = args.indexOf(flag);
  return i >= 0 ? (args[i + 1] ?? null) : null;
};
