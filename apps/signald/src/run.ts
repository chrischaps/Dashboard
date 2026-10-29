import { execa } from 'execa';

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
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
  const { stdout, stderr, exitCode } = await execa(file, args, {
    cwd: options.cwd,
    // Added to the inherited environment, e.g. GIT_COMMITTER_DATE in tests.
    env: options.env,
    // Given, it's written to stdin and stdin closes: `claude -p` waits 3 s for stdin otherwise.
    ...(options.input !== undefined ? { input: options.input } : {}),
    shell: false,
    reject: false,
  });
  return { stdout, stderr, exitCode: exitCode ?? -1 };
}
