import type { Snapshot, Worktree } from '@signal/shared';
import { issueStatus, lastSegment, type IssueStatus } from '../sessions/model';

// The Worktrees tab (#16): each worktree, what's in it that isn't anywhere else, and its cost.

export interface WorktreeRow {
  worktree: Worktree;
  /** The folder name, which is how the user knows it: `TheCapitol-216`. */
  name: string;
  main: boolean;
  issue: IssueStatus | null;
  /** Live sessions running in it. */
  sessions: number;
  /** Work that exists only here: uncommitted changes or commits the default branch lacks. */
  flag: 'dirty' | 'unmerged' | null;
}

export interface WorktreesView {
  rows: WorktreeRow[];
  dirty: number;
  unmerged: number;
  /** Bytes across the worktrees measured so far, and how many that is. */
  measuredBytes: number;
  measured: number;
}

const key = (path: string) => path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

/** The main checkout first, then the rest by folder name. */
export function worktreesView(state: Snapshot, projectId: string): WorktreesView {
  const mainPath = state.projects[projectId]?.path ?? null;
  const live = Object.values(state.sessions).filter(
    (s) => s.status !== 'done' && s.status !== 'failed',
  );
  const rows = Object.values(state.worktrees)
    .filter((w) => w.projectId === projectId)
    .map((worktree): WorktreeRow => {
      const main = mainPath !== null && key(worktree.path) === key(mainPath);
      return {
        worktree,
        name: lastSegment(worktree.path),
        main,
        issue: issueStatus(state, projectId, worktree.issueN),
        sessions: live.filter((s) => key(s.cwd) === key(worktree.path)).length,
        flag: worktree.dirtyCount > 0 ? 'dirty' : worktree.unmergedCount > 0 ? 'unmerged' : null,
      };
    })
    .sort(
      (a, b) =>
        Number(b.main) - Number(a.main) ||
        a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
  const sized = rows.filter((r) => r.worktree.sizeBytes !== null);
  return {
    rows,
    dirty: rows.filter((r) => r.worktree.dirtyCount > 0).length,
    unmerged: rows.filter((r) => r.worktree.unmergedCount > 0).length,
    measuredBytes: sized.reduce((t, r) => t + r.worktree.sizeBytes!, 0),
    measured: sized.length,
  };
}
