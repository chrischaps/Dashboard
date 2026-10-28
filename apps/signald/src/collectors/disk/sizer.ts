import { Worker } from 'node:worker_threads';
import type { WalkReply, WalkRequest } from './worker.js';

export interface SizerOptions {
  /** How long a measured size stays good before it's walked again (DESIGN.md §6: 1 h). */
  cacheMs?: number;
  /** The worker's nap between batches of entries, and the batch. 0 turns throttling off. */
  pauseMs?: number;
  every?: number;
  /** The worker stops after this long with nothing to do, and starts again when asked. */
  idleMs?: number;
}

export interface Size {
  path: string;
  bytes: number;
  files: number;
  newestMs: number | null;
  ms: number;
}

/**
 * The disk worker's main-thread half (#16, DESIGN.md §9): a queue in front of one worker
 * thread. `measure` never blocks: it queues a walk unless one is queued, running, or fresh in
 * the cache, and the size arrives later through `onSize`. The worker starts on the first
 * request and ends when the queue has been empty for `idleMs`, so an idle daemon holds no
 * thread at all.
 */
export class DiskSizer {
  private worker: Worker | null = null;
  private readonly queued = new Set<string>();
  private readonly measuredAt = new Map<string, number>();
  private idle: NodeJS.Timeout | undefined;
  private readonly listeners = new Set<(size: Size) => void>();

  constructor(private readonly options: SizerOptions = {}) {}

  onSize(listener: (size: Size) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Queues a walk of `path`; false when there's no need (queued already, or fresh). */
  measure(path: string, exclude: string[] = [], now = Date.now()): boolean {
    if (this.queued.has(path)) return false;
    const at = this.measuredAt.get(path);
    if (at !== undefined && now - at < (this.options.cacheMs ?? 3_600_000)) return false;
    this.queued.add(path);
    clearTimeout(this.idle);
    const request: WalkRequest = {
      path,
      exclude,
      pauseMs: this.options.pauseMs ?? 2,
      every: this.options.every ?? 500,
    };
    this.thread().postMessage(request);
    return true;
  }

  /** Walks waiting or running. */
  get pending(): number {
    return this.queued.size;
  }

  async stop(): Promise<void> {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = null;
    this.queued.clear();
    await worker?.terminate();
  }

  private thread(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      // The worker is TypeScript like the rest of signald; tsx loads it in tests and in dev.
      execArgv: ['--import', 'tsx'],
    });
    worker.on('message', (reply: WalkReply) => {
      this.queued.delete(reply.path);
      this.measuredAt.set(reply.path, Date.now());
      if (reply.ok) {
        const { path, bytes, files, newestMs, ms } = reply;
        for (const listener of this.listeners) listener({ path, bytes, files, newestMs, ms });
      }
      if (this.queued.size === 0) {
        clearTimeout(this.idle);
        this.idle = setTimeout(() => void this.retire(worker), this.options.idleMs ?? 60_000);
      }
    });
    worker.on('error', (err) => {
      console.error(`disk: the worker failed: ${err.message}`);
      if (this.worker === worker) this.worker = null;
      this.queued.clear();
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }

  private async retire(worker: Worker) {
    if (this.worker !== worker || this.queued.size > 0) return;
    this.worker = null;
    await worker.terminate();
  }
}
