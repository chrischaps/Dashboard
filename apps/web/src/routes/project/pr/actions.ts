import type { PullDetail } from '@signal/shared';

/** The PR an action acts on: its project and number, and the detail once it's fetched. */
export interface PrTarget {
  projectId: string;
  pr: number;
  /**
   * What PR focus showed. Approve & merge pins the merge to `detail.headSha`
   * (`gh pr merge --match-head-commit`), so a push after the diff was read can't slip in.
   */
  detail: PullDetail | null;
}

/** An action in PR focus, shaped like Issue focus's (`focus/actions.ts`). */
export interface PrAction {
  key: string;
  label: string;
  /** The click opens a further step rather than acting: the button adds `…` (#73). */
  asks: boolean;
  run: ((target: PrTarget) => void) | null;
  pending: string;
}

/**
 * Seams for actions still to come. M7 filled its own: Open on GitHub is a plain link (and `o`);
 * Approve & merge, Update branch, Mark ready and Close are #80's (`PrActions.tsx`); Request
 * changes is #81's (`RequestChanges.tsx`), all over `POST /api/pull/…/:verb`.
 */
export const PR_ACTIONS: PrAction[] = [];
