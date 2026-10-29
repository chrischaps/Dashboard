import { useEffect, useRef, type MouseEvent } from 'react';
import { pullKey } from '@signal/shared';
import { useSignal } from '../../../store/signal';
import { Pane } from '../../../ui/Pane';
import { Button } from '../../../ui/primitives';
import { blocker, checksLabel, mergeLabel, sizeLabel } from '../../field/pulls';

/**
 * What `?pr=N` shows until PR focus (#79) fills `PrFocusSlot` (seams.tsx): the PR as the
 * snapshot has it, and the way out to GitHub. No fetches; #79 brings the body and the diff.
 */
export function PrPending({
  projectId,
  pr: n,
  onClose,
}: {
  projectId: string;
  pr: number;
  onClose: () => void;
}) {
  const pr = useSignal((s) => s.state.pulls[pullKey(projectId, n)]);
  const name = useSignal((s) => s.state.projects[projectId]?.name ?? projectId);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => dialog.current?.querySelector<HTMLElement>('.prpend-close')?.focus(), []);

  const backdrop = (e: MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  };
  const checks = pr && checksLabel(pr);
  const merge = pr && mergeLabel(pr);
  const why = pr && blocker(pr);

  return (
    <div
      className="pshell-focus"
      role="dialog"
      aria-modal="true"
      aria-labelledby="prpend-title"
      ref={dialog}
      onClick={backdrop}
    >
      <Pane title={`${name} · PR #${n}`} meta="PR focus arrives with #79">
        <h2 id="prpend-title" className="prpend-title">
          {pr?.title ?? `#${n} isn't in the snapshot`}
        </h2>
        {pr && (
          <p className="label prpend-facts">
            {pr.issueN != null && <span>#{pr.issueN} · </span>}
            <span data-tone={checks!.tone}>{checks!.text}</span> ·{' '}
            <span data-tone={merge!.tone}>{merge!.text}</span> · {sizeLabel(pr)}
            {why && <span data-tone="attention"> · {why}</span>}
          </p>
        )}
        <div className="pshell-focus-actions">
          {pr && (
            <a className="button" href={pr.url} target="_blank" rel="noreferrer">
              Open on GitHub ↗
            </a>
          )}
          {pr?.presentation && (
            <a
              className="button"
              data-variant="ghost"
              href={pr.presentation}
              target="_blank"
              rel="noreferrer"
            >
              Presentation ↗
            </a>
          )}
          <Button variant="ghost" className="prpend-close" onClick={onClose}>
            close · esc
          </Button>
        </div>
      </Pane>
    </div>
  );
}
