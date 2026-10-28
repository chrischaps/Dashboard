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
  options: { cwd?: string } = {},
): Promise<RunResult> {
  const { stdout, stderr, exitCode } = await execa(file, args, {
    cwd: options.cwd,
    shell: false,
    reject: false,
  });
  return { stdout, stderr, exitCode: exitCode ?? -1 };
}
