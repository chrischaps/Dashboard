// Request changes (#81): line comments written in PR focus's diff, sent as one GitHub review,
// and handed back to the agent that wrote the PR. The verbs are #80's (`pr-actions.ts`,
// `review` and `handoff`); this is what they carry and how the handoff is decided.
//
// Every PR here is opened by the GitHub user Chris reviews as, and GitHub refuses
// `REQUEST_CHANGES` (like `APPROVE`) on your own PR. So a request for changes is a `COMMENT`
// review whose body starts "Changes requested:", which is also how Signal finds it again.

import type { PullRequest, Session } from './model.ts';
import type { Run } from './actions.ts';
import type { Snapshot } from './events.ts';
import type { PullCheck } from './pulls.ts';
import { pullSession } from './model.ts';

/** The words a review starts with when it asks for changes; the collector looks for them. */
export const CHANGES_PREFIX = 'Changes requested:';

export const isChangesRequest = (body: string | null | undefined): boolean =>
  !!body && body.trimStart().startsWith(CHANGES_PREFIX);

/** One line, or a range of lines in one hunk, as a review comment names it (`DiffLineRef`). */
export interface ReviewSpot {
  path: string;
  side: 'old' | 'new';
  line: number;
  /** A range's first line; null for one line. */
  start: { side: 'old' | 'new'; line: number } | null;
}

/** A line comment written in PR focus and not yet sent: kept in localStorage by PR and head. */
export interface ReviewDraft extends ReviewSpot {
  id: string;
  body: string;
  /** When it was written. */
  at: string;
}

/** The longest summary or line comment Signal sends; GitHub's own limit is 65,536. */
export const MAX_REVIEW_TEXT = 60_000;
/** More line comments than this in one review is a rewrite, not a review. */
export const MAX_REVIEW_COMMENTS = 50;

/**
 * "Changes requested: <summary>", or a line saying where to look when there's no summary. A
 * summary alone is a general request; line comments alone point at their lines.
 */
export function reviewBody(summary: string, comments: number): string {
  const said = summary.trim();
  if (said) return `${CHANGES_PREFIX} ${said}`;
  return `${CHANGES_PREFIX} see the ${comments === 1 ? 'line comment' : `${comments} line comments`}.`;
}

/**
 * Request resolution's summary: a request for changes like any other (the collector finds it,
 * and the PR reads "agent working" until a push), whose one change is to clear the conflicts.
 * A note from Chris (which side wins, what to keep) follows it.
 */
export function conflictsSummary(baseRef: string, note = ''): string {
  const said = note.trim();
  return `Resolve the merge conflicts with ${baseRef}.${said ? ` ${said}` : ''}`;
}

/** Whether a review is Request resolution's, so the brief says how to resolve them. */
export const isConflictsRequest = (body: string | null | undefined): boolean =>
  !!body && body.trimStart().startsWith(`${CHANGES_PREFIX} Resolve the merge conflicts with `);

/** The most check names Request CI fix's summary spells out; the brief has them all. */
const CI_NAMES = 6;

/**
 * Request CI fix's summary (#142): Request resolution's sibling for a PR whose checks failed. A
 * request for changes like any other, so the PR reads "agent working" until a push, whose one
 * change is to make the named checks pass. Chris's note follows it.
 */
export function ciSummary(failing: readonly Pick<PullCheck, 'name'>[], note = ''): string {
  const names = [...new Set(failing.map((c) => c.name.trim()).filter(Boolean))];
  const shown = names.slice(0, CI_NAMES).join(', ');
  const more = names.length > CI_NAMES ? ` and ${names.length - CI_NAMES} more` : '';
  const said = note.trim();
  return `Fix the failing check${names.length === 1 ? '' : 's'}${names.length ? `: ${shown}${more}` : ''}.${said ? ` ${said}` : ''}`;
}

/** Whether a review is Request CI fix's, so the brief lists the checks and their logs. */
export const isCiRequest = (body: string | null | undefined): boolean =>
  !!body && body.trimStart().startsWith(`${CHANGES_PREFIX} Fix the failing check`);

const SIDE = { old: 'LEFT', new: 'RIGHT' } as const;

/**
 * The body of `POST /repos/{r}/pulls/{n}/reviews`: one `COMMENT` review pinned to the commit
 * whose diff was on screen, with every line comment. A range is `start_line`..`line`.
 */
export function reviewPayload(
  commitId: string,
  summary: string,
  drafts: readonly Pick<ReviewDraft, keyof ReviewSpot | 'body'>[],
) {
  return {
    commit_id: commitId,
    event: 'COMMENT' as const,
    body: reviewBody(summary, drafts.length),
    comments: drafts.map((d) => ({
      path: d.path,
      body: d.body.trim(),
      line: d.line,
      side: SIDE[d.side],
      ...(d.start && (d.start.line !== d.line || d.start.side !== d.side)
        ? { start_line: d.start.line, start_side: SIDE[d.start.side] }
        : {}),
    })),
  };
}

/**
 * Checks drafts as they arrive from the UI; the error says which one is wrong. None at all is
 * fine when there's a summary: a request for changes in general, about no line in particular.
 */
export function checkDrafts(
  input: unknown,
  summary = '',
): { ok: true; drafts: ReviewDraft[] } | { ok: false; error: string } {
  if (input === undefined || (Array.isArray(input) && input.length === 0))
    return summary.trim()
      ? { ok: true, drafts: [] }
      : { ok: false, error: 'a review needs a line comment or a summary' };
  if (!Array.isArray(input)) return { ok: false, error: 'comments must be a list' };
  if (input.length > MAX_REVIEW_COMMENTS)
    return { ok: false, error: `at most ${MAX_REVIEW_COMMENTS} line comments in one review` };
  const line = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
  const side = (v: unknown): v is 'old' | 'new' => v === 'old' || v === 'new';
  const drafts: ReviewDraft[] = [];
  for (const [i, raw] of input.entries()) {
    const d = raw as Partial<ReviewDraft> | null;
    const bad = (why: string) => ({ ok: false as const, error: `line comment ${i + 1}: ${why}` });
    if (!d || typeof d !== 'object') return bad('not an object');
    if (typeof d.path !== 'string' || !d.path || d.path.length > 1000) return bad('no file');
    if (!line(d.line) || !side(d.side)) return bad('no line');
    if (d.start != null && (!line(d.start.line) || !side(d.start.side)))
      return bad('a range needs a first line');
    if (typeof d.body !== 'string' || !d.body.trim()) return bad('it says nothing');
    if (d.body.length > MAX_REVIEW_TEXT) return bad('too long');
    drafts.push({
      id: typeof d.id === 'string' ? d.id : String(i),
      path: d.path,
      side: d.side,
      line: d.line,
      start: d.start ? { side: d.start.side, line: d.start.line } : null,
      body: d.body,
      at: typeof d.at === 'string' ? d.at : '',
    });
  }
  return { ok: true, drafts };
}

/** `src/x.ts:12` or `src/x.ts:10–14`. */
export const spotLabel = (s: ReviewSpot): string =>
  `${s.path}:${s.start && s.start.line !== s.line ? `${s.start.line}–${s.line}` : s.line}`;

// --- The review on GitHub ------------------------------------------------------------------

/** The newest "Changes requested:" review on a PR, as the collector reads it (#81). */
export interface PullReview {
  /** The commit it was pinned to: the head Chris read. */
  sha: string;
  at: string;
  url: string;
}

/** A review Signal sent, as the `review` verb answers it. */
export interface SentReview {
  id: number;
  url: string;
  commitId: string;
  body: string;
  comments: {
    path: string;
    line: number | null;
    /** A range's first line. */
    startLine?: number | null;
    body: string;
    url: string;
  }[];
}

/**
 * Where a PR stands after a request for changes:
 *   working  the review is on the head: the agent hasn't pushed since
 *   since    a commit landed after it: ready again, and PR focus offers the change since
 */
export function reviewStanding(
  pr: Pick<PullRequest, 'headSha'> & { review?: PullReview | null },
): 'working' | 'since' | null {
  if (!pr.review) return null;
  return pr.review.sha === pr.headSha ? 'working' : 'since';
}

// --- Handing it to the agent ---------------------------------------------------------------

/**
 * How the review reaches an agent. Claude Code has no command that types into a running
 * session (`claude` has attach, logs, stop, rm and respawn), so:
 *
 *   resume  `claude --bg --resume <id> <brief>` in the session's folder: the same conversation,
 *           continued in the background under the same id. A live background session that's
 *           between turns (idle, waiting, done) is stopped first, so the resume doesn't fork a
 *           copy beside it. Nothing it was doing is lost: it wasn't doing anything.
 *   copy    a session that's mid-turn, or one the Claude app or a terminal owns: Signal doesn't
 *           interrupt it. The brief is copied, and one click opens the session (attach, #23, or
 *           the app) to paste it in. `interrupt` turns a busy background one into a resume.
 *   cloud   `claude -p <brief> --cloud <id> --output-format json`: the cloud's follow-up (§8).
 *   launch  no session left: a new `claude --bg` (#22's runner) in the PR's worktree, or a new
 *           worktree that checks out the PR's branch when none has it.
 */
export type HandoffRoute =
  | {
      how: 'resume';
      sessionId: string;
      name: string;
      cwd: string | null;
      /** A live background session: `claude stop` before the resume. */
      stopFirst: boolean;
      why: string;
    }
  | {
      how: 'copy';
      sessionId: string;
      name: string;
      kind: string;
      status: string;
      why: string;
    }
  | { how: 'cloud'; sessionId: string; url: string | null; why: string }
  | {
      how: 'launch';
      /** The worktree on the PR's branch; null makes a new one beside the checkout. */
      cwd: string | null;
      name: string;
      why: string;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const samePath = (a: string | null, b: string) =>
  a !== null && a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();
const isBusy = (s: Session) => s.status === 'working';

/**
 * Who gets the review. The session that wrote the PR, if Signal can see it (`pullSession`,
 * then the newest agent run Signal launched for its issue), else a new one.
 */
export function handoffRoute(
  pr: PullRequest,
  state: Pick<Snapshot, 'sessions' | 'worktrees' | 'runs'>,
  opts: { interrupt?: boolean } = {},
): HandoffRoute {
  const live = pullSession(pr, state.sessions, state.worktrees);
  if (live && live.status !== 'failed') {
    const name = live.name || live.sessionId.slice(0, 8);
    if (live.kind !== 'background')
      return {
        how: 'copy',
        sessionId: live.sessionId,
        name,
        kind: live.kind,
        status: live.status,
        why: `${name} is open in the Claude app, which nothing outside it can type into. Paste the brief there.`,
      };
    if (isBusy(live) && !opts.interrupt)
      return {
        how: 'copy',
        sessionId: live.sessionId,
        name,
        kind: live.kind,
        status: live.status,
        why: `${name} is mid-turn. Attach and paste the brief, or interrupt it.`,
      };
    return {
      how: 'resume',
      sessionId: live.sessionId,
      name,
      cwd: live.cwd,
      stopFirst: true,
      why: isBusy(live)
        ? `${name} is stopped mid-turn and resumed with the review.`
        : `${name} is ${live.status}: it's stopped and resumed with the review, same conversation.`,
    };
  }

  // A session that has ended leaves the list, but Signal's run of it stays: one launched for
  // the PR's issue, or one that worked in the PR's worktree (a fixer from an earlier review).
  const tree = Object.values(state.worktrees).find(
    (w) => w.projectId === pr.projectId && w.branch === pr.headRef,
  );
  const worktreeOf = (r: Run) => {
    const w = (r.result as { worktree?: unknown } | null)?.worktree;
    return typeof w === 'string' ? w : null;
  };
  const run = Object.values(state.runs)
    .filter(
      (r: Run) =>
        r.kind === 'agent' &&
        r.sessionId &&
        r.projectId === pr.projectId &&
        ((pr.issueN !== null && r.issueN === pr.issueN) ||
          (tree !== undefined && samePath(worktreeOf(r), tree.path))),
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  if (run?.sessionId?.startsWith('session_'))
    return {
      how: 'cloud',
      sessionId: run.sessionId,
      url: run.url,
      why: 'It ran in the cloud: the review goes to it as a follow-up.',
    };
  if (run?.sessionId && UUID.test(run.sessionId))
    return {
      how: 'resume',
      sessionId: run.sessionId,
      name: pr.issueN !== null ? `#${pr.issueN}` : run.sessionId.slice(0, 8),
      cwd: worktreeOf(run),
      stopFirst: false,
      why: 'Its session has ended: it resumes with the review, same conversation.',
    };

  return {
    how: 'launch',
    cwd: tree?.path ?? null,
    name: reviewSessionName(pr),
    why: tree
      ? `No session of it is left: a new one starts in its worktree.`
      : `No session or worktree of it is left: a new one checks out ${pr.headRef} in a new worktree.`,
  };
}

/**
 * A launched fixer's name. `#N` ties it to the issue (DESIGN.md §8); a PR with no issue says
 * "PR 95" without the `#`, which the Board would read as an issue.
 */
export const reviewSessionName = (pr: Pick<PullRequest, 'n' | 'issueN' | 'title'>): string =>
  `${pr.issueN !== null ? `#${pr.issueN} ` : ''}review fixes · PR ${pr.n} · ${pr.title}`.slice(
    0,
    80,
  );

/** `:12`, `:10–14`, or nothing for a comment GitHub has no line for. */
const lineSpan = (c: { line: number | null; startLine?: number | null }): string =>
  c.line ? `:${c.startLine && c.startLine !== c.line ? `${c.startLine}–` : ''}${c.line}` : '';

/** The `gh` that prints a failing job's log, from its page's URL; null for a commit status. */
export function failedLogCommand(projectId: string, url: string | null): string | null {
  const job = url?.match(/\/actions\/runs\/(\d+)\/job\/(\d+)/);
  return job ? `gh run view ${job[1]} --job ${job[2]} --log-failed -R ${projectId}` : null;
}

/**
 * What the agent is told: the review word for word, every comment with its link, and how. A
 * Request CI fix review also gets `failing`, the checks that failed on the PR's head (the
 * daemon reads them from the PR), each with its log.
 */
export function handoffBrief(
  pr: Pick<PullRequest, 'projectId' | 'n' | 'url' | 'headRef' | 'baseRef' | 'title'>,
  review: Pick<SentReview, 'url' | 'body' | 'commitId' | 'comments'>,
  how: HandoffRoute['how'],
  failing: readonly Pick<PullCheck, 'name' | 'workflow' | 'url'>[] = [],
): string {
  const lines = [
    `Chris reviewed pull request #${pr.n} in ${pr.projectId} ("${pr.title}", ${pr.url}) in Signal and asked for changes.`,
    `The review is on commit ${review.commitId.slice(0, 12)}: ${review.url}`,
    '',
    '----- the review -----',
    review.body.trim(),
    '----- end of the review -----',
  ];
  if (review.comments.length > 0) {
    lines.push('', `Line comments (${review.comments.length}):`);
    review.comments.forEach((c, i) => {
      lines.push(
        `${i + 1}. ${c.path}${lineSpan(c)} (${c.url})`,
        ...c.body
          .trim()
          .split('\n')
          .map((l) => `   ${l}`),
      );
    });
  }
  if (isConflictsRequest(review.body)) {
    lines.push(
      '',
      how === 'launch'
        ? `You're new to this PR. Its branch is ${pr.headRef}: work on that branch (if this worktree isn't on it, \`git fetch origin ${pr.headRef}\` and switch to it), and read the PR with gh.`
        : `Work on ${pr.headRef}, the PR's branch.`,
      `\`git fetch origin ${pr.baseRef}\`, then \`git merge origin/${pr.baseRef}\`. Merge, don't rebase: the branch is pushed and under review, so no force-push.`,
      `Resolve each conflict so both sides' intent survives: ${pr.baseRef}'s changes landed for a reason, and so did this PR's. Where they truly can't both stand, keep ${pr.baseRef}'s and redo this PR's change on top of it.`,
      'Run the tests and the typecheck, then commit the merge.',
      `Push to the same branch, ${pr.headRef}, so it lands on PR #${pr.n}. Don't open a new pull request.`,
      "If a conflict needs a decision the code can't make for you, stop and say which. If the claim hook refuses a commit, stop and say so; don't steal the claim.",
      "When you've pushed, say which files conflicted and how each was resolved, in a line or two.",
    );
    return lines.join('\n');
  }
  if (isCiRequest(review.body)) {
    lines.push('');
    if (failing.length > 0) {
      lines.push(`The checks that failed (${failing.length}):`);
      failing.forEach((c, i) => {
        const log = failedLogCommand(pr.projectId, c.url);
        lines.push(
          `${i + 1}. ${c.workflow ? `${c.workflow} / ` : ''}${c.name}: ${c.url ?? 'GitHub gives no log link for it'}`,
          ...(log ? [`   \`${log}\``] : []),
        );
      });
    } else {
      lines.push(
        `Signal couldn't read which checks failed: \`gh pr checks ${pr.n} -R ${pr.projectId}\` lists them.`,
      );
    }
    lines.push(
      '',
      how === 'launch'
        ? `You're new to this PR. Its branch is ${pr.headRef}: work on that branch (if this worktree isn't on it, \`git fetch origin ${pr.headRef}\` and switch to it), and read the PR with gh.`
        : `Work on ${pr.headRef}, the PR's branch.`,
      'Read each failing log first (`gh run view <run> --log-failed`, as above), then reproduce the failure locally before changing anything.',
      'Fix the cause in the code, not the check: no skipping, disabling or loosening a test or a workflow to make it pass. Fix only the checks named here; leave alone any that were still pending.',
      "If the logs show the failure has nothing to do with this PR's change (a flaky test, an outage, a runner or network problem), stop and say so instead of editing code.",
      'Run the tests and the typecheck, then commit the fix.',
      `Push to the same branch, ${pr.headRef}, so it lands on PR #${pr.n} and the checks run again. Don't open a new pull request, and don't force-push.`,
      "If the claim hook refuses a commit, stop and say so; don't steal the claim.",
      "When you've pushed, say what each check failed on and what you changed, in a line or two.",
    );
    return lines.join('\n');
  }
  lines.push(
    '',
    how === 'launch'
      ? `You're new to this PR. Its branch is ${pr.headRef}: work on that branch (if this worktree isn't on it, \`git fetch origin ${pr.headRef}\` and switch to it), read the PR and the review with gh, and make the changes.`
      : 'Make the changes it asks for.',
    `Commit them and push to the same branch, ${pr.headRef}, so they land on PR #${pr.n}. Don't open a new pull request.`,
    "If you disagree with a comment, say why in a reply on that comment instead of changing the code. If the claim hook refuses a commit, stop and say so; don't steal the claim.",
    "When you've pushed, say what changed in a line or two.",
  );
  return lines.join('\n');
}
