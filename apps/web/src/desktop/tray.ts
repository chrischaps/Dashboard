import { invoke, isTauri } from '@tauri-apps/api/core';
import { fieldCounts } from '../routes/field/counts';
import { useSignal, type Link, type SignalStore } from '../store/signal';

// The desktop shell (#32, apps/desktop) wraps this UI in its own window and keeps a tray icon.
// The icon shows the Field bar's two loudest numbers: who is working and what needs Chris. The
// UI already knows them, so it tells the shell rather than the shell counting a second way.

/** What the tray draws. `link` dims the icon when the line to signald is down. */
export interface TrayCounts {
  working: number;
  needs: number;
  link: Link;
}

export function trayCounts(store: Pick<SignalStore, 'state' | 'link'>): TrayCounts {
  const { working, needs } = fieldCounts(store.state);
  return { working, needs, link: store.link };
}

const same = (a: TrayCounts | null, b: TrayCounts) =>
  a !== null && a.working === b.working && a.needs === b.needs && a.link === b.link;

/**
 * Reports the counts to the shell whenever they change. Does nothing in a browser tab, so the
 * same build serves both. Returns the unsubscribe; `send` is for tests.
 */
export function reportToTray(
  send: (counts: TrayCounts) => Promise<unknown> = (counts) => invoke('tray_counts', { counts }),
  inShell: boolean = isTauri(),
): () => void {
  if (!inShell) return () => {};
  let last: TrayCounts | null = null;
  const report = (store: SignalStore) => {
    const next = trayCounts(store);
    if (same(last, next)) return;
    last = next;
    // A shell too old to have the command just leaves the icon as it was.
    send(next).catch(() => {});
  };
  report(useSignal.getState());
  return useSignal.subscribe(report);
}
