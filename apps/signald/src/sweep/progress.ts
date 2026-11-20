import { readFile, rm } from 'node:fs/promises';
import { asSweepProgress, type SweepProgress } from '@signal/shared';

/** How often signald looks at a running executor's progress file. */
export const PROGRESS_EVERY_MS = 1_500;

/** Where a run's progress goes: the store's `reportProgress`, bound to the run. */
export type ProgressSink = (progress: SweepProgress | null) => void;

/**
 * Runs `work` (the executor) while reading the progress file it writes (#303), passing each new
 * reading to `sink`. A file that isn't there yet, or is caught mid-write and won't parse, is
 * just not new: the last good reading stands. Once `work` settles, one last read, then `null`,
 * as the run's result carries the rest; and the file goes. Never throws for the file's sake.
 *
 * Readings are passed on only when the file changed, and at most once per tick, so a fast
 * executor costs one SSE event per `everyMs`, never one per item.
 */
export async function withProgress<T>(
  path: string,
  sink: ProgressSink,
  work: () => Promise<T>,
  everyMs = PROGRESS_EVERY_MS,
): Promise<T> {
  let last = '';
  let reading: Promise<void> | null = null;
  const look = () =>
    (reading ??= readFile(path, 'utf8')
      .then((text) => {
        if (text === last) return;
        const progress = asSweepProgress(parse(text));
        if (!progress) return;
        last = text;
        sink(progress);
      })
      .catch(() => {})
      .finally(() => (reading = null)));
  const timer = setInterval(() => void look(), everyMs);
  try {
    return await work();
  } finally {
    clearInterval(timer);
    await reading;
    await look();
    sink(null);
    await rm(path, { force: true }).catch(() => {});
  }
}

function parse(text: string): unknown {
  try {
    // PowerShell 5.1's UTF-8 can lead with a BOM, which JSON.parse refuses.
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}
