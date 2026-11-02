// PR actions (#80, #81): what PR focus asks signald to do to a pull request, and what comes back.
// The daemon half is apps/signald/src/routes/pr-actions.ts; each verb is one `gh pr …` argv.
//
// Every PR here is opened by the same GitHub user, so GitHub's own approval is impossible
// (`gh pr review --approve` refuses an author). Signal's approval is a merge, pinned to the head
// commit PR focus showed (`--match-head-commit`), like Sweep's plan hash: if the agent pushed
// after Chris looked, GitHub refuses and the pane reloads.

import type { Issue, Mergeable, PullRequest } from './model.ts';
import type { Run } from './actions.ts';
import type { PullCheck, PullDetail } from './pulls.ts';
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
  /**
   * merge (#204): how this one PR merges, over the project's policy. PR focus sends it when
   * Chris picks another method, or when the PR carries a git subtree sync (`mergeHint`).
   */
  method?: MergeMethod;
  /**
   * merge (#235): merge past failing or running checks, the deliberate "Merge anyway". signald
   * reads the PR again and refuses unless those checks are all that stands in the way.
   */
  skipChecks?: boolean;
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
  /** merge: whether the comment went up: the note before the merge, or a skip's record after it. */
  noted: boolean;
  /** merge (#235): the checks this merge went past. Left out when it skipped none. */
  skippedChecks?: string[];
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

export const isMergeMethod = (v: unknown): v is MergeMethod =>
  typeof v === 'string' && (MERGE_METHODS as readonly string[]).includes(v);

/** Button and confirmation words for a method. */
export const METHOD_LABEL: Record<MergeMethod, string> = {
  squash: 'Squash & merge',
  merge: 'Merge commit',
  rebase: 'Rebase & merge',
};

// --- How this one should merge (#204) -----------------------------------------------------

/**
 * Why a PR should land with a merge commit whatever the project's policy says.
 *
 *   subtree  a commit on it carries `git-subtree-dir:`, as `git subtree add/pull` writes. The
 *            next `git subtree pull` finds its base by that marker and the split commit beside
 *            it; squashed, the newest marker sits on a commit of the whole repo, and the pull
 *            reverts the project's own changes under the subtree (FlintKart #18).
 *   body     the PR's description asks for one ("Use a merge commit, not a squash").
 */
export interface MergeHint {
  method: 'merge';
  source: 'subtree' | 'body';
  /** The subtree directories its commits name, for `subtree`. */
  dirs: string[];
  /** One line for PR focus: why a merge commit, and what a squash would break. */
  why: string;
}

/** The directories named by `git-subtree-dir:` lines in these commit messages, each once. */
export function subtreeDirs(messages: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const m of messages)
    for (const hit of m.matchAll(/^[ \t]*git-subtree-dir:[ \t]*(\S[^\r\n]*?)[ \t]*$/gim))
      dirs.add(hit[1]!.replace(/\/+$/, ''));
  return [...dirs];
}

/**
 * Whether a PR's description asks to land as a merge commit: "use a merge commit", "needs a
 * merge commit", "don't squash". "Don't use a merge commit" doesn't count.
 */
export function asksForMergeCommit(body: string): boolean {
  // Code and HTML comments say what other things do, not what this PR wants.
  const prose = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ');
  if (/\b(?:do not|don'?t|never)\s+squash\b/i.test(prose)) return true;
  const ask =
    /\b(?:use|uses|using|needs?|wants?|requires?|with|as)\s+(?:a\s+)?(?:real\s+|true\s+|proper\s+)?merge[- ]commit\b/gi;
  for (const hit of prose.matchAll(ask)) {
    const before = prose.slice(Math.max(0, hit.index - 24), hit.index);
    if (!/\b(?:not|never|no|don'?t|do not|without)\s*(?:\w+\s+)?$/i.test(before)) return true;
  }
  return false;
}

/** What says this PR should merge with a merge commit, the subtree first; null when nothing. */
export function mergeHint(pr: { body: string; subtreeDirs: readonly string[] }): MergeHint | null {
  if (pr.subtreeDirs.length > 0) {
    const where = pr.subtreeDirs.map((d) => `${d}/`).join(', ');
    return {
      method: 'merge',
      source: 'subtree',
      dirs: [...pr.subtreeDirs],
      why: `Carries a git subtree sync (${where}): squashing breaks the next subtree pull.`,
    };
  }
  if (asksForMergeCommit(pr.body))
    return {
      method: 'merge',
      source: 'body',
      dirs: [],
      why: 'Its description asks for a merge commit, not a squash.',
    };
  return null;
}

/**
 * Whether merging this way goes against what the PR asks for, so the press that would merge
 * asks once more first: a squash (or rebase) of a subtree sync.
 */
export const againstHint = (hint: MergeHint | null, method: MergeMethod): boolean =>
  hint !== null && method !== hint.method;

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
  /**
   * #235: failing or running checks are all that stands in the way, so Merge anyway can go past
   * them. Never true for a block that isn't about checks, or with one of those beneath it.
   */
  skippable: boolean;
  /** Checks name the block, and this would stop the merge with them gone: why it isn't skippable. */
  beneath?: string;
}

/** A check outcome that blocks the merge: it ran and failed. Pending and cancelled don't count. */
export const isFailing = (outcome: string): boolean => outcome === 'failure' || outcome === 'error';

/** A check outcome that blocks the merge until it lands: it's still going. */
export const isRunning = (outcome: string): boolean =>
  outcome === 'pending' || outcome === 'expected';

/** Whether the PR conflicts with its base, whatever else blocks it. */
export const hasConflicts = (f: Pick<MergeFacts, 'mergeable' | 'mergeState'>): boolean =>
  f.mergeable === 'conflicting' || f.mergeState === 'dirty';

export function mergeBlock(f: MergeFacts): MergeBlock | null {
  const hard = (why: string, fix: MergeBlock['fix']): MergeBlock => ({
    why,
    fix,
    skippable: false,
  });
  if (f.state === 'merged') return hard('Already merged.', null);
  if (f.state === 'closed') return hard('Closed without merging.', null);
  if (f.isDraft || f.mergeState === 'draft')
    return hard('A draft. Mark it ready for review first.', 'ready');

  const conflicts = `Conflicts with ${f.baseRef}. Ask the agent to resolve them.`;
  const behind = `Behind ${f.baseRef}, and the repo wants it up to date.`;
  const unknown = 'GitHub is still working out whether it merges cleanly.';

  const failing = f.outcomes.filter(isFailing).length;
  const running = f.outcomes.filter(isRunning).length;
  if (failing > 0 || running > 0) {
    // Checks name the block first, so what lies beneath them decides whether it can be skipped:
    // a PR with failing checks and conflicts must not count as blocked by its checks alone.
    // `blocked` isn't here: it's also how GitHub reports a required check that's failing, and
    // the two can't be told apart from this. `gh pr merge` refuses a real rule without --admin,
    // which Signal never passes, and PR focus shows GitHub's words.
    const beneath = hasConflicts(f)
      ? conflicts
      : f.mergeState === 'behind'
        ? behind
        : f.mergeable === 'unknown'
          ? unknown
          : null;
    const named: Pick<MergeBlock, 'why' | 'fix'> =
      failing > 0
        ? {
            why: `${failing} check${failing === 1 ? '' : 's'} failing. Ask the agent to fix them.`,
            fix: 'ci',
          }
        : { why: `${running} check${running === 1 ? '' : 's'} still running.`, fix: null };
    return beneath ? { ...named, skippable: false, beneath } : { ...named, skippable: true };
  }

  if (hasConflicts(f)) return hard(conflicts, 'resolve');
  if (f.mergeState === 'behind') return hard(behind, 'update');
  if (f.mergeState === 'blocked')
    return hard(`GitHub blocks it: a rule on ${f.baseRef} isn't met.`, null);
  if (f.mergeable === 'unknown') return hard(unknown, null);
  return null;
}

// --- Merge anyway (#235) -------------------------------------------------------------------

/** The checks a Merge anyway goes past, failing ones first, each name once. */
export function skippableChecks(checks: readonly PullCheck[]): PullCheck[] {
  const seen = new Set<string>();
  const first = (c: PullCheck) => !seen.has(c.name) && Boolean(seen.add(c.name));
  return [
    ...checks.filter((c) => isFailing(c.outcome)),
    ...checks.filter((c) => isRunning(c.outcome)),
  ].filter(first);
}

/** The record a Merge anyway leaves on the PR, after any approval note. */
export function skipComment(names: readonly string[], note: string | null = null): string {
  const line = `Merged with checks skipped: ${names.join(', ')}.`;
  return note ? `${note}\n\n${line}` : line;
}

/** How many names a Stream line spells out before "and N more". */
const SKIP_NAMES = 3;

/** The middle of a Stream line for a run that merged past checks; null for any other run. */
export function skippedLine(result: unknown): string | null {
  const names = (result as Partial<PrActionResult> | null)?.skippedChecks;
  if (!Array.isArray(names) || names.length === 0) return null;
  const more = names.length > SKIP_NAMES ? ` and ${names.length - SKIP_NAMES} more` : '';
  return `checks skipped: ${names.slice(0, SKIP_NAMES).join(', ')}${more}`;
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
