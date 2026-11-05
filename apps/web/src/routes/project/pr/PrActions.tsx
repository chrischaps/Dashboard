import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  MERGE_METHODS,
  METHOD_LABEL,
  againstHint,
  heldAfterMerge,
  isFailing,
  mergeBlock,
  mergeFacts,
  skipComment,
  skippableChecks,
  type HeldClaim,
  type MergeHint,
  type MergeMethod,
  type PrActionRequest,
  type PrVerb,
  type PullDetail,
  type PullRequest,
} from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { Button, asksFirst } from '../../../ui/primitives';
import { PR_ACTIONS } from './actions';
import { postPrAction } from './post';
import { RequestCiFix } from './RequestCiFix';
import { RequestResolution } from './RequestResolution';

type Step = 'merge' | 'anyway' | 'close' | null;
type Outcome = {
  tone: 'ok' | 'refused' | 'error';
  text: string;
  /** The head the refused merge was pinned to, to say what moved. */
  was?: string;
  claim?: HeldClaim | null;
} | null;

/**
 * The actions in PR focus's "why" column: Approve & merge, Update branch, Request CI fix
 * (`RequestCiFix.tsx`), Request resolution (`RequestResolution.tsx`), Mark ready, Close, and
 * the seams still waiting (`PR_ACTIONS`). Approve & merge is off, with the reason under it, until
 * the PR can merge; it opens a confirmation that says exactly what will happen, and the merge is
 * pinned to `detail.headSha`, the commit whose diff is on screen.
 *
 * The confirmation picks how this one PR merges (#204): the project's method, unless the PR
 * carries a git subtree sync or asks for a merge commit (`detail.mergeHint`), which picks a
 * merge commit and says why. Merging a hinted PR another way takes a second press.
 *
 * Merge anyway (#235) is the same confirmation, opened from a ghost button when failing or running
 * checks are all that stands in the way (`block.skippable`). It names each check it goes past, and
 * always takes a second press. Approve & merge itself stays off.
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
  // How this merge goes, chosen when the confirmation opens, and what its first press agreed to
  // when a second one is needed. A check that fails after that press isn't covered by it.
  const [method, setMethod] = useState<MergeMethod | null>(null);
  const [armedFor, setArmedFor] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step) box.current?.querySelector<HTMLElement>('textarea, [data-go]')?.focus();
  }, [step]);

  const block = detail ? mergeBlock(mergeFacts(detail)) : null;
  const open = (detail?.state ?? known?.state) === 'open';
  const draft = detail?.isDraft ?? known?.isDraft ?? false;
  const policy = detail?.policy;
  const hint = detail?.mergeHint ?? null;
  const preferred: MergeMethod | null = hint?.method ?? policy?.method ?? null;
  const chosen = method ?? preferred;
  // Squashing (or rebasing) a subtree sync: the press that would merge asks once more first.
  const against = chosen !== null && againstHint(hint, chosen);
  const anyway = step === 'anyway';
  const skips = anyway && detail ? skippableChecks(detail.checks) : [];
  const skipNames = skips.map((c) => c.name);
  const armKey = skipNames.join('\n');
  const armed = armedFor === armKey;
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
  const merging = step === 'merge' || anyway;
  const moved = merging && detail !== null && pinned !== null && detail.headSha !== pinned;
  // What Merge anyway stood on has gone while it was open: the checks passed, or a conflict came.
  const lapsed = anyway && !moved && detail !== null && !block?.skippable;
  const shown: Outcome = moved
    ? {
        tone: 'refused',
        text: 'A commit was pushed while this was open, so the step closed. Read the new head, then approve it.',
        was: pinned,
      }
    : lapsed
      ? {
          tone: 'refused',
          text: block
            ? `Merge anyway closed: ${block.beneath ?? block.why}`
            : 'Its checks passed while this was open, so nothing needs skipping. Approve & merge is back.',
        }
      : outcome;
  const openMerge = (next: 'merge' | 'anyway') => {
    if (!detail) return;
    setOutcome(null);
    setPinned(detail.headSha);
    setMethod(preferred);
    setArmedFor(null);
    setStep(step === next && !moved && !lapsed ? null : next);
  };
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
              if (!mergeOff) openMerge('merge');
            }}
          >
            <span>{busy === 'merge' ? 'merging…' : asksFirst('Approve & merge')}</span>
            {detail && !block && preferred && (
              <span className="ifocus-soon prmerge-how">
                {METHOD_LABEL[preferred].toLowerCase()} · pinned to {detail.headSha.slice(0, 7)}
              </span>
            )}
          </Button>
          {hint && <HintLine hint={hint} project={policy?.method ?? null} />}
          {block && (
            <p className="prmerge-why" role="note">
              <span className="prmerge-mark" aria-hidden="true">
                ◆
              </span>
              {block.why}
            </p>
          )}
          <RequestCiFix
            projectId={projectId}
            pr={pr}
            detail={detail}
            known={known}
            onActed={onActed}
          />
          <RequestResolution
            projectId={projectId}
            pr={pr}
            detail={detail}
            known={known}
            onActed={onActed}
          />
          {block?.skippable && (
            <Button
              variant="ghost"
              className="ifocus-action prmerge-anyway"
              disabled={busy !== null}
              aria-expanded={anyway}
              title="Merges past these checks, on the record. GitHub's own rules still apply."
              onClick={() => openMerge('anyway')}
            >
              <span>{asksFirst('Merge anyway')}</span>
              <span className="ifocus-soon">names what it skips, and asks twice</span>
            </Button>
          )}
          {block?.beneath && (
            <p className="prmerge-beneath" role="note">
              <span className="label">no merge anyway</span>
              <span>{block.beneath}</span>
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

      {merging && !moved && !lapsed && pinned && detail && policy && chosen && (
        <div
          className="prconfirm"
          data-tone={against || anyway ? 'attention' : undefined}
          role="alertdialog"
          aria-label={anyway ? `Merge #${pr} anyway?` : `Approve and merge #${pr}?`}
          ref={box}
          onKeyDown={onKey}
        >
          <p className="prconfirm-q">
            {anyway ? (
              <>
                Merge <b>#{pr}</b> anyway?
              </>
            ) : (
              <>
                Approve &amp; merge <b>#{pr}</b>?
              </>
            )}
          </p>
          <dl className="prconfirm-plan">
            {anyway && (
              <>
                <dt>skips</dt>
                <dd>
                  <SkippedChecks checks={skips} />
                </dd>
              </>
            )}
            <dt>method</dt>
            <dd>
              <MethodChoice
                value={chosen}
                project={policy.method}
                hint={hint}
                onChange={(m) => (setMethod(m), setArmedFor(null))}
              />
            </dd>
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
            {anyway && (
              <>
                <dt>record</dt>
                <dd>Once it merges, a PR comment says: "{skipComment(skipNames)}"</dd>
              </>
            )}
          </dl>
          <label className="prconfirm-note">
            <span className="label">
              {anyway
                ? 'approval note · optional, posted above that comment'
                : 'approval note · optional, posted as a PR comment first'}
            </span>
            <textarea
              rows={3}
              value={note}
              placeholder={
                anyway
                  ? 'Known flake on main, nothing to do with this change.'
                  : 'Read the diff and the presentation. Approved in Signal.'
              }
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          {against && hint && (
            <p className="prconfirm-warn" role="note" data-armed={armed || undefined}>
              <span className="prmerge-mark" aria-hidden="true">
                ◆
              </span>
              <span>
                {hint.why}{' '}
                {anyway
                  ? null
                  : armed
                    ? `Press ${METHOD_LABEL[chosen].toLowerCase()} anyway to merge it like this.`
                    : `${METHOD_LABEL[chosen]} asks once more before it merges.`}
              </span>
            </p>
          )}
          {anyway && (
            <p className="prconfirm-warn" role="note" data-armed={armed || undefined}>
              <span className="prmerge-mark" aria-hidden="true">
                ◆
              </span>
              <span>
                {armed
                  ? `Press again to land ${pinned.slice(0, 7)} on ${detail.baseRef} without ${skipNames.length === 1 ? 'that check' : `those ${skipNames.length} checks`}.`
                  : "This goes past the checks above. It asks once more before it merges, and GitHub's own rules can still refuse it."}
              </span>
            </p>
          )}
          <div className="prconfirm-do">
            <Button
              data-go
              variant={against || anyway ? 'attention' : 'primary'}
              onClick={(e) => {
                // The second half of a double click isn't a second press.
                if (e.detail > 1) return;
                if ((against || anyway) && !armed) setArmedFor(armKey);
                else
                  void go('merge', {
                    headSha: pinned,
                    body: note,
                    method: chosen,
                    ...(anyway ? { skipChecks: true } : {}),
                  });
              }}
            >
              {anyway
                ? armed
                  ? `${METHOD_LABEL[chosen]} past ${skipNames.length} check${skipNames.length === 1 ? '' : 's'}`
                  : 'Merge anyway'
                : against && armed
                  ? `${METHOD_LABEL[chosen]} anyway`
                  : METHOD_LABEL[chosen]}
            </Button>
            <Button variant="ghost" onClick={() => setStep(null)}>
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
        </div>
      )}

      {shown && (!step || moved || lapsed) && (
        <OutcomeLine outcome={shown} now={detail?.headSha ?? null} />
      )}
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
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** What Merge anyway goes past: each check by name, its state, and a link to its log. */
function SkippedChecks({ checks }: { checks: readonly PullDetail['checks'][number][] }) {
  return (
    <ul className="prskips" aria-label="the checks this merge skips">
      {checks.map((c) => {
        const failing = isFailing(c.outcome);
        return (
          <li key={c.name} data-failing={failing || undefined}>
            <span className="prskips-mark" aria-hidden="true">
              {failing ? '✗' : '…'}
            </span>
            {c.url ? (
              <a href={c.url} target="_blank" rel="noreferrer">
                {c.name}
              </a>
            ) : (
              <span>{c.name}</span>
            )}
            <span className="prskips-state">{failing ? 'failing' : 'running'}</span>
          </li>
        );
      })}
    </ul>
  );
}

const DOES: Record<MergeMethod, string> = {
  squash: 'squashes',
  merge: 'merge-commits',
  rebase: 'rebases',
};

/** Why this PR wants a merge commit, under Approve & merge: a subtree sync, or its own words. */
function HintLine({ hint, project }: { hint: MergeHint; project: MergeMethod | null }) {
  return (
    <p className="prmerge-hint" role="note" data-source={hint.source}>
      <span className="prmerge-hint-mark" aria-hidden="true">
        ⑂
      </span>
      <span>
        {hint.why}
        {project && project !== hint.method && (
          <span className="prmerge-hint-over">
            {' '}
            {METHOD_LABEL[hint.method]} for this one; the project {DOES[project]} the rest.
          </span>
        )}
      </span>
    </p>
  );
}

/**
 * The three ways to merge, as one radio group. The project's own method and the one the PR asks
 * for are marked, so a choice away from either is plain to see.
 */
function MethodChoice({
  value,
  project,
  hint,
  onChange,
}: {
  value: MergeMethod;
  project: MergeMethod;
  hint: MergeHint | null;
  onChange: (m: MergeMethod) => void;
}) {
  return (
    <div className="prmethod" role="radiogroup" aria-label="merge method">
      {MERGE_METHODS.map((m) => {
        const tag =
          hint?.method === m
            ? hint.source === 'subtree'
              ? 'subtree sync'
              : 'asked for'
            : m === project
              ? 'project'
              : null;
        return (
          <label
            key={m}
            className="prmethod-opt"
            data-on={m === value}
            data-hinted={hint?.method === m || undefined}
          >
            <input
              type="radio"
              name="merge-method"
              value={m}
              checked={m === value}
              onChange={() => onChange(m)}
            />
            <span>{METHOD_LABEL[m]}</span>
            {tag && <span className="prmethod-tag">{tag}</span>}
          </label>
        );
      })}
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
