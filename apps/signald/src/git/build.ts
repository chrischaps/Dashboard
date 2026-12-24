import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ServedBuild } from '@signal/shared';
import { inTime, run } from '../run.js';

/**
 * Read-only, as in read.ts: `--no-optional-locks` keeps git from writing to the checkout, and a
 * read past its limit throws `TimedOut`.
 */
const git = async (cwd: string, ...args: string[]) =>
  inTime(await run('git', ['--no-optional-locks', '-C', cwd, ...args]));

/** This file's folder: inside the checkout signald runs from, wherever that is. */
const HERE = dirname(fileURLToPath(import.meta.url));

/** What signald started on: read once, since the code it runs doesn't change after that. */
export type StartedOn = Pick<ServedBuild, 'root' | 'branch' | 'commit' | 'subject'>;

/** The checkout's root, branch and commit; null when it isn't a git checkout. */
export async function readStartedOn(from = HERE): Promise<StartedOn | null> {
  const top = await git(from, 'rev-parse', '--show-toplevel');
  if (top.exitCode !== 0) return null;
  const root = top.stdout.trim();
  const [branch, head] = await Promise.all([
    git(root, 'symbolic-ref', '--short', '-q', 'HEAD'),
    git(root, 'log', '-1', '--format=%H%x00%s'),
  ]);
  if (head.exitCode !== 0) return null;
  const [commit, subject] = head.stdout.trim().split('\0');
  return {
    root,
    branch: branch.exitCode === 0 ? branch.stdout.trim() || null : null,
    commit: commit!,
    subject: subject ?? '',
  };
}

/**
 * The build against `origin/<base>` as the checkout's refs have it now. signald doesn't fetch:
 * every worktree shares these refs, so any agent's `git fetch` moves `origin/main` for us.
 */
export async function readServedBuild(started: StartedOn, base = 'main'): Promise<ServedBuild> {
  const remote = `refs/remotes/origin/${base}`;
  const [tip, counts, log] = await Promise.all([
    git(started.root, 'rev-parse', '--verify', '-q', remote),
    git(started.root, 'rev-list', '--left-right', '--count', `${remote}...${started.commit}`),
    git(started.root, 'log', '--format=%s', `${started.commit}..${remote}`),
  ]);
  const sides = tip.exitCode === 0 && counts.exitCode === 0 ? parseLeftRight(counts.stdout) : null;
  return {
    ...started,
    base,
    baseCommit: tip.exitCode === 0 ? tip.stdout.trim() : null,
    behind: sides?.left ?? null,
    ahead: sides?.right ?? null,
    missing: sides && log.exitCode === 0 ? missingNumbers(log.stdout) : [],
  };
}

/**
 * `git rev-list --left-right --count A...B` prints `<only in A>\t<only in B>`. With A the base
 * and B the build, left is how far behind the build is and right how far ahead. Null when the
 * output isn't two counts.
 */
export function parseLeftRight(stdout: string): { left: number; right: number } | null {
  const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(stdout);
  if (!match) return null;
  return { left: Number(match[1]), right: Number(match[2]) };
}

/**
 * The numbers the missing commits are known by, from their subjects (`git log --format=%s`):
 * the first of a subject's closing `(#n)` groups, which is the issue when a squash merge names
 * both (`Proposal panel … (#108) (#123)` → 108) and the PR when it names one. Unique, ascending.
 */
export function missingNumbers(subjects: string): number[] {
  const found = new Set<number>();
  for (const line of subjects.split('\n')) {
    const tail = /((?:\(#\d+\)\s*)+)$/.exec(line.trim());
    const first = tail && /#(\d+)/.exec(tail[1]!);
    if (first) found.add(Number(first[1]));
  }
  return [...found].sort((a, b) => a - b);
}
