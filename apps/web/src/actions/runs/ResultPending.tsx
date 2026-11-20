import type { ReactNode } from 'react';
import type { Run } from '@signal/shared';
import { formatBytes } from '../../routes/project/sessions/model';
import { Button } from '../../ui/primitives';
import { useFullRun, type FullRun } from './runResult';

/**
 * An ended run's panel, given the run whole (#308). A big result isn't in the snapshot: while
 * it's read from signald this shows its size and a line that fills, and when the read fails,
 * why, with a way to ask again. A run that carries its result renders `children` at once.
 */
export function FullRunOf({ run, children }: { run: Run; children: (run: Run) => ReactNode }) {
  return <ResultPending full={useFullRun(run)}>{children}</ResultPending>;
}

export function ResultPending({
  full,
  children,
}: {
  full: FullRun;
  children: (run: Run) => ReactNode;
}) {
  if (full.state === 'ready') return <>{children(full.run)}</>;
  if (full.state === 'loading')
    return (
      <div className="run-reading" role="status" aria-live="polite">
        <p className="label">reading its result · {formatBytes(full.bytes)}</p>
        <span className="run-reading-line" aria-hidden="true" />
      </div>
    );
  return (
    <div className="run-invalid" role="alert">
      <p className="run-invalid-title">
        Couldn’t read its result ({formatBytes(full.bytes)}) · <span>{full.error}</span>
      </p>
      <Button variant="ghost" onClick={full.retry}>
        read it again
      </Button>
    </div>
  );
}
