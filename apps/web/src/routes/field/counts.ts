import type { Snapshot } from '@signal/shared';
import { needsYou } from './needs';
import { reviewQueue } from './pulls';

/** The Field bar's numbers. The desktop shell's tray (#32) shows two of them. */
export interface FieldCounts {
  open: number;
  sessions: number;
  working: number;
  claims: number;
  /** Decisions waiting plus PRs ready for review (#78). */
  needs: number;
}

/**
 * The counts the Field bar draws. One function, so the bar, the Needs you pane and the tray
 * icon can never disagree: they all count with the same selectors.
 */
export function fieldCounts(state: Snapshot): FieldCounts {
  const issues = Object.values(state.issues).filter((i) => i.state === 'open');
  const sessions = Object.values(state.sessions).filter(
    (s) => s.status !== 'done' && s.status !== 'failed',
  );
  return {
    open: issues.length,
    sessions: sessions.length,
    working: sessions.filter((s) => s.status === 'working').length,
    claims: issues.filter((i) => i.claimedBy).length,
    needs: needsYou(state).length + reviewQueue(state).ready.length,
  };
}
