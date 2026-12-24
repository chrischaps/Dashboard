import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SIGNAL_HOST, SIGNAL_PORT, VITE_DEV_PORT } from '@signal/shared';
import { sharedConfigPathIn } from './registry/config.js';
import { loadOrCreateToken } from './security.js';

export type Mode = 'dev' | 'production';

export interface Config {
  host: string;
  port: number;
  /** The second loopback listener, for paired devices through `tailscale serve` (#247). */
  remotePort: number;
  mode: Mode;
  /** Where the UI comes from: the Vite dev server in dev, the built files in production. */
  viteOrigin: string;
  webDist: string;
  /** The SQLite store, `<home>/signal.db`; `--db <path>` or SIGNAL_DB overrides it. */
  dbPath: string;
  /** Run the fake collector (`--fake`), which keeps its own database by default. */
  fake: boolean;
  /** Signal's own state: `~/.signal`, or `$SIGNAL_HOME` (tests point it at a temp dir). */
  home: string;
  /** The per-install token from `<home>/token`, created on first run (#2). */
  token: string;
  /**
   * The shared `signal.config.json` (#4): in Signal's home by default. `--config <path>` or
   * SIGNAL_CONFIG overrides it, say with a synced file that several machines read.
   */
  sharedConfigPath: string;
}

export function loadConfig(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): Config {
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const home = env.SIGNAL_HOME ?? join(homedir(), '.signal');
  const fake = argv.includes('--fake');
  const port = Number(flag('--port') ?? SIGNAL_PORT);
  const dbPath = flag('--db') ?? env.SIGNAL_DB ?? join(home, fake ? 'signal-fake.db' : 'signal.db');
  return {
    host: SIGNAL_HOST,
    // --port lets a second worktree run its own daemon beside the one on 4317.
    port,
    remotePort: Number(flag('--remote-port') ?? port + 1),
    mode: argv.includes('--dev') ? 'dev' : 'production',
    viteOrigin: `http://${SIGNAL_HOST}:${VITE_DEV_PORT}`,
    webDist: fileURLToPath(new URL('../../web/dist', import.meta.url)),
    dbPath,
    fake,
    home,
    token: loadOrCreateToken(join(home, 'token')),
    sharedConfigPath: flag('--config') ?? env.SIGNAL_CONFIG ?? sharedConfigPathIn(home),
  };
}
