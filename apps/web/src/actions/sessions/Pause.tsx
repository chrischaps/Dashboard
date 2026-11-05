import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { pausingOf, type Session } from '@signal/shared';
import { pauseSession, resumePaused } from '../launch/budget';
import { useSignal } from '../../store/signal';
import { Button } from '../../ui/primitives';

/** Between turns, a pause is safe (docs/spikes/claude-pause.md): it's made at once. */
const SAFE = new Set<Session['status']>(['idle', 'waiting', 'done']);

export const PAUSE_LINES = [
  'Stops the session at its next turn, idle or waiting on you, and frees its slot for the queue.',
  'Its conversation, worktree and claim are kept; it resumes in the background when a slot frees, or when you say.',
];

export const STOP_NOW_LINES = [
  'Pausing now kills the command it is running. It resumes knowing the command was cut off, and checks before going on.',
  'A shell it started in the background keeps running after the stop.',
];

/**
 * Pause on a working session's row (#153). An idle or waiting session pauses at once. A busy one
 * asks first, offering to pause at its next turn (the safe moment) or now; once asked, the
 * button says it's pausing and offers to call it off.
 */
export function Pause({ session, name }: { session: Session; name: string }) {
  const pending = useSignal((s) =>
    Object.values(s.state.runs).find(
      (r) => r.sessionId === session.sessionId && pausingOf(r) !== null,
    ),
  );
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (asking) confirmRef.current?.querySelector<HTMLButtonElement>('[data-go]')?.focus();
  }, [asking]);

  const go = async (now: boolean) => {
    setAsking(false);
    setBusy(true);
    setError(await pauseSession(session.sessionId, now));
    setBusy(false);
  };
  const callOff = async () => {
    if (!pending) return;
    setBusy(true);
    setError(await resumePaused(pending.id, 'last'));
    setBusy(false);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    setAsking(false);
  };

  return (
    <>
      <button
        type="button"
        className="ses-verb"
        data-verb="pause"
        data-on={asking || pending !== undefined || undefined}
        disabled={busy}
        aria-busy={busy || undefined}
        title={
          pending
            ? 'Pausing at its next turn: press to call it off'
            : SAFE.has(session.status)
              ? 'Pause it now, between turns, to free its slot'
              : 'Pause it at its next turn, to free its slot: asks first'
        }
        onClick={() =>
          pending ? void callOff() : SAFE.has(session.status) ? void go(false) : setAsking(true)
        }
      >
        {busy
          ? 'pausing…'
          : pending
            ? 'pausing · call off'
            : SAFE.has(session.status)
              ? 'Pause'
              : 'Pause…'}
      </button>
      {asking && (
        <div
          className="ses-confirm ses-pause"
          role="alertdialog"
          aria-label={`Pause ${name}?`}
          data-tone="keeps"
          ref={confirmRef}
          onKeyDown={onKey}
        >
          <p className="ses-confirm-q">
            Pause <b>{name}</b>? It&apos;s working now.
          </p>
          <ul className="ses-confirm-lines">
            {PAUSE_LINES.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <div className="ses-confirm-do">
            <Button data-go variant="primary" onClick={() => void go(false)}>
              Pause at its next turn
            </Button>
            <Button
              variant="attention"
              onClick={() => void go(true)}
              title={STOP_NOW_LINES.join(' ')}
            >
              Pause now
            </Button>
            <Button variant="ghost" onClick={() => setAsking(false)}>
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
          <p className="ses-confirm-path label">{STOP_NOW_LINES[0]}</p>
        </div>
      )}
      {error && (
        <p className="ses-outcome" data-tone="error" role="status">
          <span className="ses-outcome-text">{error}</span>
        </p>
      )}
    </>
  );
}
