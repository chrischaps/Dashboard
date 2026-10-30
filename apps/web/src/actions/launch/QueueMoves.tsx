import { useLayoutEffect, useRef } from 'react';
import type { QueueMove } from '@signal/shared';
import { reorderQueued, useRefusedMove } from './budget';
import { MOVE_GLYPH, moveLabel, movesAt } from './queue';
import './queue.css';

/** The run whose move button had focus when it moved, so it keeps focus wherever it lands. */
let refocus: { runId: string; move: QueueMove } | null = null;
const keepFocus = (runId: string, move: QueueMove | null) => {
  refocus = move ? { runId, move } : null;
};

const MOVES: readonly QueueMove[] = ['next', 'up', 'down'];

/**
 * Next, up and down beside a queued run's cancel (#151). Each acts on the run's id, never its
 * row's index, so a row that re-sorts under the pointer can't move the wrong run, and focus
 * follows the run to its new place. A refused move puts the row back and says why.
 */
export function QueueMoves({
  runId,
  name,
  position,
  of,
  className,
}: {
  runId: string;
  name: string;
  position: number;
  of: number;
  className?: string;
}) {
  // Kept in the store, not here: a refused row may be about to leave the queue (#151).
  const error = useRefusedMove(runId);
  const group = useRef<HTMLSpanElement>(null);
  const targets = movesAt(position, of);

  useLayoutEffect(() => {
    if (refocus?.runId !== runId) return;
    const buttons = [...(group.current?.querySelectorAll('button') ?? [])];
    const same = buttons.find((b) => b.dataset.move === refocus!.move && !b.disabled);
    (same ?? buttons.find((b) => !b.disabled))?.focus();
    keepFocus(runId, null);
  }, [runId, position]);

  if (of < 2) return null;
  const move = async (m: QueueMove) => {
    const to = targets[m];
    if (to === null) return;
    keepFocus(runId, m);
    await reorderQueued(runId, to);
  };
  return (
    <span
      className={`qm ${className ?? ''}`}
      role="group"
      aria-label={`Reorder ${name}`}
      ref={group}
    >
      {MOVES.map((m) => (
        <button
          key={m}
          type="button"
          className="qm-move"
          data-move={m}
          disabled={targets[m] === null}
          aria-label={moveLabel(m, name, position, of)}
          title={m === 'next' ? 'Run next' : `Move ${m}`}
          onClick={() => void move(m)}
        >
          {MOVE_GLYPH[m]}
        </button>
      ))}
      {error && (
        <span className="qm-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
