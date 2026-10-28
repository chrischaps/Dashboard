import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { proxy } from 'hono/proxy';
import type { Health } from '@signal/shared';
import type { Config } from './config.js';
import { guardHostAndOrigin, requireTokenToAct, withoutToken } from './security.js';

const VERSION = '0.0.0';

/**
 * Builds the signald HTTP app. This is the one place middleware and routes are registered,
 * in this order:
 *
 *   1. middleware   (security: Host/Origin checks and the token, #2)
 *   2. /api/*       JSON routes
 *   3. /events      SSE (#3)
 *   4. the UI       proxied from Vite in dev, served from apps/web/dist in production
 *
 * Tests call it directly with `app.request()`; main.ts hands it to the Node server.
 */
export function createApp(config: Config): Hono {
  const app = new Hono();
  const startedAt = Date.now();

  // 1. Middleware: Host/Origin on everything, the token on everything that acts (#2).
  //    Streams of state add it themselves: app.get('/events', requireToken(config.token), …).
  app.use('*', guardHostAndOrigin());
  app.use('*', requireTokenToAct(config.token));

  // 2. API routes.
  const api = new Hono();
  api.get('/health', (c) =>
    c.json<Health>({
      ok: true,
      name: 'signald',
      version: VERSION,
      mode: config.mode,
      uptimeMs: Date.now() - startedAt,
    }),
  );
  app.route('/api', api);

  // 4. The UI. Keep this last: it answers every path the routes above don't.
  if (config.mode === 'dev') {
    app.all('*', (c) => {
      const url = new URL(c.req.url);
      return proxy(new URL(url.pathname + url.search, config.viteOrigin), {
        method: c.req.method,
        headers: withoutToken(c.req.header()),
        body: c.req.raw.body,
        duplex: 'half',
      } as RequestInit).catch(() =>
        c.text(`The Vite dev server at ${config.viteOrigin} isn't answering yet.`, 502),
      );
    });
  } else {
    const indexHtml = join(config.webDist, 'index.html');
    app.use('*', serveStatic({ root: config.webDist }));
    // Client-side routes such as /kitchen fall back to the app shell.
    app.get('*', (c) =>
      existsSync(indexHtml)
        ? c.html(readFileSync(indexHtml, 'utf8'))
        : c.text('The UI has not been built. Run `pnpm start` or `pnpm dev`.', 503),
    );
  }

  return app;
}
