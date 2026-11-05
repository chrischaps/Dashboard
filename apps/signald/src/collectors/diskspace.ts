import { statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { parse, resolve } from 'node:path';
import { LOW_DISK_BYTES, type DiskState } from '@signal/shared';
import type { Collector } from './collector.js';

export interface DiskOptions {
  /** The folder whose drive to read: the first root Signal scans, where the worktrees are. */
  root: string;
  lowBytes?: number;
  /** `fs.statfs`; tests pass a fake. */
  read?: (path: string) => Promise<{ bavail: number; blocks: number; bsize: number }>;
  pollMs?: number;
  now?: () => Date;
  log?: (message: string) => void;
}

const GB = 1024 ** 3;

/**
 * The free space on the drive the worktrees are on (#277), read each minute. On 2026-11-05 it
 * reached 0 MB during a build, and the first anyone knew was cargo failing. So the Field warns
 * below `lowBytes` (20 GB), before builds start failing. It publishes `disk.checked` on the
 * first read, when the space moves by a GB, and when it crosses the low mark, so a build
 * writing all minute doesn't fill the Stream.
 */
export function diskCollector(options: DiskOptions): Collector {
  const read = options.read ?? statfs;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? ((message) => console.log(`disk: ${message}`));
  const lowBytes = options.lowBytes ?? LOW_DISK_BYTES;
  const root = resolve(options.root.replace(/^~(?=$|[\\/])/, homedir()));
  return {
    name: 'disk',
    start(ctx) {
      let held: DiskState | null = null;
      let failed = false;
      const check = async () => {
        try {
          const s = await read(root);
          const disk: DiskState = {
            drive: driveOf(root),
            root,
            freeBytes: s.bavail * s.bsize,
            totalBytes: s.blocks * s.bsize,
            checkedAt: now().toISOString(),
            lowBytes,
          };
          failed = false;
          if (!diskMoved(held, disk)) return;
          held = disk;
          ctx.publish({ kind: 'disk.checked', disk });
        } catch (e) {
          if (!failed) log(`couldn't read the free space on ${root}: ${(e as Error).message}`);
          failed = true;
        }
      };
      void check();
      const timer = setInterval(() => void check(), options.pollMs ?? 60_000);
      return () => clearInterval(timer);
    },
  };
}

/** Worth telling the Stream: the first read, a GB either way, or crossing the low mark. */
export function diskMoved(held: DiskState | null, next: DiskState): boolean {
  if (!held) return true;
  if (held.freeBytes < held.lowBytes !== next.freeBytes < next.lowBytes) return true;
  return Math.abs(held.freeBytes - next.freeBytes) >= GB;
}

/** `C:` on Windows, the root (`/`) elsewhere. */
function driveOf(path: string): string {
  const { root } = parse(path);
  return /^[A-Za-z]:[\\/]?$/.test(root) ? root.slice(0, 2).toUpperCase() : root;
}
