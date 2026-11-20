import { existsSync } from 'node:fs';
import { execa } from 'execa';
import { commandResolver, setsPath } from './resolve.js';

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** The program isn't installed, or isn't on signald's PATH (#31). */
  missing?: boolean;
}

/** #307: each command's path, found once for the whole daemon. */
const commands = commandResolver();

/**
 * What to hand execa for `file`: its absolute path once found, so the spawn doesn't search
 * PATH again (#307). A caller that sets its own PATH gets the name back, searched its way.
 */
export function spawnable(file: string, env?: Record<string, string>): string {
  return setsPath(env) ? file : commands.resolve(file);
}

/**
 * After a spawn of `target` failed: true, and `file`'s kept path forgotten, when that path no
 * longer exists, so the next spawn looks it up again. One stat, and only on failure. On
 * Windows a missing path doesn't fail with ENOENT: cross-spawn hands it to cmd.exe, which
 * exits 1, so the file itself is what tells.
 */
export function vanished(file: string, target: string): boolean {
  if (target === file || existsSync(target)) return false;
  commands.forget(file);
  return true;
}

/** True when the process didn't start, or exited with an error. */
export function failed(result: { exitCode?: number }): boolean {
  return notFound(result) || result.exitCode !== 0;
}

/**
 * The one way signald starts a process (#2): a file and an argument array, never a shell.
 * Each argument reaches the program exactly as given, so `a && rm -rf x` is one argument.
 */
export async function run(
  file: string,
  args: readonly string[],
  options: {
    cwd?: string;
    env?: Record<string, string>;
    input?: string;
    /** Told the process's pid once it has started (#305), before it ends. */
    onSpawn?: (pid: number) => void;
  } = {},
): Promise<RunResult> {
  const once = (target: string) => {
    const child = execa(target, args, {
      cwd: options.cwd,
      // Added to the inherited environment, e.g. GIT_COMMITTER_DATE in tests.
      env: options.env,
      // Given, it's written to stdin and stdin closes: `claude -p` waits 3 s for stdin otherwise.
      ...(options.input !== undefined ? { input: options.input } : {}),
      shell: false,
      reject: false,
    });
    if (child.pid !== undefined) options.onSpawn?.(child.pid);
    return child;
  };
  const target = spawnable(file, options.env);
  let result = await once(target);
  // The path we kept stopped working (moved, uninstalled): it never started, so ask again.
  if (target !== file && failed(result) && vanished(file, target)) {
    result = await once(spawnable(file, options.env));
  }
  const { stdout, stderr, exitCode } = result;
  const missing = notFound(result);
  return { stdout, stderr, exitCode: exitCode ?? -1, ...(missing ? { missing } : {}) };
}

function notFound(result: object): boolean {
  return 'code' in result && result.code === 'ENOENT';
}
