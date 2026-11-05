// What makes Signal installable on a phone's home screen (#249). None of it is private, and a
// browser may fetch it without the device cookie (Chrome's install flow doesn't always send it),
// so the remote gate leaves exactly these paths open: an exact list, never a prefix, so that no
// spelling of a path can reach anything else.

export const MANIFEST_PATH = '/manifest.webmanifest';

const ICONS = [
  { src: '/icons/signal-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/signal-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  {
    src: '/icons/signal-maskable-512.png',
    sizes: '512x512',
    type: 'image/png',
    purpose: 'maskable',
  },
] as const;

export const PUBLIC_PATHS: ReadonlySet<string> = new Set([
  MANIFEST_PATH,
  ...ICONS.map((i) => i.src),
]);

const GROUND = '#03060b';

/**
 * The manifest for the name this request came in on. Each machine is its own origin and its own
 * install, so with two machines on one phone the name is what tells their icons apart.
 */
export function manifestFor(host: string) {
  const machine = machineOf(host);
  return {
    id: '/',
    name: machine ? `Signal on ${machine}` : 'Signal',
    short_name: machine ? `Signal ${machine}` : 'Signal',
    description: 'The whole workshop at a glance: what needs you, what is running, what can merge.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: GROUND,
    theme_color: GROUND,
    icons: ICONS,
  };
}

/** `msi.tail1234.ts.net` → `msi`. Nothing for a loopback address, which names no machine. */
export function machineOf(host: string): string | null {
  const name = host.split(':')[0] ?? '';
  if (name === 'localhost' || /^[\d.]+$/.test(name) || !name.includes('.')) return null;
  return name.split('.')[0] ?? null;
}
