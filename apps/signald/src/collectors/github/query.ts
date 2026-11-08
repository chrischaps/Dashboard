import type {
  ChecksState,
  CiRun,
  CiStatus,
  Issue,
  Mergeable,
  PullRequest,
  SubIssueLink,
} from '@signal/shared';
import {
  branchIssue,
  dependsOnIssues,
  isChangesRequest,
  pullPresentations,
  saysDependsOn,
  SUB_ISSUE_CAP,
} from '@signal/shared';
import type { PullReview } from '@signal/shared';

/** GitHub Actions' app id: its check suites are the ones with workflow runs. */
const ACTIONS_APP_ID = 15368;

/**
 * The one query per repo (#7, DESIGN.md §6): open issues with their labels, issues closed
 * recently (for Landed today), and the GitHub Actions check suites on the default branch's
 * newest commits, which is where GraphQL keeps workflow runs (it has no list of runs of its
 * own). A scheduled run sits on whatever commit was newest when it ran, so the history reaches
 * back 60 commits; on TheCapitol that's what finds the nightly CI.
 *
 * Pull requests (#77): the 30 most recently updated open ones, and the 20 most recently updated
 * merged ones, which the collector cuts to those merged since local midnight (GraphQL can't
 * filter PRs by date). Each brings its head commit's check rollup and the issues it closes.
 *
 * It costs 3 points (measured 2026-10-29 on Dashboard, TheCapitol and Soba; 2 before PRs).
 * Each PR's newest 10 comments (#270), for a presentation linked after it opened, cost nothing:
 * Dashboard read 4 points with and without them, the answer 115 KB to 119 KB (2026-11-05).
 * The comments of the issues each PR closes would cost 7, so PR focus asks for those itself.
 * Points follow the page sizes, not the PRs a repo has: 50 open and 30 merged cost 4.
 * Each issue's sub-issue counts (#134) cost nothing: Dashboard read 4 with and without them
 * (2026-10-29, after #81's reviews). Nor does the default branch's name (#200), a scalar on a
 * ref the query already reads.
 */
export const REPO_QUERY = `
query ($owner: String!, $name: String!, $since: DateTime!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    open: issues(states: OPEN, first: 100, orderBy: {field: UPDATED_AT, direction: DESC}) {
      ...Page
    }
    closed: issues(states: CLOSED, first: 50, filterBy: {since: $since},
                   orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { ...Fields closedAt }
    }
    openPulls: pullRequests(states: OPEN, first: 30,
                            orderBy: {field: UPDATED_AT, direction: DESC}) {
      totalCount
      nodes { ...Pull }
    }
    mergedPulls: pullRequests(states: MERGED, first: 20,
                              orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes { ...Pull }
    }
    defaultBranchRef {
      name
      target {
        ... on Commit {
          history(first: 60) {
            nodes {
              oid
              checkSuites(last: 5, filterBy: {appId: ${ACTIONS_APP_ID}}) {
                nodes {
                  status conclusion createdAt updatedAt
                  workflowRun { databaseId runNumber url workflow { name } }
                }
              }
            }
          }
        }
      }
    }
  }
}
${fragments()}
${pullFragment()}`;

/** The rest of the open issues, for a repo with more than 100. Rarely needed. */
export const OPEN_PAGE_QUERY = `
query ($owner: String!, $name: String!, $after: String!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    open: issues(states: OPEN, first: 100, after: $after,
                 orderBy: {field: UPDATED_AT, direction: DESC}) {
      ...Page
    }
  }
}
${fragments()}`;

function pullFragment(): string {
  return `
fragment Pull on PullRequest {
  number title url body isDraft headRefName headRefOid baseRefName mergeable mergeStateStatus
  additions deletions changedFiles createdAt updatedAt mergedAt
  comments(last: 10) { totalCount nodes { body createdAt url } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  closingIssuesReferences(first: 5) { nodes { number repository { nameWithOwner } } }
  reviews(last: 5) { nodes { body submittedAt url commit { oid } } }
}`;
}

function fragments(): string {
  return `
fragment Fields on Issue {
  number title createdAt updatedAt labels(first: 30) { nodes { name } }
  subIssuesSummary { total completed }
}
fragment Page on IssueConnection {
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes { ...Fields }
}`;
}

/** At most this many epics are read per repo per poll, newest-updated first. */
export const EPICS_PER_POLL = 20;

/**
 * An open epic's sub-issues, with their bodies and blocked-by relations (#164), for its
 * dependency graph. Asked only for the repo's open epics (`isEpic`), all in one query, so a
 * repo with none pays nothing. `relations: false` leaves out `blockedBy`, for a GitHub that
 * doesn't know the field; the bodies' `Depends on` lines are then all there is.
 * It cost 2 points for Dashboard's three epics, 17 sub-issues (measured 2026-10-29).
 *
 * One page of `SUB_ISSUE_CAP` holds every sub-issue GitHub lets a parent have (#298); it was 50,
 * and an epic of 100 was read as its first 50. `totalCount` comes back too, so a parent GitHub
 * one day lets grow past a page is marked as partly read rather than taken as whole. By GitHub's
 * reckoning a page of 100 doubles the `blockedBy` connections asked for: 20 epics of 100 cost
 * about 20 points, a few epics of a few dozen still 2 or 3.
 */
export function epicQuery(epics: number[], relations = true): string {
  const blocked = relations
    ? 'blockedBy(first: 20) { nodes { number state repository { nameWithOwner } } }'
    : '';
  return `
query ($owner: String!, $name: String!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
${epics.map((n) => `    e${n}: issue(number: ${n}) { subIssues(first: ${SUB_ISSUE_CAP}) { totalCount nodes { ...Sub } } }`).join('\n')}
  }
}
fragment Sub on Issue {
  number title state body ${blocked}
  repository { nameWithOwner }
}`;
}

export interface SubIssueNode {
  number: number;
  title: string;
  state: string;
  body: string | null;
  blockedBy?: {
    nodes: ({ number: number; state: string; repository: { nameWithOwner: string } } | null)[];
  } | null;
  repository: { nameWithOwner: string };
}

/** What `epicQuery` answers: `e<n>` per epic, null for one GitHub couldn't find. */
export type EpicData = Record<
  string,
  { subIssues: { totalCount?: number; nodes: (SubIssueNode | null)[] } } | null
>;

/** One epic as `epicQuery` read it: its links, and how many sub-issues the page left out. */
export interface EpicRead {
  links: SubIssueLink[];
  /** GitHub's `totalCount` less the nodes it gave (#298): 0 when the page held them all. */
  unread: number;
}

/**
 * What one epic's answer says (#298). The nodes are counted before another repo's are left out,
 * so a sub-issue elsewhere isn't mistaken for one the page missed; a null node (one this token
 * can't see) still came back, and isn't either.
 */
export function toEpicRead(
  projectId: string,
  data: EpicData[string],
  relations: boolean,
): EpicRead {
  const got = data?.subIssues.nodes.length ?? 0;
  const total = data?.subIssues.totalCount ?? got;
  return {
    links: toSubIssueLinks(projectId, data, relations),
    unread: Math.max(0, total - got),
  };
}

/**
 * An epic's sub-issues as Signal keeps them. A sub-issue in another repo is left out: its
 * claims and launches belong to that repo. `blockedBy` is null when relations weren't asked.
 */
export function toSubIssueLinks(
  projectId: string,
  data: EpicData[string],
  relations: boolean,
): SubIssueLink[] {
  const here = projectId.toLowerCase();
  return (data?.subIssues.nodes ?? [])
    .filter((s): s is SubIssueNode => !!s && s.repository.nameWithOwner.toLowerCase() === here)
    .map((s) => ({
      n: s.number,
      title: s.title,
      state: s.state === 'OPEN' ? 'open' : 'closed',
      blockedBy: relations
        ? (s.blockedBy?.nodes ?? [])
            .filter((b) => b !== null)
            .map((b) => ({
              n: b.number,
              state: b.state === 'OPEN' ? ('open' as const) : ('closed' as const),
              ...(b.repository.nameWithOwner.toLowerCase() === here
                ? {}
                : { repo: b.repository.nameWithOwner }),
            }))
        : null,
      dependsOn: dependsOnIssues(s.body ?? ''),
      saysDeps: saysDependsOn(s.body ?? ''),
    }));
}

interface IssueNode {
  number: number;
  title: string;
  createdAt?: string;
  updatedAt: string;
  closedAt?: string | null;
  labels: { nodes: { name: string }[] };
  /** How many sub-issues, and how many closed (#134); absent in older fixtures. */
  subIssuesSummary?: { total: number; completed: number } | null;
}

export interface IssuePage {
  totalCount: number;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: IssueNode[];
}

interface SuiteNode {
  status: string;
  conclusion: string | null;
  createdAt: string;
  updatedAt: string;
  workflowRun: {
    databaseId: number;
    runNumber: number;
    url: string;
    workflow: { name: string };
  } | null;
}

export interface PullNode {
  number: number;
  title: string;
  url: string;
  body: string | null;
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: string;
  mergeStateStatus: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  /** The newest 10 comments, read for a presentation posted after the PR opened (#270). */
  comments: {
    totalCount: number;
    nodes?: { body: string; createdAt: string; url: string }[] | null;
  };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
  closingIssuesReferences: {
    nodes: { number: number; repository: { nameWithOwner: string } }[];
  } | null;
  /** The newest few reviews, for #81's "Changes requested:" (absent in older fixtures). */
  reviews?: {
    nodes: {
      body: string;
      submittedAt: string | null;
      url: string;
      commit: { oid: string } | null;
    }[];
  } | null;
}

export interface RepoData {
  open: IssuePage;
  closed?: { nodes: IssueNode[] };
  openPulls?: { totalCount: number; nodes: PullNode[] };
  mergedPulls?: { nodes: PullNode[] };
  defaultBranchRef?: {
    /** The default branch's name (#199, #200): where an epic run's PRs must merge. */
    name?: string;
    target: {
      history?: { nodes: { oid: string; checkSuites: { nodes: SuiteNode[] } }[] };
    } | null;
  } | null;
}

export interface GraphqlBody {
  data?: {
    rateLimit?: { cost: number; remaining: number; resetAt: string } | null;
    repository?: RepoData | null;
  } | null;
  errors?: { type?: string; message: string }[];
}

/** An issue as GitHub reports it; the claim fields are #8's and are filled in from the store. */
export function toIssue(projectId: string, node: IssueNode, state: Issue['state']): Issue {
  return {
    projectId,
    n: node.number,
    title: node.title,
    state,
    labels: node.labels.nodes.map((l) => l.name),
    updatedAt: node.updatedAt,
    ...(node.createdAt ? { createdAt: node.createdAt } : {}),
    claimedBy: null,
    claimedAt: null,
    ...(state === 'closed' && node.closedAt ? { closedAt: node.closedAt } : {}),
    ...subIssues(node.subIssuesSummary),
  };
}

/**
 * An issue's sub-issue counts (#134), only when it has some, so an ordinary issue reads the same
 * as one stored before the field existed.
 */
export function subIssues(
  summary: { total: number; completed: number } | null | undefined,
): Pick<Issue, 'subIssues'> {
  return summary && summary.total > 0
    ? { subIssues: { total: summary.total, completed: summary.completed } }
    : {};
}

/**
 * A PR as GitHub reports it. Its issue is the first one it closes in its own repo, else the
 * `issue-<n>` its branch is named for. Its presentation is the first page its body links to, else
 * the first its newest 10 comments link to (#270), read by the parser Issue focus uses, which
 * skips a link on a line about another issue.
 * `defaultRef` is the repo's default branch, from the same poll (#199).
 */
export function toPullRequest(
  projectId: string,
  node: PullNode,
  defaultRef?: string | null,
): PullRequest {
  const closes = (node.closingIssuesReferences?.nodes ?? [])
    .filter((i) => i.repository.nameWithOwner.toLowerCase() === projectId.toLowerCase())
    .map((i) => i.number);
  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup?.state;
  const issueN = closes[0] ?? branchIssue(node.headRefName);
  // Only when there is one, so a PR stored before #81 doesn't read as changed.
  const review = changesRequested(node);
  return {
    projectId,
    n: node.number,
    title: node.title,
    url: node.url,
    state: node.mergedAt ? 'merged' : 'open',
    isDraft: node.isDraft,
    headRef: node.headRefName,
    headSha: node.headRefOid,
    baseRef: node.baseRefName,
    mergeable: (node.mergeable?.toLowerCase() ?? 'unknown') as Mergeable,
    mergeState: node.mergeStateStatus?.toLowerCase() ?? 'unknown',
    checks: rollup ? (rollup.toLowerCase() as ChecksState) : null,
    additions: node.additions,
    deletions: node.deletions,
    changedFiles: node.changedFiles,
    comments: node.comments.totalCount,
    closes,
    issueN,
    presentation:
      pullPresentations({ ...node, comments: node.comments.nodes ?? [] }, issueN ?? undefined)[0]
        ?.url ?? null,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    mergedAt: node.mergedAt,
    ...(review ? { review } : {}),
    ...(defaultRef ? { defaultRef } : {}),
  };
}

/**
 * The newest review whose body starts "Changes requested:" (#81), and the commit it was on.
 * GitHub's own REQUEST_CHANGES is refused on your own PR, so Signal sends a COMMENT review
 * that says so, and this is how it's found again. A pending (unsubmitted) review has no time.
 */
export function changesRequested(node: Pick<PullNode, 'reviews'>): PullReview | null {
  const found = (node.reviews?.nodes ?? [])
    .filter((r) => r.submittedAt && r.commit && isChangesRequest(r.body))
    .sort((a, b) => b.submittedAt!.localeCompare(a.submittedAt!))[0];
  return found ? { sha: found.commit!.oid, at: found.submittedAt!, url: found.url } : null;
}

/** The newest three workflow runs across the default branch's newest commits. */
export function toCiRuns(projectId: string, repo: RepoData, keep = 3): CiRun[] {
  const runs = new Map<number, CiRun>();
  for (const commit of repo.defaultBranchRef?.target?.history?.nodes ?? [])
    for (const suite of commit.checkSuites.nodes) {
      const run = suite.workflowRun;
      if (!run) continue;
      runs.set(run.databaseId, {
        projectId,
        id: run.databaseId,
        workflow: run.workflow.name,
        runNumber: run.runNumber,
        status: ciStatus(suite.status),
        conclusion: suite.conclusion?.toLowerCase() ?? null,
        sha: commit.oid,
        url: run.url,
        createdAt: suite.createdAt,
        updatedAt: suite.updatedAt,
      });
    }
  return [...runs.values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
    .slice(0, keep);
}

function ciStatus(status: string): CiStatus {
  if (status === 'COMPLETED') return 'completed';
  if (status === 'IN_PROGRESS') return 'in_progress';
  return 'queued'; // QUEUED, REQUESTED, WAITING, PENDING
}
