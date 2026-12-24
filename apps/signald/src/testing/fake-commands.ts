import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { execaSync } from 'execa';

/**
 * Stand-ins for git, gh and claude (#331), found first on PATH as the real ones are found. While
 * told to hang, one starts a child of its own and never returns, as a git waiting on its
 * credential helper does. Otherwise git is the real git, and the others print what they're given.
 */
export interface FakeCommands {
  /** The folder to put first on PATH. */
  bin: string;
  /** Hangs `name` from its next start, or only when its arguments contain `when`. */
  hang(name: Name, when?: string): void;
  release(name: Name): void;
  /** What gh or claude prints when it isn't hanging. */
  prints(name: Name, stdout: string): void;
  /** How long `name` takes before it does its work. */
  slow(name: Name, ms: number): void;
  /** The pids of every hung command and the child it started, oldest first. */
  hung(): number[];
}

type Name = 'git' | 'gh' | 'claude';

const SCRIPT = `
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const [dir, realGit, name, ...args] = process.argv.slice(2);
const said = (what) => {
  const path = join(dir, name + '.' + what);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
};
const when = said('hang');
if (when !== null && args.join(' ').includes(when)) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
  appendFileSync(join(dir, 'pids'), process.pid + ' ' + child.pid + ' ');
  setInterval(() => {}, 1000);
} else {
  const slow = Number(said('slow') ?? 0);
  if (slow) await new Promise((resolve) => setTimeout(resolve, slow));
  if (name === 'git') process.exit(spawnSync(realGit, args, { stdio: 'inherit' }).status ?? 1);
  process.stdout.write(said('out') ?? '');
}
`;

export function fakeCommands(dir: string): FakeCommands {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const windows = process.platform === 'win32';
  const realGit = execaSync(windows ? 'where.exe' : 'which', ['git'])
    .stdout.split(/\r?\n/)[0]!
    .trim();
  const script = join(dir, 'fake.mjs');
  writeFileSync(script, SCRIPT);
  for (const name of ['git', 'gh', 'claude']) {
    const command = [process.execPath, script, dir, realGit].map((a) => `"${a}"`).join(' ');
    if (windows) writeFileSync(join(bin, `${name}.cmd`), `@${command} ${name} %*\r\n`);
    else {
      writeFileSync(join(bin, name), `#!/bin/sh\nexec ${command} ${name} "$@"\n`);
      chmodSync(join(bin, name), 0o755);
    }
  }
  const file = (name: Name, what: string) => join(dir, `${name}.${what}`);
  return {
    bin,
    hang: (name, when = '') => writeFileSync(file(name, 'hang'), when),
    release: (name) => rmSync(file(name, 'hang'), { force: true }),
    prints: (name, stdout) => writeFileSync(file(name, 'out'), stdout),
    slow: (name, ms) => writeFileSync(file(name, 'slow'), String(ms)),
    hung: () => {
      const pids = join(dir, 'pids');
      if (!existsSync(pids)) return [];
      return readFileSync(pids, 'utf8').trim().split(/\s+/).map(Number);
    },
  };
}

/** `PATH` with `bin` first. */
export const pathWith = (bin: string): string => `${bin}${delimiter}${process.env.PATH ?? ''}`;

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
