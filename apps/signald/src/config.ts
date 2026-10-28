import { fileURLToPath } from 'node:url';
import { SIGNAL_HOST, SIGNAL_PORT, VITE_DEV_PORT } from '@signal/shared';

export type Mode = 'dev' | 'production';

export interface Config {
  host: string;
  port: number;
  mode: Mode;
  /** Where the UI comes from: the Vite dev server in dev, the built files in production. */
  viteOrigin: string;
  webDist: string;
}

export function loadConfig(argv: readonly string[] = process.argv): Config {
  return {
    host: SIGNAL_HOST,
    port: SIGNAL_PORT,
    mode: argv.includes('--dev') ? 'dev' : 'production',
    viteOrigin: `http://${SIGNAL_HOST}:${VITE_DEV_PORT}`,
    webDist: fileURLToPath(new URL('../../web/dist', import.meta.url)),
  };
}
