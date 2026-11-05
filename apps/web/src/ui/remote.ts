// Whether this page came over the tailnet, from a paired phone (#247), and which machine it's
// talking to. Signal on the machine itself is always plain http on loopback, so https means
// remote.

/** The label signald gave this machine (#248), once it has said. */
let label: string | null = null;

export function isRemote(location: Pick<Location, 'protocol'> = window.location): boolean {
  return location.protocol === 'https:';
}

/** The name the switcher shows; until signald says, the tailnet name's first label. */
export function machineName(location: Pick<Location, 'hostname'> = window.location): string {
  return label ?? (location.hostname.split('.')[0] || location.hostname);
}

/**
 * The one service worker's URL (public/sw.js), which alerts (#250) and the offline page (#249)
 * share. Both must register exactly this: a different URL at the same scope replaces the worker,
 * so two spellings would keep swapping it. It carries the machine's label once signald has said,
 * since the worker has no machine to ask when it needs one.
 */
export function serviceWorkerUrl(): string {
  return label ? `/sw.js?machine=${encodeURIComponent(label)}` : '/sw.js';
}

/**
 * Registers the worker once signald has named the machine, so the page that says this machine
 * can't be reached (#249) has its name. Only over the tailnet: the browser on the machine itself
 * has no use for it.
 */
export function registerOfflinePage(machine: string): void {
  label = machine;
  if (!isRemote() || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .register(serviceWorkerUrl(), { updateViaCache: 'none' })
    .catch(() => {
      // Without it the phone shows the browser's own error page, as it did before.
    });
}
