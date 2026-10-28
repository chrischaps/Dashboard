import { create } from 'zustand';
import { emptySnapshot, reduce, type Patch, type Snapshot } from '@signal/shared';

/** The line to signald: connecting until the first message, live while it flows. */
export type Link = 'connecting' | 'live' | 'offline';

export interface SignalStore {
  link: Link;
  /** Everything the daemon has told us, kept current by patches. */
  state: Snapshot;
  /** `performance.now()` when the last snapshot was applied: the cold-start paint. */
  paintedAt: number | null;
  /** The id of the newest patch, so the UI can light up what just changed. */
  lastPatchId: number | null;
  applySnapshot(snapshot: Snapshot): void;
  applyPatch(patch: Patch): void;
  setLink(link: Link): void;
}

/** The UI's copy of the daemon's state (DESIGN.md §5): a snapshot on connect, then patches. */
export const useSignal = create<SignalStore>()((set) => ({
  link: 'connecting',
  state: emptySnapshot(),
  paintedAt: null,
  lastPatchId: null,
  applySnapshot: (snapshot) =>
    set({ state: snapshot, link: 'live', paintedAt: performance.now(), lastPatchId: null }),
  applyPatch: (patch) =>
    set((s) => ({ state: reduce(s.state, patch), link: 'live', lastPatchId: patch.entry.id })),
  setLink: (link) => set({ link }),
}));
