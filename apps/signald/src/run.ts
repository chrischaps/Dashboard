import { execa } from 'execa';

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** The program isn't installed, or isn't on signald's PATH (#31). */
  missing?: boolean;
}

/**
 * The one way signald starts a process (#2): a file and an argument array, never a shell.
 * Each argument reaches the program exactly as given, so `a && rm -rf x` is one argument.
 */
export async function run(
  file: string,
  args: readonly string[],
  options: { cwd?: string; env?: Record<string, string>; input?: string } = {},
): Promise<RunResult> {
  const result = await execa(file, args, {
    cwd: options.cwd,
    // Added to the inherited environment, e.g. GIT_COMMITTER_DATE in tests.
    env: options.env,
    // Given, it's written to stdin and stdin closes: `claude -p` waits 3 s for stdin otherwise.
    ...(options.input !== undefined ? { input: options.input } : {}),
    shell: false,
    reject: false,
  });
  const { stdout, stderr, exitCode } = result;
  const missing = 'code' in result && result.code === 'ENOENT';
  return { stdout, stderr, exitCode: exitCode ?? -1, ...(missing ? { missing } : {}) };
}
