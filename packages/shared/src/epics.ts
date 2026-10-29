import type { Issue } from './model.ts';

// Epics (#134). An epic is a tracking issue: its work lives in its sub-issues, each claimed and
// landed on its own, and the next-issue skill never picks the epic itself. GitHub doesn't close
// a parent when its children close, so once every sub-issue is closed the epic is "ready to
// close out": someone checks its own Done-when end to end (the close-epic skill) before it
// closes. #101 sat at 7/7 while filing from Signal still failed (#127, #129).

/** The label an epic carries. An issue with sub-issues counts as one either way. */
export const EPIC_LABEL = 'epic';

/**
 * Where an epic stands, or null for an issue that isn't one, or is closed.
 *   tracking  some sub-issues are still open (or none are linked yet): agents work those
 *   closeout  every sub-issue is closed and the epic is still open: verify, then close it
 */
export type EpicStage = 'tracking' | 'closeout';

type EpicLike = Pick<Issue, 'state' | 'labels' | 'subIssues'>;

export const isEpic = (i: Pick<Issue, 'labels' | 'subIssues'>): boolean =>
  i.labels.includes(EPIC_LABEL) || (i.subIssues?.total ?? 0) > 0;

export function epicStage(i: EpicLike): EpicStage | null {
  if (i.state !== 'open' || !isEpic(i)) return null;
  const sub = i.subIssues;
  return sub && sub.total > 0 && sub.completed >= sub.total ? 'closeout' : 'tracking';
}

/** "3/7 sub-issues closed", or null when it has none. */
export function subIssueProgress(i: Pick<Issue, 'subIssues'>): string | null {
  const sub = i.subIssues;
  if (!sub || sub.total === 0) return null;
  return `${sub.completed}/${sub.total} sub-issue${sub.total === 1 ? '' : 's'} closed`;
}
