import { statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * #307: finds a command's executable once, so a spawn doesn't search PATH every time.
 *
 * On Windows, execa's cross-spawn looks a bare name up synchronously before each spawn: every
 * PATH entry times every PATHEXT extension, one `statSync` each. On a 67-entry PATH that was
 * 242-338 stats and 38-141 ms of a blocked event loop per `gh`, and signald spawns a few
 * hundred times a minute. Handed an absolute path, cross-spawn checks that one file.
 *
 * Only hits are kept: a program that's missing is looked for again next time, so one
 * installed later is found and `run()` can still report it missing (#31). `forget()` drops a
 * path that stopped working, so a moved or uninstalled program is looked up afresh.
 */
export interface CommandResolver {
  /** The absolute path for `file`, or `file` itself when it isn't found or needs no search. */
  resolve(file: string): string;
  /** Drops what's known about `file`, so the next `resolve()` searches again. */
  forget(file: string): void;
}

export interface ResolverOptions {
  platform?: NodeJS.Platform;
  /** The environment to search; read on each miss, so a changed PATH is seen. */
  env?: () => NodeJS.ProcessEnv;
  /** Whether `path` is a file; tests count the calls. */
  isFile?: (path: string) => boolean;
}

export function commandResolver(options: ResolverOptions = {}): CommandResolver {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? (() => process.env);
  const isFile = options.isFile ?? fileExists;
  const found = new Map<string, string>();

  return {
    resolve(file) {
      // Elsewhere the lookup happens in the child after fork, off the event loop. A path,
      // relative or absolute, is spawned as given, as cross-spawn would.
      if (platform !== 'win32' || /[\\/]/.test(file)) return file;
      const key = file.toLowerCase();
      const hit = found.get(key);
      if (hit) return hit;
      const path = search(file, env(), isFile);
      if (path) found.set(key, path);
      return path ?? file;
    },
    forget(file) {
      found.delete(file.toLowerCase());
    },
  };
}

/** True when `env` names its own PATH, which a cached lookup from process.env wouldn't match. */
export function setsPath(env: Record<string, string> | undefined): boolean {
  return env !== undefined && Object.keys(env).some((k) => /^path$/i.test(k));
}

/**
 * Windows' order, as cross-spawn's `which` keeps it: each PATH entry in turn and, in each, the
 * name with each PATHEXT extension. A name that already has an extension is tried as given
 * first. Empty and repeated entries are skipped: they can only find what was already missed.
 * Unlike cross-spawn, the working directory isn't searched first: a repo holding `git.exe`
 * shouldn't decide which git signald runs.
 */
function search(
  file: string,
  env: NodeJS.ProcessEnv,
  isFile: (path: string) => boolean,
): string | null {
  const exts = (valueOf(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((e) => e !== '');
  if (file.includes('.')) exts.unshift('');
  const seen = new Set<string>();
  for (const raw of (valueOf(env, 'PATH') ?? '').split(';')) {
    const dir = raw.replace(/^"(.*)"$/, '$1');
    const key = dir.replace(/[\\/]+$/, '').toLowerCase();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    for (const ext of exts) {
      const candidate = join(dir, file + ext);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

/** process.env is case-blind on Windows; a plain object isn't, so find `Path` by hand. */
function valueOf(env: NodeJS.ProcessEnv, name: string): string | undefined {
  if (env[name] !== undefined) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

function fileExists(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}
