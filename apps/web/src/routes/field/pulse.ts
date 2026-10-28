import { useEffect, useState, type CSSProperties } from 'react';
import { useSignal } from '../../store/signal';
import { rowsFor, type StreamTone } from './streamRows';

/** How long a pulse holds; the CSS animation (`--t-pulse`) fits inside it. */
export const PULSE_MS = 1200;

const COLOR: Record<StreamTone, string> = {
  signal: 'var(--signal)',
  live: 'var(--live)',
  attention: 'var(--attention)',
  muted: 'var(--edge-lit)',
};

/**
 * A pane pulses its edge once when something about its project lands in the Stream, in the
 * color of what changed (DESIGN.md §3, Motion). The snapshot on connect never pulses: only
 * patches that arrive while the Field is open do. Returns the props to spread on the pane.
 */
export function usePanePulse(projectId: string): { className?: string; style?: CSSProperties } {
  const [pulse, setPulse] = useState<{ tone: StreamTone; beat: number } | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useSignal.subscribe((s, prev) => {
      if (s.lastPatchId === null || s.lastPatchId === prev.lastPatchId) return;
      const row = rowsFor(s.state.stream)[0];
      if (!row || row.id !== s.lastPatchId || row.projectId !== projectId) return;
      clearTimeout(timer);
      setPulse((p) => ({ tone: row.tone, beat: (p?.beat ?? 0) + 1 }));
      timer = setTimeout(() => setPulse(null), PULSE_MS);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
    };
  }, [projectId]);

  if (!pulse) return {};
  // Two names, so a second pulse inside the first restarts the animation.
  return {
    className: `pane-pulse pane-pulse-${pulse.beat % 2}`,
    style: { '--pulse': COLOR[pulse.tone] } as CSSProperties,
  };
}
