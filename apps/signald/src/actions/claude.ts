import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import type { SkillRunDenial } from '@signal/shared';
import { claudeLimit } from '../limits.js';
import { cutOff, failed, run, spawnable, vanished, within, type RunResult } from '../run.js';

/**
 * The one way M4 starts `claude` (DESIGN.md §8, #24's seam). Launch (#22), session control
 * (#23) and skill runs (#26) all call it, so the rules live once:
 *
 *   - an argument array, never a shell: it goes through `run()` (#2), so a brief or an issue
 *     title with `&&`, `|` or quotes in it reaches claude as one literal argument;
 *   - the binary is `claude` on PATH (`claude.exe` on Windows, which runs without a shell),
 *     or `SIGNAL_CLAUDE_BIN` to point at another one;
 *   - a skill run (`-p`) may take as long as it needs; every other command has a limit (#331),
 *     set here because `SIGNAL_CLAUDE_BIN` can go by any name;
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
    /**
     * Told claude's pid as soon as it has started (#305), so a skill run can end claude's whole
     * tree later, not only claude. Not for `handsOff`: a `--bg` session is meant to outlive us.
     */
    onSpawn?: (pid: number) => void;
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
  // A hand-off's process is never kept (`onSpawn` is not passed on): it's meant to outlive us.
  return (args, { handsOff, ...opts } = {}) =>
    handsOff && !options.spawn
      ? runToFiles(bin, args, opts)
      : spawn(bin, args, { ...opts, timeoutMs: claudeLimit(args) });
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
    const target = spawnable(file, options.env);
    const limit = { ms: claudeLimit(args), ends: 'tree' } as const;
    const result = await within(
      execa(target, args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        reject: false,
        stdin: 'ignore',
        stdout: { file: out },
        stderr: { file: err },
      }),
      limit,
    );
    const read = (p: string) => readFile(p, 'utf8').catch(() => '');
    if (!result) return cutOff(file, args, limit, (await read(out)).trim());
    const { exitCode } = result;
    // A kept path that stopped working is looked up afresh next time (#307).
    if (failed(result)) vanished(file, target);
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

/**
 * The tool calls the envelope says were denied (`permission_denials`, #90). Under `-p` nobody
 * can approve a prompt, so a tool the skill's `allowed-tools` doesn't grant is denied, and the
 * model carries on and answers anyway. Empty when there were none, or stdout isn't an envelope.
 */
export function permissionDenials(stdout: string): SkillRunDenial[] {
  let envelope: unknown;
  try {
    envelope = JSON.parse(stdout.trim());
  } catch {
    return [];
  }
  const list = (envelope as { permission_denials?: unknown } | null)?.permission_denials;
  if (!Array.isArray(list)) return [];
  return list.map((d: unknown) => {
    const { tool_name, tool_input } = (d ?? {}) as { tool_name?: unknown; tool_input?: unknown };
    const input = (tool_input ?? {}) as Record<string, unknown>;
    const what =
      typeof input.command === 'string'
        ? input.command
        : typeof input.file_path === 'string'
          ? input.file_path
          : JSON.stringify(tool_input ?? null);
    return {
      tool: typeof tool_name === 'string' ? tool_name : 'a tool',
      input: what.slice(0, 1000),
    };
  });
}
