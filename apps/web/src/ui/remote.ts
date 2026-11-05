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
 * The service worker holds one thing: the page that says this machine can't be reached (#249).
 * It caches nothing else, so a revoked phone still can't see a shell. Only over the tailnet: the
 * browser on the machine itself has no use for it. Registered once signald has named the machine,
 * so the worker can name it with no machine there to ask.
 */
export function registerOfflinePage(machine: string): void {
  label = machine;
  if (!isRemote() || !('serviceWorker' in navigator)) return;
  const url = `/sw.js?machine=${encodeURIComponent(machine)}`;
  void navigator.serviceWorker.register(url, { updateViaCache: 'none' }).catch(() => {
    // Without it the phone shows the browser's own error page, as it did before.
  });
}
