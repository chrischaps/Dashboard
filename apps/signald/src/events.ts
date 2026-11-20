import { Hono } from 'hono';
import { streamSSE, type SSEMessage } from 'hono/streaming';
import type { Heartbeat, Patch, ProgressPatch, SseEventName, Snapshot } from '@signal/shared';
import type { Store } from './store/store.js';
import { leanPatch, leanSnapshot } from './store/wire.js';

export interface EventsOptions {
  /** How often an idle stream sends a heartbeat. */
  heartbeatMs?: number;
  /** The reconnect delay the browser is told to use. */
  retryMs?: number;
}

/**
 * `GET /events` (DESIGN.md §10). On connect it sends `snapshot` (the whole state, id = its
 * cursor), then a `patch` per event (id = the event's id), and a `heartbeat` when idle. A
 * running sweep's `progress` (#303) goes out as it moves, without an id: it isn't logged.
 *
 * A reconnecting EventSource sends `Last-Event-ID` (or `?lastEventId=` by hand). If the log
 * still holds everything after it, the stream resumes with just those patches; otherwise it
 * starts over with a snapshot. Ids come from SQLite, so this also works across a daemon restart.
 *
 * Snapshots and patches go out lean (#308, `store/wire.ts`): an ended run's big result stays
 * behind, for `GET /api/runs/:id/result`.
 */
export function eventsRoute(store: Store, options: EventsOptions = {}): Hono {
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const retryMs = options.retryMs ?? 1_000;
  const route = new Hono();

  route.get('/', (c) => {
    const lastEventId = parseId(c.req.header('Last-Event-ID') ?? c.req.query('lastEventId'));

    return streamSSE(c, async (stream) => {
      // Writes are chained so they reach the wire in the order they were made.
      let chain = Promise.resolve();
      const send = (event: SseEventName, data: unknown, id?: number, retry?: number) => {
        const message: SSEMessage = { event, data: JSON.stringify(data) };
        if (id !== undefined) message.id = String(id);
        if (retry !== undefined) message.retry = retry;
        chain = chain.then(() => stream.writeSSE(message)).catch(() => {});
      };

      // The store is synchronous, so nothing can be published between reading the starting
      // point and subscribing: no patch is lost or sent twice.
      const backlog = lastEventId === null ? null : store.since(lastEventId);
      let cursor: number;
      if (backlog) {
        cursor = lastEventId!;
        send(
          'heartbeat',
          {
            at: new Date().toISOString(),
            cursor,
            sources: store.sourceHealth(),
            github: store.githubQuota(),
            progress: store.runProgress(),
          } satisfies Heartbeat,
          undefined,
          retryMs,
        );
        for (const patch of backlog) {
          send('patch', leanPatch(patch), patch.entry.id);
          cursor = patch.entry.id;
        }
      } else {
        const snapshot: Snapshot = leanSnapshot(store.snapshot());
        cursor = snapshot.cursor;
        send('snapshot', snapshot, snapshot.cursor, retryMs);
      }
      const unsubscribe = store.subscribe((patch: Patch) => {
        cursor = patch.entry.id;
        send('patch', leanPatch(patch), patch.entry.id);
      });
      // #303: a sweep's progress, live and unlogged, so it carries no id.
      const unsubscribeProgress = store.subscribeProgress((p: ProgressPatch) =>
        send('progress', p),
      );
      const heartbeat = setInterval(
        () =>
          send('heartbeat', {
            at: new Date().toISOString(),
            cursor,
            sources: store.sourceHealth(),
            github: store.githubQuota(),
            progress: store.runProgress(),
          } satisfies Heartbeat),
        heartbeatMs,
      );

      await new Promise<void>((resolve) => stream.onAbort(resolve));
      clearInterval(heartbeat);
      unsubscribe();
      unsubscribeProgress();
    });
  });

  return route;
}

function parseId(raw: string | undefined): number | null {
  if (raw === undefined || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}
