import { existsSync } from 'node:fs';
import { win32 } from 'node:path';

/**
 * Git Bash's `bash.exe` on this Windows machine, found the way Claude Code finds it:
 * `$CLAUDE_CODE_GIT_BASH_PATH`, then beside each `git.exe` on the PATH (`Git\cmd\git.exe` and
 * `Git\mingw64\bin\git.exe` both sit under the install that holds `Git\bin\bash.exe`, wherever
 * that install is: Program Files, a user install, scoop), then Git's usual folders.
 * Null off Windows, or when none of them is there.
 */
export function findGitBash(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | null {
  if (platform !== 'win32') return null;
  const candidates: string[] = [];
  if (env.CLAUDE_CODE_GIT_BASH_PATH) candidates.push(env.CLAUDE_CODE_GIT_BASH_PATH);
  for (const dir of (env.PATH ?? env.Path ?? '').split(win32.delimiter).filter(Boolean))
    if (exists(win32.join(dir, 'git.exe')))
      candidates.push(
        win32.join(dir, '..', 'bin', 'bash.exe'),
        win32.join(dir, '..', '..', 'bin', 'bash.exe'),
      );
  candidates.push(
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
  );
  return candidates.find((c) => exists(c)) ?? null;
}
