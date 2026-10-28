import type { Issue, Session, SessionStatus, Snapshot } from '@signal/shared';
import { issueKey } from '@signal/shared';
import { needsYou, type Decision } from '../../field/needs';

/**
 * The Board (#14, DESIGN.md §4): where every agent and every decision stands for one project,
 * in four lanes. Pure, so the lanes can be checked against the CLI and GitHub at one moment.
 *
 * - Working: this project's live sessions (#9), busiest first.
 * - Claimed: every `claim/*` branch (#8), the issue it holds and whether a session here has it.
 * - Landed today: issues closed since local midnight (#7's `closedAt`), newest first.
 * - Decide: Needs you (#12) narrowed to this project, oldest first.
 */
export interface Board {
  working: WorkingCard[];
  claimed: ClaimCard[];
  landed: LandedCard[];
  decide: Decision[];
}

export interface WorkingCard {
  session: Session;
  /** The issue its name points at, when the snapshot has it. */
  issue: Issue | null;
}

export interface ClaimCard {
  issue: Issue;
  /** The local session working the claim, if any. */
  session: Session | null;
  /** No session on this machine has it: another machine or the cloud holds the branch. */
  elsewhere: boolean;
}

export interface LandedCard {
  issue: Issue;
  closedAt: string;
}

/** Sessions that still count: a finished or failed one has left the Board. */
export const isLive = (s: Session): boolean => s.status !== 'done' && s.status !== 'failed';

const STATUS_ORDER: Record<SessionStatus, number> = {
  working: 0,
  waiting: 1,
  idle: 2,
  done: 3,
  failed: 4,
};

/** Local midnight of the day `now` falls in. */
export function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function board(state: Snapshot, projectId: string, now = Date.now()): Board {
  const issues = Object.values(state.issues).filter((i) => i.projectId === projectId);
  const sessions = Object.values(state.sessions).filter(
    (s) => s.projectId === projectId && isLive(s),
  );
  const issueOf = (n: number | null) =>
    n == null ? null : (state.issues[issueKey(projectId, n)] ?? null);

  const working = sessions
    .map((session) => ({ session, issue: issueOf(session.issueN) }))
    .sort(
      (a, b) =>
        STATUS_ORDER[a.session.status] - STATUS_ORDER[b.session.status] ||
        b.session.startedAt.localeCompare(a.session.startedAt) ||
        a.session.sessionId.localeCompare(b.session.sessionId),
    );

  const claimed = issues
    .filter((i) => i.claimedBy != null)
    .map((issue) => {
      const session = sessions.find((s) => s.issueN === issue.n) ?? null;
      return { issue, session, elsewhere: session == null };
    })
    .sort(
      (a, b) =>
        (b.issue.claimedAt ?? '').localeCompare(a.issue.claimedAt ?? '') || a.issue.n - b.issue.n,
    );

  const midnight = startOfDay(now);
  const landed = issues
    .filter(
      (i): i is Issue & { closedAt: string } =>
        i.state === 'closed' && !!i.closedAt && Date.parse(i.closedAt) >= midnight,
    )
    .map((issue) => ({ issue, closedAt: issue.closedAt }))
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt) || a.issue.n - b.issue.n);

  // The same selector as the Field's Needs you, so the two can never disagree.
  const decide = needsYou(state, now).filter((d) => d.issue.projectId === projectId);

  return { working, claimed, landed, decide };
}
