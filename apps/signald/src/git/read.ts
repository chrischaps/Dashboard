import type { GitState } from '@signal/shared';
import { inTime, run } from '../run.js';

/** How many weeks the sparkline shows (DESIGN.md §3). */
export const WEEKS = 8;

/**
 * Every git call here only reads. `--no-optional-locks` keeps `status` from refreshing the
 * index, which would write to the user's repo and wake our own watcher. One that runs past its
 * limit throws `TimedOut` (#331), so a repo that couldn't be read never looks like an empty one.
 */
const git = async (cwd: string, ...args: string[]) =>
  inTime(await run('git', ['--no-optional-locks', '-C', cwd, ...args]));

/**
 * The week boundaries the sparkline counts between: Monday 00:00 local time for each of the
 * `weeks` weeks ending with the current one, then next Monday as the end. Calendar weeks rather than rolling
 * 7-day windows, so a bar means "that week" and doesn't drift between recounts.
 */
export function weekBounds(now: Date, weeks = WEEKS): Date[] {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const bounds: Date[] = [];
  // setDate rather than adding 7 × 24 h, so a DST change doesn't move the boundary off midnight.
  for (let i = weeks - 1; i >= -1; i--) {
    const d = new Date(monday);
    d.setDate(d.getDate() - 7 * i);
    bounds.push(d);
  }
  return bounds;
}

/** Commits per week, oldest first. A commit exactly on a boundary belongs to the later week. */
export function bucket(commitSeconds: readonly number[], bounds: readonly Date[]): number[] {
  const counts = new Array<number>(bounds.length - 1).fill(0);
  for (const s of commitSeconds) {
    const ms = s * 1000;
    for (let i = 0; i < counts.length; i++) {
      if (ms >= bounds[i]!.getTime() && ms < bounds[i + 1]!.getTime()) {
        counts[i]!++;
        break;
      }
    }
  }
  return counts;
}

/**
 * A repo's git state, from its main checkout. Commits count across every local branch
 * (`--branches`), each commit once, by committer date: the same set and the same dates that
 * `git rev-list --count --branches --since --until` counts.
 */
export async function readGitState(
  projectId: string,
  path: string,
  now = new Date(),
): Promise<GitState | null> {
  const bounds = weekBounds(now);
  const [branch, last, log, dirty] = await Promise.all([
    git(path, 'symbolic-ref', '--short', '-q', 'HEAD'),
    git(
      path,
      'for-each-ref',
      '--sort=-committerdate',
      '--count=1',
      '--format=%(committerdate:unix)%00%(contents:subject)',
      'refs/heads',
    ),
    git(path, 'log', '--branches', `--since=${bounds[0]!.toISOString()}`, '--format=%ct'),
    countDirty(path),
  ]);
  // Not a repo any more (or git is missing): say nothing rather than publish zeros.
  if (log.exitCode !== 0 || last.exitCode !== 0 || dirty === null) return null;
  const [seconds, subject] = last.stdout.split('\0');
  return {
    projectId,
    branch: branch.exitCode === 0 ? branch.stdout.trim() || null : null,
    lastCommitAt: seconds ? new Date(Number(seconds) * 1000).toISOString() : null,
    lastCommitSubject: seconds ? (subject ?? '').trim() : null,
    dirtyCount: dirty,
    weekly: bucket(lines(log.stdout).map(Number), bounds),
    weeksFrom: bounds[0]!.toISOString(),
  };
}

/** `status --porcelain` lines, untracked files included; null when git can't read the tree. */
export async function countDirty(path: string): Promise<number | null> {
  const result = await git(path, 'status', '--porcelain');
  return result.exitCode === 0 ? lines(result.stdout).length : null;
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line.trim() !== '');
}
