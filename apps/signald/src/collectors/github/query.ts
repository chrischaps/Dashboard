import type { CiRun, CiStatus, Issue } from '@signal/shared';

/** GitHub Actions' app id: its check suites are the ones with workflow runs. */
const ACTIONS_APP_ID = 15368;

/**
 * The one query per repo (#7, DESIGN.md §6): open issues with their labels, issues closed
 * recently (for Landed today), and the GitHub Actions check suites on the default branch's
 * newest commits, which is where GraphQL keeps workflow runs (it has no list of runs of its
 * own). A scheduled run sits on whatever commit was newest when it ran, so the history reaches
 * back 60 commits; on TheCapitol that's what finds the nightly CI. It costs 1 point.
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
    defaultBranchRef {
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
${fragments()}`;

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

function fragments(): string {
  return `
fragment Fields on Issue { number title createdAt updatedAt labels(first: 30) { nodes { name } } }
fragment Page on IssueConnection {
  totalCount
  pageInfo { hasNextPage endCursor }
  nodes { ...Fields }
}`;
}

interface IssueNode {
  number: number;
  title: string;
  createdAt?: string;
  updatedAt: string;
  closedAt?: string | null;
  labels: { nodes: { name: string }[] };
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

export interface RepoData {
  open: IssuePage;
  closed?: { nodes: IssueNode[] };
  defaultBranchRef?: {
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
  };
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
