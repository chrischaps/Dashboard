import type { ComponentType } from 'react';
import { TabPlaceholder } from './Placeholder';
import { Board } from './board/Board';
import { CiTab } from './ci/CiTab';
import { IssueFocus } from './focus/IssueFocus';
import { IssuesTab } from './issues/IssuesTab';
import type { ProjectTabKey } from './route';
import { SessionsTab } from './sessions/SessionsTab';
import { WorktreesTab } from './worktrees/WorktreesTab';

// Where M2 and M3 plug into the project shell without touching its layout (#13). Each later
// ticket changes its own line here and adds its own files; the shell, the tab bar, the URLs
// and the pull-forward stay as they are.
//
// The Vault (#18 left this for #20): the tab's list needs no fetch. `state.notes` holds every
// note (title, date, projectId, cloudOnly), so `Object.values(state.notes)` filtered by
// `projectId` is the project's notes, and patches keep it live (`note.added` for a new note,
// `notes.synced` for edits, renames and deletes). A cloud-only note (`cloudOnly`) is listed
// by title and marked ░; its body isn't indexed unless `hydrateVault` is on. Bodies and search
// come from the daemon: #20 mounts them in `apps/signald/src/routes/vault.ts` over
// `apps/signald/src/vault/query.ts` (`noteBody`, `search`). The `vault` entry below stays #20's.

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
  /** #14: agent lanes, Working · Claimed · Landed today · Decide. */
  { key: 'board', label: 'Board', Tab: Board },
  /** #15: the filterable issue table, multi-select → Launch (`useIssueSelection`, for #22). */
  { key: 'issues', label: 'Issues', Tab: IssuesTab },
  /** #16: claude sessions for this project, live state, memory, issue state. */
  { key: 'sessions', label: 'Sessions', Tab: SessionsTab },
  /** #20 (M3) replaces: notes for this project, a timeline and backlinks. */
  {
    key: 'vault',
    label: 'Vault',
    Tab: (p) => (
      <TabPlaceholder {...p} ticket={20} what="Notes for this project, timeline, backlinks" />
    ),
  },
  /** #16: each worktree with its branch, dirty/unmerged status, issue state, size. */
  { key: 'worktrees', label: 'Worktrees', Tab: WorktreesTab },
  /** #16: recent CI runs. */
  { key: 'ci', label: 'CI', Tab: CiTab },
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
