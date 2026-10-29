// PR actions (#80, #81): what PR focus asks signald to do to a pull request, and what comes back.
// The daemon half is apps/signald/src/routes/pr-actions.ts; each verb is one `gh pr …` argv.
//
// Every PR here is opened by the same GitHub user, so GitHub's own approval is impossible
// (`gh pr review --approve` refuses an author). Signal's approval is a merge, pinned to the head
// commit PR focus showed (`--match-head-commit`), like Sweep's plan hash: if the agent pushed
// after Chris looked, GitHub refuses and the pane reloads.

import type { Issue, Mergeable, PullRequest } from './model.ts';
import type { Run } from './actions.ts';
import type { PullDetail } from './pulls.ts';
import type { HandoffRoute, ReviewDraft, SentReview } from './review.ts';

/**
 *   merge    `gh pr merge <n> --<method> --match-head-commit <sha> [--delete-branch]`
 *   update   `gh pr update-branch <n>`: merge the base into a branch that's behind
 *   ready    `gh pr ready <n>`: a draft becomes ready for review
 *   close    `gh pr close <n> [--comment …]`
 *   comment  `gh pr comment <n> --body-file -`: an approval note
 *   review   `gh api --method POST repos/{r}/pulls/{n}/reviews --input -` (#81): the line
 *            comments and a summary as one COMMENT review, "Changes requested: …", pinned to the
 *            head PR focus showed; the JSON goes in on stdin
 *   handoff  (#81) that review to the agent: `claude --bg --resume`, a cloud follow-up, or a
 *            new `claude --bg` in the PR's worktree (`handoffRoute`, review.ts)
 */
export type PrVerb = 'merge' | 'update' | 'ready' | 'close' | 'comment' | 'review' | 'handoff';
export const PR_VERBS: readonly PrVerb[] = [
  'merge',
  'update',
  'ready',
  'close',
  'comment',
  'review',
  'handoff',
];

export type MergeMethod = 'squash' | 'merge' | 'rebase';
export const MERGE_METHODS: readonly MergeMethod[] = ['squash', 'merge', 'rebase'];

/** How a project merges: `mergeMethod` and `deleteBranch` in `signal.config.json`. */
export interface MergePolicy {
  method: MergeMethod;
  deleteBranch: boolean;
}

/** Squash, so each issue lands as one commit on main (Chris, 2026-10-29); branches are kept. */
export const DEFAULT_MERGE_POLICY: MergePolicy = { method: 'squash', deleteBranch: false };

/** The body of `POST /api/pull/<owner>/<repo>/<n>/<verb>`. */
export interface PrActionRequest {
  /** merge and review (required), update: the head commit PR focus showed. */
  headSha?: string;
  /** merge: an approval note, posted as a PR comment before the merge. comment: the comment. */
  body?: string;
  /** close: a comment saying why, posted with it. */
  comment?: string;
  /** review: what the line comments add up to, after "Changes requested:". */
  summary?: string;
  /** review: the drafted line comments. */
  comments?: ReviewDraft[];
  /** handoff: the review to hand over, as `review` answered it. */
  reviewId?: number;
  /** handoff: stop a background session that's mid-turn rather than leave the brief to paste. */
  interrupt?: boolean;
}

/** What the handoff did, and the brief it gave (or, for `copy`, left to paste). */
export interface HandoffResult {
  route: HandoffRoute;
  brief: string;
  /** The session that has the review now: the same one resumed, a cloud one, or a new one. */
  sessionId: string | null;
  /** A cloud session's page. */
  url: string | null;
  /** `launch`: the new session's run, so PR focus can say it's waiting for a slot (#133). */
  runId?: string | null;
}

/** Who still holds the PR's issue once it merged (only the claiming session may release it). */
export interface HeldClaim {
  n: number;
  by: string;
  /** The session working on the PR, when Signal sees one. */
  session: { sessionId: string; name: string; status: string; kind: string } | null;
}

export interface PrActionResult {
  verb: PrVerb;
  ok: boolean;
  /**
   * merge: GitHub refused because the head moved after the pane read it. The pane reloads and
   * says so; nothing was merged.
   */
  headMoved: boolean;
  /** What to show: gh's stdout when it worked, else its stderr. */
  message: string;
  /** gh's own words (stderr, else stdout), clipped: kept on the run for the record. */
  output: string;
  exitCode: number;
  /** Each gh call, as run (the binary left out). */
  argv: string[][];
  /** merge: whether the approval note went up first. */
  noted: boolean;
  /** merge: the issue's claim, still held, and the session that holds it, if live. */
  claim: HeldClaim | null;
  /** review: what GitHub made of it, with each line comment's link. */
  review?: SentReview | null;
  /** handoff: who has the review now. */
  handoff?: HandoffResult | null;
  ms: number;
}

export type PrActionResponse = PrActionResult & { run: Run };

/** Where the UI posts a verb (token required). */
export const prActionPath = (projectId: string, n: number, verb: PrVerb): string =>
  `/api/pull/${projectId.split('/').map(encodeURIComponent).join('/')}/${n}/${verb}`;

/** A full 40-hex commit: the only thing `--match-head-commit` gets. */
export const isCommitSha = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{40}$/.test(s);

/** Button and confirmation words for a method. */
export const METHOD_LABEL: Record<MergeMethod, string> = {
  squash: 'Squash & merge',
  merge: 'Merge commit',
  rebase: 'Rebase & merge',
};

// --- Whether it can merge ------------------------------------------------------------------

/** What PR focus needs to decide: the fetched detail, else the snapshot's headline. */
export type MergeFacts = Pick<PullDetail, 'state' | 'isDraft' | 'baseRef'> & {
  mergeable: Mergeable;
  mergeState: string;
  /** Each check's outcome; for the snapshot, its rollup stands in as one. */
  outcomes: string[];
};

export function mergeFacts(detail: PullDetail): MergeFacts {
  return {
    state: detail.state,
    isDraft: detail.isDraft,
    baseRef: detail.baseRef,
    mergeable: detail.mergeable,
    mergeState: detail.mergeState,
    outcomes: detail.checks.map((c) => c.outcome),
  };
}

/**
 * Why Approve & merge is off, in words, or null when it can go. `fix` names the button that
 * clears it: Update branch for a branch that's behind, Mark ready for a draft, Request
 * resolution for conflicts and Request CI fix for failing checks (only an agent can fix either,
 * so it's asked to).
 */
export interface MergeBlock {
  why: string;
  fix: 'update' | 'ready' | 'resolve' | 'ci' | null;
}

/** A check outcome that blocks the merge: it ran and failed. Pending and cancelled don't count. */
export const isFailing = (outcome: string): boolean => outcome === 'failure' || outcome === 'error';

/** Whether the PR conflicts with its base, whatever else blocks it. */
export const hasConflicts = (f: Pick<MergeFacts, 'mergeable' | 'mergeState'>): boolean =>
  f.mergeable === 'conflicting' || f.mergeState === 'dirty';

export function mergeBlock(f: MergeFacts): MergeBlock | null {
  if (f.state === 'merged') return { why: 'Already merged.', fix: null };
  if (f.state === 'closed') return { why: 'Closed without merging.', fix: null };
  if (f.isDraft || f.mergeState === 'draft')
    return { why: 'A draft. Mark it ready for review first.', fix: 'ready' };
  const failing = f.outcomes.filter(isFailing).length;
  if (failing > 0)
    return {
      why: `${failing} check${failing === 1 ? '' : 's'} failing. Ask the agent to fix them.`,
      fix: 'ci',
    };
  const running = f.outcomes.filter((o) => o === 'pending' || o === 'expected').length;
  if (running > 0)
    return { why: `${running} check${running === 1 ? '' : 's'} still running.`, fix: null };
  if (hasConflicts(f))
    return { why: `Conflicts with ${f.baseRef}. Ask the agent to resolve them.`, fix: 'resolve' };
  if (f.mergeState === 'behind')
    return { why: `Behind ${f.baseRef}, and the repo wants it up to date.`, fix: 'update' };
  if (f.mergeState === 'blocked')
    return { why: `GitHub blocks it: a rule on ${f.baseRef} isn't met.`, fix: null };
  if (f.mergeable === 'unknown')
    return { why: 'GitHub is still working out whether it merges cleanly.', fix: null };
  return null;
}

/**
 * The issue a merged PR closes, while its claim is still held. Merging never releases
 * `claim/issue-<n>`: only the claiming session may (CLAUDE.md), so the Board and PR focus show
 * it until that session (or `scripts/issue.sh land`) does.
 */
export function heldAfterMerge(
  pr: Pick<PullRequest, 'projectId' | 'state' | 'issueN' | 'closes'>,
  issues: Record<string, Pick<Issue, 'claimedBy'>>,
): { n: number; by: string } | null {
  if (pr.state !== 'merged') return null;
  for (const n of [...pr.closes, ...(pr.issueN !== null ? [pr.issueN] : [])]) {
    const by = issues[`${pr.projectId}#${n}`]?.claimedBy;
    if (by) return { n, by };
  }
  return null;
}
