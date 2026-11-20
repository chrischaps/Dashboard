import { create } from 'zustand';
import {
  emptySnapshot,
  reduce,
  type Heartbeat,
  type Patch,
  type ProgressPatch,
  type Snapshot,
} from '@signal/shared';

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
  /** `Date.now()` when signald last said anything (#31): how old everything is once the line drops. */
  heardAt: number | null;
  applySnapshot(snapshot: Snapshot): void;
  applyPatch(patch: Patch): void;
  applyHeartbeat(heartbeat: Heartbeat): void;
  /** A running sweep's progress (#303), or null once it has none. */
  applyProgress(patch: ProgressPatch): void;
  setLink(link: Link): void;
}

/** The UI's copy of the daemon's state (DESIGN.md §5): a snapshot on connect, then patches. */
export const useSignal = create<SignalStore>()((set) => ({
  link: 'connecting',
  state: emptySnapshot(),
  paintedAt: null,
  lastPatchId: null,
  heardAt: null,
  applySnapshot: (snapshot) =>
    set({
      state: snapshot,
      link: 'live',
      paintedAt: performance.now(),
      lastPatchId: null,
      heardAt: Date.now(),
    }),
  applyPatch: (patch) =>
    set((s) => ({
      state: reduce(s.state, patch),
      link: 'live',
      lastPatchId: patch.entry.id,
      heardAt: Date.now(),
    })),
  // A heartbeat carries every source's health (#31), so data ages stay true between events, and
  // the GitHub quota (#181), whose readings between events travel only this way.
  applyHeartbeat: (heartbeat) =>
    set((s) => ({
      link: 'live',
      heardAt: Date.now(),
      state: {
        ...s.state,
        ...(heartbeat.sources ? { sources: heartbeat.sources } : {}),
        ...(heartbeat.github !== undefined ? { github: heartbeat.github } : {}),
        ...(heartbeat.progress ? { progress: heartbeat.progress } : {}),
      },
    })),
  // #303: progress isn't a logged event, so it isn't a patch: it only ever replaces one run's.
  applyProgress: ({ runId, progress }) =>
    set((s) => {
      const next = { ...s.state.progress };
      if (progress) next[runId] = progress;
      else delete next[runId];
      return { link: 'live', heardAt: Date.now(), state: { ...s.state, progress: next } };
    }),
  setLink: (link) => set({ link }),
}));
