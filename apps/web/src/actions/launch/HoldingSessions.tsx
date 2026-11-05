import { useState } from 'react';
import { holdingText, type HoldingSession } from '../../routes/field/epicRuns';
import { useNow } from '../../routes/project/sessions/parts';
import { Button } from '../../ui/primitives';
import { postSessionAction, STOP_LINES } from '../sessions/model';
import './epic.css';

/**
 * The sessions that hold an epic run (#271), on the page that's blocking: Run this epic… and the
 * epic's Issue focus. Each says its sub-issue, what it's doing and for how long, and offers
 * Stop session, which asks once in the row before it posts `claude stop`. Stopping is Chris's
 * call, one session at a time (a working one may be mid-change), so nothing here stops them all.
 * Once a stop lands the sessions collector sees the job gone, its run ends `done`, and the row
 * goes. A sub-issue that closed while its session sat idle never shows: signald ends that run.
 */
export function HoldingSessions({
  epic,
  holding,
}: {
  epic: number;
  holding: readonly HoldingSession[];
}) {
  const now = useNow();
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  if (holding.length === 0) return null;

  const stop = async (h: HoldingSession) => {
    setAsking(null);
    setBusy(h.runId);
    const res = await postSessionAction(h.sessionId!, 'stop');
    setBusy(null);
    setErrors((e) => {
      const rest = { ...e };
      delete rest[h.runId];
      return 'error' in res ? { ...rest, [h.runId]: res.error } : rest;
    });
  };

  return (
    <div className="epic-holding">
      <p className="epic-holding-head label">
        {holding.length === 1 ? 'the session' : `the ${holding.length} sessions`} holding #{epic}
      </p>
      <ul className="epic-holding-list">
        {holding.map((h) => {
          const who = h.closeOut ? 'the close-out' : `#${h.n}`;
          const canStop = !!h.sessionId && !!h.status;
          return (
            <li key={h.runId} className="epic-holding-row" data-status={h.status ?? 'gone'}>
              <span className="epic-holding-dot" aria-hidden="true" />
              <span className="epic-holding-n">{h.closeOut ? '◈' : `#${h.n}`}</span>
              <span className="epic-holding-what">{holdingText(h, now)}</span>
              {canStop && asking !== h.runId && (
                <Button
                  variant="ghost"
                  className="epic-holding-stop"
                  disabled={busy !== null}
                  aria-label={`Stop session: ${who}'s, which holds epic #${epic}`}
                  onClick={() => setAsking(h.runId)}
                >
                  {busy === h.runId ? 'stopping…' : 'Stop session'}
                </Button>
              )}
              {asking === h.runId && (
                <div
                  className="epic-holding-confirm"
                  role="alertdialog"
                  aria-label={`Stop ${who}'s session?`}
                >
                  <p>
                    Stop {who}&rsquo;s session?{' '}
                    {h.status === 'working'
                      ? 'It is working now, and stops mid-change.'
                      : 'Nothing is running in it now.'}{' '}
                    {STOP_LINES[0]}
                  </p>
                  <div className="epic-holding-do">
                    <Button data-go variant="primary" onClick={() => void stop(h)}>
                      Stop session
                    </Button>
                    <Button variant="ghost" onClick={() => setAsking(null)}>
                      cancel
                    </Button>
                  </div>
                </div>
              )}
              {errors[h.runId] && (
                <p className="epic-holding-error" role="alert">
                  {errors[h.runId]}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
