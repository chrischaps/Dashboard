import { useState } from 'react';
import type { MergedPause } from '@signal/shared';
import { closeMerged } from './budget';
import './queue.css';

/**
 * The stall's way through when a sub-issue's PR merged off the default branch (#199): GitHub
 * never closed the issue, so the runs behind it wait. One press closes it on GitHub, with a
 * comment linking the PR, and signald releases what it held in the next tick. They start from
 * the default branch, which hasn't got the work yet; the label says so, so the press is a choice.
 */
export function CloseMerged({
  projectId,
  n,
  merged,
}: {
  projectId: string;
  n: number;
  merged: Pick<MergedPause, 'pr' | 'base' | 'defaultRef'>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = async () => {
    setBusy(true);
    setError(null);
    setError(await closeMerged(projectId, n));
    setBusy(false);
  };
  return (
    <span className="qm pa cm" role="group" aria-label={`Close #${n}`}>
      <button
        type="button"
        className="qm-move pa-go cm-go"
        disabled={busy}
        aria-label={`Close #${n} on GitHub, saying its work merged in #${merged.pr} into ${merged.base}`}
        title={`Closes #${n} with a comment linking #${merged.pr}. The runs it holds then start from ${merged.defaultRef}, which won't have this work until ${merged.base} merges into it`}
        onClick={() => void close()}
      >
        {busy ? 'closing…' : `Close #${n}`}
      </button>
      <span className="cm-note">not on {merged.defaultRef} yet</span>
      {error && (
        <span className="qm-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
