import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  RELEASE_CLAIM_PATH,
  claimAge,
  claimCheckPath,
  type ClaimCheck,
  type ClaimWork,
  type ReleaseClaimAnswer,
} from '@signal/shared';
import { signalFetch } from '../../token';
import { Button } from '../../ui/primitives';
import './claims.css';

type Step =
  | { at: 'idle' }
  | { at: 'reading' }
  | { at: 'confirm'; check: ClaimCheck }
  | { at: 'releasing'; check: ClaimCheck }
  | { at: 'done'; text: string }
  | { at: 'error'; text: string; check?: ClaimCheck };

/**
 * Release on a stale claim's Board card (#209). The press reads the claim from origin first, so
 * the confirm names the holder and age as they are now, not as the last poll saw them, and says
 * where any work on it lives for whoever takes the issue next. Release then deletes
 * `claim/issue-<n>`, leased on the tip the confirm showed: a renew or steal in between wins.
 * The card leaves the claimed lane when signald says the claim is gone, at once.
 */
export function ReleaseClaim({ projectId, n }: { projectId: string; n: number }) {
  const [step, setStep] = useState<Step>({ at: 'idle' });
  const confirmRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (step.at === 'confirm')
      confirmRef.current?.querySelector<HTMLButtonElement>('[data-go]')?.focus();
  }, [step.at]);

  const read = async () => {
    setStep({ at: 'reading' });
    try {
      const res = await signalFetch(claimCheckPath(projectId, n));
      const body = (await res.json().catch(() => ({}))) as ClaimCheck & { error?: string };
      if (res.ok) setStep({ at: 'confirm', check: body });
      else if (res.status === 404 && 'gone' in body)
        setStep({ at: 'done', text: 'Already gone from origin.' });
      else setStep({ at: 'error', text: body.error ?? `signald answered ${res.status}` });
    } catch (err) {
      setStep({ at: 'error', text: (err as Error).message });
    }
  };

  const release = async (check: ClaimCheck) => {
    setStep({ at: 'releasing', check });
    try {
      const res = await signalFetch(RELEASE_CLAIM_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, n, sha: check.sha }),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<ReleaseClaimAnswer> & {
        error?: string;
        check?: ClaimCheck | null;
      };
      if (res.ok) setStep({ at: 'done', text: body.message ?? 'Released.' });
      else
        setStep({
          at: 'error',
          text: body.error ?? `signald answered ${res.status}`,
          check: body.check ?? undefined,
        });
    } catch (err) {
      setStep({ at: 'error', text: (err as Error).message });
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    // Ahead of the project shell's own Esc, which would close the project.
    e.preventDefault();
    e.stopPropagation();
    setStep({ at: 'idle' });
  };

  if (step.at === 'confirm' || step.at === 'releasing') {
    const { check } = step;
    const busy = step.at === 'releasing';
    return (
      <div
        className="rc-confirm"
        role="alertdialog"
        aria-label={`Release #${n}'s claim?`}
        ref={confirmRef}
        onKeyDown={onKey}
      >
        <p className="rc-q">
          Release <b>#{n}</b>’s claim?
        </p>
        <ul className="rc-lines">
          {confirmLines(check).map((line) => (
            <li key={line.text} data-tone={line.tone}>
              {line.text}
            </li>
          ))}
        </ul>
        {check.releasable ? (
          <div className="rc-do">
            <Button data-go variant="attention" disabled={busy} onClick={() => void release(check)}>
              {busy ? 'Releasing…' : 'Release'}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setStep({ at: 'idle' })}>
              <span>
                cancel<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
        ) : (
          <div className="rc-do">
            <Button data-go variant="ghost" onClick={() => setStep({ at: 'idle' })}>
              <span>
                close<span className="key-hint"> · esc</span>
              </span>
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <span className="rc" role="group" aria-label={`Release #${n}'s claim`}>
      {step.at === 'done' ? (
        <span className="rc-said" role="status">
          {step.text}
        </span>
      ) : (
        <button
          type="button"
          className="rc-go"
          disabled={step.at === 'reading'}
          title="Reads the claim from origin, then asks before deleting claim/issue-n"
          onClick={() => void read()}
        >
          {step.at === 'reading' ? 'reading origin…' : 'Release…'}
        </button>
      )}
      {step.at === 'error' && (
        <span className="rc-error" role="alert">
          {step.text}
        </span>
      )}
    </span>
  );
}

/** What the confirm says, in order: who and how long, what goes, and what stays. */
export function confirmLines(check: ClaimCheck): { text: string; tone?: 'work' | 'refused' }[] {
  const age = claimAge(check.ageMs);
  const lines: { text: string; tone?: 'work' | 'refused' }[] = [
    {
      text: `Held by ${check.by} for ${age}${
        check.closed
          ? ', and its issue is closed: it guards nothing.'
          : check.stale
            ? ', past the 24 hours a claim lasts.'
            : '.'
      }`,
    },
  ];
  if (!check.releasable) {
    lines.push({ text: check.reason ?? 'Not Signal’s to release.', tone: 'refused' });
    return lines;
  }
  lines.push({
    text: `Deletes claim/issue-${check.n} on origin, only if it’s still at ${check.sha.slice(0, 7)}: if ${check.by} renews first, nothing is released.`,
  });
  if (check.work.length)
    for (const w of check.work) lines.push({ text: workLine(w, check.n), tone: 'work' });
  else
    lines.push({
      text: `No issue-${check.n} branch or open PR on origin: nothing is left behind.`,
    });
  lines.push({ text: `#${check.n} gets a comment saying who held it and where the work is.` });
  return lines;
}

function workLine(w: ClaimWork, n: number): string {
  const ahead =
    w.ahead === null
      ? ''
      : w.ahead === 0
        ? ' (nothing the default branch hasn’t got)'
        : ` has ${w.ahead} commit${w.ahead === 1 ? '' : 's'} not on the default branch`;
  const pr = w.pr ? `, open as PR #${w.pr}` : '';
  return `${w.branch}${ahead}${pr}. The release leaves it alone: whoever claims #${n} next should continue from it.`;
}
