import type { Session, Snapshot } from '@signal/shared';
import { DEFAULT_RETIRE_AFTER_MINUTES, issueKey } from '@signal/shared';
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
 * A project's `retireAfterMinutes` as the retirer uses it (#310): unset is the default for
 * every project, `"off"` is null, so its sessions are left alone.
 */
export function retireMinutes(setting: number | 'off' | undefined): number | null {
  if (setting === 'off') return null;
  return setting ?? DEFAULT_RETIRE_AFTER_MINUTES;
}

/**
 * The retirer: Sweep's session rule (skills/sweep, "idle and its issue is closed" is `safe`),
 * run by signald on its own, for every project that hasn't turned it off (#310). Each minute it
 * stops, with `claude stop`, a background session that has sat idle on a closed issue for the
 * project's `retireAfterMinutes`. Stopping keeps the worktree and the transcript; the session
 * can be resumed. Each stop is a run of kind `action`, so it shows in the Stream like one from
 * the Sessions tab.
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
          for (const { session, issueN, minutes } of due(state, idleSince, options.after, now())) {
            if (tried.has(session.sessionId)) continue;
            tried.add(session.sessionId);
            const result = await stop(session, issueN, minutes, options);
            log(
              `${result.ok ? 'stopped' : `couldn't stop (${result.message})`} ${session.name}: ` +
                `#${issueN} closed, idle ${minutes}m+`,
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
): { session: Session; issueN: number; minutes: number }[] {
  const out: { session: Session; issueN: number; minutes: number }[] = [];
  for (const session of Object.values(state.sessions)) {
    if (session.kind !== 'background' || session.status !== 'idle') continue;
    if (session.projectId == null) continue;
    const minutes = after(session.projectId);
    if (minutes == null) continue;
    const worktree = worktreeOf(session.cwd, state);
    const issueN = issueOf(session, worktree?.issueN ?? null, state);
    if (issueN == null) continue;
    if (state.issues[issueKey(session.projectId, issueN)]?.state !== 'closed') continue;
    const since = idleSince.get(session.sessionId);
    if (since == null || now - since < minutes * 60_000) continue;
    if ((worktree?.dirtyCount ?? 0) > 0) continue;
    out.push({ session, issueN, minutes });
  }
  return out.sort((a, b) => a.session.sessionId.localeCompare(b.session.sessionId));
}

/**
 * The issue a session works on: the `#N` in its name when the snapshot knows that issue, else
 * its worktree's (#310). A renamed session can carry another number, like "typed view pr
 * #1069", a PR's, while its worktree `signal-802-837f` still says #802.
 */
function issueOf(session: Session, fromWorktree: number | null, state: Snapshot): number | null {
  const named = session.issueN;
  if (named != null && state.issues[issueKey(session.projectId!, named)]) return named;
  return fromWorktree ?? named;
}

/** The deepest worktree that holds a folder, as `projectFor` finds a session's project. */
function worktreeOf(cwd: string, state: Snapshot) {
  const at = key(cwd);
  return Object.values(state.worktrees)
    .filter((w) => at === key(w.path) || at.startsWith(key(w.path) + '/'))
    .sort((a, b) => b.path.length - a.path.length)[0];
}

async function stop(
  session: Session,
  issueN: number,
  minutes: number,
  { claude, runs }: RetireOptions,
) {
  const args = claudeArgs('stop', session.sessionId.slice(0, 8));
  const started = performance.now();
  const record = runs.create({
    kind: 'action',
    args,
    status: 'running',
    sessionId: session.sessionId,
    projectId: session.projectId,
    issueN,
  });
  const out = await claude(args).catch((err: Error) => ({
    stdout: '',
    stderr: err.message,
    exitCode: -1,
  }));
  const result = outcome('stop', out, Math.round(performance.now() - started));
  runs.finish(record.id, result.ok ? 'done' : 'failed', {
    ...result,
    retired: `idle ${minutes}m on closed #${issueN}`,
  });
  return result;
}
