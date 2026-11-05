import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ciSummary,
  isFailing,
  reviewBody,
  type PullDetail,
  type PullRequest,
} from '@signal/shared';
import { Button, asksFirst } from '../../../ui/primitives';
import { HandBackOutcome, InterruptToggle, RouteLine, useHandBack } from './RequestChanges';

/**
 * Request CI fix (#142): Request resolution's sibling for the other common reason an agent's PR
 * can't merge. Its checks failed, and the agent that wrote it is the one to fix them, so this
 * asks it: a review already written ("Changes requested: Fix the failing checks: lint, test."),
 * the same review and handoff, and a brief that lists each failing check with its log. It shows
 * whenever an open, ready PR has a failing check, beside Request resolution when it conflicts too.
 */
export function RequestCiFix({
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

  const failing =
    detail !== null && detail.state === 'open' && !detail.isDraft
      ? detail.checks.filter((c) => isFailing(c.outcome))
      : [];
  // Once it's sent, the outcome stays even after the push turns the checks green.
  if (failing.length === 0 && !hand.sent) return null;

  const { route, busy } = hand;
  const summary = ciSummary(failing, note);
  const off = busy !== null;
  const moved = step && detail !== null && pinned !== null && detail.headSha !== pinned;
  const count = `${failing.length} failing check${failing.length === 1 ? '' : 's'}`;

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
    <div className="prresolve prcifix">
      {failing.length > 0 && detail && (
        <Button
          variant="ghost"
          className="ifocus-action prcifix-go"
          aria-disabled={off || undefined}
          aria-expanded={step}
          title={`Hands the ${count} and their logs to the agent that wrote the PR, as a review.`}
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
                : asksFirst('Request CI fix')}
          </span>
          <span className="ifocus-soon">the agent reads the logs and fixes them on its branch</span>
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
          data-tone="failure"
          role="alertdialog"
          aria-label={`Request a fix for #${pr}'s ${count}?`}
          ref={box}
          onKeyDown={onKey}
        >
          <p className="prconfirm-q">
            Send <b>#{pr}</b> back to fix its {count}?
          </p>
          <ul className="prcifix-checks" aria-label="the failing checks">
            {failing.map((c, i) => (
              <li key={`${c.workflow ?? ''}/${c.name}/${i}`}>
                <span className="prcifix-mark" aria-hidden="true">
                  ✗
                </span>
                {c.url ? (
                  <a href={c.url} target="_blank" rel="noreferrer">
                    {c.name}
                  </a>
                ) : (
                  <span>{c.name}</span>
                )}
                {c.workflow && <span className="prcifix-wf">{c.workflow}</span>}
              </li>
            ))}
          </ul>
          <p className="prconfirm-line">
            The agent reads each log, reproduces the failure, fixes the cause on{' '}
            <span className="prfocus-mono">{detail.headRef}</span>, runs the tests and pushes. If
            the failure isn't the PR's doing (a flake, an outage) it stops and says so.
          </p>
          <label className="prconfirm-note">
            <span className="label">anything it should know · optional</span>
            <textarea
              rows={2}
              value={note}
              placeholder="What you think broke, what not to touch."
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
