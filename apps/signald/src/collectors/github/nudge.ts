import type { Patch, Session } from '@signal/shared';

/**
 * #269: what the nudger asks of the GitHub collector. `read` asks for one read out of turn and
 * says false when it won't happen: the repo isn't one it reads, or a pause (GitHub's limit, or
 * the reserve) holds. `pace` is how far the budget stretches every interval (#179).
 */
export interface NudgeTarget {
  read(projectId: string): boolean;
  pace(): number;
}

export interface NudgeOptions {
  /** The least time between two out-of-turn reads of one repo, before pacing stretches it. */
  gapMs?: number;
  /**
   * How long after a trigger one more read is still wanted. A push lands before `gh pr create`
   * does (14 s apart on Flint#245), so the read at the push can't see the PR; the one after can.
   * Shorter than the gap on purpose: a trigger just after a read is then covered by the next
   * gap-spaced read, instead of owing one more 20 s on (seen live: a session settled 1.4 s after
   * a push's read, and a 20 s linger bought a third read that found nothing).
   */
  lingerMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  log?: (message: string) => void;
}

export interface Nudger {
  /** This machine just changed `projectId`: read it soon, and once more a little later. */
  nudge(projectId: string, why: string): void;
  stop(): void;
}

interface RepoNudge {
  /** When it was last read out of turn. */
  lastRead: number;
  /** A trigger came after that read began, so a read is owed. */
  fresh: boolean;
  /** A read at or after this is still wanted, for what follows a trigger (a PR after a push). */
  wantUntil: number;
  /** The reasons gathered since the last read, for its log line. */
  why: Set<string>;
  timer: unknown;
}

/**
 * Reads a repo as soon as this machine changes it (#269), without spending the hour on it. Each
 * trigger owes a read now and one at least `lingerMs` later. Triggers that land while a read is owed fold
 * into it, and reads of one repo are at least `gapMs` apart (stretched by pacing), so a burst of
 * ten pushes in a minute costs a read every 20 s, not ten. When the collector says no (a pause,
 * the reserve, a repo it doesn't read) the owed reads are dropped: the scheduled poll after the
 * pause sees the change anyway, and Signal doesn't spend the agents' share catching up.
 */
export function githubNudger(target: NudgeTarget, options: NudgeOptions = {}): Nudger {
  const gapMs = options.gapMs ?? 20_000;
  const lingerMs = options.lingerMs ?? 15_000;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  const log = options.log ?? ((m) => console.log(`github: ${m}`));
  const repos = new Map<string, RepoNudge>();
  let stopped = false;

  const gap = (): number | null => {
    const p = target.pace();
    return Number.isFinite(p) ? gapMs * Math.max(1, p) : null;
  };

  const read = (id: string, s: RepoNudge) => {
    s.timer = undefined;
    const why = [...s.why].join(', ');
    if (!target.read(id)) {
      repos.delete(id);
      return;
    }
    log(`reading ${id} now (${why})`);
    s.lastRead = now();
    s.fresh = false;
    s.why.clear();
    pump(id, s);
  };

  /** Reads now, sets a timer for the next owed read, or forgets a repo that owes none. */
  const pump = (id: string, s: RepoNudge) => {
    if (stopped || s.timer !== undefined) return;
    if (!s.fresh && s.lastRead >= s.wantUntil) {
      repos.delete(id);
      return;
    }
    const spacing = gap();
    // Below the reserve: nothing out of turn until the budget is back.
    if (spacing === null) {
      repos.delete(id);
      return;
    }
    const at = now();
    const earliest = s.lastRead + spacing;
    const when = s.fresh ? Math.max(at, earliest) : Math.max(at, earliest, s.wantUntil);
    if (when <= at) read(id, s);
    else s.timer = setTimer(() => read(id, s), when - at);
  };

  return {
    nudge(projectId, why) {
      if (stopped) return;
      const at = now();
      const s = repos.get(projectId) ?? {
        lastRead: -Infinity,
        fresh: false,
        wantUntil: -Infinity,
        why: new Set<string>(),
        timer: undefined,
      };
      repos.set(projectId, s);
      s.fresh = true;
      s.wantUntil = Math.max(s.wantUntil, at + lingerMs);
      s.why.add(why);
      pump(projectId, s);
    },
    stop() {
      stopped = true;
      for (const s of repos.values()) if (s.timer !== undefined) clearTimer(s.timer);
      repos.clear();
    },
  };
}

/**
 * Calls `settled` when a session of a project stops working (#269): `working` to `idle`,
 * `waiting`, `done` or `failed`, or gone from the CLI while it worked. An agent that just pushed,
 * opened a PR or commented settles right after. `sessions` is what the store holds at the start,
 * so a session already working then counts when it stops.
 */
export function watchSettling(
  sessions: Record<string, Session>,
  subscribe: (listener: (patch: Patch) => void) => () => void,
  settled: (projectId: string, session: Session) => void,
): () => void {
  const last = new Map(Object.entries(sessions));
  return subscribe(({ event }) => {
    if (event.kind === 'session.status') {
      const before = last.get(event.session.sessionId);
      last.set(event.session.sessionId, event.session);
      const s = event.session;
      if (before?.status === 'working' && s.status !== 'working' && s.projectId)
        settled(s.projectId, s);
    } else if (event.kind === 'session.ended') {
      const before = last.get(event.sessionId);
      last.delete(event.sessionId);
      if (before?.status === 'working' && before.projectId) settled(before.projectId, before);
    }
  });
}
