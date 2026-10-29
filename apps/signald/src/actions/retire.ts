import type { Session, Snapshot } from '@signal/shared';
import { issueKey } from '@signal/shared';
import type { Collector } from '../collectors/collector.js';
import { key } from '../registry/scan.js';
import { claudeArgs, outcome } from '../routes/sessions.js';
import type { Claude } from './claude.js';
import type { Runs } from './runs.js';

export interface RetireOptions {
  /**
   * How many minutes a project's background session may sit idle on a closed issue before it's
   * stopped; null leaves the project's sessions alone. `retireAfterMinutes` in the config.
   */
  after: (projectId: string) => number | null;
  claude: Claude;
  runs: Runs;
  /** How often to look, start to start. */
  intervalMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/**
 * The retirer: Sweep's session rule (skills/sweep, "idle and its issue is closed" is `safe`),
 * run by signald on its own, for the projects that opt in. Each minute it stops, with
 * `claude stop`, a background session that has sat idle on a closed issue for the project's
 * `retireAfterMinutes`. Stopping keeps the worktree and the transcript; the session can be
 * resumed. Each stop is a run of kind `action`, so it shows in the Stream like one from the
 * Sessions tab.
 *
 * It never touches an interactive session (that belongs to the Claude app: close it there), a
 * session whose worktree has uncommitted files (Sweep's `review`), or one whose issue the
 * snapshot doesn't know is closed. A stop that fails isn't tried again until signald restarts.
 */
export function retirer(options: RetireOptions): Collector {
  const now = options.now ?? Date.now;
  const log = options.log ?? ((message) => console.log(`retire: ${message}`));
  return {
    name: 'retire',
    start(ctx) {
      const idleSince = new Map<string, number>();
      const tried = new Set<string>();
      let busy = false;

      const tick = async () => {
        if (busy) return;
        busy = true;
        try {
          const state = ctx.snapshot();
          watchIdle(state, idleSince, now());
          for (const { session, minutes } of due(state, idleSince, options.after, now())) {
            if (tried.has(session.sessionId)) continue;
            tried.add(session.sessionId);
            const result = await stop(session, minutes, options);
            log(
              `${result.ok ? 'stopped' : `couldn't stop (${result.message})`} ${session.name}: ` +
                `#${session.issueN} closed, idle ${minutes}m+`,
            );
          }
        } catch (err) {
          log(`failed: ${(err as Error).message}`);
        } finally {
          busy = false;
        }
      };

      const interval = setInterval(() => void tick(), options.intervalMs ?? 60_000);
      void tick();
      return () => clearInterval(interval);
    },
  };
}

/**
 * Brings `idleSince` up to date: when each idle session was first seen idle by this daemon. A
 * session that moves loses its place, and one that's gone is forgotten. After a restart the
 * clocks start again, which only ever retires later.
 */
export function watchIdle(state: Snapshot, idleSince: Map<string, number>, now: number): void {
  for (const id of idleSince.keys()) {
    const s = state.sessions[id];
    if (!s || s.status !== 'idle') idleSince.delete(id);
  }
  for (const s of Object.values(state.sessions))
    if (s.status === 'idle' && !idleSince.has(s.sessionId)) idleSince.set(s.sessionId, now);
}

/** The sessions to stop now, by the rules in `retirer`'s comment. */
export function due(
  state: Snapshot,
  idleSince: ReadonlyMap<string, number>,
  after: RetireOptions['after'],
  now: number,
): { session: Session; minutes: number }[] {
  const out: { session: Session; minutes: number }[] = [];
  for (const session of Object.values(state.sessions)) {
    if (session.kind !== 'background' || session.status !== 'idle') continue;
    if (session.projectId == null || session.issueN == null) continue;
    const minutes = after(session.projectId);
    if (minutes == null) continue;
    const issue = state.issues[issueKey(session.projectId, session.issueN)];
    if (issue?.state !== 'closed') continue;
    const since = idleSince.get(session.sessionId);
    if (since == null || now - since < minutes * 60_000) continue;
    if ((worktreeOf(session.cwd, state)?.dirtyCount ?? 0) > 0) continue;
    out.push({ session, minutes });
  }
  return out.sort((a, b) => a.session.sessionId.localeCompare(b.session.sessionId));
}

/** The deepest worktree that holds a folder, as `projectFor` finds a session's project. */
function worktreeOf(cwd: string, state: Snapshot) {
  const at = key(cwd);
  return Object.values(state.worktrees)
    .filter((w) => at === key(w.path) || at.startsWith(key(w.path) + '/'))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

async function stop(session: Session, minutes: number, { claude, runs }: RetireOptions) {
  const args = claudeArgs('stop', session.sessionId.slice(0, 8));
  const started = performance.now();
  const record = runs.create({
    kind: 'action',
    args,
    status: 'running',
    sessionId: session.sessionId,
    projectId: session.projectId,
    issueN: session.issueN,
  });
  const out = await claude(args).catch((err: Error) => ({
    stdout: '',
    stderr: err.message,
    exitCode: -1,
  }));
  const result = outcome('stop', out, Math.round(performance.now() - started));
  runs.finish(record.id, result.ok ? 'done' : 'failed', {
    ...result,
    retired: `idle ${minutes}m on closed #${session.issueN}`,
  });
  return result;
}
