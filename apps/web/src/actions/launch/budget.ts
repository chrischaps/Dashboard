import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import {
  CANCEL_EPIC_PATH,
  CLOSE_MERGED_PATH,
  EXTEND_EPIC_PATH,
  LAUNCH_BUDGET_PATH,
  RELAUNCH_EPIC_PATH,
  cancelQueuedPath,
  pauseSessionPath,
  reorderQueuedPath,
  resumePausedPath,
  slotsOf,
  type AgentBudget,
  type ResumeWhen,
  type Run,
  type Slots,
} from '@signal/shared';
import { useNow } from '../../routes/project/sessions/parts';
import { useSignal } from '../../store/signal';
import { signalFetch } from '../../token';
import { refusedMove, withMoves, type PendingMove } from './queue';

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

/**
 * Queue moves asked for and not yet answered (#151). Every view draws the queue through these,
 * so a row moves the moment it's asked, everywhere, and settles from the event stream.
 */
export const useQueueMoves = create<{
  pending: PendingMove[];
  /**
   * The last refusal for each run, for a few seconds: a 409 means the run is starting, so its
   * queued row is about to go, and the view that held it still says why it didn't move.
   */
  refused: Record<string, string>;
}>(() => ({ pending: [], refused: {} }));

const REFUSAL_MS = 8_000;

/** The slots and the queue now, from the live snapshot. Ticks every 15 s for the link grace. */
export function useSlots(): Slots {
  const budget = useBudget()?.budget ?? null;
  const sessions = useSignal((s) => s.state.sessions);
  const runs = useSignal((s) => s.state.runs);
  const pending = useQueueMoves((s) => s.pending);
  const now = useNow(15_000);
  return useMemo(() => {
    const slots = slotsOf(
      { sessions: Object.values(sessions), runs: Object.values(runs) },
      budget,
      now,
    );
    return { ...slots, queue: withMoves(slots.queue, pending) };
  }, [sessions, runs, budget, now, pending]);
}

/**
 * Moves a queued launch to `to` (1 for next): drawn at once, then sent. On a refusal the row
 * goes back to its place, and the answer says why: a 409 is a run a drain already took.
 */
export async function reorderQueued(runId: string, to: number): Promise<string | null> {
  const move: PendingMove = { runId, to };
  const drop = () =>
    useQueueMoves.setState((s) => ({ pending: s.pending.filter((m) => m !== move) }));
  useQueueMoves.setState((s) => ({ pending: [...s.pending, move] }));
  try {
    const res = await signalFetch(reorderQueuedPath(runId), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ position: to }),
    });
    if (res.ok) return null;
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    return refuse(runId, refusedMove(res.status, json.error ?? `signald answered ${res.status}`));
  } catch (err) {
    return refuse(runId, (err as Error).message);
  } finally {
    // The run.updated patches land with (or just before) the answer, so the snapshot has it.
    drop();
  }
}

function refuse(runId: string, error: string): string {
  useQueueMoves.setState((s) => ({ refused: { ...s.refused, [runId]: error } }));
  setTimeout(() => {
    useQueueMoves.setState((s) => {
      if (s.refused[runId] !== error) return s;
      const rest = { ...s.refused };
      delete rest[runId];
      return { refused: rest };
    });
  }, REFUSAL_MS);
  return error;
}

/** Why a move of this run was just refused, for the few seconds it's kept; null otherwise. */
export const useRefusedMove = (runId: string): string | null =>
  useQueueMoves((s) => s.refused[runId] ?? null);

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

/**
 * Takes a whole epic run back (#182): every blocked and queued run of it, in one post. Sessions
 * it already started carry on. signald's error, or null.
 */
export const cancelEpicRun = (projectId: string, epic: number): Promise<string | null> =>
  post(CANCEL_EPIC_PATH, { projectId, epic });

/**
 * Adds to a live epic run the sub-issues linked since it launched (#291): each gets a run, and
 * the close-out waits on them. signald's refusal (the close-out has started, or nothing is new),
 * or null.
 */
export const extendEpicRun = (projectId: string, epic: number): Promise<string | null> =>
  post(EXTEND_EPIC_PATH, { projectId, epic });

/**
 * Starts sub-issue `n` of an epic run again (#203), and lifts the pause it put on the runs behind
 * it. signald's refusal (a live run of #n, or #n closed), or null. A launch that claude refuses
 * again isn't an error here: the stall comes back by itself, saying the new words.
 */
export const relaunchEpicSub = (projectId: string, epic: number, n: number) =>
  post(RELAUNCH_EPIC_PATH, { projectId, epic, n });

/**
 * Closes a sub-issue whose PR merged off the default branch (#199), from its stall; signald
 * comments with the PR and the base. signald's error, or null.
 */
export const closeMerged = (projectId: string, n: number): Promise<string | null> =>
  post(CLOSE_MERGED_PATH, { projectId, n });

/** POSTs `json` and answers with signald's error, or null. */
async function post(path: string, json: unknown): Promise<string | null> {
  try {
    const res = await signalFetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(json),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    return body.error ?? `signald answered ${res.status}`;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * Pauses a session to free its slot (#153). A busy one pauses at its next idle or waiting;
 * `now` stops it mid-work, which kills the command it's running.
 */
export const pauseSession = (sessionId: string, now = false): Promise<string | null> =>
  post(pauseSessionPath(sessionId), { now });

/** Brings a paused run back: at once, or at the front or back of the queue. Calls off a pending pause. */
export const resumePaused = (runId: string, when: ResumeWhen): Promise<string | null> =>
  post(resumePausedPath(runId), { when });
