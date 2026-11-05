import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  handoffRoute,
  queuedText,
  reviewBody,
  spotLabel,
  type HandoffRoute,
  type PrActionResponse,
  type PullDetail,
  type PullRequest,
  type ReviewDraft,
  type SentReview,
} from '@signal/shared';
import { placeIn, useSlots } from '../../../actions/launch/budget';
import { postSessionAction } from '../../../actions/sessions/model';
import { useSignal } from '../../../store/signal';
import { Button, asksFirst } from '../../../ui/primitives';
import type { Drafts } from './drafts';
import { postPrAction } from './post';

type Handed = { tone: 'ok' | 'error'; res: PrActionResponse | null; text: string };

/** What the confirmation says about where the review goes. */
const ROUTE_LABEL: Record<HandoffRoute['how'], string> = {
  resume: 'resumed with it',
  copy: 'yours to paste',
  cloud: 'a cloud follow-up',
  launch: 'a new session',
};

/**
 * Sending a "Changes requested:" review and handing it to the agent that wrote the PR: the
 * machinery Request changes and Request resolution share. `route` is who would get it now.
 */
export function useHandBack(
  projectId: string,
  pr: number,
  known: PullRequest | null,
  onActed: () => void,
) {
  const sessions = useSignal((s) => s.state.sessions);
  const worktrees = useSignal((s) => s.state.worktrees);
  const runs = useSignal((s) => s.state.runs);
  const [busy, setBusy] = useState<'review' | 'handoff' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<SentReview | null>(null);
  const [handed, setHanded] = useState<Handed | null>(null);
  const [interrupt, setInterrupt] = useState(false);

  const route = known ? handoffRoute(known, { sessions, worktrees, runs }, { interrupt }) : null;
  const busyBackground =
    route?.how === 'copy' && route.kind === 'background' && route.status === 'working';

  const handOver = async (reviewId: number) => {
    setBusy('handoff');
    const res = await postPrAction(projectId, pr, 'handoff', { reviewId, interrupt });
    setBusy(null);
    if ('error' in res) setHanded({ tone: 'error', res: null, text: res.error });
    else setHanded({ tone: res.ok ? 'ok' : 'error', res, text: res.message });
    onActed();
  };

  /** Posts the review on `headSha`; once it's up, `onPosted`, then the handoff. */
  const send = async (
    headSha: string,
    summary: string,
    comments: ReviewDraft[],
    onPosted?: () => void,
  ) => {
    setError(null);
    setHanded(null);
    setBusy('review');
    const res = await postPrAction(projectId, pr, 'review', { headSha, summary, comments });
    setBusy(null);
    if ('error' in res || !res.ok || !res.review) {
      setError('error' in res ? res.error : res.message);
      onActed();
      return;
    }
    setSent(res.review);
    onPosted?.();
    await handOver(res.review.id);
  };

  return {
    route,
    busyBackground,
    busy,
    error,
    setError,
    sent,
    handed,
    interrupt,
    setInterrupt,
    send,
    handOver,
  };
}

export type HandBack = ReturnType<typeof useHandBack>;

/** The interrupt box, for a background session that's mid-turn (or once it's ticked). */
export function InterruptToggle({ hand }: { hand: HandBack }) {
  if (!(hand.busyBackground || (hand.route?.how === 'resume' && hand.interrupt))) return null;
  return (
    <label className="prchanges-interrupt">
      <input
        type="checkbox"
        checked={hand.interrupt}
        onChange={(e) => hand.setInterrupt(e.target.checked)}
      />
      <span>interrupt it: stop the turn it's in and resume it with the review</span>
    </label>
  );
}

/** What came of it: the error (and what's kept), or the review posted and who has it. */
export function HandBackOutcome({ hand, kept }: { hand: HandBack; kept?: string }) {
  const { sent } = hand;
  return (
    <>
      {hand.error && (
        <div className="proutcome" data-tone="error" role="status">
          <p>{hand.error}</p>
          {kept && <p className="prfocus-quiet">{kept}</p>}
        </div>
      )}
      {sent && (
        <Sent
          review={sent}
          handed={hand.handed}
          busy={hand.busy === 'handoff'}
          onRetry={() => void hand.handOver(sent.id)}
        />
      )}
    </>
  );
}

/** Where the review goes, and why there. */
export function RouteLine({ route }: { route: HandoffRoute }) {
  return (
    <>
      <span className="prchanges-how" data-how={route.how}>
        {ROUTE_LABEL[route.how]}
      </span>{' '}
      {route.why}
    </>
  );
}

/**
 * Request changes (#81): the line comments drafted in the diff, and a summary, sent as one
 * review ("Changes requested: …", a COMMENT, since GitHub refuses REQUEST_CHANGES on your own
 * PR), pinned to the head on screen; then handed to the agent that wrote the PR. The
 * confirmation says who that is and how it'll get it before anything is sent.
 */
export function RequestChanges({
  projectId,
  pr,
  detail,
  known,
  drafts,
  onJump,
  onActed,
}: {
  projectId: string;
  pr: number;
  detail: PullDetail | null;
  known: PullRequest | null;
  drafts: Drafts;
  /** Scroll the diff to a draft's file. */
  onJump: (path: string) => void;
  onActed: () => void;
}) {
  const hand = useHandBack(projectId, pr, known, onActed);
  const [step, setStep] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step) box.current?.querySelector<HTMLElement>('textarea')?.focus();
  }, [step]);

  const open = (detail?.state ?? known?.state) === 'open';
  if (!open && !hand.sent) return null;

  const { route, busy } = hand;
  const count = drafts.drafts.length;
  const pinned = drafts.sha;
  // Line comments, a summary, or both: a request with no line comment is about the PR in general.
  const off = !detail || busy !== null || !pinned;
  const canSend = count > 0 || drafts.summary.trim() !== '';
  const title = !detail ? 'Reading the PR…' : undefined;

  const send = async () => {
    if (!pinned) return;
    setStep(false);
    await hand.send(pinned, drafts.summary, drafts.drafts, drafts.clear);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    setStep(false);
  };

  return (
    <div className="prchanges">
      {open && (
        <Button
          variant="ghost"
          className="ifocus-action prchanges-go"
          aria-disabled={off || undefined}
          aria-expanded={step}
          title={title}
          onClick={() => {
            if (off) return;
            hand.setError(null);
            setStep(!step);
          }}
        >
          <span>
            {busy === 'review'
              ? 'sending the review…'
              : busy === 'handoff'
                ? 'handing it over…'
                : asksFirst('Request changes')}
          </span>
          <span className="ifocus-soon">
            {count === 0
              ? 'in general, or click a line number in the diff'
              : `${count} line comment${count === 1 ? '' : 's'} drafted`}
          </span>
        </Button>
      )}

      {step && detail && pinned && route && (
        <div
          className="prconfirm"
          data-tone="attention"
          role="alertdialog"
          aria-label={`Request changes on #${pr}?`}
          ref={box}
          onKeyDown={onKey}
        >
          <p className="prconfirm-q">
            Send <b>#{pr}</b> back
            {count === 0
              ? ' with a general request?'
              : ` with ${count} line comment${count === 1 ? '' : 's'}?`}
          </p>
          {count === 0 && (
            <p className="prconfirm-line">
              No line comments: say what should change. Click a line number in the diff to point at
              a line.
            </p>
          )}
          <ol className="prchanges-list">
            {drafts.drafts.map((d) => (
              <li key={d.id}>
                <button type="button" className="prtalk-place" onClick={() => onJump(d.path)}>
                  {spotLabel(d)}
                </button>
                <span className="prchanges-said">{d.body.split('\n')[0]}</span>
              </li>
            ))}
          </ol>
          <label className="prconfirm-note">
            <span className="label">
              {count === 0 ? 'what should change' : 'summary'} · after "Changes requested:"
            </span>
            <textarea
              rows={count === 0 ? 5 : 3}
              value={drafts.summary}
              placeholder={
                count === 0 ? 'What should change, and why.' : 'What the comments add up to.'
              }
              onChange={(e) => drafts.setSummary(e.target.value)}
            />
          </label>
          <dl className="prconfirm-plan">
            <dt>posts</dt>
            <dd>
              one review, a comment: "{reviewBody(drafts.summary, count).slice(0, 70)}
              {reviewBody(drafts.summary, count).length > 70 ? '…' : ''}"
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
            <Button
              variant="attention"
              aria-disabled={!canSend || undefined}
              title={canSend ? undefined : 'Write what should change first.'}
              onClick={() => canSend && void send()}
            >
              Send review &amp; hand over
            </Button>
            <Button variant="ghost" onClick={() => setStep(false)}>
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
        </div>
      )}

      <HandBackOutcome hand={hand} kept="The drafts are kept." />
    </div>
  );
}

/**
 * A review fixer launched into a full budget (#133): "waiting for a slot, 2nd of 3" while it's
 * queued, then that it started, read live from the run, so the line moves without a reload.
 */
function WaitingForSlot({ runId }: { runId: string }) {
  const slots = useSlots();
  const run = useSignal((s) => s.state.runs[runId]);
  const place = placeIn(slots, { id: runId });
  // A run that left the queue says so: `queuedAt` once it started, `cancelled` if it never did.
  const left = run?.result as { queuedAt?: string; cancelled?: unknown } | null | undefined;
  const wasQueued = !!left && (left.queuedAt !== undefined || left.cancelled !== undefined);
  if (place)
    return (
      <p className="prsent-handed prsent-queued" data-tone="attention">
        ⧗ waiting for a slot · {queuedText(place.position, place.of)}
        {slots.budget !== null && ` · ${slots.used} / ${slots.budget} in use`}
      </p>
    );
  if (!wasQueued || !run) return null;
  return (
    <p className="prsent-handed" data-tone={run.status === 'stopped' ? 'error' : 'ok'}>
      {run.status === 'stopped'
        ? '○ cancelled before it started'
        : '● a slot freed: it has started with the review'}
    </p>
  );
}

/** The review as GitHub has it, and who has it now. */
function Sent({
  review,
  handed,
  busy,
  onRetry,
}: {
  review: SentReview;
  handed: Handed | null;
  busy: boolean;
  onRetry: () => void;
}) {
  const handoff = handed?.res?.handoff ?? null;
  return (
    <div
      className="proutcome prsent"
      data-tone={handed?.tone === 'error' ? 'error' : 'ok'}
      role="status"
    >
      <p>
        <a href={review.url} target="_blank" rel="noreferrer noopener">
          Review posted ↗
        </a>{' '}
        on {review.commitId.slice(0, 7)}, {review.comments.length} line comment
        {review.comments.length === 1 ? '' : 's'}:
      </p>
      <ul className="prsent-links">
        {review.comments.map((c) => (
          <li key={c.url}>
            <a href={c.url} target="_blank" rel="noreferrer noopener" className="prfocus-mono">
              {c.path}
              {c.line ? `:${c.line}` : ''} ↗
            </a>
          </li>
        ))}
      </ul>
      {busy && <p className="label ifocus-loading">handing it to the agent…</p>}
      {handed && (
        <p className="prsent-handed" data-tone={handed.tone}>
          {handed.text}
        </p>
      )}
      {handoff?.runId && <WaitingForSlot runId={handoff.runId} />}
      {handoff?.route.how === 'copy' && <Paste route={handoff.route} brief={handoff.brief} />}
      {handoff?.url && (
        <a href={handoff.url} target="_blank" rel="noreferrer noopener">
          open the cloud session ↗
        </a>
      )}
      {handed?.tone === 'error' && !busy && (
        <Button variant="ghost" className="ifocus-action" onClick={onRetry}>
          Hand it over again
        </Button>
      )}
    </div>
  );
}

/**
 * A session Signal won't type into: the brief to copy, and one click to where it goes. A
 * background session opens attached in a terminal (#23); one the Claude app owns opens there.
 */
function Paste({ route, brief }: { route: Extract<HandoffRoute, { how: 'copy' }>; brief: string }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(brief);
      setCopied('yes');
    } catch {
      setCopied('no');
    }
  };
  const attach = async () => {
    const res = await postSessionAction(route.sessionId, 'attach');
    setOpened('error' in res ? res.error : res.ok ? 'attached in a terminal tab' : res.message);
  };
  return (
    <div className="prpaste">
      <textarea readOnly rows={6} value={brief} aria-label="The brief for the agent" />
      <div className="prconfirm-do">
        <Button variant="primary" onClick={() => void copy()}>
          {copied === 'yes' ? 'Copied ✓' : 'Copy the brief'}
        </Button>
        {route.kind === 'background' ? (
          <Button variant="ghost" onClick={() => void attach()}>
            Attach to {route.name}
          </Button>
        ) : (
          <a
            className="button"
            data-variant="ghost"
            href={`claude://resume?session=${encodeURIComponent(route.sessionId)}`}
          >
            Open {route.name} in the Claude app
          </a>
        )}
      </div>
      {copied === 'no' && <p className="prfocus-quiet">The clipboard refused: select the text.</p>}
      {opened && <p className="prfocus-quiet">{opened}</p>}
    </div>
  );
}
