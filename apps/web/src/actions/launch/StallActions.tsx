import { useMemo, useState } from 'react';
import { failureOf, failureText, liveEpicRun, type Failure } from '../../routes/field/epicRuns';
import { useSignal } from '../../store/signal';
import { Button } from '../../ui/primitives';
import { relaunchEpicSub } from './budget';
import { CancelEpicRun } from './CancelEpicRun';
import './epic.css';

/**
 * What a stalled epic run wants, said and offered in place (#203): for each sub-issue that failed
 * or was stopped, what happened in a sentence, claude's own words kept, and a Relaunch button; then
 * Cancel epic run. Under the stall's row in Needs you and on its Decide card on the Board, so the
 * card that tells Chris an epic stopped is also where he starts it again.
 *
 * Relaunch starts the sub-issue as a new run of the same epic and lifts the pause it put on the
 * runs behind it. The stall goes as soon as that run is live; if claude refuses it too, the
 * stall comes back by itself with the new words, since they're read from the newest run.
 */
export function StallActions({
  projectId,
  epic,
  causes,
}: {
  projectId: string;
  epic: number;
  /**
   * The sub-issues that hold the stall. Only those whose runs failed or were stopped are this
   * component's; one merged off the default branch (#199) is answered by its Close #n instead.
   */
  causes: readonly { n: number; status: 'failed' | 'stopped' | 'merged' }[];
}) {
  const runs = useSignal((s) => s.state.runs);
  const failures = useMemo(
    () =>
      causes.flatMap((c): Failure[] =>
        c.status === 'merged'
          ? []
          : [
              failureOf({ runs }, projectId, epic, c.n) ?? {
                n: c.n,
                status: c.status,
                error: null,
                started: false,
              },
            ],
      ),
    [runs, causes, projectId, epic],
  );
  const sessions = useSignal((s) => s.state.sessions);
  const live = useMemo(
    () => liveEpicRun({ runs, sessions }, projectId, epic),
    [runs, sessions, projectId, epic],
  );
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const relaunch = async (n: number) => {
    setBusy(n);
    setError(null);
    const err = await relaunchEpicSub(projectId, epic, n);
    // On success the stall goes with the run patches, and this with it; on a refusal it stays.
    setError(err);
    setBusy(null);
  };

  if (failures.length === 0) return null;
  return (
    <div className="stall-act">
      {failures.map((f) => (
        <p key={f.n} className="stall-why" data-status={f.status}>
          {failureText(f)}
        </p>
      ))}
      <div className="stall-go">
        {failures.map((f) => (
          <Button
            key={f.n}
            variant="attention"
            className="stall-relaunch"
            disabled={busy !== null}
            aria-label={`Relaunch #${f.n} in epic #${epic}: a new run of it, and what waits on it carries on`}
            title={`Starts #${f.n} again in a new worktree, as a run of epic #${epic}. When it merges, what waits on it starts.`}
            onClick={() => void relaunch(f.n)}
          >
            {busy === f.n ? 'relaunching…' : `↻ Relaunch #${f.n}`}
          </Button>
        ))}
        {live && <CancelEpicRun projectId={projectId} epic={epic} live={live} />}
      </div>
      {error && (
        <p className="stall-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
