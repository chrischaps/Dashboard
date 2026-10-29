import type { PullRequest, Snapshot } from '@signal/shared';
import { pullKey, reviewStanding } from '@signal/shared';

/**
 * Where an open PR stands for review (#78). Every PR is opened by the GitHub user Chris
 * reviews as, so GitHub's review decision is always empty: readiness is worked out from the
 * PR itself.
 *
 * - draft: its agent hasn't finished.
 * - fix: its checks failed, or it conflicts with its base. It needs an agent, not a review.
 * - running: its checks are still running, or GitHub hasn't worked out whether it merges.
 * - changes: Chris asked for changes (#81) and the agent hasn't pushed since. Its agent's turn.
 * - ready: not a draft, checks green, mergeable. A decision for Chris, like `needs-decision`.
 *   After a request for changes, a new commit makes it ready again.
 *
 * A head with no checks at all (every TheCapitol PR) has nothing failing, so it can be ready.
 */
export type PullStatus = 'ready' | 'fix' | 'changes' | 'running' | 'draft';

export function pullStatus(pr: PullRequest): PullStatus {
  if (reviewStanding(pr) === 'working') return 'changes';
  if (pr.isDraft) return 'draft';
  if (pr.checks === 'failure' || pr.checks === 'error' || pr.mergeable === 'conflicting')
    return 'fix';
  if (pr.checks === 'pending' || pr.checks === 'expected' || pr.mergeable === 'unknown')
    return 'running';
  return 'ready';
}

/** Ready first, then the ones that need a fix, back with their agent, still running; drafts last. */
export const STATUS_ORDER: Record<PullStatus, number> = {
  ready: 0,
  fix: 1,
  changes: 2,
  running: 3,
  draft: 4,
};

/** A PR's CI in a few characters: "✓ CI", "✗ CI", "◌ CI", "no CI". */
export function checksLabel(pr: PullRequest): {
  text: string;
  tone: 'live' | 'attention' | 'signal' | 'muted';
} {
  switch (pr.checks) {
    case 'success':
      return { text: '✓ CI', tone: 'live' };
    case 'failure':
    case 'error':
      return { text: '✗ CI', tone: 'attention' };
    case 'pending':
    case 'expected':
      return { text: '◌ CI', tone: 'signal' };
    default:
      return { text: 'no CI', tone: 'muted' };
  }
}

/**
 * Whether it can merge, in the same glyph-then-name shape as `checksLabel` so the pair reads
 * as CI and merge (#143): "✓ merge", "✗ conflicts", "◌ merge ?" while GitHub works it out.
 */
export function mergeLabel(pr: PullRequest): {
  text: string;
  tone: 'live' | 'attention' | 'muted';
} {
  if (pr.mergeable === 'mergeable') return { text: '✓ merge', tone: 'live' };
  if (pr.mergeable === 'conflicting') return { text: '✗ conflicts', tone: 'attention' };
  return { text: '◌ merge ?', tone: 'muted' };
}

/** "+120 −8 · 5 files". */
export const sizeLabel = (pr: PullRequest): string =>
  `+${pr.additions} −${pr.deletions} · ${pr.changedFiles} ${pr.changedFiles === 1 ? 'file' : 'files'}`;

/** Why a PR that isn't ready isn't, in a word or two. */
export function blocker(pr: PullRequest): string | null {
  if (reviewStanding(pr) === 'working') return 'changes requested · agent working';
  if (pr.isDraft) return 'draft';
  if (pr.checks === 'failure' || pr.checks === 'error') return 'CI failing';
  if (pr.mergeable === 'conflicting') return 'conflicts';
  if (pr.checks === 'pending' || pr.checks === 'expected') return 'CI running';
  if (pr.mergeable === 'unknown') return 'mergeability unknown';
  return null;
}

/** One open PR as Needs you and the Board draw it. */
export interface ReviewPull {
  key: string;
  pr: PullRequest;
  projectName: string;
  status: PullStatus;
  days: number;
}

const DAY = 86_400_000;

/**
 * Every open PR across the registered repos, oldest first. Hidden projects aren't polled, so
 * their PRs don't count (the same rule as `needsYou`).
 */
export function openPulls(state: Snapshot, now = Date.now()): ReviewPull[] {
  const out: ReviewPull[] = [];
  for (const pr of Object.values(state.pulls)) {
    if (pr.state !== 'open') continue;
    const project = state.projects[pr.projectId];
    if (!project || project.hidden) continue;
    out.push({
      key: pullKey(pr.projectId, pr.n),
      pr,
      projectName: project.name,
      status: pullStatus(pr),
      days: Math.max(0, (now - Date.parse(pr.createdAt)) / DAY),
    });
  }
  return out.sort(
    (a, b) =>
      a.pr.createdAt.localeCompare(b.pr.createdAt) ||
      a.projectName.localeCompare(b.projectName) ||
      a.pr.n - b.pr.n,
  );
}

/** The PRs waiting on Chris (ready), and the ones waiting on an agent (fix), oldest first. */
export function reviewQueue(state: Snapshot, now = Date.now()) {
  const all = openPulls(state, now);
  return {
    ready: all.filter((p) => p.status === 'ready'),
    fix: all.filter((p) => p.status === 'fix'),
  };
}

/** Ready PRs per project: the Field pane's badge. */
export function readyByProject(state: Snapshot): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of openPulls(state)) {
    if (p.status === 'ready') out.set(p.pr.projectId, (out.get(p.pr.projectId) ?? 0) + 1);
  }
  return out;
}
