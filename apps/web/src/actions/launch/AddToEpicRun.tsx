import { useState } from 'react';
import { addSubsText } from '../../routes/field/epicRuns';
import { Button } from '../../ui/primitives';
import { extendEpicRun } from './budget';
import './epic.css';

/**
 * Sub-issues linked to an epic after its run launched (#291), under the run's list. They aren't in
 * the run, so the close-out doesn't wait on them; one press adds them all, each blocked or
 * started by what it depends on, as at launch, and the close-out then waits on them too. Once the
 * close-out has started it takes nothing new, and the line says they wait for the next run.
 */
export function AddToEpicRun({
  projectId,
  epic,
  outside,
  canAdd,
}: {
  projectId: string;
  epic: number;
  outside: readonly number[];
  canAdd: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (outside.length === 0) return null;
  const which = outside.map((n) => `#${n}`).join(', ');
  if (!canAdd)
    return (
      <p className="add-epic add-epic-late">
        {which} {outside.length === 1 ? 'was' : 'were'} linked after the run began. The close-out
        has started, so {outside.length === 1 ? 'it waits' : 'they wait'} for the next run.
      </p>
    );
  const add = async () => {
    setBusy(true);
    setError(await extendEpicRun(projectId, epic));
    setBusy(false);
  };
  const label = addSubsText(outside.length);
  return (
    <div className="add-epic">
      <Button
        variant="ghost"
        className="add-epic-go"
        disabled={busy}
        aria-label={`${label}: ${which}`}
        onClick={() => void add()}
      >
        {busy ? 'adding…' : `＋ ${label}`}
      </Button>
      <span className="add-epic-note">
        {which} · linked after the run began, so the close-out doesn't wait on{' '}
        {outside.length === 1 ? 'it' : 'them'}
      </span>
      {error && (
        <p className="add-epic-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
