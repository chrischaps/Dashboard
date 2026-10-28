// Shared between signald and the web UI: constants, the §7 model and the typed event schema.
// Imports here use .ts: vite.config.ts loads this package with plain Node, which needs them.

export * from './model.ts';
export * from './events.ts';
export * from './reduce.ts';

/** signald listens here, on 127.0.0.1 only (DESIGN.md §5). */
export const SIGNAL_HOST = '127.0.0.1';
export const SIGNAL_PORT = 4317;

/** In `pnpm dev`, signald proxies the UI from the Vite dev server on this port. */
export const VITE_DEV_PORT = 5173;

/** Response body of `GET /api/health`. */
export interface Health {
  ok: true;
  name: 'signald';
  version: string;
  mode: 'dev' | 'production';
  uptimeMs: number;
}
