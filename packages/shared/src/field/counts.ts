import type { Snapshot } from '../index.ts';
import { stalls } from './epicRuns.ts';
import { needsYou } from './needs.ts';
import { reviewQueue } from './pulls.ts';

/** The Field bar's numbers. The desktop shell's tray (#32) shows two of them. */
export interface FieldCounts {
  open: number;
  sessions: number;
  working: number;
  claims: number;
  /** Decisions waiting, epic runs a failure has paused (#167) and PRs ready for review (#78). */
  needs: number;
}

/**
 * The counts the Field bar draws. One function, so the bar, the Needs you pane and the tray
 * icon can never disagree: they all count with the same selectors. A hidden project's issues
 * and sessions aren't counted (#154), as its pane and its Working rows aren't drawn.
 */
export function fieldCounts(state: Snapshot): FieldCounts {
  const shown = (projectId: string | null) => !projectId || !state.projects[projectId]?.hidden;
  const issues = Object.values(state.issues).filter(
    (i) => i.state === 'open' && shown(i.projectId),
  );
  const sessions = Object.values(state.sessions).filter(
    (s) => s.status !== 'done' && s.status !== 'failed' && shown(s.projectId),
  );
  return {
    open: issues.length,
    sessions: sessions.length,
    working: sessions.filter((s) => s.status === 'working').length,
    claims: issues.filter((i) => i.claimedBy).length,
    needs: needsYou(state).length + stalls(state).length + reviewQueue(state).ready.length,
  };
}
