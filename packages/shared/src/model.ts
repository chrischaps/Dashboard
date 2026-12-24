// The entities of DESIGN.md §7, as the daemon stores them and the UI holds them.
// Timestamps are ISO-8601 strings; sizes are bytes.

import type { ClaimStyle } from './claims.ts';
import type { DecisionMemo } from './decision-memo.ts';
import type { FoundPresentation, Presentation } from './presentations.ts';
import type { PullReview } from './review.ts';

export interface Project {
  id: string;
  name: string;
  path: string;
  remote: string | null;
  aliases: string[];
  hidden: boolean;
  links: string[];
  /**
   * The repo's default branch as GitHub names it (`defaultBranchRef`, #200): the only base a
   * merge into closes an issue, and so the only one an epic run's dependants start from. The
   * GitHub collector sets it; absent until it has read the repo, and for repos it doesn't read.
   */
  defaultBranch?: string | null;
  /**
   * How its claim tool claims an issue (#209). Absent means `claim-branch`, `scripts/issue.sh`'s
   * `claim/issue-<n>`; only a repo with Soba's `tools/claim.py` says `issue-branch`.
   */
  claimStyle?: ClaimStyle;
}

export interface Worktree {
  path: string;
  projectId: string;
  branch: string | null;
  issueN: number | null;
  dirtyCount: number;
  unmergedCount: number;
  onDefault: boolean;
  sizeBytes: number | null;
  mtime: string | null;
}

/**
 * A repo's git picture (#6): what the Field's pane depth and sparkline read. One per project,
 * from its main checkout. Commits count across every local branch, so work on a worktree's
 * branch lights the pane before it merges.
 */
export interface GitState {
  projectId: string;
  /** The main checkout's branch; null when detached. */
  branch: string | null;
  /** The newest commit on any local branch. */
  lastCommitAt: string | null;
  lastCommitSubject: string | null;
  /** `status --porcelain` lines in the main checkout. */
  dirtyCount: number;
  /** Commits per calendar week (Monday 00:00 local), oldest first; the last is this week. */
  weekly: number[];
  /** Where `weekly[0]` starts. */
  weeksFrom: string;
}

export type IssueState = 'open' | 'closed';

export interface Issue {
  projectId: string;
  n: number;
  title: string;
  state: IssueState;
  labels: string[];
  updatedAt: string;
  claimedBy: string | null;
  /** When the claim branch was pushed. §7 calls this claim_age; the age is derived from it. */
  claimedAt: string | null;
  /** When GitHub closed it, for Landed today (#7). Absent while it's open. */
  closedAt?: string | null;
  /** When it was opened on GitHub, so Needs you (#12) can put the oldest first. */
  createdAt?: string;
  /** Its sub-issues, as GitHub counts them (#134). Absent when it has none. */
  subIssues?: SubIssues;
  /**
   * An open epic's sub-issues and what each depends on (#164), for `epicGraph`. Only epics
   * carry it; absent until the collector has read them.
   */
  subIssueLinks?: SubIssueLink[];
  /**
   * How many of its sub-issues `subIssueLinks` doesn't hold (#298): GitHub counted more than the
   * collector's page gave. Absent when the links hold them all. While it's set, the graph is
   * part of the epic, so Signal neither launches it nor lets its close-out start.
   */
  subIssuesUnread?: number;
}

/** GitHub's `subIssuesSummary`: how many sub-issues an issue has, and how many are closed. */
export interface SubIssues {
  total: number;
  completed: number;
}

/** One sub-issue of an epic, with both sources of its dependencies (#164). */
export interface SubIssueLink {
  n: number;
  title: string;
  state: IssueState;
  /** GitHub's blocked-by relations, or null where the repo wouldn't give them. */
  blockedBy: IssueRef[] | null;
  /** The `#n`s of its body's `### Depends on` section (DESIGN.md §13), in this repo. */
  dependsOn: number[];
  /**
   * Its body answers what it depends on, naming issues or saying `Nothing.` (#183), so an empty
   * `dependsOn` means "may start first", not "never said". Absent in links stored before #183.
   */
  saysDeps?: boolean;
}

/** An issue another one points at. `repo` is set when it lives in another repo. */
export interface IssueRef {
  n: number;
  state: IssueState;
  repo?: string;
}

export type SessionStatus = 'working' | 'waiting' | 'idle' | 'done' | 'failed';

export interface Session {
  sessionId: string;
  pid: number | null;
  projectId: string | null;
  cwd: string;
  kind: string;
  name: string;
  status: SessionStatus;
  issueN: number | null;
  rssBytes: number;
  startedAt: string;
  seenAt: string;
  /**
   * When `status` last changed, as the sessions collector saw it (#271): how long a session has
   * sat idle. Absent on rows from before it was kept, and from other sources.
   */
  statusSince?: string;
}

export interface Note {
  path: string;
  title: string;
  date: string | null;
  projectId: string | null;
  cloudOnly: boolean;
  mtime: string;
}

export type CiStatus = 'queued' | 'in_progress' | 'completed';

/** One GitHub Actions run on a project's default branch (#7). A project keeps its last three. */
export interface CiRun {
  projectId: string;
  /** The run's id on GitHub. */
  id: number;
  workflow: string;
  runNumber: number;
  status: CiStatus;
  /** `success`, `failure`, `cancelled`… once completed; null before. */
  conclusion: string | null;
  sha: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * What GitHub's `statusCheckRollup` says about a commit's checks, lower-cased. `expected` is a
 * required check that hasn't reported yet; a PR whose head has no checks at all has null.
 */
export type ChecksState = 'success' | 'failure' | 'error' | 'pending' | 'expected';

/** `mergeable`, lower-cased. GitHub works it out in the background, so a new PR starts unknown. */
export type Mergeable = 'mergeable' | 'conflicting' | 'unknown';

/**
 * One pull request (#77): every open one, and the ones merged since local midnight. Agents open
 * PRs as the same GitHub user Chris reviews as, so there's no review decision to keep: it would
 * always be empty.
 */
export interface PullRequest {
  projectId: string;
  n: number;
  title: string;
  url: string;
  state: 'open' | 'merged';
  isDraft: boolean;
  headRef: string;
  /** The head commit; what a merge must be pinned to. */
  headSha: string;
  baseRef: string;
  /**
   * The repo's default branch, as the poll that read this PR saw it (#199). A merge into any
   * other base never closes its issue on GitHub. Absent from PRs stored before #199.
   */
  defaultRef?: string;
  mergeable: Mergeable;
  /** `mergeStateStatus` lower-cased: clean, blocked, behind, dirty, draft, has_hooks, unstable, unknown. */
  mergeState: string;
  /** The head commit's checks; null when it has none. */
  checks: ChecksState | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** Conversation comments, not review threads. */
  comments: number;
  /** The issues in this repo it closes (`closingIssuesReferences`). */
  closes: number[];
  /** Its issue: the first it closes, else the `issue-<n>` in its branch name. */
  issueN: number | null;
  /** The first presentation its body links to (`findPresentations`, presentations.ts). */
  presentation: string | null;
  /**
   * The newest review asking for changes ("Changes requested:", #81) and the commit it was
   * on. Absent from snapshots older than #81.
   */
  review?: PullReview | null;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
}

/** One row of the `event` table: the Stream, and the log `/events` resumes from. */
export interface StreamEntry {
  id: number;
  at: string;
  kind: string;
  projectId: string | null;
  ref: string;
  summary: string;
}

/** Issues are keyed by project and number, e.g. `dashboard#3`. */
export const issueKey = (projectId: string, n: number): string => `${projectId}#${n}`;

/** Pull requests too: GitHub numbers issues and PRs from one sequence, so keys never collide. */
export const pullKey = issueKey;

/**
 * The issue a branch is named for: `issue-582` (Soba, the Capitol), `claude/issue-77-6d7c41`
 * (a desktop-app worktree), or `worktree-signal-6-300e`, the worktree Signal launched for one
 * issue (`worktreeName`, #200). Null for any other name, and for Signal's worktree of several
 * issues (`signal-6-7-ab12`), which names no one of them.
 */
export function branchIssue(branch: string): number | null {
  const m =
    /(?:^|[/_-])issue-(\d+)(?=$|[/_-])/.exec(branch) ??
    /(?:^|[/_-])signal-(\d+)-[0-9a-f]{4}$/.exec(branch);
  return m ? Number(m[1]) : null;
}

/**
 * The session working on a PR: one in the PR's project whose name carries its issue's `#N`
 * (DESIGN.md §6), else one running in a worktree on its branch. The newest wins. Sessions come
 * and go every few seconds, so this is worked out when it's asked, never stored on the PR.
 */
export function pullSession(
  pr: PullRequest,
  sessions: Record<string, Session>,
  worktrees: Record<string, Worktree>,
): Session | null {
  const all = Object.values(sessions).filter((s) => s.projectId === pr.projectId);
  const onBranch = new Set(
    Object.values(worktrees)
      .filter((w) => w.projectId === pr.projectId && w.branch === pr.headRef)
      .map((w) => w.path.replace(/\\/g, '/').toLowerCase()),
  );
  const newest = (list: Session[]) =>
    list.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
  return (
    (pr.issueN !== null ? newest(all.filter((s) => s.issueN === pr.issueN)) : null) ??
    newest(all.filter((s) => onBranch.has(s.cwd.replace(/\\/g, '/').toLowerCase())))
  );
}

// --- Issue focus (#17) ---------------------------------------------------------------------

/**
 * One issue as Issue focus shows it: what the snapshot holds plus what it doesn't (the body,
 * the comment count, the author). signald fetches it on demand from
 * `GET /api/issue/<owner>/<repo>/<n>` (token required), so bodies never ride the snapshot.
 */
export interface IssueDetail {
  projectId: string;
  n: number;
  title: string;
  state: IssueState;
  /** The body as markdown, exactly as written on GitHub; render it, never inject it. */
  body: string;
  labels: string[];
  /** Its sub-issues (#134), as of this fetch; absent when it has none. */
  subIssues?: SubIssues;
  comments: number;
  author: string | null;
  /** Whether the GitHub account `gh` is signed in as opened it. In a public repo anyone can. */
  mine: boolean;
  url: string;
  createdAt: string;
  updatedAt: string;
  /** When signald asked GitHub; a cached answer keeps its first time. */
  fetchedAt: string;
  /**
   * The pages that show this issue's change, linked from its comments, or the PRs that closed
   * it and their comments, oldest first. Vault notes add theirs in `IssueThread`.
   */
  presentations: Presentation[];
  /** The newest decision memo among its last 50 comments (#68), or null. */
  memo: DecisionMemo | null;
}

/** Where the UI asks for an `IssueDetail`. */
export const issueDetailPath = (projectId: string, n: number): string =>
  `/api/issue/${projectId.split('/').map(encodeURIComponent).join('/')}/${n}`;

// --- Vault threads (#19) -------------------------------------------------------------------

/**
 * One note that knows something about an issue (DESIGN.md §6).
 *   direct   the note writes `(#N)` in its title or `#N` in its body, and belongs to the
 *            issue's project (or writes `owner/repo#N`). A strong link.
 *   keyword  the note shares a distinctive word with the issue's title. Weak, always labelled.
 */
export interface IssueThread {
  note: Note;
  kind: 'direct' | 'keyword';
  /** A direct thread: where the note names the issue. */
  via?: 'title' | 'body';
  /** A keyword thread: the words it shares with the issue's title. */
  terms?: string[];
  /** A direct thread: the presentations its body links to. */
  presentations?: FoundPresentation[];
}

/** An issue's Vault threads: direct ones first, then keyword ones by rank (at most 5). */
export interface IssueThreads {
  projectId: string;
  n: number;
  threads: IssueThread[];
  /** The title's words that were searched for (the distinctive ones), rarest first. */
  terms: string[];
  /**
   * The project's cloud-only notes whose bodies weren't read: they can only link by title,
   * so a link in one of their bodies can't be seen.
   */
  cloudOnly: number;
}

/** Where the UI asks for `IssueThreads` (token required: note titles are private). */
export const issueThreadsPath = (projectId: string, n: number): string =>
  `/api/issue-notes/${projectId.split('/').map(encodeURIComponent).join('/')}/${n}`;
