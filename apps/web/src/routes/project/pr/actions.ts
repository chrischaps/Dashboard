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
 * The seams M7 fills. Open on GitHub isn't here: it's a plain link (and `o`) and works now.
 *   merge     #80 sets `run`: squash by default, pinned to the head commit shown.
 *   comments  #81 sets `run`: the line comments written in the diff, sent back to the agent.
 *             Diff lines carry `data-path`, `data-side` and `data-line` (`DiffLineRef`).
 */
export const PR_ACTIONS: PrAction[] = [
  {
    key: 'merge',
    label: 'Approve & merge',
    asks: true,
    run: null,
    pending: 'Approve & merge arrives with #80',
  },
  {
    key: 'comments',
    label: 'Send line comments to the agent',
    asks: true,
    run: null,
    pending: 'Line comments arrive with #81',
  },
];
