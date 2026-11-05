// Whether this page came over the tailnet, from a paired phone (#247), and which machine it's
// talking to. Signal on the machine itself is always plain http on loopback, so https means
// remote. The machine's name is its tailnet name's first label: `msi.tail1234.ts.net` → `msi`.

export function isRemote(location: Pick<Location, 'protocol'> = window.location): boolean {
  return location.protocol === 'https:';
}

export function machineName(location: Pick<Location, 'hostname'> = window.location): string {
  return location.hostname.split('.')[0] || location.hostname;
}

/**
 * The service worker holds one thing: the page that says this machine can't be reached (#249).
 * It caches nothing else, so a revoked phone still can't see a shell. Only over the tailnet: the
 * browser on the machine itself has no use for it.
 */
export function registerOfflinePage(): void {
  if (!isRemote() || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
    // Without it the phone shows the browser's own error page, as it did before.
  });
}
