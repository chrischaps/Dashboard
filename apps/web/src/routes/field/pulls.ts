import type { PullRequest, Snapshot } from '@signal/shared';
import { openPulls, reviewStanding } from '@signal/shared';

export { STATUS_ORDER, openPulls, pullStatus, reviewQueue } from '@signal/shared';
export type { PullStatus, ReviewPull } from '@signal/shared';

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

/** Ready PRs per project: the Field pane's badge. */
export function readyByProject(state: Snapshot): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of openPulls(state)) {
    if (p.status === 'ready') out.set(p.pr.projectId, (out.get(p.pr.projectId) ?? 0) + 1);
  }
  return out;
}
