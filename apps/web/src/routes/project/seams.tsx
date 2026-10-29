import type { ComponentType } from 'react';
import type { SourceName } from '@signal/shared';
import { RequestButton } from '../../actions/request/RequestButton';
import { SkillDock } from '../../actions/skills/SkillDock';
import { Board } from './board/Board';
import { CiTab } from './ci/CiTab';
import { IssueFocus } from './focus/IssueFocus';
import { IssuesTab } from './issues/IssuesTab';
import { PrFocus } from './pr/PrFocus';
import type { ProjectTabKey } from './route';
import { SessionsTab } from './sessions/SessionsTab';
import { VaultTab } from './vault/VaultTab';
import { WorktreesTab } from './worktrees/WorktreesTab';

// Where M2 and M3 plug into the project shell without touching its layout (#13). Each later
// ticket changes its own line here and adds its own files; the shell, the tab bar, the URLs
// and the pull-forward stay as they are.
//
// The Vault (#18, #20): the tab's list needs no fetch. `state.notes` holds every note (title,
// date, projectId, cloudOnly) and patches keep it live; bodies and search come from signald's
// `/api/vault/*` routes (`apps/signald/src/routes/vault.ts`). A note opens at
// `notePath(projectId, path)` (vault/links.ts).

export interface ProjectTab {
  key: ProjectTabKey;
  /** The tab's name; the shell adds the count from `tabCounts` after it. */
  label: string;
  /**
   * The tab's whole body, under the tab bar. It gets the full width of the shell and scrolls
   * with it; lay out its own panes (`<Pane>` without `size`). Read the store with `useSignal`.
   */
  Tab: ComponentType<{ projectId: string }>;
  /**
   * The collectors its data comes from (#31). The shell shows how old each is under the tab
   * bar, and says what's wrong, with the fix, when one fails.
   */
  sources: readonly SourceName[];
}

export const PROJECT_TABS: ProjectTab[] = [
  /** #14: agent lanes, Working · Claimed · Landed today · Decide. */
  { key: 'board', label: 'Board', Tab: Board, sources: ['sessions', 'claims', 'github'] },
  /** #15: the filterable issue table, multi-select → Launch (`useIssueSelection`, for #22). */
  { key: 'issues', label: 'Issues', Tab: IssuesTab, sources: ['github', 'claims'] },
  /** #16: claude sessions for this project, live state, memory, issue state. */
  { key: 'sessions', label: 'Sessions', Tab: SessionsTab, sources: ['sessions'] },
  /**
   * #20: the river of this project's notes, the note preview (`?note=<path>`, built by
   * `notePath()` in vault/links.ts) and Vault search (vault/search.ts, reused by #25).
   */
  { key: 'vault', label: 'Vault', Tab: VaultTab, sources: ['vault'] },
  /** #16: each worktree with its branch, dirty/unmerged status, issue state, size. */
  { key: 'worktrees', label: 'Worktrees', Tab: WorktreesTab, sources: ['registry', 'git'] },
  /** #16: recent CI runs. */
  { key: 'ci', label: 'CI', Tab: CiTab, sources: ['github'] },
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

/**
 * PR focus (#79), an overlay pane like Issue focus: a pull request's why, its presentation, its
 * checks, its diff and its conversation. It mounts while the URL has `?pr=N` (`projectPath(id,
 * tab, { pr })`, `PR_PARAM`) and Esc closes it before anything else. Open it with
 * `useOpenPrFocus()` or link to `prFocusPath()` (both in `pr/open.ts`): the Review lane's cards
 * (#78), the command bar and Issue focus do. Its action seam for Approve & merge (#80) is
 * `pr/actions.ts`; the head commit the diff shows is `PullDetail.headSha`.
 */
export function PrFocusSlot(props: { projectId: string; pr: number; onClose: () => void }) {
  return <PrFocus {...props} />;
}

/**
 * The project's skills dock (#24), at the right end of the tab bar: global and plugin skills
 * plus this repo's own (`.claude/skills`). A click opens the launch slot (actions/seams.tsx).
 */
export function ProjectDockSlot(props: { projectId: string }) {
  return <SkillDock projectId={props.projectId} />;
}

/**
 * Request Work (#107), just before the dock: say what should change, then read its proposal.
 * `R` anywhere in the shell opens it too (`openRequest` in actions/request/request.ts).
 */
export function RequestWorkSlot(props: { projectId: string }) {
  return <RequestButton projectId={props.projectId} />;
}
