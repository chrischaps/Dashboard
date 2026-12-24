import { existsSync, watch, type FSWatcher } from 'node:fs';
import type { Project, SignalEvent, Snapshot, Worktree } from '@signal/shared';
import { basename, dirname } from 'node:path';
import {
  LOCAL_CONFIG_FILE,
  describeSources,
  expandRoot,
  loadRegistryConfig,
  type RegistryConfig,
} from '../registry/config.js';
import { key, listDirs, scanRegistry, type RegistryScan } from '../registry/scan.js';
import type { Collector } from './collector.js';
import { timeoutProblem } from './problems.js';

export interface RegistryOptions {
  /** Signal's home, where this machine's `config.local.json` lives. */
  home: string;
  /** The shared `signal.config.json`; the repo root's by default. */
  sharedConfigPath?: string;
  /** Overrides both files, for tests. */
  config?: RegistryConfig;
  /** Where `~` in a root points. */
  userHome?: string;
  /** How long to let a burst of fs events settle before rescanning. */
  debounceMs?: number;
  /** A full rescan on a timer, for what no watcher sees (a branch switch, a missed event). */
  rescanMs?: number;
  log?: (message: string) => void;
}

/** The registry, and a way to tell it the config files changed. */
export interface RegistryCollector extends Collector {
  /**
   * Re-reads both config files and rescans, as their watcher does. signald calls it after it
   * writes config.local.json itself (#154), so the change never waits on a file event that
   * might not come. Before `start`, and with `options.config`, it does nothing.
   */
  reload(): void;
}

/**
 * The project registry (DESIGN.md §6, #4): scans the roots, publishes projects and worktrees,
 * and keeps them current. It watches each root for folders coming and going and each repo's
 * `.git/worktrees` for worktrees added anywhere, including `.claude/worktrees` inside a repo.
 */
export function registryCollector(options: RegistryOptions): RegistryCollector {
  const log = options.log ?? ((message) => console.log(`registry: ${message}`));
  let reload = () => {};
  return {
    name: 'registry',
    reload: () => reload(),
    async start(ctx) {
      const load = () => readConfig(options.home, options.sharedConfigPath, log);
      let config = options.config ?? load();
      const watchers = new Map<string, FSWatcher>();
      const listings = new Map<string, string>();
      let timer: NodeJS.Timeout | undefined;
      let scanning: Promise<void> | undefined;
      let again = false;
      let stopped = false;
      const health = ctx.health('registry', options.rescanMs ?? 60_000);

      const rescan = async () => {
        if (scanning) {
          again = true;
          return scanning;
        }
        scanning = (async () => {
          do {
            again = false;
            const scan = await scanRegistry(config, options.userHome);
            if (stopped) return;
            // #31: projects are as fresh as the last scan; with no root on disk none are found.
            const roots = rootsOf(config, options.userHome);
            if (roots.length > 0 && !roots.some((root) => existsSync(root)))
              health.fail({
                code: 'no-roots',
                message: `none of the project roots exist (${roots.join(', ')})`,
                hint: 'Set "roots" in config.local.json to the folders your repos live in.',
              });
            else if (scan.unread) {
              const { paths, result } = scan.unread;
              health.fail(timeoutProblem(result, paths.length === 1 ? paths[0] : undefined));
            } else health.ok();
            const events = diffRegistry(ctx.snapshot(), scan, rootsOf(config, options.userHome));
            if (events.length > 0) ctx.publish(...events);
            syncWatchers(scan);
          } while (again && !stopped);
        })().finally(() => (scanning = undefined));
        return scanning;
      };
      const schedule = () => {
        clearTimeout(timer);
        timer = setTimeout(() => void rescan(), options.debounceMs ?? 150);
      };

      // A folder listing only matters when its names change; a commit inside a worktree also
      // touches `.git/worktrees/<name>`, and that shouldn't cost a rescan.
      const onChange = (dir: string) => () => {
        const names = listDirs(dir).join('\n');
        if (listings.get(dir) === names) return;
        listings.set(dir, names);
        schedule();
      };
      const watchDir = (dir: string) => {
        if (watchers.has(dir) || !existsSync(dir)) return;
        try {
          const watcher = watch(dir, onChange(dir));
          watcher.on('error', () => {
            watcher.close();
            watchers.delete(dir);
            schedule();
          });
          watchers.set(dir, watcher);
          listings.set(dir, listDirs(dir).join('\n'));
        } catch (err) {
          log(`can't watch ${dir}: ${(err as Error).message}`);
        }
      };
      const syncWatchers = (scan: RegistryScan) => {
        const wanted = new Set(rootsOf(config, options.userHome));
        for (const project of scan.projects) {
          // `.git/worktrees` appears with a repo's first worktree; until then, watch `.git`.
          const worktrees = `${project.path}/.git/worktrees`;
          wanted.add(existsSync(worktrees) ? worktrees : `${project.path}/.git`);
        }
        for (const [dir, watcher] of watchers)
          if (!wanted.has(dir)) {
            watcher.close();
            watchers.delete(dir);
            listings.delete(dir);
          }
        for (const dir of wanted) watchDir(dir);
      };

      // Editing either config file applies at once.
      if (!options.config)
        reload = () => {
          config = load();
          schedule();
        };
      const configWatchers: FSWatcher[] = [];
      if (!options.config) {
        const files = [
          [options.home, LOCAL_CONFIG_FILE],
          ...(options.sharedConfigPath
            ? [[dirname(options.sharedConfigPath), basename(options.sharedConfigPath)]]
            : []),
        ];
        for (const [dir, name] of files) {
          if (!existsSync(dir!)) continue;
          configWatchers.push(
            watch(dir!, (_event, file) => {
              if (file === name) reload();
            }),
          );
        }
      }

      const first = performance.now();
      await rescan();
      const state = ctx.snapshot();
      const shown = Object.values(state.projects).filter((p) => !p.hidden).length;
      log(
        `${Object.keys(state.projects).length} repos (${shown} shown), ` +
          `${Object.keys(state.worktrees).length} worktrees, in ${(performance.now() - first).toFixed(0)} ms`,
      );
      const interval = setInterval(() => void rescan(), options.rescanMs ?? 60_000);

      return async () => {
        stopped = true;
        reload = () => {};
        clearTimeout(timer);
        clearInterval(interval);
        for (const watcher of configWatchers) watcher.close();
        for (const watcher of watchers.values()) watcher.close();
        await scanning;
      };
    },
  };
}

/**
 * The events that bring the store in line with a scan: upserts for what's new or changed,
 * removals for what's gone. It only removes projects that live under a root (another collector's
 * projects are left alone), and it keeps the worktree fields other collectors own. A scan with
 * folders git never answered for (#331) removes nothing, nor moves a project off one of them.
 */
export function diffRegistry(state: Snapshot, scan: RegistryScan, roots: string[]): SignalEvent[] {
  const events: SignalEvent[] = [];
  const underRoot = (path: string) => roots.some((root) => key(path).startsWith(key(root) + '/'));
  const ours = new Set(
    Object.values(state.projects)
      .filter((p) => underRoot(p.path))
      .map((p) => p.id),
  );

  const unread = new Set((scan.unread?.paths ?? []).map(key));
  const projects = new Set<string>();
  for (const scanned of scan.projects) {
    projects.add(scanned.id);
    ours.add(scanned.id);
    // The default branch is the GitHub collector's (#200): a scan keeps what it read.
    const current = state.projects[scanned.id];
    if (current && unread.has(key(current.path))) continue;
    const project: Project =
      current?.defaultBranch != null
        ? { ...scanned, defaultBranch: current.defaultBranch }
        : scanned;
    if (!same(current, project)) events.push({ kind: 'project.upserted', project });
  }

  const worktrees = new Set<string>();
  for (const worktree of scan.worktrees) {
    worktrees.add(worktree.path);
    const current = state.worktrees[worktree.path];
    const next: Worktree = current
      ? { ...worktree, ...pick(current, 'dirtyCount', 'unmergedCount', 'sizeBytes', 'mtime') }
      : worktree;
    if (!same(current, next)) events.push({ kind: 'worktree.upserted', worktree: next });
  }
  if (unread.size > 0) return events;
  for (const worktree of Object.values(state.worktrees))
    if (ours.has(worktree.projectId) && !worktrees.has(worktree.path))
      events.push({ kind: 'worktree.removed', path: worktree.path });
  for (const id of ours)
    if (!projects.has(id) && state.projects[id]) events.push({ kind: 'project.removed', id });
  return events;
}

function rootsOf(config: RegistryConfig, userHome?: string): string[] {
  return config.roots.map((root) => expandRoot(root, userHome));
}

/** Loads both layers and logs where each field came from, and any file that was skipped. */
function readConfig(
  home: string,
  sharedPath: string | undefined,
  log: (message: string) => void,
): RegistryConfig {
  const loaded = loadRegistryConfig(home, sharedPath);
  log(`config:\n  ${describeSources(loaded).replaceAll('\n', '\n  ')}`);
  for (const problem of loaded.problems) log(problem);
  return loaded.config;
}

/** Field by field, so the order SQLite hands keys back in doesn't matter. */
function same<T extends object>(a: T | undefined, b: T): boolean {
  if (a === undefined) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof T>;
  return [...keys].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

function pick<T, K extends keyof T>(value: T, ...keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, value[k]])) as Pick<T, K>;
}
