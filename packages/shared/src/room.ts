// --- Making room when the disk runs low (#351) -----------------------------------------------
//
// Builds here can write hundreds of GB in a day: free space reached 1.2 GB on 2026-12-16, a day
// after a sweep gave back 490 GB. So signald watches the drive the worktrees are on, and when it
// has less free than a trigger it runs Sweep on build output alone, the folder written longest ago
// first, and stops once enough is free.

import { gb } from './cleanup.ts';
import type { Run } from './actions.ts';
import { isSweepExecuted, type SweepExecuted } from './sweep.ts';

/**
 * `keepFree` in the config: below `belowGb` free, make room until `untilGb` is. In GB of 1024^3,
 * as Windows counts them. `"off"`: never.
 */
export type KeepFree = { belowGb: number; untilGb: number } | 'off';
export const DEFAULT_KEEP_FREE: KeepFree = { belowGb: 60, untilGb: 150 };

/** Build output that stayed, under one reason. */
export interface RoomHeld {
  /** `a Claude session is in it`, `a main checkout built this week`… */
  why: string;
  count: number;
  bytes: number;
}

/** A run that made room: its `run.result`. */
export interface RoomResult {
  room: {
    trigger: 'low-space';
    drive: string;
    /** What was free when it set out. */
    freeBytes: number;
    belowBytes: number;
    untilBytes: number;
    /** What stayed, and why, largest first; empty when the goal was reached. */
    held: RoomHeld[];
  };
  /** Null when there was nothing safe to take, so nothing ran. */
  executed: SweepExecuted | null;
}

export function isRoomResult(result: unknown): result is RoomResult {
  const r = result as RoomResult | null;
  return (
    typeof r === 'object' &&
    r !== null &&
    r.room?.trigger === 'low-space' &&
    Array.isArray(r.room.held) &&
    (r.executed === null || isSweepExecuted(r.executed))
  );
}

/** Whether the drive had the goal's space free when the run ended. */
export const roomReached = (r: RoomResult): boolean => r.executed?.report.goal?.reached ?? false;

/** The run that last made room, or tried to: the newest that ended. */
export function lastRoomRun(runs: Iterable<Run>): (Run & { endedAt: string }) | null {
  let last: (Run & { endedAt: string }) | null = null;
  for (const run of runs) {
    if (!run.endedAt || !(run.result as RoomResult | null)?.room) continue;
    if (!last || run.endedAt > last.endedAt) last = { ...run, endedAt: run.endedAt };
  }
  return last;
}

const some = (parts: string[], max: number): string =>
  parts.length > max
    ? `${parts.slice(0, max).join(', ')} and ${parts.length - max} more`
    : parts.join(', ');

/** How `roomLine` says a run fell short: after taking what it could, or with nothing to take. */
const NOTHING_LEFT = 'nothing safe is left';
const NOTHING_SAFE = 'no build output is safe to take';

/**
 * Whether a Stream line says a run fell short of its goal (#367). The event log keeps each line's
 * text and not the run's result, so this reads the words `roomLine` wrote.
 */
export const saysRoomShort = (line: string): boolean =>
  line.includes(NOTHING_LEFT) || line.includes(NOTHING_SAFE);

/** The Stream's line for a run that made room: how far it got, and what holds the rest. */
export function roomLine(result: unknown): string | null {
  if (!isRoomResult(result)) return null;
  const { room, executed } = result;
  const goal = gb(room.untilBytes);
  const held = room.held.length
    ? ` · held: ${some(
        room.held.map((h) => `${h.why} (${h.count}, ${gb(h.bytes)})`),
        4,
      )}`
    : '';
  if (!executed)
    return (
      `${room.drive} has ${gb(room.freeBytes)} free, under ${gb(room.belowBytes)}, and ` +
      `${NOTHING_SAFE}${held}`
    );

  const { report } = executed;
  const done = report.results.filter((x) => x.outcome === 'done');
  const failed = report.results.filter((x) => x.outcome === 'failed').length;
  const skipped = report.results.length - done.length - failed;
  const { before, after } = report.disk;
  const parts = [`making room on ${room.drive}`];
  if (done.length)
    parts.push(
      `reclaimed ${gb(Math.max(0, report.freedBytes))} from ${some(
        done.map((x) => x.label ?? x.id),
        3,
      )}, oldest first`,
      `${gb(before.freeBytes)} → ${gb(after.freeBytes)} free`,
    );
  if (skipped) parts.push(`${skipped} skipped, changed since the plan`);
  if (failed) parts.push(`${failed} couldn't all be deleted`);
  if (!roomReached(result))
    parts.push(
      `${done.length ? '' : `${gb(after.freeBytes)} free, `}short of ${goal}, and ${NOTHING_LEFT}${held}`,
    );
  else if (!done.length) parts.push(`${gb(after.freeBytes)} was free again before anything went`);
  return parts.join(' · ');
}
