import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import {
  LAUNCH_BUDGET_PATH,
  cancelQueuedPath,
  slotsOf,
  type AgentBudget,
  type Run,
  type Slots,
} from '@signal/shared';
import { useNow } from '../../routes/project/sessions/parts';
import { useSignal } from '../../store/signal';
import { signalFetch } from '../../token';

// The budget and the queue on screen (#133). signald counts the slots (#132) with the same
// `slotsUsed` the views use here, over the same sessions and runs, so the Field's "3 / 5" is the
// number a launch is decided by. The budget itself is config, not state: it's read from
// `GET /api/launch/budget` while something shows it, again every half minute (a hand edit to
// config.local.json shows up without a reload), and at once after the Working pane changes it.

const REREAD_MS = 30_000;

interface BudgetStore {
  /** undefined: not read yet. */
  budget: AgentBudget | undefined;
  error: string | null;
  read: () => Promise<void>;
  /** Writes `agentBudget` and answers with signald's error, or null. */
  set: (budget: number | null) => Promise<string | null>;
}

export const useBudgetStore = create<BudgetStore>((set) => ({
  budget: undefined,
  error: null,
  read: async () => {
    try {
      const res = await signalFetch(LAUNCH_BUDGET_PATH);
      if (!res.ok) throw new Error(`signald answered ${res.status}`);
      set({ budget: (await res.json()) as AgentBudget, error: null });
    } catch (err) {
      set({ error: (err as Error).message });
    }
  },
  set: async (budget) => {
    try {
      const res = await signalFetch(LAUNCH_BUDGET_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ budget }),
      });
      const json = (await res.json().catch(() => ({}))) as Partial<AgentBudget> & {
        error?: string;
      };
      if (!res.ok || json.error) return json.error ?? `signald answered ${res.status}`;
      set({ budget: json as AgentBudget, error: null });
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  },
}));

let readers = 0;
let timer: ReturnType<typeof setInterval> | null = null;

/** This machine's budget, read while any view shows it; null when there's none. */
export function useBudget(): AgentBudget | undefined {
  useEffect(() => {
    if (readers++ === 0) {
      void useBudgetStore.getState().read();
      timer = setInterval(() => void useBudgetStore.getState().read(), REREAD_MS);
    }
    return () => {
      if (--readers === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }, []);
  return useBudgetStore((s) => s.budget);
}

/** The slots and the queue now, from the live snapshot. Ticks every 15 s for the link grace. */
export function useSlots(): Slots {
  const budget = useBudget()?.budget ?? null;
  const sessions = useSignal((s) => s.state.sessions);
  const runs = useSignal((s) => s.state.runs);
  const now = useNow(15_000);
  return useMemo(
    () => slotsOf({ sessions: Object.values(sessions), runs: Object.values(runs) }, budget, now),
    [sessions, runs, budget, now],
  );
}

/** Where a queued run stands: its position and the queue's length, or null once it isn't. */
export function placeIn(
  slots: Slots,
  run: Pick<Run, 'id'>,
): { position: number; of: number } | null {
  const q = slots.queue.find((e) => e.run.id === run.id);
  return q ? { position: q.position, of: slots.queue.length } : null;
}

/** Takes a queued launch off the queue; signald's error, or null. */
export async function cancelQueued(runId: string): Promise<string | null> {
  try {
    const res = await signalFetch(cancelQueuedPath(runId), { method: 'POST' });
    if (res.ok) return null;
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    return json.error ?? `signald answered ${res.status}`;
  } catch (err) {
    return (err as Error).message;
  }
}
