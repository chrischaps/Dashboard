import { useMemo } from 'react';
import { create } from 'zustand';
import { DEFAULT_FILTER, DEFAULT_SORT, type IssueFilter, type IssueSort } from './model';

// The Issues tab's state that outlives the tab (#15). The tab unmounts whenever another tab
// opens, so what the user picked, and how they were looking, lives here, keyed by project.

// --- The selection: the seam the launch form (#22) reads ------------------------------------

const NONE: readonly number[] = Object.freeze([]);

interface SelectionStore {
  byProject: Record<string, readonly number[]>;
  toggle(projectId: string, n: number): void;
  set(projectId: string, ns: readonly number[]): void;
  clear(projectId: string): void;
}

/** The raw store, for tests and for code that must subscribe outside React. */
export const useSelectionStore = create<SelectionStore>()((set) => ({
  byProject: {},
  toggle: (projectId, n) =>
    set((s) => {
      const cur = s.byProject[projectId] ?? NONE;
      const next = cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n];
      return { byProject: { ...s.byProject, [projectId]: next } };
    }),
  set: (projectId, ns) =>
    set((s) => ({ byProject: { ...s.byProject, [projectId]: [...new Set(ns)] } })),
  clear: (projectId) => set((s) => ({ byProject: { ...s.byProject, [projectId]: NONE } })),
}));

export interface IssueSelection {
  /**
   * The chosen issue numbers, in the order they were picked (the brief can say "#557 first").
   * The same array until it changes, so it is safe as a dependency. It can name an issue that
   * has since closed or left the snapshot; a reader that needs open ones filters for them.
   */
  selected: readonly number[];
  toggle(n: number): void;
  /** Replace the whole selection (duplicates are dropped, first pick wins). */
  set(ns: readonly number[]): void;
  clear(): void;
}

/**
 * The issues picked on a project's Issues tab, for anything that acts on them: the launch form
 * (#22) reads `selected` and calls `clear()` once its sessions start. It lives in memory for
 * the life of the page, per project, so it survives switching tabs and leaving for the Field;
 * a reload starts empty.
 */
export function useIssueSelection(projectId: string): IssueSelection {
  const selected = useSelectionStore((s) => s.byProject[projectId] ?? NONE);
  // Stable per project, so rows can be memoized on them.
  const actions = useMemo(() => {
    const { toggle, set, clear } = useSelectionStore.getState();
    return {
      toggle: (n: number) => toggle(projectId, n),
      set: (ns: readonly number[]) => set(projectId, ns),
      clear: () => clear(projectId),
    };
  }, [projectId]);
  return { selected, ...actions };
}

/** The same selection outside React (an action, a test). */
export const getIssueSelection = (projectId: string): readonly number[] =>
  useSelectionStore.getState().byProject[projectId] ?? NONE;

// --- The view: filter, sort and cursor, so coming back finds the table as it was ------------

export interface IssueView {
  filter: IssueFilter;
  sort: IssueSort;
  /** The row j/k are on, by issue number; null before the first move. */
  cursor: number | null;
}

const DEFAULT_VIEW: IssueView = { filter: DEFAULT_FILTER, sort: DEFAULT_SORT, cursor: null };

interface ViewStore {
  byProject: Record<string, IssueView>;
  patch(projectId: string, p: Partial<IssueView>): void;
}

const useViewStore = create<ViewStore>()((set) => ({
  byProject: {},
  patch: (projectId, p) =>
    set((s) => ({
      byProject: {
        ...s.byProject,
        [projectId]: { ...(s.byProject[projectId] ?? DEFAULT_VIEW), ...p },
      },
    })),
}));

/** The view as it is now, for key handlers that must not act on a render-old cursor. */
export const getIssueView = (projectId: string): IssueView =>
  useViewStore.getState().byProject[projectId] ?? DEFAULT_VIEW;

export function useIssueView(projectId: string) {
  const view = useViewStore((s) => s.byProject[projectId] ?? DEFAULT_VIEW);
  const patch = useMemo(
    () => (p: Partial<IssueView>) => useViewStore.getState().patch(projectId, p),
    [projectId],
  );
  return [view, patch] as const;
}
