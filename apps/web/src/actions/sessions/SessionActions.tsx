import { Fragment, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { Session, SessionActionResponse, SessionVerb } from '@signal/shared';
import { useSignal } from '../../store/signal';
import { Button } from '../../ui/primitives';
import {
  BUSY_LABEL,
  CONFIRMS,
  type ConfirmVerb,
  STOP_LINES,
  VERB_LABEL,
  isManaged,
  postSessionAction,
  removePlan,
  useSessionConfirm,
  verbButtonLabel,
} from './model';
import { Pause } from './Pause';
import './sessions.css';

type Outcome = { tone: 'ok' | 'kept' | 'error'; text: string; discard?: string | null } | null;

/**
 * The last cell of a Sessions row (#23). A background session gets Attach, Open in desktop,
 * Stop and Remove; Stop and Remove open a confirmation in the row first, which for Remove says
 * what happens to the folder. An interactive session gets a note: it's closed where it runs.
 * Whatever the verb does, the row itself changes when the sessions collector next reads
 * `claude agents` (a stopped or removed job leaves the list); the run shows in the Stream.
 */
export function SessionActions({ session }: { session: Session; projectId: string }) {
  const worktrees = useSignal((s) => s.state.worktrees);
  // One confirmation open at a time, in a store so the command bar can open this row's.
  const confirming = useSessionConfirm((s) =>
    s.pending?.sessionId === session.sessionId ? s.pending.verb : null,
  );
  const [busy, setBusy] = useState<SessionVerb | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  const setConfirming = (verb: ConfirmVerb | null) => {
    const store = useSessionConfirm.getState();
    if (verb) store.ask(session.sessionId, verb);
    else store.clear();
  };

  useEffect(() => {
    if (confirming) confirmRef.current?.querySelector<HTMLButtonElement>('[data-go]')?.focus();
  }, [confirming]);

  if (!isManaged(session))
    return (
      <span
        className="ses-note label"
        title="An interactive session: Signal doesn't stop it. Close it in the Claude app (or the terminal it runs in)."
      >
        close in the Claude app
      </span>
    );

  const go = async (verb: SessionVerb, discard?: string) => {
    setConfirming(null);
    setBusy(verb);
    setOutcome(null);
    const res = await postSessionAction(session.sessionId, verb, discard ? { discard } : undefined);
    setBusy(null);
    setOutcome(describe(res));
  };
  const ask = (verb: SessionVerb) =>
    CONFIRMS.has(verb) ? (setOutcome(null), setConfirming(verb)) : void go(verb);
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Ahead of the project shell's own Esc, which would close the project.
    e.preventDefault();
    e.stopPropagation();
    setConfirming(null);
  };

  const name = session.name || session.sessionId.slice(0, 8);
  const plan = confirming === 'remove' ? removePlan(session, { worktrees }) : null;

  return (
    <div className="ses-act">
      <div className="ses-verbs" role="group" aria-label={`Act on ${name}`}>
        {(['attach', 'desktop', 'stop', 'remove'] as const).map((verb) => (
          <Fragment key={verb}>
            {/* #153: Pause sits before Stop, its gentler neighbour. */}
            {verb === 'stop' && pausable(session) && <Pause session={session} name={name} />}
            <button
              type="button"
              className="ses-verb"
              data-verb={verb}
              data-on={confirming === verb || undefined}
              disabled={busy !== null}
              aria-busy={busy === verb || undefined}
              title={TITLES[verb]}
              onClick={() => ask(verb)}
            >
              {busy === verb ? BUSY_LABEL[verb] : verbButtonLabel(verb)}
            </button>
          </Fragment>
        ))}
      </div>

      {confirming && (
        <div
          className="ses-confirm"
          role="alertdialog"
          aria-label={`${confirming === 'discard' ? 'Discard and remove' : VERB_LABEL[confirming]} ${name}?`}
          data-tone={plan?.tone ?? (confirming === 'discard' ? 'deletes' : 'keeps')}
          ref={confirmRef}
          onKeyDown={onKey}
        >
          <p className="ses-confirm-q">
            {confirming === 'discard'
              ? 'Discard the unpushed work and remove'
              : VERB_LABEL[confirming]}{' '}
            <b>{name}</b>?
          </p>
          <ul className="ses-confirm-lines">
            {(confirming === 'stop'
              ? STOP_LINES
              : confirming === 'discard'
                ? [
                    'claude rm --discard-unpushed: the commits it named are deleted with the worktree and its branch.',
                    'They exist on no remote. This can’t be undone from here.',
                  ]
                : (plan?.lines ?? [])
            ).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {plan && (
            <p className="ses-confirm-path label" title={plan.folder}>
              {plan.folder}
            </p>
          )}
          <div className="ses-confirm-do">
            <Button
              data-go
              variant={confirming === 'stop' ? 'primary' : 'attention'}
              onClick={() =>
                confirming === 'discard'
                  ? void go('remove', outcome?.discard ?? undefined)
                  : void go(confirming)
              }
            >
              {confirming === 'discard' ? 'Discard and remove' : VERB_LABEL[confirming]}
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
        </div>
      )}

      {outcome && !confirming && (
        <p className="ses-outcome" data-tone={outcome.tone} role="status">
          <span className="ses-outcome-text">{outcome.text}</span>
          {outcome.tone === 'kept' && outcome.discard && (
            <button
              type="button"
              className="ses-verb"
              data-verb="remove"
              onClick={() => setConfirming('discard')}
            >
              Discard and remove…
            </button>
          )}
        </p>
      )}
    </div>
  );
}

/** A session that can be paused (#153): live here, in a project, so it has somewhere to resume. */
const pausable = (s: Session): boolean =>
  s.projectId !== null && (s.status === 'working' || s.status === 'waiting' || s.status === 'idle');

const TITLES: Record<SessionVerb, string> = {
  attach:
    'Open a Windows Terminal tab on claude attach. Closing the tab leaves the session running.',
  desktop: 'Stop the background job and continue the same conversation in the Claude app.',
  stop: 'claude stop: asks first.',
  remove: 'claude rm: asks first, and says what happens to the worktree.',
};

function describe(res: SessionActionResponse | { error: string }): Outcome {
  if ('error' in res) return { tone: 'error', text: res.error };
  if (res.kept) return { tone: 'kept', text: res.message, discard: res.discard };
  if (!res.ok) return { tone: 'error', text: res.message };
  const done: Record<SessionVerb, string> = {
    attach: 'Opened in Windows Terminal.',
    desktop: 'Stopped here; opening in the Claude app.',
    stop: res.message,
    remove: res.message,
  };
  return { tone: 'ok', text: done[res.verb] };
}
