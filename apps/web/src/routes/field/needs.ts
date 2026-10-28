import type { Issue, Snapshot } from '@signal/shared';
import { issueKey } from '@signal/shared';
import { webUrl } from './model';

/** The label that means "waiting on Chris: the options are written up" (#12). */
export const NEEDS_DECISION = 'needs-decision';

/** An open issue that's waiting for a decision. */
export const needsDecision = (issue: Issue): boolean =>
  issue.state === 'open' && issue.labels.includes(NEEDS_DECISION);

/** One decision as Needs you draws it. */
export interface Decision {
  key: string;
  issue: Issue;
  projectName: string;
  /** When it was opened, or its last update for an issue stored before #12. */
  since: string;
  days: number;
  /** The issue on GitHub; null when the project has no web remote. */
  href: string | null;
}

const DAY = 86_400_000;

/**
 * Every decision waiting across the registered repos, oldest first (DESIGN.md §2, #12). Hidden
 * projects aren't on the Field and aren't polled, so their issues don't count. The Field's
 * header count is this list's length, so the two can never disagree.
 */
export function needsYou(state: Snapshot, now = Date.now()): Decision[] {
  const out: Decision[] = [];
  for (const issue of Object.values(state.issues)) {
    if (!needsDecision(issue)) continue;
    const project = state.projects[issue.projectId];
    if (!project || project.hidden) continue;
    const since = issue.createdAt ?? issue.updatedAt;
    const web = webUrl(project.remote);
    out.push({
      key: issueKey(issue.projectId, issue.n),
      issue,
      projectName: project.name,
      since,
      days: Math.max(0, (now - Date.parse(since)) / DAY),
      href: web ? `${web}/issues/${issue.n}` : null,
    });
  }
  return out.sort(
    (a, b) =>
      a.since.localeCompare(b.since) ||
      a.projectName.localeCompare(b.projectName) ||
      a.issue.n - b.issue.n,
  );
}

/** "today", "1 day", "7 days": how long a decision has waited. */
export function waited(days: number): string {
  const d = Math.floor(days);
  if (d < 1) return 'today';
  return d === 1 ? '1 day' : `${d} days`;
}
