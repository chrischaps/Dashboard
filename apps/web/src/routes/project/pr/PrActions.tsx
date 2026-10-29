import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  METHOD_LABEL,
  heldAfterMerge,
  mergeBlock,
  mergeFacts,
  prActionPath,
  type HeldClaim,
  type PrActionRequest,
  type PrActionResponse,
  type PrVerb,
  type PullDetail,
  type PullRequest,
} from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { signalFetch } from '../../../token';
import { Button, asksFirst } from '../../../ui/primitives';
import { PR_ACTIONS } from './actions';

/** What PR focus does to the PR in front of it (#80); #81 adds Request changes beside these. */
export async function postPrAction(
  projectId: string,
  n: number,
  verb: PrVerb,
  body: PrActionRequest = {},
): Promise<PrActionResponse | { error: string }> {
  try {
    const res = await signalFetch(prActionPath(projectId, n, verb), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Partial<PrActionResponse> & {
      error?: string;
    };
    if (json.verb) return json as PrActionResponse;
    return { error: json.error ?? `signald answered ${res.status}` };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

type Step = 'merge' | 'close' | null;
type Outcome = {
  tone: 'ok' | 'refused' | 'error';
  text: string;
  /** The head the refused merge was pinned to, to say what moved. */
  was?: string;
  claim?: HeldClaim | null;
} | null;

/**
 * The actions in PR focus's "why" column: Approve & merge, Update branch, Mark ready, Close, and
 * the seams still waiting (`PR_ACTIONS`). Approve & merge is off, with the reason under it, until
 * the PR can merge; it opens a confirmation that says exactly what will happen, and the merge is
 * pinned to `detail.headSha`, the commit whose diff is on screen.
 */
export function PrActions({
  projectId,
  pr,
  detail,
  known,
  closes,
  onActed,
}: {
  projectId: string;
  pr: number;
  detail: PullDetail | null;
  known: PullRequest | null;
  closes: number[];
  /** After any action: PR focus reads the PR again. */
  onActed: () => void;
}) {
  const issues = useSignal((s) => s.state.issues);
  const [step, setStep] = useState<Step>(null);
  const [busy, setBusy] = useState<PrVerb | null>(null);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [note, setNote] = useState('');
  const [why, setWhy] = useState('');
  // The head the confirmation opened on. PR focus follows pushes, so the diff can change under an
  // open confirmation; the merge stays pinned to this, and a newer head closes the step.
  const [pinned, setPinned] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step) box.current?.querySelector<HTMLElement>('textarea, [data-go]')?.focus();
  }, [step]);

  const block = detail ? mergeBlock(mergeFacts(detail)) : null;
  const open = (detail?.state ?? known?.state) === 'open';
  const draft = detail?.isDraft ?? known?.isDraft ?? false;
  const policy = detail?.policy;
  // A merge Signal didn't do (GitHub, `land`) leaves the claim held just the same.
  const held = known ? heldAfterMerge(known, issues) : null;

  const go = async (verb: PrVerb, body: PrActionRequest = {}) => {
    setStep(null);
    setBusy(verb);
    setOutcome(null);
    const res = await postPrAction(projectId, pr, verb, body);
    setBusy(null);
    if ('error' in res) setOutcome({ tone: 'error', text: res.error });
    else if (res.headMoved) setOutcome({ tone: 'refused', text: res.message, was: body.headSha });
    else setOutcome({ tone: res.ok ? 'ok' : 'error', text: res.message, claim: res.claim });
    if (verb === 'merge' && 'ok' in res && res.ok) setNote('');
    onActed();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Ahead of PR focus's own Esc, which would close the pane.
    e.preventDefault();
    e.stopPropagation();
    setStep(null);
  };

  const mergeOff = !detail || block !== null || busy !== null;
  const moved = step === 'merge' && detail !== null && pinned !== null && detail.headSha !== pinned;
  const shown: Outcome = moved
    ? {
        tone: 'refused',
        text: 'A commit was pushed while this was open, so the step closed. Read the new head, then approve it.',
        was: pinned,
      }
    : outcome;
  const mergeTitle = !detail ? 'Reading the PR…' : (block?.why ?? undefined);

  return (
    <div className="prfocus-actions">
      {open && (
        <div className="prmerge" data-blocked={block ? true : undefined}>
          <Button
            variant="primary"
            className="ifocus-action prmerge-go"
            aria-disabled={mergeOff || undefined}
            aria-expanded={step === 'merge'}
            title={mergeTitle}
            onClick={() => {
              if (mergeOff) return;
              setOutcome(null);
              setPinned(detail.headSha);
              setStep(step === 'merge' && !moved ? null : 'merge');
            }}
          >
            <span>{busy === 'merge' ? 'merging…' : asksFirst('Approve & merge')}</span>
            {detail && !block && policy && (
              <span className="ifocus-soon prmerge-how">
                {METHOD_LABEL[policy.method].toLowerCase()} · pinned to {detail.headSha.slice(0, 7)}
              </span>
            )}
          </Button>
          {block && (
            <p className="prmerge-why" role="note">
              <span className="prmerge-mark" aria-hidden="true">
                ◆
              </span>
              {block.why}
            </p>
          )}
          {block?.fix === 'update' && (
            <Button
              variant="ghost"
              className="ifocus-action"
              disabled={busy !== null}
              title="gh pr update-branch: merges the base into this branch. Checks run again."
              onClick={() => void go('update')}
            >
              <span>{busy === 'update' ? 'updating…' : 'Update branch'}</span>
            </Button>
          )}
        </div>
      )}

      {open && draft && (
        <Button
          variant="ghost"
          className="ifocus-action"
          disabled={busy !== null}
          title="gh pr ready: it leaves draft and can be merged."
          onClick={() => void go('ready')}
        >
          <span>{busy === 'ready' ? 'marking ready…' : 'Mark ready for review'}</span>
        </Button>
      )}

      {step === 'merge' && !moved && pinned && detail && policy && (
        <div
          className="prconfirm"
          role="alertdialog"
          aria-label={`Approve and merge #${pr}?`}
          ref={box}
          onKeyDown={onKey}
        >
          <p className="prconfirm-q">
            Approve &amp; merge <b>#{pr}</b>?
          </p>
          <dl className="prconfirm-plan">
            <dt>method</dt>
            <dd>{METHOD_LABEL[policy.method]}</dd>
            <dt>into</dt>
            <dd className="prfocus-mono">{detail.baseRef}</dd>
            <dt>commit</dt>
            <dd className="prfocus-mono" title={pinned}>
              {pinned.slice(0, 12)}, as shown. A later push is refused.
            </dd>
            <dt>closes</dt>
            <dd>
              {closes.length === 0
                ? 'no issue'
                : closes
                    .map((n) => `#${n} ${issues[`${projectId}#${n}`]?.title ?? ''}`.trim())
                    .join(', ')}
            </dd>
            <dt>branch</dt>
            <dd>
              <span className="prfocus-mono">{detail.headRef}</span>{' '}
              {policy.deleteBranch ? 'is deleted' : 'is kept'}
            </dd>
            <dt>claim</dt>
            <dd>
              {closes.length
                ? `claim/issue-${closes[0]} stays held: only the claiming session releases it.`
                : 'none'}
            </dd>
          </dl>
          <label className="prconfirm-note">
            <span className="label">approval note · optional, posted as a PR comment first</span>
            <textarea
              rows={3}
              value={note}
              placeholder="Read the diff and the presentation. Approved in Signal."
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="prconfirm-do">
            <Button
              data-go
              variant="primary"
              onClick={() => void go('merge', { headSha: pinned, body: note })}
            >
              {METHOD_LABEL[policy.method]}
            </Button>
            <Button variant="ghost" onClick={() => setStep(null)}>
              cancel · esc
            </Button>
          </div>
        </div>
      )}

      {shown && (!step || moved) && <OutcomeLine outcome={shown} now={detail?.headSha ?? null} />}
      {!shown && held && (
        <p className="prmerge-held" role="status">
          <span className="label">merged, claim still held</span>
          <span>
            claim/issue-{held.n} is held by {held.by}. The claiming session (or{' '}
            <code>scripts/issue.sh land</code>) releases it.
          </span>
        </p>
      )}

      {PR_ACTIONS.map((a) => (
        <Button
          key={a.key}
          variant="ghost"
          className="ifocus-action"
          aria-disabled={a.run ? undefined : true}
          title={a.run ? undefined : a.pending}
          onClick={() => a.run?.({ projectId, pr, detail })}
        >
          <span>{asksFirst(a.label, a.asks)}</span>
          {a.pending && <span className="ifocus-soon">{a.pending}</span>}
        </Button>
      ))}

      {open && (
        <Button
          variant="ghost"
          className="ifocus-action prclose"
          aria-expanded={step === 'close'}
          disabled={busy !== null}
          onClick={() => (setOutcome(null), setStep(step === 'close' ? null : 'close'))}
        >
          <span>{busy === 'close' ? 'closing…' : asksFirst('Close')}</span>
        </Button>
      )}
      {step === 'close' && (
        <div
          className="prconfirm"
          data-tone="attention"
          role="alertdialog"
          aria-label={`Close #${pr} without merging?`}
          ref={box}
          onKeyDown={onKey}
        >
          <p className="prconfirm-q">
            Close <b>#{pr}</b> without merging?
          </p>
          <p className="prconfirm-line">
            The branch and its commits stay; the PR can be reopened on GitHub. The issue stays open.
          </p>
          <label className="prconfirm-note">
            <span className="label">why · posted with it</span>
            <textarea
              rows={3}
              value={why}
              placeholder="Superseded by…"
              onChange={(e) => setWhy(e.target.value)}
            />
          </label>
          <div className="prconfirm-do">
            <Button data-go variant="attention" onClick={() => void go('close', { comment: why })}>
              Close PR
            </Button>
            <Button variant="ghost" onClick={() => setStep(null)}>
              cancel · esc
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function OutcomeLine({ outcome, now }: { outcome: NonNullable<Outcome>; now: string | null }) {
  const claim = outcome.claim;
  return (
    <div className="proutcome" data-tone={outcome.tone} role="status">
      <p>{outcome.text}</p>
      {outcome.tone === 'refused' && outcome.was && (
        <p className="prfocus-mono proutcome-moved">
          {outcome.was.slice(0, 7)} → {now && now !== outcome.was ? now.slice(0, 7) : 'reading…'}
        </p>
      )}
      {claim && (
        <p className="proutcome-claim">
          <span className="label">merged, claim still held</span>
          <span>
            claim/issue-{claim.n} ({claim.by}) stays until its session releases it.{' '}
            {claim.session
              ? `${claim.session.name} is ${claim.session.status}: ${
                  claim.session.kind === 'background'
                    ? 'attach to it from Sessions and tell it the PR merged.'
                    : 'open it in the Claude app and tell it the PR merged.'
                }`
              : 'No session of it is running here; run scripts/issue.sh land from its worktree.'}
          </span>
        </p>
      )}
    </div>
  );
}
