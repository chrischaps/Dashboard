import type { Heartbeat, Patch, SseEventName, Snapshot } from '@signal/shared';
import { withTokenParam } from '../token';
import { useSignal } from './signal';

/**
 * Opens `GET /events` and feeds the store. EventSource reconnects on its own and sends
 * `Last-Event-ID`, so after a daemon restart the stream resumes with only what was missed.
 * The install token (#2) rides along as `?token=`, since EventSource can't set headers.
 * Returns a function that closes the connection.
 */
export function connectEvents(url = withTokenParam('/events')): () => void {
  const { applySnapshot, applyPatch, applyHeartbeat, setLink } = useSignal.getState();
  const source = new EventSource(url);
  const on = <T>(name: SseEventName, handle: (data: T) => void) =>
    source.addEventListener(name, (e) => handle(JSON.parse((e as MessageEvent<string>).data) as T));

  on<Snapshot>('snapshot', (snapshot) => {
    applySnapshot(snapshot);
    performance.mark('signal:snapshot');
  });
  on<Patch>('patch', applyPatch);
  on<Heartbeat>('heartbeat', applyHeartbeat);
  source.addEventListener('error', () =>
    setLink(source.readyState === EventSource.CLOSED ? 'offline' : 'connecting'),
  );

  return () => source.close();
}
