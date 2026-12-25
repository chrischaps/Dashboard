import { useMemo } from 'react';
import { diskLow, gb, reclaimedSince, type DiskState } from '@signal/shared';
import { useSignal } from '../store/signal';
import './DiskNotice.css';

/**
 * #277: the drive the worktrees are on, in the Field's header. On 2026-11-05 it reached 0 MB
 * during a build, and cargo failing was the first anyone knew. So below 20 GB free it shows a
 * small gauge and says builds may start failing, while there is still room to act; above it,
 * nothing. Beside it, quietly, what Signal's own sweeps have given back since midnight: cleanup
 * on close, and the ones that make room when the drive runs low (#351).
 */
export function DiskNotice({ now }: { now: number }) {
  const disk = useSignal((s) => s.state.disk);
  const runs = useSignal((s) => s.state.runs);
  // Recounted when the runs change or the day does, not on every tick.
  const since = midnight(now).getTime();
  const reclaimed = useMemo(
    () => reclaimedSince(Object.values(runs), new Date(since)),
    [runs, since],
  );
  return <DiskNoticeView disk={disk} reclaimed={reclaimed} />;
}

/** The notice for a reading and a day's reclaim, without the store: what the tests render. */
export function DiskNoticeView({
  disk,
  reclaimed,
}: {
  disk: DiskState | null;
  reclaimed: ReturnType<typeof reclaimedSince>;
}) {
  const low = diskLow(disk);
  if (!low && reclaimed.bytes <= 0) return null;
  return (
    <>
      {low && disk && (
        <p
          className="disk-notice"
          data-tone={disk.freeBytes < disk.lowBytes / 4 ? 'alarm' : 'attention'}
          role="status"
          title={`${gb(disk.freeBytes)} free of ${gb(disk.totalBytes)} on ${disk.drive}, where ${disk.root} is. Below ${gb(disk.lowBytes)}, builds may start failing.`}
        >
          <span className="disk-gauge" aria-hidden="true">
            <span
              className="disk-gauge-used"
              style={{ width: `${Math.min(100, 100 * (1 - disk.freeBytes / disk.totalBytes))}%` }}
            />
          </span>
          <span>
            {disk.drive} {gb(disk.freeBytes)} free
          </span>
          <span className="disk-notice-part">builds may start failing</span>
        </p>
      )}
      {reclaimed.bytes > 0 && (
        <span
          className="disk-reclaimed"
          title={`Signal ran Sweep by itself ${reclaimed.runs} time(s) today, on ${reclaimed.worktrees} checkout(s) or cache(s): when an issue closed (#277), or to make room (#351). Each is in the Stream, and in the Vault as a "Sweep on close" or "Sweep to make room" note.`}
        >
          ↺ {gb(reclaimed.bytes)} reclaimed today
        </span>
      )}
    </>
  );
}

function midnight(now: number): Date {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}
