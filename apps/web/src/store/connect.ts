import type { Heartbeat, Patch, ProgressPatch, SseEventName, Snapshot } from '@signal/shared';
import { withTokenParam } from '../token';
import { isRemote } from '../ui/remote';
import { useSignal } from './signal';

/** How long after a stream closes for good before trying a new one. */
export const RETRY_MS = 5_000;
/** Silence that means the line is dead: signald sends a heartbeat every 15 s. */
export const SILENCE_MS = 45_000;

/**
 * Opens `GET /events` and feeds the store. EventSource reconnects on its own and sends
 * `Last-Event-ID`, so after a daemon restart the stream resumes with only what was missed.
 * The install token (#2) rides along as `?token=`, since EventSource can't set headers.
 * Returns a function that closes the connection.
 *
 * Three things EventSource doesn't cover, which a phone meets daily (#249). A proxy's error
 * (Tailscale's 502 when Signal is stopped) closes it for good, so a closed stream is reopened
 * here. A machine going to sleep can leave the socket open and silent with no error at all, so a
 * stream that misses its heartbeats counts as gone. And a phone waking up looks straight away,
 * not at the next tick. A revoked phone answers 401 to the look: it reloads, and the gate's page
 * says what happened.
 */
export function connectEvents(url = withTokenParam('/events')): () => void {
  const { applySnapshot, applyPatch, applyHeartbeat, applyProgress, setLink } =
    useSignal.getState();
  let source: EventSource;
  let heard = Date.now();
  let retry: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    source?.close();
    clearTimeout(retry);
    heard = Date.now();
    const current = new EventSource(url);
    source = current;
    const on = <T>(name: SseEventName, handle: (data: T) => void) =>
      current.addEventListener(name, (e) => {
        heard = Date.now();
        handle(JSON.parse((e as MessageEvent<string>).data) as T);
      });

    on<Snapshot>('snapshot', (snapshot) => {
      applySnapshot(snapshot);
      performance.mark('signal:snapshot');
    });
    on<Patch>('patch', applyPatch);
    on<Heartbeat>('heartbeat', applyHeartbeat);
    on<ProgressPatch>('progress', applyProgress);
    current.addEventListener('error', () => {
      if (current !== source) return;
      if (current.readyState !== EventSource.CLOSED) {
        setLink('connecting');
        return;
      }
      setLink('offline');
      clearTimeout(retry);
      retry = setTimeout(() => void reopen(), RETRY_MS);
    });
  };

  const reopen = async () => {
    if (isRemote()) {
      const res = await fetch('/api/health', { cache: 'no-store' }).catch(() => null);
      if (res?.status === 401) {
        window.location.reload();
        return;
      }
    }
    open();
  };

  const silent = () => Date.now() - heard > SILENCE_MS;
  const check = () => {
    if (document.visibilityState !== 'visible' || !silent()) return;
    setLink('connecting');
    open();
  };
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    if (source.readyState === EventSource.CLOSED) void reopen();
    else check();
  };

  open();
  const watch = setInterval(check, SILENCE_MS / 3);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);

  return () => {
    source.close();
    clearTimeout(retry);
    clearInterval(watch);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
  };
}
