import { create } from 'zustand';

// The launch slot's state (#24's seam for #22). `seams.tsx` re-exports all of it; import it
// from here in files that `seams.tsx` itself imports (the docks, the skill commands).

/** What the launch form opens with. Everything is a starting point the user can change. */
export interface LaunchRequest {
  /** null from the Field: the form asks which project. */
  projectId: string | null;
  /** Issue numbers in pick order (`#557 first`); may be empty. */
  issues: readonly number[];
  /** `Skill.id` to launch with, e.g. `repo:chrischaps/TheCapitol:next-issue`. */
  skillId: string | null;
  /**
   * Run this epic (#166): the form draws its sub-issues' graph in place of the issue picker, and
   * Start posts the epic route (#165). `issues` is then ignored.
   */
  epic?: number;
  /** Who opened it, so the form can say why it's prefilled. */
  from: 'issues' | 'focus' | 'dock' | 'command' | 'field';
}

interface LaunchStore {
  request: LaunchRequest | null;
  open(request: LaunchRequest): void;
  close(): void;
}

/** The raw store, for tests and for code outside React. */
export const useLaunchStore = create<LaunchStore>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

/**
 * Opens the launch form. The Issues tab's selection, Issue focus's "Send an agent", the skill
 * docks and the command bar all call this; none of them knows what the form looks like.
 */
export const openLaunch = (request: LaunchRequest): void => useLaunchStore.getState().open(request);

/** True since #22's form landed; callers drop their "arrives with #22" notes. */
export const LAUNCH_LIVE = true;
