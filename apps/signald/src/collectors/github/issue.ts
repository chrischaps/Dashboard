import type { FoundPresentation, IssueDetail, PresentationSource, Snapshot } from '@signal/shared';
import { findMemo, findPresentations, issueKey, mergePresentations } from '@signal/shared';
import { run, type RunResult } from '../../run.js';
import { githubProjects } from '../github.js';
import { subIssues } from './query.js';
import { parseGhOutput, rateLimitWait } from './response.js';

/**
 * One issue in full, for Issue focus (#17). The repo poll (#7) leaves bodies out on purpose:
 * 100 bodies a repo a minute would grow every snapshot, every replay and every SSE patch for
 * text that's read one issue at a time. So the body and the comment count are asked for when
 * an issue is focused, 1 point each, and kept until GitHub says the issue changed.
 *
 * The same query reads the comments and the PRs that closed the issue, for the presentations
 * they link (`@signal/shared`'s `presentations.ts`): a task's page is linked from its PR's body
 * or closing comment, and from the issue's own comments. Their text is scanned here and only
 * the links leave signald, except a decision memo's (#68), which Issue focus shows whole.
 */
export const ISSUE_QUERY = `
query ($owner: String!, $name: String!, $n: Int!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    issue(number: $n) {
      number title state body url createdAt updatedAt
      author { login } viewerDidAuthor
      comments(last: 50) { totalCount nodes { ...Said } }
      labels(first: 30) { nodes { name } }
      subIssuesSummary { total completed }
      closedByPullRequestsReferences(first: 10, includeClosedPrs: true) {
        nodes {
          number title body url createdAt
          comments(last: 30) { nodes { ...Said } }
        }
      }
    }
  }
}
fragment Said on IssueComment { body url createdAt }`;

interface Said {
  body: string;
  url: string;
  createdAt: string;
}

interface IssueNode {
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED';
  body: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  author: { login: string } | null;
  viewerDidAuthor?: boolean;
  comments: { totalCount: number; nodes?: Said[] };
  labels: { nodes: { name: string }[] };
  subIssuesSummary?: { total: number; completed: number } | null;
  closedByPullRequestsReferences?: {
    nodes: {
      number: number;
      title: string;
      body: string;
      url: string;
      createdAt: string;
      comments: { nodes: Said[] };
    }[];
  };
}

/**
 * The presentations an issue's comments and its closing PRs link to. Not its body: that was
 * written before the work (its links are mock-ups and designs) and Issue focus shows it anyway.
 */
export function issuePresentations(node: IssueNode) {
  const n = node.number;
  const found: { source: PresentationSource; links: FoundPresentation[] }[] = [];
  const add = (source: PresentationSource, body: string, title?: string) => {
    const links = findPresentations(body, n, title);
    if (links.length > 0) found.push({ source, links });
  };
  for (const c of node.comments.nodes ?? [])
    add({ kind: 'comment', name: 'a comment', url: c.url, at: c.createdAt }, c.body);
  for (const pr of node.closedByPullRequestsReferences?.nodes ?? []) {
    add({ kind: 'pr', name: `PR #${pr.number}`, url: pr.url, at: pr.createdAt }, pr.body, pr.title);
    for (const c of pr.comments.nodes)
      add(
        { kind: 'pr-comment', name: `a comment on PR #${pr.number}`, url: c.url, at: c.createdAt },
        c.body,
        pr.title,
      );
  }
  return mergePresentations(found);
}

export function toIssueDetail(projectId: string, node: IssueNode, fetchedAt: Date): IssueDetail {
  return {
    projectId,
    n: node.number,
    title: node.title,
    state: node.state === 'CLOSED' ? 'closed' : 'open',
    body: node.body,
    labels: node.labels.nodes.map((l) => l.name),
    ...subIssues(node.subIssuesSummary),
    comments: node.comments.totalCount,
    author: node.author?.login ?? null,
    mine: node.viewerDidAuthor === true,
    url: node.url,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    fetchedAt: fetchedAt.toISOString(),
    presentations: issuePresentations(node),
    memo: findMemo(node.comments.nodes ?? []),
  };
}

export type IssueDetailResult =
  { ok: true; detail: IssueDetail } | { ok: false; status: 404 | 502 | 503; error: string };

export interface IssueDetails {
  get(projectId: string, n: number): Promise<IssueDetailResult>;
}

export interface IssueDetailOptions {
  snapshot: () => Snapshot;
  gh?: (args: string[]) => Promise<RunResult>;
  now?: () => Date;
  /** The longest a cached body is trusted, even when the snapshot says nothing changed. */
  maxAgeMs?: number;
  /** Points of the hourly budget to leave alone, as the poller does. */
  reserve?: number;
}

/**
 * Fetches issues for Issue focus, only for projects Signal already polls (a shown repo with a
 * GitHub remote), so the endpoint can't be used to read arbitrary repos. A cached answer is
 * reused while the snapshot's `updatedAt` for the issue still matches it (GitHub bumps that on
 * every edit and comment) and it's younger than `maxAgeMs`.
 */
export function issueDetails(options: IssueDetailOptions): IssueDetails {
  const gh = options.gh ?? ((args) => run('gh', args));
  const now = options.now ?? (() => new Date());
  const maxAgeMs = options.maxAgeMs ?? 10 * 60_000;
  const reserve = options.reserve ?? 200;
  const cache = new Map<string, { detail: IssueDetail; at: number }>();
  const inFlight = new Map<string, Promise<IssueDetailResult>>();

  const fetchOne = async (projectId: string, n: number): Promise<IssueDetailResult> => {
    const [owner, name] = projectId.split('/') as [string, string];
    const result = await gh([
      'api',
      'graphql',
      '-i',
      '-f',
      `query=${ISSUE_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-F',
      `n=${n}`,
    ]);
    const res = parseGhOutput(result.stdout);
    const repo = res.body?.data?.repository as { issue?: IssueNode | null } | null | undefined;
    const node = repo?.issue;
    if (node) {
      const detail = toIssueDetail(projectId, node, now());
      cache.set(issueKey(projectId, n), { detail, at: now().getTime() });
      return { ok: true, detail };
    }
    const wait = rateLimitWait(res, now(), { reserve, stderr: result.stderr });
    if (wait) return { ok: false, status: 503, error: `GitHub asked to wait (${wait.why})` };
    const message = res.body?.errors?.[0]?.message ?? result.stderr.trim();
    if (res.body?.errors?.some((e) => e.type === 'NOT_FOUND') || repo)
      return { ok: false, status: 404, error: message || `${projectId}#${n} not found` };
    return { ok: false, status: 502, error: message || `gh exited ${result.exitCode}` };
  };

  return {
    async get(projectId, n) {
      const state = options.snapshot();
      if (!githubProjects(state).includes(projectId))
        return {
          ok: false,
          status: 404,
          error: `${projectId} isn't a GitHub project Signal polls`,
        };

      const key = issueKey(projectId, n);
      const cached = cache.get(key);
      const known = state.issues[key];
      if (
        cached &&
        now().getTime() - cached.at < maxAgeMs &&
        (!known || known.updatedAt === cached.detail.updatedAt)
      )
        return { ok: true, detail: cached.detail };

      // Two focuses of one issue at once (StrictMode, a double click) share one request.
      let pending = inFlight.get(key);
      if (!pending) {
        pending = fetchOne(projectId, n).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      return pending;
    },
  };
}
