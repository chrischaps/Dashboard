import { useState } from 'react';
import type { ResumeWhen } from '@signal/shared';
import { resumePaused } from './budget';
import './queue.css';

const WORDS: Record<ResumeWhen, { label: string; title: string }> = {
  next: {
    label: 'resume next',
    title: 'Back in the queue, ahead of everything waiting: it resumes when a slot frees',
  },
  last: {
    label: 'resume last',
    title: 'Back in the queue, behind everything waiting: it resumes when a slot frees',
  },
  now: {
    label: 'now',
    title: 'Resume it at once, in its own worktree, even if every slot is taken',
  },
};

/**
 * A paused session's ways back (#153): into the queue at the front or the back, where the drain
 * resumes it when a slot frees, or at once. Each says what it does to the slots.
 */
export function PausedActions({ runId, name }: { runId: string; name: string }) {
  const [busy, setBusy] = useState<ResumeWhen | null>(null);
  const [error, setError] = useState<string | null>(null);
  const go = async (when: ResumeWhen) => {
    setBusy(when);
    setError(null);
    setError(await resumePaused(runId, when));
    setBusy(null);
  };
  return (
    <span className="qm pa" role="group" aria-label={`Resume ${name}`}>
      {(['next', 'last', 'now'] as const).map((when) => (
        <button
          key={when}
          type="button"
          className="qm-move pa-go"
          data-when={when}
          disabled={busy !== null}
          aria-label={`${when === 'now' ? 'Resume now' : WORDS[when].label}: ${name}`}
          title={WORDS[when].title}
          onClick={() => void go(when)}
        >
          {busy === when ? '…' : WORDS[when].label}
        </button>
      ))}
      {error && (
        <span className="qm-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
