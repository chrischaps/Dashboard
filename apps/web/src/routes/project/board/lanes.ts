import type { Issue, PullRequest, Session, SessionStatus, Snapshot } from '@signal/shared';
import { CLAIM_TTL_MS, epicStage, heldAfterMerge, issueKey, pullSession } from '@signal/shared';
import {
  blockedRuns,
  offBase,
  stalls,
  type BlockedRun,
  type OffBase,
  type Stall,
} from '../../field/epicRuns';
import { needsYou, type Decision } from '../../field/needs';
import { pullStatus, STATUS_ORDER as PULL_ORDER, type PullStatus } from '../../field/pulls';

/**
 * The Board (#14, DESIGN.md §4): where every agent and every decision stands for one project,
 * in six lanes. Pure, so the lanes can be checked against the CLI and GitHub at one moment.
 *
 * - Working: this project's sessions working or waiting on you (#9), busiest first.
 * - Idle: live sessions sitting still, except those whose issue has closed: their work landed.
 * - Claimed: `claim/*` branches (#8) no live session here is on, stale past 24 hours.
 * - Review: open PRs (#77, #78), ready first, then needs a fix, running, drafts; oldest first.
 * - Landed today: issues closed and PRs merged since local midnight, newest first, with any
 *   idle session still open on one; an earlier landing shows too while such a session lingers.
 *   A merged PR rides on its issue's card when the issue landed too. A card whose claim is
 *   still held says so (#80): merging never releases it, only the claiming session does.
 * - Decide: Needs you (#12) narrowed to this project, oldest first, and the branches of an epic
 *   run a failure holds (#167).
 *
 * Under Working, after the queue, the epic runs waiting on a merge (#167): dashed like queued
 * cards, but they take no slot.
 *
 * A card on an epic whose sub-issues are all closed says it's ready to close out (#134): its
 * work has landed, but its own Done-when hasn't been checked end to end yet.
 */
export interface Board {
  working: WorkingCard[];
  idle: WorkingCard[];
  claimed: ClaimCard[];
  review: ReviewCard[];
  landed: LandedCard[];
  decide: Decision[];
  /** Epic runs waiting on what they depend on, or paused behind a failure (#167). */
  blocked: BlockedRun[];
  /** Failed or stopped sub-issues of an epic run, holding the runs behind them (#167). */
  stalls: Stall[];
}

export interface WorkingCard {
  session: Session;
  /** The issue its name points at, when the snapshot has it. */
  issue: Issue | null;
  /** On an open issue nobody has claimed: the claim rule was skipped. */
  unclaimed: boolean;
  /** On an epic whose sub-issues are all closed (#134). */
  closeout: boolean;
}

export interface ClaimCard {
  issue: Issue;
  /** Held past the 24 hours a claim lasts (CLAUDE.md): another agent may `--steal` it. */
  stale: boolean;
  /** An epic whose sub-issues are all closed (#134). */
  closeout: boolean;
}

/** How long a claim lasts before it can be stolen; signald's release route (#209) uses the same. */
export { CLAIM_TTL_MS };

export interface ReviewCard {
  pr: PullRequest;
  status: PullStatus;
  /** The issue it closes or is named for, when the snapshot has it. */
  issue: Issue | null;
  /** The session working it, if one is live (`pullSession`). */
  session: Session | null;
  /** An epic run's sub-issue PR on a base other than the default, whose merge won't close it (#200). */
  offBase: OffBase | null;
}

/** An issue closed today, a PR merged today, or both when the PR closed the issue. */
export interface LandedCard {
  issue: Issue | null;
  pr: PullRequest | null;
  /** When it closed or merged, whichever is later. */
  closedAt: string;
  /** Closed before local midnight: here only because a session on it is still open. */
  earlier: boolean;
  /** Idle sessions still open on it. Its work is done; they hold RAM until they're closed. */
  lingering: Session[];
  /** Its claim, still held after it landed: the claiming session (or `land`) releases it. */
  held: { n: number; by: string } | null;
}

const closesOut = (issue: Issue | null) => issue != null && epicStage(issue) === 'closeout';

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

  const cards = sessions
    .map((session) => {
      const issue = issueOf(session.issueN);
      // Only an issue the snapshot knows is open can be called unclaimed; an unknown one isn't evidence.
      const unclaimed = issue != null && issue.state === 'open' && issue.claimedBy == null;
      return { session, issue, unclaimed, closeout: closesOut(issue) };
    })
    .sort(
      (a, b) =>
        STATUS_ORDER[a.session.status] - STATUS_ORDER[b.session.status] ||
        b.session.startedAt.localeCompare(a.session.startedAt) ||
        a.session.sessionId.localeCompare(b.session.sessionId),
    );
  const working = cards.filter((c) => c.session.status !== 'idle');
  // An idle session on a closed issue has nothing left to do: it shows on its Landed card.
  const landedOn = (c: WorkingCard) => c.session.status === 'idle' && c.issue?.state === 'closed';
  const idle = cards.filter((c) => c.session.status === 'idle' && !landedOn(c));
  const lingering = new Map<number, Session[]>();
  for (const c of cards.filter(landedOn))
    lingering.set(c.issue!.n, [...(lingering.get(c.issue!.n) ?? []), c.session]);

  // A claim a live session here is on already shows on that session's card.
  const onHand = new Set(sessions.map((s) => s.issueN));
  const claimed = issues
    .filter((i) => i.claimedBy != null && !onHand.has(i.n))
    .map((issue) => ({
      issue,
      stale: !!issue.claimedAt && now - Date.parse(issue.claimedAt) > CLAIM_TTL_MS,
      closeout: closesOut(issue),
    }))
    .sort(
      (a, b) =>
        (b.issue.claimedAt ?? '').localeCompare(a.issue.claimedAt ?? '') || a.issue.n - b.issue.n,
    );

  const pulls = Object.values(state.pulls).filter((p) => p.projectId === projectId);
  const review = pulls
    .filter((pr) => pr.state === 'open')
    .map((pr): ReviewCard => {
      const session = pullSession(pr, state.sessions, state.worktrees);
      return {
        pr,
        status: pullStatus(pr),
        issue: issueOf(pr.issueN),
        session: session && isLive(session) ? session : null,
        offBase: offBase(state, pr),
      };
    })
    .sort(
      (a, b) =>
        PULL_ORDER[a.status] - PULL_ORDER[b.status] ||
        a.pr.createdAt.localeCompare(b.pr.createdAt) ||
        a.pr.n - b.pr.n,
    );

  const midnight = startOfDay(now);
  const today = (iso: string | null | undefined): iso is string =>
    !!iso && Date.parse(iso) >= midnight;
  const landed: LandedCard[] = issues
    .filter(
      (i): i is Issue & { closedAt: string } =>
        i.state === 'closed' && !!i.closedAt && (today(i.closedAt) || lingering.has(i.n)),
    )
    .map((issue) => ({
      issue,
      pr: null,
      closedAt: issue.closedAt,
      earlier: !today(issue.closedAt),
      lingering: lingering.get(issue.n) ?? [],
      held: issue.claimedBy ? { n: issue.n, by: issue.claimedBy } : null,
    }));
  for (const pr of pulls) {
    if (pr.state !== 'merged' || !today(pr.mergedAt)) continue;
    const card = landed.find((c) => c.issue && !c.pr && c.issue.n === pr.issueN);
    if (card) {
      card.pr = pr;
      if (pr.mergedAt > card.closedAt) card.closedAt = pr.mergedAt;
      card.earlier = false;
    } else
      landed.push({
        issue: issueOf(pr.issueN),
        pr,
        closedAt: pr.mergedAt,
        earlier: false,
        lingering: [],
        held: heldAfterMerge(pr, state.issues),
      });
  }
  landed.sort(
    (a, b) =>
      b.closedAt.localeCompare(a.closedAt) || (a.issue?.n ?? a.pr!.n) - (b.issue?.n ?? b.pr!.n),
  );

  // The same selector as the Field's Needs you, so the two can never disagree.
  const decide = needsYou(state, now).filter((d) => d.issue.projectId === projectId);

  return {
    working,
    idle,
    claimed,
    review,
    landed,
    decide,
    blocked: blockedRuns(state, projectId),
    stalls: stalls(state, now).filter((s) => s.projectId === projectId),
  };
}
