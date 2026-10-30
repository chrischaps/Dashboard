import { moveTarget, ordinal, type QueueMove, type Slots } from '@signal/shared';

// Rearranging the queue (#151): the row model the Board, the launch form and the Field share.
// A move is drawn at once, ahead of signald's answer, and settles from the event stream.

/** A move asked for and not yet answered: the run, and the place it asked for. */
export interface PendingMove {
  runId: string;
  to: number;
}

/**
 * The queue with the moves still in flight applied, in the order they were asked, as signald
 * will apply them (`Launcher.reorder`). A move for a run that has left the queue is dropped.
 */
export function withMoves(queue: Slots['queue'], moves: readonly PendingMove[]): Slots['queue'] {
  if (moves.length === 0) return queue;
  const order = [...queue];
  for (const m of moves) {
    const from = order.findIndex((q) => q.run.id === m.runId);
    if (from < 0) continue;
    const [entry] = order.splice(from, 1);
    order.splice(Math.min(Math.max(m.to, 1), order.length + 1) - 1, 0, entry!);
  }
  return order.map((q, i) => ({ ...q, position: i + 1 }));
}

/** The moves a row offers at its place: none at the front for next and up, none last for down. */
export function movesAt(position: number, of: number): Record<QueueMove, number | null> {
  return {
    next: moveTarget('next', position, of),
    up: moveTarget('up', position, of),
    down: moveTarget('down', position, of),
  };
}

export const MOVE_GLYPH: Record<QueueMove, string> = { next: '⤒', up: '↑', down: '↓' };

/** "Run #559 next, now 3rd of 3": a move's label names the run and its place, as cancel's does. */
export function moveLabel(move: QueueMove, name: string, position: number, of: number): string {
  const now = `now ${ordinal(position)} of ${of}`;
  if (move === 'next') return `Run ${name} next, ${now}`;
  return `Move ${name} ${move} one place, ${now}`;
}

/** What a refused move says. A 409 means a drain took the run: it is starting, not queued. */
export const refusedMove = (status: number, error: string): string =>
  status === 409 ? `It already started, so it can’t move (${error}).` : error;
