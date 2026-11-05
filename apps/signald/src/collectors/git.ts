import { existsSync, readFileSync, watch, type FSWatcher } from 'node:fs';
import { dirname } from 'node:path';
import type { GitState, SignalEvent, Snapshot } from '@signal/shared';
import { countDirty, readGitState } from '../git/read.js';
import { key } from '../registry/scan.js';
import type { Collector, CollectorContext } from './collector.js';
import { gitMissing } from './problems.js';
import { run } from '../run.js';

export interface GitOptions {
  /** How long to let a burst of fs events (a commit writes several files) settle. */
  debounceMs?: number;
  /** A full recount on a timer: the week rolling over, edits no watcher sees. */
  recountMs?: number;
  /** How often to check the store for projects and worktrees coming and going. */
  syncMs?: number;
  /**
   * #269: a project's remote-tracking refs moved, which a push from any of its checkouts does
   * (and a fetch). main.ts points it at the GitHub nudger, so this collector needs no other.
   */
  onRemoteMoved?: (projectId: string) => void;
  log?: (message: string) => void;
}

/** How many repos are read at once. */
const PARALLEL = 6;

/** What a change inside `.git` asks for. */
interface Pending {
  summary: boolean;
  /** Worktree paths whose dirty count to recount; the main checkout's is part of the summary. */
  dirty: Set<string>;
}

/**
 * Git (DESIGN.md §6, #6): per shown project, the last commit, the branch, the dirty count and
 * commits per week for 8 weeks, plus each worktree's dirty count. It reads the projects and
 * worktrees the registry published, watches each repo's `.git` (HEAD, refs, index, and the
 * linked worktrees' own folders), and recounts everything every 10 minutes. It only reads.
 */
export function gitCollector(options: GitOptions = {}): Collector {
  const log = options.log ?? ((message) => console.log(`git: ${message}`));
  return {
    name: 'git',
    start(ctx) {
      /** project id → its main checkout's path, for the shown projects. */
      const repos = new Map<string, string>();
      const watchers = new Map<string, FSWatcher>();
      const pending = new Map<string, Pending>();
      const timers = new Map<string, NodeJS.Timeout>();
      const busy = new Map<string, Promise<void>>();
      let stopped = false;

      const flush = async (id: string) => {
        // One read per repo at a time; changes that land meanwhile wait for the next pass.
        while (busy.has(id)) await busy.get(id);
        const work = pending.get(id);
        pending.delete(id);
        if (!work || stopped) return;
        const done = refresh(ctx, id, repos.get(id), work).finally(() => busy.delete(id));
        busy.set(id, done);
        await done;
      };
      const schedule = (id: string, change: (p: Pending) => void) => {
        const p = pending.get(id) ?? { summary: false, dirty: new Set<string>() };
        change(p);
        pending.set(id, p);
        clearTimeout(timers.get(id));
        timers.set(
          id,
          setTimeout(() => void flush(id), options.debounceMs ?? 200),
        );
      };

      const watchRepo = (id: string, path: string) => {
        const gitDir = `${path}/.git`;
        if (!existsSync(gitDir)) return;
        try {
          const watcher = watch(gitDir, { recursive: true }, (_event, file) => {
            const what = classify(file);
            if (options.onRemoteMoved && remoteRef(file)) options.onRemoteMoved(id);
            if (what === 'repo') schedule(id, (p) => (p.summary = true));
            else if (what) {
              const worktree = linkedWorktree(gitDir, what.worktree);
              if (worktree) schedule(id, (p) => p.dirty.add(worktree));
              // A commit in a linked worktree moves a branch: the cadence changes too.
              if (what.commit) schedule(id, (p) => (p.summary = true));
            }
          });
          watcher.on('error', () => {
            watcher.close();
            watchers.delete(id);
          });
          watchers.set(id, watcher);
        } catch (err) {
          log(`can't watch ${gitDir}: ${(err as Error).message}`);
        }
      };

      /** Lines the repos up with the store: new projects are read and watched, gone ones drop. */
      const sync = () => {
        const state = ctx.snapshot();
        const shown = Object.values(state.projects).filter((p) => !p.hidden);
        const ids = new Set(shown.map((p) => p.id));
        for (const project of shown) {
          if (repos.get(project.id) === project.path) continue;
          repos.set(project.id, project.path);
          watchers.get(project.id)?.close();
          watchers.delete(project.id);
          watchRepo(project.id, project.path);
          schedule(project.id, (p) => {
            p.summary = true;
            for (const w of worktreesOf(state, project.id, project.path)) p.dirty.add(w);
          });
        }
        for (const id of [...repos.keys()])
          if (!ids.has(id)) {
            repos.delete(id);
            watchers.get(id)?.close();
            watchers.delete(id);
          }
        const gone = Object.keys(state.git).filter((id) => !ids.has(id));
        if (gone.length > 0)
          ctx.publish(
            ...gone.map((projectId): SignalEvent => ({ kind: 'git.removed', projectId })),
          );
      };

      const recount = async () => {
        const started = performance.now();
        const state = ctx.snapshot();
        await pool([...repos], PARALLEL, async ([id, path]) => {
          pending.set(id, { summary: true, dirty: new Set(worktreesOf(state, id, path)) });
          await flush(id);
        });
        // On a fresh store the registry hasn't published yet; sync() reads those repos as they land.
        if (!stopped && repos.size > 0)
          log(`recounted ${repos.size} repos in ${(performance.now() - started).toFixed(0)} ms`);
      };

      // #31: the watches keep git current, so it's as fresh as the last sync, while git runs.
      const health = ctx.health('git', options.syncMs ?? 5_000);
      let gitRuns = true;
      const checkGit = async () => {
        const r = await run('git', ['--version']).catch(() => null);
        gitRuns = r !== null && !r.missing && r.exitCode === 0;
        if (!gitRuns) health.fail(gitMissing());
      };
      const tick = () => {
        sync();
        if (gitRuns && !stopped) health.ok();
      };

      sync();
      void checkGit().then(() => {
        if (gitRuns && !stopped) health.ok();
      });
      void recount();
      const syncTimer = setInterval(tick, options.syncMs ?? 5_000);
      const recountTimer = setInterval(
        () => void checkGit().then(() => recount()),
        options.recountMs ?? 600_000,
      );

      return async () => {
        stopped = true;
        clearInterval(syncTimer);
        clearInterval(recountTimer);
        for (const timer of timers.values()) clearTimeout(timer);
        for (const watcher of watchers.values()) watcher.close();
        await Promise.all(busy.values());
      };
    },
  };
}

/** Reads what `work` asks for and publishes only what changed. */
async function refresh(
  ctx: CollectorContext,
  id: string,
  path: string | undefined,
  work: Pending,
): Promise<void> {
  if (!path) return;
  const [git, dirty] = await Promise.all([
    work.summary ? readGitState(id, path) : Promise.resolve(null),
    Promise.all([...work.dirty].map(async (w) => [w, await countDirty(w)] as const)),
  ]);
  const state = ctx.snapshot();
  const events: SignalEvent[] = [];
  if (git && !sameGit(state.git[id], git)) events.push({ kind: 'git.updated', git });
  const counts = new Map(dirty);
  // The main checkout's count comes with the summary; keep its worktree row in step with it.
  if (git) counts.set(path, git.dirtyCount);
  for (const [w, count] of counts) {
    const worktree = Object.values(state.worktrees).find((x) => key(x.path) === key(w));
    if (worktree && count !== null && worktree.dirtyCount !== count)
      events.push({ kind: 'worktree.upserted', worktree: { ...worktree, dirtyCount: count } });
  }
  if (events.length > 0) ctx.publish(...events);
}

/**
 * Which change a path inside `.git` (relative, either slash) is: `'repo'` for HEAD, refs,
 * packed-refs and the index; a linked worktree's name for anything in `worktrees/<name>/`;
 * null for objects, logs and the rest, which a commit touches alongside one of those.
 */
export function classify(
  file: string | Buffer | null,
): 'repo' | { worktree: string; commit: boolean } | null {
  if (!file) return 'repo';
  const parts = file.toString().split(/[\\/]/);
  const top = parts[0];
  if (parts.at(-1)?.endsWith('.lock')) return null;
  if (top === 'HEAD' || top === 'packed-refs' || top === 'index' || top === 'refs') return 'repo';
  if (top === 'worktrees' && parts[1]) {
    const rest = parts.slice(2).join('/');
    // A commit there writes the worktree's reflog; checkout and status touch HEAD and index.
    return { worktree: parts[1], commit: rest === 'logs/HEAD' || rest === 'HEAD' };
  }
  return null;
}

/** Whether a path inside `.git` is a remote-tracking ref, as a push or a fetch moves (#269). */
export function remoteRef(file: string | Buffer | null): boolean {
  if (!file) return false;
  const parts = file.toString().split(/[\\/]/);
  return parts[0] === 'refs' && parts[1] === 'remotes' && !parts.at(-1)?.endsWith('.lock');
}

/** A linked worktree's folder, from `.git/worktrees/<name>/gitdir` (it holds `<path>/.git`). */
function linkedWorktree(gitDir: string, name: string): string | null {
  try {
    const pointer = readFileSync(`${gitDir}/worktrees/${name}/gitdir`, 'utf8').trim();
    return dirname(pointer).replaceAll('\\', '/');
  } catch {
    return null;
  }
}

/** A project's worktrees other than the main checkout. */
function worktreesOf(state: Snapshot, id: string, mainPath: string): string[] {
  return Object.values(state.worktrees)
    .filter((w) => w.projectId === id && key(w.path) !== key(mainPath))
    .map((w) => w.path);
}

function sameGit(a: GitState | undefined, b: GitState): boolean {
  if (!a) return false;
  return (Object.keys(b) as (keyof GitState)[]).every(
    (k) => JSON.stringify(a[k]) === JSON.stringify(b[k]),
  );
}

async function pool<T>(items: T[], size: number, each: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await each(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}
