import type { SignalEvent, Snapshot, Worktree } from '@signal/shared';
import { inTime, run, TimedOut } from '../run.js';
import { key } from '../registry/scan.js';
import type { Collector, CollectorContext } from './collector.js';
import { DiskSizer, type Size } from './disk/sizer.js';

export interface WorktreesOptions {
  /** How often every worktree's unmerged count is recounted. */
  recountMs?: number;
  /** How often to look for worktrees the registry added, so a new one is counted at once. */
  syncMs?: number;
  /** The disk worker; main.ts shares one with the API so the Worktrees tab can ask for sizes. */
  sizer?: DiskSizer;
  log?: (message: string) => void;
}

export interface WorktreesCollector extends Collector {
  /**
   * Queues a size walk of each of the project's worktrees whose size isn't fresh (DESIGN.md
   * §10: the walk runs only when asked; the Worktrees tab asks when it opens). Returns how
   * many walks it queued; sizes arrive as `worktree.upserted` events.
   */
  requestSizes(projectId: string): number;
}

/** How many worktrees are counted at once. */
const PARALLEL = 4;

/** Read-only git, as in git/read.ts: no optional locks, and `TimedOut` past its limit (#331). */
const git = async (cwd: string, ...args: string[]) =>
  inTime(await run('git', ['--no-optional-locks', '-C', cwd, ...args]));

/**
 * Worktrees (#16): what the Worktrees tab adds to the registry's list. `unmergedCount` is the
 * commits on a worktree's HEAD that its project's default branch doesn't have, locally or on
 * origin; `sizeBytes` and `mtime` come from the disk worker, lazily. The dirty count stays the
 * git collector's (#6). Every update is the row from the store with its own fields changed,
 * published straight after reading the store, so it never undoes another collector's.
 */
export function worktreesCollector(options: WorktreesOptions = {}): WorktreesCollector {
  const log = options.log ?? ((message) => console.log(`worktrees: ${message}`));
  const sizer = options.sizer ?? new DiskSizer();
  let ctx: CollectorContext | null = null;

  return {
    name: 'worktrees',
    requestSizes(projectId) {
      if (!ctx) return 0;
      const state = ctx.snapshot();
      const all = Object.values(state.worktrees);
      let queued = 0;
      for (const w of all.filter((x) => x.projectId === projectId))
        if (sizer.measure(w.path, nestedIn(w.path, all))) queued++;
      return queued;
    },
    start(context) {
      ctx = context;
      const known = new Set<string>();
      let stopped = false;
      let counting: Promise<void> | null = null;

      const count = (paths?: Set<string>) => {
        // One pass at a time; a sync that lands mid-pass waits for the next one.
        if (counting) return counting;
        counting = recountUnmerged(context, paths, () => stopped, log).finally(
          () => (counting = null),
        );
        return counting;
      };

      const sync = () => {
        const fresh = new Set<string>();
        const now = Object.keys(context.snapshot().worktrees);
        for (const path of now) if (!known.has(path)) fresh.add(path);
        known.clear();
        for (const path of now) known.add(path);
        if (fresh.size > 0) void count(fresh);
      };

      const offSize = sizer.onSize((size) => {
        if (!stopped) publishSize(context, size);
      });

      const recount = async () => {
        const started = performance.now();
        await count();
        const n = Object.keys(context.snapshot().worktrees).length;
        if (!stopped && n > 0)
          log(
            `counted unmerged in ${n} worktrees in ${(performance.now() - started).toFixed(0)} ms`,
          );
      };

      sync();
      void recount();
      const syncTimer = setInterval(sync, options.syncMs ?? 5_000);
      const recountTimer = setInterval(() => void recount(), options.recountMs ?? 60_000);

      return async () => {
        stopped = true;
        ctx = null;
        clearInterval(syncTimer);
        clearInterval(recountTimer);
        offSize();
        await counting;
        await sizer.stop();
      };
    },
  };
}

/**
 * Recounts `paths` (every worktree when absent) and publishes the counts that changed. A count
 * that ran past its limit (#331) stays as it was. Once as many as run at a time have, git hangs
 * everywhere: the pass gives up rather than wait out a limit for each of 150 worktrees.
 */
async function recountUnmerged(
  ctx: CollectorContext,
  paths: Set<string> | undefined,
  stopped: () => boolean,
  log: (message: string) => void,
): Promise<void> {
  const state = ctx.snapshot();
  const bases = new Map<string, Promise<string[]>>();
  const baseOf = (projectId: string) => {
    if (!bases.has(projectId)) bases.set(projectId, defaultRefs(state, projectId));
    return bases.get(projectId)!;
  };
  const targets = Object.values(state.worktrees).filter((w) => !paths || paths.has(w.path));
  const counts = new Map<string, number>();
  let late = 0;
  await pool(targets, PARALLEL, async (w) => {
    if (stopped() || late >= PARALLEL) return;
    try {
      const n = await unmerged(w.path, await baseOf(w.projectId));
      if (n !== null) counts.set(w.path, n);
    } catch (err) {
      if (!(err instanceof TimedOut)) throw err;
      if (late++ === 0) log(`${w.path}: ${err.message}; keeping the last count`);
    }
  });
  if (stopped()) return;
  // Read the store again: the git collector may have published while we counted.
  const now = ctx.snapshot();
  const events: SignalEvent[] = [];
  for (const [path, unmergedCount] of counts) {
    const current = now.worktrees[path];
    if (current && current.unmergedCount !== unmergedCount)
      events.push({ kind: 'worktree.upserted', worktree: { ...current, unmergedCount } });
  }
  if (events.length > 0) ctx.publish(...events);
}

/**
 * The refs a project's default branch goes by: `origin/<default>` and the local `<default>`,
 * whichever exist. Counting against both means a branch merged on GitHub but not yet pulled,
 * or merged locally but not yet pushed, counts 0 either way.
 */
export async function defaultRefs(state: Snapshot, projectId: string): Promise<string[]> {
  const project = state.projects[projectId];
  if (!project) return [];
  const originHead = await git(project.path, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  const remote = originHead.exitCode === 0 ? originHead.stdout.trim() : null;
  const name =
    remote?.replace(/^[^/]+\//, '') ??
    Object.values(state.worktrees).find((w) => w.projectId === projectId && w.onDefault)?.branch ??
    state.git[projectId]?.branch ??
    null;
  const refs = [remote, name && `refs/heads/${name}`].filter((r): r is string => !!r);
  const exist = await Promise.all(
    refs.map(
      async (r) => (await git(project.path, 'rev-parse', '-q', '--verify', r)).exitCode === 0,
    ),
  );
  return refs.filter((_, i) => exist[i]);
}

/** Commits on `path`'s HEAD that none of `bases` has; null when git can't say. */
export async function unmerged(path: string, bases: readonly string[]): Promise<number | null> {
  if (bases.length === 0) return null;
  const result = await git(path, 'rev-list', '--count', 'HEAD', '--not', ...bases);
  if (result.exitCode !== 0) return null;
  const n = Number(result.stdout.trim());
  return Number.isFinite(n) ? n : null;
}

/** The other worktrees inside `path`, e.g. `.claude/worktrees/*` in a main checkout. */
export function nestedIn(path: string, all: readonly Worktree[]): string[] {
  const root = `${key(path)}/`;
  return all.filter((w) => key(w.path).startsWith(root)).map((w) => w.path);
}

function publishSize(ctx: CollectorContext, size: Size) {
  const current = ctx.snapshot().worktrees[size.path];
  if (!current) return;
  const mtime = size.newestMs === null ? null : new Date(size.newestMs).toISOString();
  if (current.sizeBytes === size.bytes && current.mtime === mtime) return;
  ctx.publish({
    kind: 'worktree.upserted',
    worktree: { ...current, sizeBytes: size.bytes, mtime },
  });
}

async function pool<T>(items: T[], size: number, each: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await each(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}
