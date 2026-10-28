import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { launchUrl } from './security.js';

const config = loadConfig();
const app = createApp(config);

serve({ fetch: app.fetch, hostname: config.host, port: config.port }, ({ address, port }) => {
  const ui = config.mode === 'dev' ? `proxying ${config.viteOrigin}` : `serving ${config.webDist}`;
  console.log(`signald (${config.mode}) on http://${address}:${port}, ${ui}`);
  console.log(`Open Signal: ${launchUrl(`http://${address}:${port}`, config.token)}`);
});
