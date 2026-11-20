import {
  RESULT_INLINE_BYTES,
  isRunLive,
  type Patch,
  type Run,
  type Snapshot,
} from '@signal/shared';

// What goes over the wire (#308). Every page, phone and reconnect that can't resume from the log
// gets the whole snapshot, and one Sweep plan in one run's `result` was a third of it (749 KB of
// msi's 2.28 MB on 2026-11-16). So an ended run whose result is bigger than RESULT_INLINE_BYTES
// goes out with `result: null`, `resultOmitted` and `resultBytes`, and its panel asks
// `GET /api/runs/:id/result` when it opens.
//
// Only the wire is trimmed. `store.snapshot()` keeps every result whole, as its callers inside
// signald (cleanup, the launch queue, pause, the Stream's lines) read them.

/** The run as the wire carries it: itself, or without its result when that's big and it ended. */
export function leanRun(run: Run, limit = RESULT_INLINE_BYTES): Run {
  if (run.result === null || run.result === undefined || isRunLive(run)) return run;
  const bytes = Buffer.byteLength(JSON.stringify(run.result));
  if (bytes <= limit) return run;
  return { ...run, result: null, resultOmitted: true, resultBytes: bytes };
}

// The snapshot's runs are shared until the next publish (#307), and a patch goes to every open
// page: each is trimmed once, however many streams send it.
const leanRecords = new WeakMap<Record<string, Run>, Record<string, Run>>();
const leanPatches = new WeakMap<Patch, Patch>();

/** The snapshot as the wire carries it. */
export function leanSnapshot(snapshot: Snapshot): Snapshot {
  let runs = leanRecords.get(snapshot.runs);
  if (!runs) {
    runs = Object.fromEntries(Object.entries(snapshot.runs).map(([id, r]) => [id, leanRun(r)]));
    leanRecords.set(snapshot.runs, runs);
  }
  return { ...snapshot, runs };
}

/** A patch as the wire carries it: a `run.updated` with a big ended result loses the result. */
export function leanPatch(patch: Patch): Patch {
  if (patch.event.kind !== 'run.updated') return patch;
  let lean = leanPatches.get(patch);
  if (!lean) {
    const run = leanRun(patch.event.run);
    lean = run === patch.event.run ? patch : { ...patch, event: { ...patch.event, run } };
    leanPatches.set(patch, lean);
  }
  return lean;
}
