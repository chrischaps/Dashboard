import { useEffect, useMemo } from 'react';
import { Link } from 'react-router';
import type { Session } from '@signal/shared';
import { SessionActionsSlot } from '../../../actions/seams';
import { useSessionConfirm } from '../../../actions/sessions/model';
import { useSignal } from '../../../store/signal';
import { age } from '../../field/model';
import { projectPath } from '../route';
import { daysSince, SESSION_STATUS } from '../sessions/model';
import { State, useNow } from '../sessions/parts';

/** At work on it now, as `pausable()` in SessionActions reads it: not done, not failed. */
const LIVE = new Set<Session['status']>(['working', 'waiting', 'idle']);

/** Waiting on you first, then at work, then idle; the newest first within each. */
const RANK: Record<Session['status'], number> = {
  waiting: 0,
  working: 1,
  idle: 2,
  failed: 3,
  done: 4,
};

/**
 * The sessions on this issue (#217), by the same link the Working pane and the Board use:
 * `Session.issueN`, read from the session's branch or name. One with no issue it can name
 * stays on the Sessions tab.
 */
export function issueSessions(
  sessions: Record<string, Session>,
  projectId: string,
  issue: number,
): { live: Session[]; finished: Session[] } {
  const mine = Object.values(sessions)
    .filter((s) => s.projectId === projectId && s.issueN === issue)
    .sort(
      (a, b) =>
        RANK[a.status] - RANK[b.status] || Date.parse(b.startedAt) - Date.parse(a.startedAt),
    );
  return {
    live: mine.filter((s) => LIVE.has(s.status)),
    finished: mine.filter((s) => !LIVE.has(s.status)),
  };
}

/**
 * Esc inside Issue focus with a Stop or Remove confirmation open on one of its sessions: that
 * closes the confirmation, and the focus stays. SessionActions does this itself while focus is
 * inside the confirmation; this covers Esc pressed anywhere else in the dialog, which would
 * otherwise close the focus and leave the confirmation pending in the store for the Sessions
 * tab to open later. Returns whether it took the key.
 */
export function escClosesConfirm(
  e: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'preventDefault'>,
  sessionIds: ReadonlySet<string>,
  confirm = useSessionConfirm.getState(),
): boolean {
  if (e.key !== 'Escape' || e.defaultPrevented) return false;
  if (!confirm.pending || !sessionIds.has(confirm.pending.sessionId)) return false;
  // The project shell skips a prevented Esc, so this layer closes and no other.
  e.preventDefault();
  confirm.clear();
  return true;
}

/**
 * Issue focus's session section (#217): each live session on this issue with its name, state
 * and age, and the Sessions tab's own controls (Attach, Open in desktop, Pause, Stop, Remove,
 * through SessionActionsSlot), so the verbs, confirmations and the note for interactive
 * sessions are the same in all three places. A finished session is one quiet line pointing at
 * the Sessions tab. Nothing is drawn when the issue has no session. A stopped session leaves
 * once the sessions collector next reads `claude agents`, and the section with it.
 */
export function IssueSessions({ projectId, issue }: { projectId: string; issue: number }) {
  const sessions = useSignal((s) => s.state.sessions);
  const now = useNow();
  const { live, finished } = useMemo(
    () => issueSessions(sessions, projectId, issue),
    [sessions, projectId, issue],
  );
  const ids = live.map((s) => s.sessionId).join(' ');

  useEffect(() => {
    if (!ids) return;
    const mine = new Set(ids.split(' '));
    // Capture, so this runs ahead of the project shell's Esc on the same window.
    const onKey = (e: KeyboardEvent) => void escClosesConfirm(e, mine);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      // Closing the focus with a confirmation open doesn't carry it to the Sessions tab.
      const confirm = useSessionConfirm.getState();
      if (confirm.pending && mine.has(confirm.pending.sessionId)) confirm.clear();
    };
  }, [ids]);

  if (live.length === 0 && finished.length === 0) return null;

  return (
    <section
      className="ifocus-sessions"
      aria-labelledby="ifocus-sessions"
      data-live={live.length > 0 || undefined}
    >
      <h3 id="ifocus-sessions" className="label">
        {live.length > 0 ? `▸ ${live.length === 1 ? 'session' : 'sessions'} at work` : 'sessions'}
      </h3>
      {live.length > 0 && (
        <ul>
          {live.map((s) => {
            const st = SESSION_STATUS[s.status];
            return (
              <li key={s.sessionId} data-status={s.status}>
                <div className="ifocus-session-head">
                  <State glyph={st.glyph} tone={st.tone}>
                    {s.status}
                  </State>
                  <span className="ifocus-terms" title={`started ${s.startedAt}`}>
                    {age(daysSince(s.startedAt, now))}
                  </span>
                </div>
                <span className="ifocus-session-name" title={s.sessionId}>
                  {s.name || s.sessionId.slice(0, 8)}
                </span>
                <SessionActionsSlot session={s} projectId={projectId} />
              </li>
            );
          })}
        </ul>
      )}
      {finished.length > 0 && (
        <p className="ifocus-quiet">
          {finishedLine(finished)}{' '}
          <Link className="ifocus-note" to={projectPath(projectId, 'sessions')}>
            on the Sessions tab
          </Link>
        </p>
      )}
    </section>
  );
}

/** "1 finished session", "1 failed session", "3 finished sessions, 1 failed". */
export function finishedLine(finished: Session[]): string {
  const n = finished.length;
  const failed = finished.filter((s) => s.status === 'failed').length;
  const noun = n === 1 ? 'session' : 'sessions';
  if (failed === n) return `${n} failed ${noun}`;
  return `${n} finished ${noun}${failed ? `, ${failed} failed` : ''}`;
}
