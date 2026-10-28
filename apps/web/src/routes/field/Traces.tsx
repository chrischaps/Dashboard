import { useMemo } from 'react';
import type { SessionStatus } from '@signal/shared';
import { useSignal } from '../../store/signal';
import { Trace } from '../../ui/primitives';
import './traces.css';

// Idle sessions linger for days; they're counted, not drawn.
const SHOWN: SessionStatus[] = ['working', 'waiting'];
const MAX_TRACES = 3;
const MAX_TICKS = 8;

/**
 * Agents at work inside a project's pane (DESIGN.md §3, Encodings): a lime trace per session,
 * its dot running while the session works and resting while it waits on you, a count of the
 * idle ones, then a cyan tick per claim held. Nothing at all when the project has none.
 */
export function Traces({ projectId }: { projectId: string }) {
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

  if (traces.length === 0 && idle === 0 && claims.length === 0) return null;
  const more = traces.length - MAX_TRACES;
  const ticks = claims.slice(0, MAX_TICKS);

  return (
    <span className="pane-traces">
      {traces.slice(0, MAX_TRACES).map((s) => (
        <Trace
          key={s.sessionId}
          issue={s.issueN ? `#${s.issueN}` : '·'}
          live={s.status === 'working'}
        >
          {s.status === 'working' ? s.name : `${s.name} · ${s.status}`}
        </Trace>
      ))}
      {(more > 0 || idle > 0) && (
        <span className="pane-traces-more">
          {[more > 0 && `+${more} more`, idle > 0 && `${idle} idle`].filter(Boolean).join(' · ')}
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
          {claims.length > ticks.length && (
            <span className="claim-tick-more">+{claims.length - ticks.length}</span>
          )}
        </span>
      )}
    </span>
  );
}
