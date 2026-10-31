// PR focus (#79): one pull request in full, what reviewing it needs. The snapshot keeps each
// PR's headline (`PullRequest`, #77); the body, the checks one by one, the diff and the
// conversation are fetched when the pane opens, from `GET /api/pull/<owner>/<repo>/<n>`.

import type { Mergeable } from './model.ts';
import type { MergeHint, MergePolicy } from './pr-actions.ts';

/** One check as PR focus lists it. Failing ones go first (`checkRank`). */
export type CheckOutcome = 'failure' | 'pending' | 'success' | 'neutral' | 'skipped' | 'cancelled';

export interface PullCheck {
  name: string;
  /** The workflow a GitHub Actions job belongs to; null for a commit status. */
  workflow: string | null;
  outcome: CheckOutcome;
  startedAt: string | null;
  completedAt: string | null;
  /** Its log (a job's page, a status's target); null when GitHub gives none. */
  url: string | null;
}

/** Why a file's diff starts folded: nobody reviews a lockfile line by line. */
export type Collapse = 'lockfile' | 'generated' | 'binary' | null;

export type FileChange = 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed';

/** One changed file and its part of the unified diff. */
export interface PullFile {
  path: string;
  /** A rename's old path. */
  previousPath: string | null;
  change: FileChange;
  additions: number;
  deletions: number;
  /** The file's hunks (from the first `@@`), exactly as git wrote them; null when there are none. */
  patch: string | null;
  collapse: Collapse;
}

/** One thing said on the PR: a comment, a review, or a review comment on a line. */
export interface PullComment {
  kind: 'comment' | 'review' | 'line';
  author: string | null;
  body: string;
  at: string;
  url: string | null;
  /** A review's verdict, lower-cased: approved, changes_requested, commented. */
  verdict?: string;
  /** A line comment's place. */
  path?: string;
  line?: number | null;
}

export interface PullDetail {
  projectId: string;
  n: number;
  title: string;
  state: 'open' | 'merged' | 'closed';
  isDraft: boolean;
  /** Markdown as written on GitHub; render it, never inject it. */
  body: string;
  author: string | null;
  url: string;
  headRef: string;
  /**
   * The head commit the diff below is of. Approve & merge (#80) pins the merge to this
   * (`gh pr merge --match-head-commit`), so what was merged is what was shown.
   */
  headSha: string;
  baseRef: string;
  /** Whether it merges cleanly, as GitHub said when this was read (#80 disables merge on it). */
  mergeable: Mergeable;
  /** `mergeStateStatus` lower-cased: clean, behind, blocked, dirty, draft, unstable, unknown. */
  mergeState: string;
  /** How Approve & merge merges this project's PRs: `signal.config.json`, else squash. */
  policy: MergePolicy;
  /**
   * What says this PR should land as a merge commit whatever `policy` says (#204): a commit
   * carrying `git-subtree-dir:` (a subtree sync), or a description asking for one. PR focus
   * picks a merge commit for it and asks once more before squashing.
   */
  mergeHint: MergeHint | null;
  /** The issues in this repo it closes (`closingIssuesReferences`), for a PR the snapshot lacks. */
  closes: number[];
  additions: number;
  deletions: number;
  /** Every changed file, in GitHub's order (by path). */
  files: PullFile[];
  /** GitHub changed more files than the first page lists (100). */
  filesTruncated: boolean;
  /** Why there's no diff (too large for GitHub to send, say); the file list still shows. */
  diffError: string | null;
  checks: PullCheck[];
  /** Oldest first, so the newest is last. */
  conversation: PullComment[];
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  /** When signald asked GitHub; a cached answer keeps its first time. */
  fetchedAt: string;
}

/** Where the UI asks for a `PullDetail` (token required: it reads GitHub as the user). */
export const pullDetailPath = (projectId: string, n: number): string =>
  `/api/pull/${projectId.split('/').map(encodeURIComponent).join('/')}/${n}`;

/**
 * What changed since a review (#81): the commits the agent pushed after Chris asked for changes,
 * and their diff, from the reviewed commit to the head. Read from GitHub's compare, so a branch
 * that merged its base in shows that too, and a force push (`diverged`) shows from the commits'
 * common ancestor.
 */
export interface PullSince {
  projectId: string;
  n: number;
  /** The commit the review was on. */
  from: string;
  /** The head now. */
  to: string;
  /** GitHub's word for `to` against `from`: ahead, diverged, identical or behind. */
  status: string;
  commits: { sha: string; message: string; author: string | null; at: string | null }[];
  files: PullFile[];
  /** The compare lists at most 300 files. */
  filesTruncated: boolean;
}

/** Where the UI asks for the change since a review (token required). */
export const pullSincePath = (projectId: string, n: number, sha: string): string =>
  `${pullDetailPath(projectId, n)}/since/${sha}`;

/** Failing first, then running, then the rest; a lower rank sorts higher. */
export const checkRank = (c: PullCheck): number =>
  ({ failure: 0, pending: 1, cancelled: 2, success: 3, neutral: 4, skipped: 5 })[c.outcome];

// --- The diff -------------------------------------------------------------------------------

const LOCKFILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'bun.lockb',
  'cargo.lock',
  'gemfile.lock',
  'poetry.lock',
  'pipfile.lock',
  'composer.lock',
  'go.sum',
  'flake.lock',
  'packages.lock.json',
  'uv.lock',
]);

const GENERATED = [
  /(^|\/)(dist|build|out|generated|__generated__|\.next|coverage)\//,
  /\.(min\.(js|css)|map|snap)$/,
  /\.(generated|gen|g)\.[a-z]+$/,
  /\.pb\.(go|cc|h)$|_pb2\.py$/,
  /\.import$|\.uid$/, // Godot's per-asset sidecars (the Capitol)
];

/** Whether a file starts folded, and why. */
export function collapseReason(path: string, patch: string | null): Collapse {
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf('/') + 1);
  if (LOCKFILES.has(name) || name.endsWith('.lock')) return 'lockfile';
  if (GENERATED.some((re) => re.test(lower))) return 'generated';
  if (patch === null) return 'binary';
  return null;
}

/**
 * Splits a unified diff (`git diff`, GitHub's `.diff`) into each file's hunks, keyed by its
 * new path (the old one for a deletion). A file with no hunks (binary, a pure rename, a mode
 * change) maps to null.
 */
export function splitDiff(text: string): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const parts = text.split(/^(?=diff --git )/m).filter((p) => p.startsWith('diff --git '));
  for (const part of parts) {
    const lines = part.split('\n');
    let path: string | null = null;
    let from: string | null = null;
    let hunk = -1;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith('@@')) {
        hunk = i;
        break;
      }
      if (line.startsWith('+++ ')) path = diffPath(line.slice(4));
      else if (line.startsWith('--- ')) from = diffPath(line.slice(4));
      else if (line.startsWith('rename to ')) path = line.slice(10);
      else if (line.startsWith('rename from ')) from = line.slice(12);
    }
    // No ---/+++ (binary, rename only): the header's own b/ path.
    path ??= from ?? headerPath(lines[0]!);
    if (!path) continue;
    const body = hunk >= 0 ? lines.slice(hunk).join('\n').replace(/\n$/, '') : null;
    out.set(path, body);
  }
  return out;
}

/** `b/src/x.ts` → `src/x.ts`; `/dev/null` → null. */
function diffPath(raw: string): string | null {
  const p = raw.replace(/\t.*$/, '').trim();
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

/** `diff --git a/x b/x` → `x` (the b side). */
function headerPath(header: string): string | null {
  const m = / b\/(.+)$/.exec(header.trim());
  return m ? m[1]! : null;
}

/**
 * One line of a file's diff. A line is addressed by its file and its number on one side:
 * `new` for added and context lines, `old` for removed ones, which is how a review comment
 * names a line (Line comments, #81, send `{ path, side, line }` back).
 */
export type DiffLine =
  | { t: 'hunk'; text: string; oldStart: number; newStart: number }
  | { t: 'add'; text: string; newN: number }
  | { t: 'del'; text: string; oldN: number }
  | { t: 'ctx'; text: string; oldN: number; newN: number }
  | { t: 'note'; text: string };

export interface DiffLineRef {
  path: string;
  side: 'old' | 'new';
  line: number;
}

/** The address of a line, or null for a hunk header or a note. */
export function lineRef(path: string, l: DiffLine): DiffLineRef | null {
  if (l.t === 'add' || l.t === 'ctx') return { path, side: 'new', line: l.newN };
  if (l.t === 'del') return { path, side: 'old', line: l.oldN };
  return null;
}

/** A file's hunks as numbered lines. */
export function parsePatch(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldN = 0;
  let newN = 0;
  for (const raw of patch.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (head) {
      oldN = Number(head[1]);
      newN = Number(head[2]);
      out.push({ t: 'hunk', text: line, oldStart: oldN, newStart: newN });
    } else if (line.startsWith('+')) out.push({ t: 'add', text: line.slice(1), newN: newN++ });
    else if (line.startsWith('-')) out.push({ t: 'del', text: line.slice(1), oldN: oldN++ });
    else if (line.startsWith('\\')) out.push({ t: 'note', text: line.slice(2) });
    else out.push({ t: 'ctx', text: line.slice(1), oldN: oldN++, newN: newN++ });
  }
  return out;
}
