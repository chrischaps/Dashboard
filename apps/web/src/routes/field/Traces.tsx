import { useMemo } from 'react';
import type { Issue, Session, SessionStatus } from '@signal/shared';
import { useSignal } from '../../store/signal';
import type { PaneSize } from '../../ui/encodings';
import { Trace } from '../../ui/primitives';
import { fitActivity, type PaneFit } from './fit';
import './traces.css';

// Idle sessions linger for days; they're counted, not drawn.
const SHOWN: SessionStatus[] = ['working', 'waiting'];

/**
 * Agents at work inside a project's pane (DESIGN.md §3, Encodings): a lime trace per session,
 * its dot running while the session works and resting while it waits on you, a count of the
 * idle ones, a cyan tick per claim held, then the last commit. As much of it as the pane has
 * room for (#130); what's left out is counted. Nothing but the subject when the project has
 * no activity.
 */
export function Traces({
  projectId,
  size,
  subject,
}: {
  projectId: string;
  size?: PaneSize;
  subject?: string | null;
}) {
  const sessions = useSignal((s) => s.state.sessions);
  const issues = useSignal((s) => s.state.issues);

  const traces = useMemo(
    () =>
      Object.values(sessions)
        .filter((s) => s.projectId === projectId && SHOWN.includes(s.status))
        .sort(
          (a, b) =>
            SHOWN.indexOf(a.status) - SHOWN.indexOf(b.status) ||
            a.startedAt.localeCompare(b.startedAt),
        ),
    [sessions, projectId],
  );
  const idle = useMemo(
    () =>
      Object.values(sessions).filter((s) => s.projectId === projectId && s.status === 'idle')
        .length,
    [sessions, projectId],
  );
  const claims = useMemo(
    () =>
      Object.values(issues)
        .filter((i) => i.projectId === projectId && i.claimedBy && i.state === 'open')
        .sort((a, b) => a.n - b.n),
    [issues, projectId],
  );

  const fit = fitActivity({ traces, idle, claims }, size);
  return <TracesView fit={fit} claims={claims} subject={subject} />;
}

/** The drawing alone, for a fit already made; the Kitchen draws its busy panes with it. */
export function TracesView({
  fit,
  claims,
  subject,
}: {
  fit: PaneFit<Session, Issue>;
  /** Every claim held, for the ticks' label: it names them all, drawn or not. */
  claims: readonly Issue[];
  subject?: string | null;
}) {
  const { ticks, ticksMore, count, subjectLines } = fit;
  const activity = fit.traces.length > 0 || count !== null || ticks.length > 0;
  const showSubject = subject && subjectLines > 0;
  if (!activity && !showSubject) return null;

  return (
    <>
      {activity && (
        <span className="pane-traces">
          {fit.traces.map((s) => (
            <Trace
              key={s.sessionId}
              issue={s.issueN ? `#${s.issueN}` : '·'}
              live={s.status === 'working'}
            >
              {s.status === 'working' ? s.name : `${s.name} · ${s.status}`}
            </Trace>
          ))}
          {count && (
            <span className="pane-traces-more">
              {count.live > 0 && (
                <span className="pane-count-live">
                  {count.more ? `+${count.live} more` : `${count.live} live`}
                </span>
              )}
              {count.idle > 0 && <span>{count.idle} idle</span>}
              {count.claims > 0 && (
                <span
                  className="claim-tick"
                  role="img"
                  aria-label={`${count.claims} ${count.claims === 1 ? 'claim' : 'claims'} held: ${claims.map((i) => `#${i.n}`).join(', ')}`}
                >
                  {count.claims}
                </span>
              )}
            </span>
          )}
          {ticks.length > 0 && (
            <span
              className="claim-ticks"
              role="img"
              aria-label={`${claims.length} ${claims.length === 1 ? 'claim' : 'claims'} held: ${claims.map((i) => `#${i.n}`).join(', ')}`}
            >
              {ticks.map((i) => (
                <span key={i.n} className="claim-tick" title={`#${i.n} claimed by ${i.claimedBy}`}>
                  #{i.n}
                </span>
              ))}
              {ticksMore > 0 && <span className="claim-tick-more">+{ticksMore}</span>}
            </span>
          )}
        </span>
      )}
      {showSubject && (
        <span className="field-subject" data-lines={subjectLines}>
          {subject}
        </span>
      )}
    </>
  );
}
