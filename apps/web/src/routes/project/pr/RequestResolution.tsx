import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  conflictsSummary,
  hasConflicts,
  mergeFacts,
  reviewBody,
  type PullDetail,
  type PullRequest,
} from '@signal/shared';
import { Button, asksFirst } from '../../../ui/primitives';
import { HandBackOutcome, InterruptToggle, RouteLine, useHandBack } from './RequestChanges';

/**
 * Request resolution: a PR that conflicts with its base can't merge, and only an agent can
 * resolve the conflicts, so this asks the one that wrote it. It's Request changes with the
 * request already written ("Changes requested: Resolve the merge conflicts with main."), the
 * same review and handoff, and a brief that says to merge the base in rather than rebase.
 * It shows whenever the PR conflicts, even when failing checks are what the merge names.
 */
export function RequestResolution({
  projectId,
  pr,
  detail,
  known,
  onActed,
}: {
  projectId: string;
  pr: number;
  detail: PullDetail | null;
  known: PullRequest | null;
  onActed: () => void;
}) {
  const hand = useHandBack(projectId, pr, known, onActed);
  const [step, setStep] = useState(false);
  const [note, setNote] = useState('');
  // The head the confirmation opened on: the review is pinned to it, like Approve & merge.
  const [pinned, setPinned] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step) box.current?.querySelector<HTMLElement>('[data-go]')?.focus();
  }, [step]);

  const conflicting =
    detail !== null && detail.state === 'open' && hasConflicts(mergeFacts(detail));
  // Once it's sent, the outcome stays even after the push clears the conflicts.
  if (!conflicting && !hand.sent) return null;

  const { route, busy } = hand;
  const base = detail?.baseRef ?? known?.baseRef ?? 'main';
  const summary = conflictsSummary(base, note);
  const off = busy !== null;
  const moved = step && detail !== null && pinned !== null && detail.headSha !== pinned;

  const send = async () => {
    if (!pinned) return;
    setStep(false);
    await hand.send(pinned, summary, [], () => setNote(''));
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Ahead of PR focus's own Esc, which would close the pane.
    e.preventDefault();
    e.stopPropagation();
    setStep(false);
  };

  return (
    <div className="prresolve">
      {conflicting && (
        <Button
          variant="ghost"
          className="ifocus-action prresolve-go"
          aria-disabled={off || undefined}
          aria-expanded={step}
          title={`Hands the conflicts with ${base} to the agent that wrote the PR, as a review.`}
          onClick={() => {
            if (off) return;
            hand.setError(null);
            setPinned(detail.headSha);
            setStep(!step);
          }}
        >
          <span>
            {busy === 'review'
              ? 'sending the request…'
              : busy === 'handoff'
                ? 'handing it over…'
                : asksFirst('Request resolution')}
          </span>
          <span className="ifocus-soon">the agent merges {base} in and resolves them</span>
        </Button>
      )}

      {step && moved && (
        <div className="proutcome" data-tone="refused" role="status">
          <p>A commit was pushed while this was open. Read the new head, then ask again.</p>
        </div>
      )}

      {step && !moved && detail && pinned && route && (
        <div
          className="prconfirm"
          data-tone="attention"
          role="alertdialog"
          aria-label={`Request resolution of #${pr}'s conflicts?`}
          ref={box}
          onKeyDown={onKey}
        >
          <p className="prconfirm-q">
            Send <b>#{pr}</b> back to resolve its conflicts with{' '}
            <span className="prfocus-mono">{base}</span>?
          </p>
          <p className="prconfirm-line">
            The agent merges <span className="prfocus-mono">{base}</span> into{' '}
            <span className="prfocus-mono">{detail.headRef}</span>, resolves each conflict keeping
            both sides' intent, runs the tests and pushes. No rebase, no force-push.
          </p>
          <label className="prconfirm-note">
            <span className="label">anything it should know · optional</span>
            <textarea
              rows={2}
              value={note}
              placeholder={`Which side wins, what to keep. ${base}'s changes win by default.`}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <dl className="prconfirm-plan">
            <dt>posts</dt>
            <dd>
              one review, a comment: "{reviewBody(summary, 0).slice(0, 70)}
              {reviewBody(summary, 0).length > 70 ? '…' : ''}"
            </dd>
            <dt>on</dt>
            <dd className="prfocus-mono" title={pinned}>
              {pinned.slice(0, 12)}, the head on screen
            </dd>
            <dt>to</dt>
            <dd>
              <RouteLine route={route} />
            </dd>
          </dl>
          <InterruptToggle hand={hand} />
          <div className="prconfirm-do">
            <Button data-go variant="attention" onClick={() => void send()}>
              Send request &amp; hand over
            </Button>
            <Button variant="ghost" onClick={() => setStep(false)}>
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
        </div>
      )}

      <HandBackOutcome hand={hand} />
    </div>
  );
}
