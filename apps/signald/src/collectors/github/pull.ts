import type {
  CheckOutcome,
  FileChange,
  Mergeable,
  MergePolicy,
  PullCheck,
  PullComment,
  PullDetail,
  PullFile,
  PullSince,
  Snapshot,
} from '@signal/shared';
import {
  DEFAULT_MERGE_POLICY,
  collapseReason,
  isCommitSha,
  mergeHint,
  pullKey,
  splitDiff,
  subtreeDirs,
} from '@signal/shared';
import { run, type RunResult } from '../../run.js';
import { githubProjects } from '../github.js';
import { parseGhOutput, rateLimitWait } from './response.js';

/**
 * One pull request in full, for PR focus (#79): the body, every check, the changed files, the
 * conversation. The repo poll (#77) keeps only each PR's headline; this is asked for when a PR
 * is opened, 1 point, plus one REST call for the diff.
 *
 * `history` is the last 100 commits' messages, read for a `git-subtree-dir:` line (#204): a PR
 * carrying a subtree sync must land as a merge commit. It rides this query, so it costs no more
 * points. A sync PR is a few commits, and the one naming the subtree comes last.
 */
export const PULL_QUERY = `
query ($owner: String!, $name: String!, $n: Int!) {
  rateLimit { cost remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequest(number: $n) {
      number title state body url isDraft createdAt updatedAt mergedAt
      headRefName headRefOid baseRefName additions deletions mergeable mergeStateStatus
      author { login }
      closingIssuesReferences(first: 10) { nodes { number repository { nameWithOwner } } }
      files(first: 100) { totalCount nodes { path additions deletions changeType } }
      commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100) { nodes {
        __typename
        ... on CheckRun {
          name status conclusion startedAt completedAt detailsUrl
          checkSuite { workflowRun { workflow { name } } }
        }
        ... on StatusContext { context state targetUrl createdAt }
      } } } } } }
      history: commits(last: 100) { nodes { commit { message } } }
      comments(last: 100) { nodes { author { login } body createdAt url } }
      reviews(last: 50) { nodes {
        author { login } state body submittedAt url
        comments(first: 50) { nodes { author { login } path line originalLine body createdAt url } }
      } }
    }
  }
}`;

type Login = { login: string } | null;

interface CheckNode {
  __typename: 'CheckRun' | 'StatusContext';
  name?: string;
  status?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  detailsUrl?: string | null;
  checkSuite?: { workflowRun: { workflow: { name: string } } | null } | null;
  context?: string;
  state?: string;
  targetUrl?: string | null;
  createdAt?: string;
}

interface PullNode {
  number: number;
  title: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  body: string;
  url: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable?: string;
  mergeStateStatus?: string;
  additions: number;
  deletions: number;
  author: Login;
  closingIssuesReferences?: {
    nodes: { number: number; repository: { nameWithOwner: string } }[];
  } | null;
  files: {
    totalCount: number;
    nodes: { path: string; additions: number; deletions: number; changeType: string }[];
  } | null;
  commits: {
    nodes: { commit: { statusCheckRollup: { contexts: { nodes: CheckNode[] } } | null } }[];
  };
  /** The commits' messages, oldest first (the last 100). */
  history?: { nodes: { commit: { message: string } }[] } | null;
  comments: { nodes: { author: Login; body: string; createdAt: string; url: string }[] };
  reviews: {
    nodes: {
      author: Login;
      state: string;
      body: string;
      submittedAt: string | null;
      url: string;
      comments: {
        nodes: {
          author: Login;
          path: string;
          line: number | null;
          originalLine: number | null;
          body: string;
          createdAt: string;
          url: string;
        }[];
      };
    }[];
  };
}

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED', 'ERROR']);

function outcome(node: CheckNode): CheckOutcome {
  if (node.__typename === 'StatusContext') {
    const s = node.state ?? '';
    return s === 'SUCCESS' ? 'success' : FAILED.has(s) ? 'failure' : 'pending';
  }
  if (node.status !== 'COMPLETED') return 'pending';
  const c = node.conclusion ?? '';
  if (c === 'SUCCESS') return 'success';
  if (FAILED.has(c)) return 'failure';
  if (c === 'CANCELLED') return 'cancelled';
  if (c === 'SKIPPED') return 'skipped';
  return 'neutral';
}

export function toChecks(nodes: CheckNode[]): PullCheck[] {
  return nodes.map((c) =>
    c.__typename === 'StatusContext'
      ? {
          name: c.context ?? 'status',
          workflow: null,
          outcome: outcome(c),
          startedAt: c.createdAt ?? null,
          completedAt: null,
          url: c.targetUrl ?? null,
        }
      : {
          name: c.name ?? 'check',
          workflow: c.checkSuite?.workflowRun?.workflow.name ?? null,
          outcome: outcome(c),
          startedAt: c.startedAt ?? null,
          completedAt: c.completedAt ?? null,
          url: c.detailsUrl ?? null,
        },
  );
}

/** Comments, reviews with something to say, and line comments, oldest first. */
export function toConversation(node: PullNode): PullComment[] {
  const out: PullComment[] = node.comments.nodes.map((c) => ({
    kind: 'comment',
    author: c.author?.login ?? null,
    body: c.body,
    at: c.createdAt,
    url: c.url,
  }));
  for (const r of node.reviews.nodes) {
    if (r.body.trim() || r.state !== 'COMMENTED')
      out.push({
        kind: 'review',
        author: r.author?.login ?? null,
        body: r.body,
        at: r.submittedAt ?? r.comments.nodes[0]?.createdAt ?? node.createdAt,
        url: r.url,
        verdict: r.state.toLowerCase(),
      });
    for (const c of r.comments.nodes)
      out.push({
        kind: 'line',
        author: c.author?.login ?? null,
        body: c.body,
        at: c.createdAt,
        url: c.url,
        path: c.path,
        line: c.line ?? c.originalLine,
      });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

const CHANGE: Record<string, FileChange> = {
  ADDED: 'added',
  DELETED: 'removed',
  RENAMED: 'renamed',
  COPIED: 'copied',
  MODIFIED: 'modified',
  CHANGED: 'changed',
};

/** What one fetch of the diff gave: each file's hunks, or why there are none. */
type Diff = { ok: true; patches: Map<string, string | null> } | { ok: false; error: string };

/**
 * The files GitHub lists, each with its hunks from the diff. A PR with more than 100 files gets
 * the rest from the diff alone, counted from its lines; renames there have no old path.
 */
export function toFiles(node: PullNode, diff: Diff): PullFile[] {
  const patches = diff.ok ? diff.patches : new Map<string, string | null>();
  const listed = node.files?.nodes ?? [];
  const files: PullFile[] = listed.map((f) => {
    const patch = patches.get(f.path) ?? null;
    return {
      path: f.path,
      previousPath: null,
      change: CHANGE[f.changeType] ?? 'changed',
      additions: f.additions,
      deletions: f.deletions,
      patch,
      // Without a diff at all a missing patch says nothing about the file being binary.
      collapse: diff.ok ? collapseReason(f.path, patch) : collapseReason(f.path, ''),
    };
  });
  const seen = new Set(listed.map((f) => f.path));
  for (const [path, patch] of patches) {
    if (seen.has(path)) continue;
    const lines = patch?.split('\n') ?? [];
    files.push({
      path,
      previousPath: null,
      change: 'changed',
      additions: lines.filter((l) => l.startsWith('+')).length,
      deletions: lines.filter((l) => l.startsWith('-')).length,
      patch,
      collapse: collapseReason(path, patch),
    });
  }
  return files;
}

export function toPullDetail(
  projectId: string,
  node: PullNode,
  diff: Diff,
  fetchedAt: Date,
  policy: MergePolicy = DEFAULT_MERGE_POLICY,
): PullDetail {
  const rollup = node.commits.nodes[0]?.commit.statusCheckRollup;
  return {
    projectId,
    n: node.number,
    title: node.title,
    state: node.state === 'MERGED' ? 'merged' : node.state === 'CLOSED' ? 'closed' : 'open',
    isDraft: node.isDraft,
    body: node.body,
    author: node.author?.login ?? null,
    url: node.url,
    headRef: node.headRefName,
    headSha: node.headRefOid,
    baseRef: node.baseRefName,
    mergeable: (node.mergeable?.toLowerCase() ?? 'unknown') as Mergeable,
    mergeState: node.mergeStateStatus?.toLowerCase() ?? 'unknown',
    policy,
    mergeHint: mergeHint({
      body: node.body,
      subtreeDirs: subtreeDirs((node.history?.nodes ?? []).map((c) => c.commit.message)),
    }),
    closes: (node.closingIssuesReferences?.nodes ?? [])
      .filter((i) => i.repository.nameWithOwner.toLowerCase() === projectId.toLowerCase())
      .map((i) => i.number),
    additions: node.additions,
    deletions: node.deletions,
    files: toFiles(node, diff),
    filesTruncated: (node.files?.totalCount ?? 0) > (node.files?.nodes.length ?? 0),
    diffError: diff.ok ? null : diff.error,
    checks: toChecks(rollup?.contexts.nodes ?? []),
    conversation: toConversation(node),
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    mergedAt: node.mergedAt,
    fetchedAt: fetchedAt.toISOString(),
  };
}

export type PullDetailResult =
  { ok: true; detail: PullDetail } | { ok: false; status: 404 | 502 | 503; error: string };

export type PullSinceResult =
  { ok: true; since: PullSince } | { ok: false; status: 400 | 404 | 502 | 503; error: string };

/** One file of GitHub's compare (`GET /repos/{r}/compare/{a}...{b}`). */
interface CompareFile {
  filename: string;
  previous_filename?: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

export interface Compare {
  status: string;
  commits: {
    sha: string;
    commit: { message: string; author: { name?: string; date?: string } | null };
    author: { login: string } | null;
  }[];
  files?: CompareFile[];
}

const COMPARE_CHANGE: Record<string, FileChange> = {
  added: 'added',
  removed: 'removed',
  modified: 'modified',
  renamed: 'renamed',
  copied: 'copied',
  changed: 'changed',
};

/** GitHub's compare as PR focus draws a diff: files with their hunks, commits oldest first. */
export function toSince(
  projectId: string,
  n: number,
  from: string,
  to: string,
  c: Compare,
): PullSince {
  const files = (c.files ?? []).map((f): PullFile => {
    const patch = f.patch ?? null;
    return {
      path: f.filename,
      previousPath: f.previous_filename ?? null,
      change: COMPARE_CHANGE[f.status] ?? 'changed',
      additions: f.additions,
      deletions: f.deletions,
      patch,
      collapse: collapseReason(f.filename, patch),
    };
  });
  return {
    projectId,
    n,
    from,
    to,
    status: c.status,
    commits: c.commits.map((k) => ({
      sha: k.sha,
      message: k.commit.message,
      author: k.author?.login ?? k.commit.author?.name ?? null,
      at: k.commit.author?.date ?? null,
    })),
    files,
    filesTruncated: files.length >= 300,
  };
}

export interface PullDetails {
  get(projectId: string, n: number): Promise<PullDetailResult>;
  /**
   * What changed on a PR since a commit (#81's "changes since review"): GitHub's compare of that
   * commit with the head PR focus has, cached by the pair, since two commits never change.
   */
  since(projectId: string, n: number, from: string): Promise<PullSinceResult>;
  /** Drops what's cached for a PR, so the next `get` asks GitHub: after Signal acted on it (#80). */
  forget(projectId: string, n: number): void;
}

export interface PullDetailOptions {
  snapshot: () => Snapshot;
  gh?: (args: string[]) => Promise<RunResult>;
  now?: () => Date;
  /** The longest the body, checks and comments are trusted while the snapshot says nothing changed. */
  maxAgeMs?: number;
  /** Points of the hourly budget to leave alone, as the poller does. */
  reserve?: number;
  /** How many diffs to keep. Each is one head commit's, so a push makes the old one useless. */
  diffs?: number;
  /** A project's merge method and branch deletion (#80); squash and keep when not given. */
  policy?: (projectId: string) => MergePolicy;
}

const DIFF_ACCEPT = 'Accept: application/vnd.github.diff';

/**
 * Fetches PRs for PR focus, only in projects Signal already polls, so the endpoint can't read
 * arbitrary repos. Two caches:
 *
 *   the diff    by head SHA. A commit's diff never changes, so it's fetched once per push. An
 *               open PR's is the compare of its base with that exact commit, so the diff and
 *               `headSha` can't disagree even if a push lands mid-fetch.
 *   the rest    while the snapshot's `updatedAt`, head and check rollup for the PR still match
 *               and it's younger than `maxAgeMs` (checks finish without bumping `updatedAt`).
 *
 * The GraphQL query and the diff go out together, the diff for the head the snapshot knows; if
 * GitHub says the head moved, the new head's diff is fetched after.
 */
export function pullDetails(options: PullDetailOptions): PullDetails {
  const gh = options.gh ?? ((args) => run('gh', args));
  const now = options.now ?? (() => new Date());
  const maxAgeMs = options.maxAgeMs ?? 2 * 60_000;
  const reserve = options.reserve ?? 200;
  const keep = options.diffs ?? 30;
  const cache = new Map<string, { detail: PullDetail; at: number; stamp: string }>();
  const diffs = new Map<string, Promise<Diff>>();
  const inFlight = new Map<string, Promise<PullDetailResult>>();

  const diffOf = (
    projectId: string,
    n: number,
    sha: string,
    base: string | null,
  ): Promise<Diff> => {
    const key = `${pullKey(projectId, n)}@${sha}`;
    const known = diffs.get(key);
    if (known) return known;
    // A merged PR's head is final; an open one's is pinned by comparing with that exact commit.
    const path = base
      ? `repos/${projectId}/compare/${base}...${sha}`
      : `repos/${projectId}/pulls/${n}`;
    const pending = gh(['api', '-H', DIFF_ACCEPT, path]).then((r): Diff => {
      if (r.exitCode === 0) return { ok: true, patches: splitDiff(r.stdout) };
      diffs.delete(key); // try again next time
      const why = r.stderr.trim().split(/\r?\n/)[0] || `gh exited ${r.exitCode}`;
      return { ok: false, error: why.replace(/^gh: /, '') };
    });
    diffs.set(key, pending);
    while (diffs.size > keep) diffs.delete(diffs.keys().next().value!);
    return pending;
  };

  const fetchOne = async (projectId: string, n: number): Promise<PullDetailResult> => {
    const [owner, name] = projectId.split('/') as [string, string];
    const known = options.snapshot().pulls[pullKey(projectId, n)];
    const early =
      known?.state === 'open' ? diffOf(projectId, n, known.headSha, known.baseRef) : null;
    const result = await gh([
      'api',
      'graphql',
      '-i',
      '-f',
      `query=${PULL_QUERY}`,
      '-f',
      `owner=${owner}`,
      '-f',
      `name=${name}`,
      '-F',
      `n=${n}`,
    ]);
    const res = parseGhOutput(result.stdout);
    const repo = res.body?.data?.repository as { pullRequest?: PullNode | null } | null | undefined;
    const node = repo?.pullRequest;
    if (node) {
      const open = node.state === 'OPEN';
      const diff =
        early && known?.headSha === node.headRefOid
          ? await early
          : await diffOf(projectId, n, node.headRefOid, open ? node.baseRefName : null);
      const policy = options.policy?.(projectId) ?? DEFAULT_MERGE_POLICY;
      const detail = toPullDetail(projectId, node, diff, now(), policy);
      cache.set(pullKey(projectId, n), {
        detail,
        at: now().getTime(),
        stamp: stampOf(projectId, n),
      });
      return { ok: true, detail };
    }
    await early?.catch(() => undefined);
    const wait = rateLimitWait(res, now(), { reserve, stderr: result.stderr });
    if (wait) return { ok: false, status: 503, error: `GitHub asked to wait (${wait.why})` };
    const message = res.body?.errors?.[0]?.message ?? result.stderr.trim();
    if (res.body?.errors?.some((e) => e.type === 'NOT_FOUND') || repo)
      return { ok: false, status: 404, error: message || `${projectId}#${n} not found` };
    return { ok: false, status: 502, error: message || `gh exited ${result.exitCode}` };
  };

  /** What the snapshot says about the PR; when it changes, the cached answer is stale. */
  const stampOf = (projectId: string, n: number): string => {
    const pr = options.snapshot().pulls[pullKey(projectId, n)];
    return pr ? `${pr.updatedAt}|${pr.headSha}|${pr.checks}` : '';
  };

  const compares = new Map<string, Promise<PullSinceResult>>();

  const details: PullDetails = {
    forget(projectId, n) {
      const key = pullKey(projectId, n);
      cache.delete(key);
      // A request already out may have read GitHub before the action; the next `get` asks anew.
      inFlight.delete(key);
    },
    async since(projectId, n, from) {
      if (!isCommitSha(from)) return { ok: false, status: 400, error: 'not a full commit sha' };
      const head = await details.get(projectId, n);
      if (!head.ok) return head;
      const to = head.detail.headSha;
      const key = `${pullKey(projectId, n)}@${from}...${to}`;
      let pending = compares.get(key);
      if (!pending) {
        pending = gh(['api', `repos/${projectId}/compare/${from}...${to}`]).then(
          (r): PullSinceResult => {
            if (r.exitCode !== 0) {
              compares.delete(key);
              const why = r.stderr.trim().split(/\r?\n/)[0] || `gh exited ${r.exitCode}`;
              return { ok: false, status: /404|not found/i.test(why) ? 404 : 502, error: why };
            }
            try {
              const c = JSON.parse(r.stdout) as Compare;
              return { ok: true, since: toSince(projectId, n, from, to, c) };
            } catch {
              compares.delete(key);
              return { ok: false, status: 502, error: "GitHub's compare wasn't JSON" };
            }
          },
        );
        compares.set(key, pending);
        while (compares.size > keep) compares.delete(compares.keys().next().value!);
      }
      return pending;
    },
    async get(projectId, n) {
      if (!githubProjects(options.snapshot()).includes(projectId))
        return {
          ok: false,
          status: 404,
          error: `${projectId} isn't a GitHub project Signal polls`,
        };

      const key = pullKey(projectId, n);
      const cached = cache.get(key);
      if (
        cached &&
        now().getTime() - cached.at < maxAgeMs &&
        cached.stamp === stampOf(projectId, n)
      )
        return { ok: true, detail: cached.detail };

      // Two opens of one PR at once (StrictMode, a double click) share one request.
      let pending = inFlight.get(key);
      if (!pending) {
        pending = fetchOne(projectId, n).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      return pending;
    },
  };
  return details;
}
