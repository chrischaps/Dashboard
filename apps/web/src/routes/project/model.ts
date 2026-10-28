import type { Snapshot } from '@signal/shared';
import { fieldProjects, type FieldProject } from '../field/model';
import type { ProjectTabKey } from './route';

/** What the shell's header shows: the Field's own view of the project, plus its worktrees. */
export interface ProjectHeader extends FieldProject {
  worktrees: number;
}

/** The project as the shell's header draws it; null when the snapshot doesn't have it (yet). */
export function projectHeader(
  state: Snapshot,
  projectId: string,
  now = Date.now(),
): ProjectHeader | null {
  // The same derivation as its pane on the Field, so the numbers agree across the transition.
  const p = fieldProjects(state, now).find((f) => f.id === projectId);
  if (!p) return null;
  const worktrees = Object.values(state.worktrees).filter((w) => w.projectId === projectId).length;
  return { ...p, worktrees };
}

/** The number after each tab's label; a tab with no count of its own is absent. */
export function tabCounts(
  state: Snapshot,
  projectId: string,
): Partial<Record<ProjectTabKey, number>> {
  const of = <T extends { projectId: string | null }>(xs: Record<string, T>) =>
    Object.values(xs).filter((x) => x.projectId === projectId);
  return {
    issues: of(state.issues).filter((i) => i.state === 'open').length,
    sessions: of(state.sessions).filter((s) => s.status !== 'done' && s.status !== 'failed').length,
    vault: of(state.notes).length,
    worktrees: of(state.worktrees).length,
  };
}

/** Is this project in the snapshot? Lets the URL parser settle `/p/owner/board`. */
export const hasProject = (state: Snapshot) => (projectId: string) =>
  Object.hasOwn(state.projects, projectId);
