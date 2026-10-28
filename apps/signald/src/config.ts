import { homedir } from 'node:os';
import { join } from 'node:path';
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
  /** The SQLite store. `~/.signal/signal.db`; `--db <path>` or SIGNAL_DB overrides it. */
  dbPath: string;
  /** Run the fake collector (`--fake`), which keeps its own database by default. */
  fake: boolean;
}

export function loadConfig(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
): Config {
  const flag = (name: string) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const fake = argv.includes('--fake');
  const dbPath =
    flag('--db') ??
    env.SIGNAL_DB ??
    join(homedir(), '.signal', fake ? 'signal-fake.db' : 'signal.db');
  return {
    host: SIGNAL_HOST,
    // --port lets a second worktree run its own daemon beside the one on 4317.
    port: Number(flag('--port') ?? SIGNAL_PORT),
    mode: argv.includes('--dev') ? 'dev' : 'production',
    viteOrigin: `http://${SIGNAL_HOST}:${VITE_DEV_PORT}`,
    webDist: fileURLToPath(new URL('../../web/dist', import.meta.url)),
    dbPath,
    fake,
  };
}
