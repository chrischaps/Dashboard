import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { run, type RunResult } from '../run.js';

/**
 * The one way M4 starts `claude` (DESIGN.md §8, #24's seam). Launch (#22), session control
 * (#23) and skill runs (#26) all call it, so the rules live once:
 *
 *   - an argument array, never a shell: it goes through `run()` (#2), so a brief or an issue
 *     title with `&&`, `|` or quotes in it reaches claude as one literal argument;
 *   - the binary is `claude` on PATH (`claude.exe` on Windows, which runs without a shell),
 *     or `SIGNAL_CLAUDE_BIN` to point at another one;
 *   - tests swap the whole thing for a fake through `RouteDeps.actions.claude`.
 */
export type Claude = (
  args: readonly string[],
  options?: {
    cwd?: string;
    env?: Record<string, string>;
    /** Written to the command's stdin (#26). */
    input?: string;
    /**
     * For a command that hands off to claude's background service (`--bg`, #22): read its
     * output from files, not pipes. The service inherits the pipes and holds them for seconds
     * after claude itself has exited, which a pipe reader waits out (3.6–5.6 s against 1.6 s,
     * measured 2026-10-28).
     */
    handsOff?: boolean;
  },
) => Promise<RunResult>;

export interface ClaudeOptions {
  /** The executable. Defaults to `SIGNAL_CLAUDE_BIN`, else `claude`. */
  bin?: string;
  /** What actually spawns; tests pass a recorder. */
  spawn?: typeof run;
}

export function claudeCli(options: ClaudeOptions = {}): Claude {
  const bin = options.bin ?? process.env.SIGNAL_CLAUDE_BIN ?? 'claude';
  const spawn = options.spawn ?? run;
  return (args, { handsOff, ...opts } = {}) =>
    handsOff && !options.spawn ? runToFiles(bin, args, opts) : spawn(bin, args, opts);
}

/** `run()`, with stdout and stderr written to files and read back once the process exits. */
async function runToFiles(
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string> },
): Promise<RunResult> {
  const dir = await mkdtemp(join(tmpdir(), 'signal-claude-'));
  const out = join(dir, 'stdout');
  const err = join(dir, 'stderr');
  try {
    const { exitCode } = await execa(file, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      reject: false,
      stdin: 'ignore',
      stdout: { file: out },
      stderr: { file: err },
    });
    const read = (p: string) => readFile(p, 'utf8').catch(() => '');
    return {
      stdout: (await read(out)).trim(),
      stderr: (await read(err)).trim(),
      exitCode: exitCode ?? -1,
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * The prompt that invokes a skill: `/<name>` and its arguments as one string, which claude
 * receives as one argv entry (it is never parsed by a shell). Newlines are kept: claude takes
 * them as part of the prompt.
 */
export function slashPrompt(name: string, text = ''): string {
  if (!/^[\w.:-]+$/.test(name)) throw new Error(`not a skill name: ${name}`);
  const rest = text.trim();
  return rest ? `/${name} ${rest}` : `/${name}`;
}

/**
 * `claude -p … --output-format json` prints one JSON envelope; the skill's own answer is its
 * `result` (a string, itself JSON when the skill was given a schema) or `structured_output`.
 * Returns what's there, or `{ error }` with the reason. #26 uses it; #22 may for `--bg` ids.
 */
export function parseClaudeJson(
  stdout: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const text = stdout.trim();
  if (!text) return { ok: false, error: 'claude printed nothing' };
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    return { ok: false, error: 'claude did not print JSON' };
  }
  if (typeof envelope !== 'object' || envelope === null) return { ok: true, value: envelope };
  const e = envelope as Record<string, unknown>;
  if (e.is_error === true)
    return {
      ok: false,
      error: typeof e.result === 'string' ? e.result : 'claude reported an error',
    };
  if (e.structured_output !== undefined) return { ok: true, value: e.structured_output };
  if (typeof e.result === 'string') {
    try {
      return { ok: true, value: JSON.parse(e.result) as unknown };
    } catch {
      return { ok: true, value: e.result };
    }
  }
  return { ok: true, value: envelope };
}
