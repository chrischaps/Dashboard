import { parentPort } from 'node:worker_threads';
// `.ts`, not `.js` as elsewhere: Node 22.18 and later strips types itself, so it loads this worker
// without tsx's resolver, and then `./walk.js` doesn't exist and no worktree ever gets a size.
import { walk } from './walk.ts';

// The disk worker (#16): one thread, one walk at a time, in the order asked. It sleeps a few
// milliseconds every batch of entries, so a 20 GB cargo `target/` doesn't starve the disk
// the collectors read from.

export interface WalkRequest {
  path: string;
  exclude: string[];
  pauseMs: number;
  every: number;
}

export type WalkReply =
  | { path: string; ok: true; bytes: number; files: number; newestMs: number | null; ms: number }
  | { path: string; ok: false; error: string; ms: number };

const nap = new Int32Array(new SharedArrayBuffer(4));

parentPort?.on('message', (req: WalkRequest) => {
  const started = performance.now();
  let reply: WalkReply;
  try {
    const result = walk(req.path, {
      exclude: req.exclude,
      every: req.every,
      pause: req.pauseMs > 0 ? () => Atomics.wait(nap, 0, 0, req.pauseMs) : undefined,
    });
    reply = { path: req.path, ok: true, ...result, ms: performance.now() - started };
  } catch (err) {
    reply = { path: req.path, ok: false, error: String(err), ms: performance.now() - started };
  }
  parentPort?.postMessage(reply);
});
