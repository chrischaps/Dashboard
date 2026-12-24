import { existsSync } from 'node:fs';
import { execa } from 'execa';
import { endTree } from './actions/tree.js';
import { commandName, limitFor, limitText, programOf, type Limit } from './limits.js';
import { commandResolver, setsPath } from './resolve.js';

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** The program isn't installed, or isn't on signald's PATH (#31). */
  missing?: boolean;
  /** It ran past its limit and signald ended it (#331); `stderr` says so in one line. */
  timedOut?: boolean;
}

/** A read that ran past its limit (#331), for code that otherwise reads a failure as "none". */
export class TimedOut extends Error {
  constructor(readonly result: RunResult) {
    super(result.stderr);
  }
}

/** `result`, or a throw when the command was cut off: what it would have said isn't known. */
export function inTime(result: RunResult): RunResult {
  if (result.timedOut) throw new TimedOut(result);
  return result;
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

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  input?: string;
  /** Told the process's pid once it has started (#305), before it ends. */
  onSpawn?: (pid: number) => void;
  /** How long it may run (#331); null for no limit. By its kind (limits.ts) when not given. */
  timeoutMs?: number | null;
  /**
   * End only the command itself at its limit, not what it started. For the read of the process
   * table, which ending a tree needs: one that hangs can't wait for another.
   */
  alone?: boolean;
}

/**
 * The one way signald starts a process (#2): a file and an argument array, never a shell.
 * Each argument reaches the program exactly as given, so `a && rm -rf x` is one argument.
 *
 * It always comes back (#331): at its limit the command and everything it started are ended, and
 * the result says `timedOut`. git never stops to ask for a password; with no terminal to ask on,
 * it would wait for ever.
 */
export async function run(
  file: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const env =
    programOf(file) === 'git' ? { GIT_TERMINAL_PROMPT: '0', ...options.env } : options.env;
  const limit = limitFor(file, args);
  if (options.timeoutMs !== undefined) limit.ms = options.timeoutMs;
  const once = (target: string) => {
    const child = execa(target, args, {
      cwd: options.cwd,
      // Added to the inherited environment, e.g. GIT_COMMITTER_DATE in tests.
      env,
      // Given, it's written to stdin and stdin closes: `claude -p` waits 3 s for stdin otherwise.
      ...(options.input !== undefined ? { input: options.input } : {}),
      shell: false,
      reject: false,
    });
    if (child.pid !== undefined) options.onSpawn?.(child.pid);
    return within(child, limit, options.alone);
  };
  const target = spawnable(file, options.env);
  let result = await once(target);
  // The path we kept stopped working (moved, uninstalled): it never started, so ask again.
  if (result && target !== file && failed(result) && vanished(file, target)) {
    result = await once(spawnable(file, options.env));
  }
  if (!result) return cutOff(file, args, limit);
  const { stdout, stderr, exitCode } = result;
  const missing = notFound(result);
  return { stdout, stderr, exitCode: exitCode ?? -1, ...(missing ? { missing } : {}) };
}

/** What a command that ran past its limit comes back as. */
export function cutOff(
  file: string,
  args: readonly string[],
  limit: Limit,
  stdout = '',
): RunResult {
  return {
    stdout,
    stderr: `${commandName(file, args)} timed out after ${limitText(limit.ms ?? 0)}`,
    exitCode: -1,
    timedOut: true,
  };
}

/** What `within` needs of an execa child. */
interface Child<R> extends PromiseLike<R> {
  pid?: number;
  kill(signal: 'SIGKILL'): boolean;
  stdout: { destroy(): void } | null;
  stderr: { destroy(): void } | null;
}

/**
 * The child's result, or null when it's still going at its limit; what it started is ended first
 * (#331). It never waits on the child after that: a process that outlives the tree (claude's own
 * background service) can hold the pipes open, and execa waits for those.
 */
export async function within<R>(child: Child<R>, limit: Limit, alone = false): Promise<R | null> {
  if (limit.ms === null) return child;
  const createdMs = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), limit.ms!);
  });
  const result = await Promise.race([child, late]).finally(() => clearTimeout(timer));
  if (result !== null || limit.ends === 'nothing') return result;
  if (!alone && child.pid !== undefined) {
    await endTree({ pid: child.pid, createdMs }).catch((e: Error) =>
      console.error(`run: ended only a late command, not what it started: ${e.message}`),
    );
  }
  child.kill('SIGKILL');
  child.stdout?.destroy();
  child.stderr?.destroy();
  return null;
}

function notFound(result: object): boolean {
  return 'code' in result && result.code === 'ENOENT';
}
