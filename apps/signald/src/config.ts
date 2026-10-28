import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIGNAL_HOST, SIGNAL_PORT, VITE_DEV_PORT } from '@signal/shared';
import { loadOrCreateToken } from './security.js';

export type Mode = 'dev' | 'production';

export interface Config {
  host: string;
  port: number;
  mode: Mode;
  /** Where the UI comes from: the Vite dev server in dev, the built files in production. */
  viteOrigin: string;
  webDist: string;
  /** Signal's own state: `~/.signal`, or `$SIGNAL_HOME` (tests point it at a temp dir). */
  home: string;
  /** The per-install token from `<home>/token`, created on first run (#2). */
  token: string;
}

export function loadConfig(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): Config {
  const home = env.SIGNAL_HOME ?? join(homedir(), '.signal');
  return {
    host: SIGNAL_HOST,
    port: SIGNAL_PORT,
    mode: argv.includes('--dev') ? 'dev' : 'production',
    viteOrigin: `http://${SIGNAL_HOST}:${VITE_DEV_PORT}`,
    webDist: fileURLToPath(new URL('../../web/dist', import.meta.url)),
    home,
    token: loadOrCreateToken(join(home, 'token')),
  };
}
