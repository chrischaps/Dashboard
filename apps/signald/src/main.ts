import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { claimsCollector } from './collectors/claims.js';
import { fakeCollector } from './collectors/fake.js';
import { gitCollector } from './collectors/git.js';
import { githubCollector } from './collectors/github.js';
import { registryCollector } from './collectors/registry.js';
import { sessionsCollector } from './collectors/sessions.js';
import { worktreesCollector } from './collectors/worktrees.js';
import { startCollectors, type Collector } from './collectors/collector.js';
import { loadConfig } from './config.js';
import { Store } from './store/store.js';
import { launchUrl } from './security.js';

const config = loadConfig();
const opening = performance.now();
const store = Store.open({ path: config.dbPath });
const openMs = performance.now() - opening;
// Worktrees (#16): one collector, shared with the API so the Worktrees tab can ask for sizes.
const worktrees = worktreesCollector();
const app = createApp(config, { store, sizes: worktrees });

const collectors: Collector[] = config.fake
  ? [fakeCollector()]
  : [
      registryCollector({ home: config.home, sharedConfigPath: config.sharedConfigPath }),
      gitCollector(),
      claimsCollector(),
      sessionsCollector(),
      githubCollector(),
      worktrees,
    ];
const stopCollectors = await startCollectors(store, collectors);

const server = serve(
  { fetch: app.fetch, hostname: config.host, port: config.port },
  ({ address, port }) => {
    const ui =
      config.mode === 'dev' ? `proxying ${config.viteOrigin}` : `serving ${config.webDist}`;
    console.log(`signald (${config.mode}) on http://${address}:${port}, ${ui}`);
    console.log(`Open Signal: ${launchUrl(`http://${address}:${port}`, config.token)}`);
    console.log(
      `store: ${config.dbPath} at event ${store.cursor()}, opened in ${openMs.toFixed(0)} ms`,
    );
  },
);

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  await stopCollectors();
  server.close();
  store.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
