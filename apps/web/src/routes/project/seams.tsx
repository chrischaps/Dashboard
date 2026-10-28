import type { ComponentType } from 'react';
import { TabPlaceholder } from './Placeholder';
import { IssueFocus } from './focus/IssueFocus';
import type { ProjectTabKey } from './route';

// Where M2 and M3 plug into the project shell without touching its layout (#13). Each later
// ticket changes its own line here and adds its own files; the shell, the tab bar, the URLs
// and the pull-forward stay as they are.

export interface ProjectTab {
  key: ProjectTabKey;
  /** The tab's name; the shell adds the count from `tabCounts` after it. */
  label: string;
  /**
   * The tab's whole body, under the tab bar. It gets the full width of the shell and scrolls
   * with it; lay out its own panes (`<Pane>` without `size`). Read the store with `useSignal`.
   */
  Tab: ComponentType<{ projectId: string }>;
}

export const PROJECT_TABS: ProjectTab[] = [
  /** #14 replaces: agent lanes, Working · Claimed · Landed today · Decide. */
  {
    key: 'board',
    label: 'Board',
    Tab: (p) => (
      <TabPlaceholder
        {...p}
        ticket={14}
        what="Agent lanes: Working · Claimed · Landed today · Decide"
      />
    ),
  },
  /** #15 replaces: the filterable issue table, multi-select → Launch. */
  {
    key: 'issues',
    label: 'Issues',
    Tab: (p) => (
      <TabPlaceholder {...p} ticket={15} what="Filterable issue table, multi-select → Launch" />
    ),
  },
  /** #16 replaces: claude sessions for this project, live state, memory, issue state. */
  {
    key: 'sessions',
    label: 'Sessions',
    Tab: (p) => (
      <TabPlaceholder {...p} ticket={16} what="Claude sessions: live state, memory, issue state" />
    ),
  },
  /** #20 (M3) replaces: notes for this project, a timeline and backlinks. */
  {
    key: 'vault',
    label: 'Vault',
    Tab: (p) => (
      <TabPlaceholder {...p} ticket={20} what="Notes for this project, timeline, backlinks" />
    ),
  },
  /** #16 replaces: each worktree with its branch, dirty/unmerged status, issue state, size. */
  {
    key: 'worktrees',
    label: 'Worktrees',
    Tab: (p) => (
      <TabPlaceholder
        {...p}
        ticket={16}
        what="Each worktree: branch, dirty / unmerged, issue state, size"
      />
    ),
  },
  /** #16 replaces: recent CI runs. */
  {
    key: 'ci',
    label: 'CI',
    Tab: (p) => <TabPlaceholder {...p} ticket={16} what="Recent CI runs" />,
  },
];

/**
 * Issue focus (#17), an overlay pane over the shell. It mounts while the URL has
 * `?issue=N` (see `route.ts`: `projectPath(id, tab, { issue })`, `ISSUE_PARAM`), above the tab
 * body and below nothing; the shell keeps its layout under it. `onClose` drops the param; the
 * shell already calls it on Esc (unless focus is in a text field), so the overlay only needs
 * its own close button. #17's overlay is `focus/IssueFocus.tsx`; Needs you's Decide opens it
 * through `useOpenIssueFocus` in `routes/field/issue-focus.ts`. Its own seams wait in
 * `focus/threads.ts` (Vault threads, #19) and `focus/actions.ts` (launch and memo, M4).
 */
export function IssueFocusSlot(props: { projectId: string; issue: number; onClose: () => void }) {
  return <IssueFocus {...props} />;
}
