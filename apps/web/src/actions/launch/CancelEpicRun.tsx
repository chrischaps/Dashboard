import { useState } from 'react';
import { carryOnText, type LiveEpicRun } from '../../routes/field/epicRuns';
import { Button } from '../../ui/primitives';
import { cancelEpicRun } from './budget';
import './epic.css';

/**
 * Takes a whole epic run back (#182), from the epic's Issue focus and from Run this epic… while
 * the epic is already running. One press posts `CANCEL_EPIC_PATH`: every blocked and queued run
 * of it stops and its cards go, as the run patches land. A session it already started carries
 * on, and is said to. Drawn only while something of the run is still waiting.
 */
export function CancelEpicRun({
  projectId,
  epic,
  live,
  onCancelled,
}: {
  projectId: string;
  epic: number;
  live: LiveEpicRun;
  onCancelled?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (live.waiting === 0) return null;
  const cancel = async () => {
    setBusy(true);
    const err = await cancelEpicRun(projectId, epic);
    setError(err);
    setBusy(false);
    if (!err) onCancelled?.();
  };
  const takes = `takes back ${live.waiting === 1 ? 'the 1 run' : `all ${live.waiting} runs`} still waiting`;
  return (
    <div className="cancel-epic">
      <Button
        variant="ghost"
        className="cancel-epic-go"
        disabled={busy}
        aria-label={`Cancel epic run #${epic}: ${takes}`}
        onClick={() => void cancel()}
      >
        {busy ? 'cancelling…' : 'Cancel epic run'}
      </Button>
      <span className="cancel-epic-note">
        {takes}
        {live.carryOn.length > 0 && ` · ${carryOnText(live.carryOn)}`}
      </span>
      {error && (
        <p className="cancel-epic-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
