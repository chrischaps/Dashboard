import type { Issue, Session, SessionStatus, Snapshot } from '@signal/shared';
import { issueKey } from '@signal/shared';
import { needsYou, type Decision } from '../../field/needs';

/**
 * The Board (#14, DESIGN.md §4): where every agent and every decision stands for one project,
 * in four lanes. Pure, so the lanes can be checked against the CLI and GitHub at one moment.
 *
 * - Working: this project's live sessions (#9), busiest first.
 * - Idle: live sessions sitting still, except those whose issue has closed: their work landed.
 * - Claimed: every `claim/*` branch (#8), the issue it holds and whether a session here has it.
 * - Landed today: issues closed since local midnight (#7's `closedAt`), newest first, with any
 *   idle session still open on one; an earlier landing shows too while such a session lingers.
 * - Decide: Needs you (#12) narrowed to this project, oldest first.
 */
export interface Board {
  working: WorkingCard[];
  idle: WorkingCard[];
  claimed: ClaimCard[];
  landed: LandedCard[];
  decide: Decision[];
}

export interface WorkingCard {
  session: Session;
  /** The issue its name points at, when the snapshot has it. */
  issue: Issue | null;
  /** On an open issue nobody has claimed: the claim rule was skipped. */
  unclaimed: boolean;
}

export interface ClaimCard {
  issue: Issue;
  /** Held past the 24 hours a claim lasts (CLAUDE.md): another agent may `--steal` it. */
  stale: boolean;
}

/** How long a claim lasts before it can be stolen. */
export const CLAIM_TTL_MS = 24 * 3_600_000;

export interface LandedCard {
  issue: Issue;
  closedAt: string;
  /** Closed before local midnight: here only because a session on it is still open. */
  earlier: boolean;
  /** Idle sessions still open on it. Its work is done; they hold RAM until they're closed. */
  lingering: Session[];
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

  const cards = sessions
    .map((session) => {
      const issue = issueOf(session.issueN);
      // Only an issue the snapshot knows is open can be called unclaimed; an unknown one isn't evidence.
      const unclaimed = issue != null && issue.state === 'open' && issue.claimedBy == null;
      return { session, issue, unclaimed };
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
    }))
    .sort(
      (a, b) =>
        (b.issue.claimedAt ?? '').localeCompare(a.issue.claimedAt ?? '') || a.issue.n - b.issue.n,
    );

  const midnight = startOfDay(now);
  const landed = issues
    .filter(
      (i): i is Issue & { closedAt: string } =>
        i.state === 'closed' &&
        !!i.closedAt &&
        (Date.parse(i.closedAt) >= midnight || lingering.has(i.n)),
    )
    .map((issue) => ({
      issue,
      closedAt: issue.closedAt,
      earlier: Date.parse(issue.closedAt) < midnight,
      lingering: lingering.get(issue.n) ?? [],
    }))
    .sort((a, b) => b.closedAt.localeCompare(a.closedAt) || a.issue.n - b.issue.n);

  // The same selector as the Field's Needs you, so the two can never disagree.
  const decide = needsYou(state, now).filter((d) => d.issue.projectId === projectId);

  return { working, idle, claimed, landed, decide };
}
