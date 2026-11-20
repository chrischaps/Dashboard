import { useEffect, useMemo, useState } from 'react';
import { runResultPath, type Run, type RunResultAnswer } from '@signal/shared';
import { signalFetch } from '../../token';

// A big result is read when its panel opens (#308). The snapshot and its patches carry an ended
// run's result only while it's under RESULT_INLINE_BYTES; a bigger one (a Sweep plan, 280–750
// KB) comes as `resultOmitted` with its size, and is read from signald here.

/** The run with its whole result, or why it isn't here yet. */
export type FullRun =
  | { state: 'ready'; run: Run }
  | { state: 'loading'; bytes: number }
  | { state: 'error'; bytes: number; error: string; retry: () => void };

// The last few results read, so closing and reopening a panel doesn't read 750 KB again. Keyed
// by the run and its end: a result is written once a run ends, so that pins its version.
const KEEP = 4;
const kept = new Map<string, unknown>();
const keyOf = (run: Run) => `${run.id}@${run.endedAt ?? ''}#${run.resultBytes ?? 0}`;

function keep(key: string, result: unknown) {
  kept.delete(key);
  kept.set(key, result);
  while (kept.size > KEEP) kept.delete(kept.keys().next().value!);
}

/** Reads one run's whole result. Throws with signald's answer when it isn't 200. */
export async function readRunResult(id: string, signal?: AbortSignal): Promise<unknown> {
  const res = await signalFetch(runResultPath(id), signal ? { signal } : {});
  if (!res.ok) throw new Error(`signald answered ${res.status}`);
  return ((await res.json()) as RunResultAnswer).result;
}

/**
 * `run` as a panel needs it: as it is when it carries its result, else with the result read
 * from signald. A run that ends while its panel is open arrives without a big result, and is
 * read then, so a finished Sweep shows its plan without a reload.
 */
export function useFullRun(run: Run): FullRun {
  const key = run.resultOmitted ? keyOf(run) : null;
  const [read, setRead] = useState<{ key: string; result?: unknown; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const hit = key !== null && kept.has(key);

  useEffect(() => {
    if (key === null || hit) return;
    const abort = new AbortController();
    readRunResult(run.id, abort.signal)
      .then((result) => {
        keep(key, result);
        setRead({ key, result });
      })
      .catch((err: Error) => {
        if (!abort.signal.aborted) setRead({ key, error: err.message });
      });
    return () => abort.abort();
  }, [key, hit, run.id, attempt]);

  // One object per run and read, so a panel's memos don't see a new run on every render.
  const full = useMemo(
    () => (key !== null && hit ? whole(run, kept.get(key)) : run),
    [run, key, hit],
  );

  if (key === null) return { state: 'ready', run };
  const bytes = run.resultBytes ?? 0;
  if (hit) return { state: 'ready', run: full };
  if (read?.key === key && read.error !== undefined)
    return {
      state: 'error',
      bytes,
      error: read.error,
      retry: () => {
        setRead(null);
        setAttempt((n) => n + 1);
      },
    };
  return { state: 'loading', bytes };
}

/** The run as signald holds it: its result back, the wire's marks gone. */
function whole(run: Run, result: unknown): Run {
  const full: Run = { ...run, result };
  delete full.resultOmitted;
  delete full.resultBytes;
  return full;
}

/** For tests: forget what was read. */
export function forgetRunResults(): void {
  kept.clear();
}
