import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { proxy } from 'hono/proxy';
import type { Health } from '@signal/shared';
import type { Config } from './config.js';
import { eventsRoute, type EventsOptions } from './events.js';
import { Store } from './store/store.js';
import { issueDetails, type IssueDetails } from './collectors/github/issue.js';
import { guardHostAndOrigin, requireToken, requireTokenToAct, withoutToken } from './security.js';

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
export interface Services {
  /** Defaults to an empty in-memory store, which is what tests want; main.ts opens the real one. */
  store?: Store;
  events?: EventsOptions;
  /** Issue focus (#17): one issue in full. Defaults to asking `gh` about the store's projects. */
  issues?: IssueDetails;
  // Worktrees (#16): the disk worker, behind POST /api/worktrees/sizes.
  sizes?: { requestSizes(projectId: string): number };
}

export function createApp(config: Config, services: Services = {}): Hono {
  const store = services.store ?? Store.open({ path: ':memory:' });
  const app = new Hono();
  const startedAt = Date.now();

  // 1. Middleware: Host/Origin on everything, the token on everything that acts (#2).
  //    Streams of state add it themselves: app.get('/events', requireToken(config.token), …).
  app.use('*', guardHostAndOrigin([`127.0.0.1:${config.port}`, `localhost:${config.port}`]));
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
  // Issue focus (#17): the body and comment count of one issue, fetched when it's focused.
  // A read, but of the user's GitHub through their own sign-in, so it needs the token too.
  const issues = services.issues ?? issueDetails({ snapshot: () => store.snapshot() });
  api.get('/issue/:owner/:repo/:n{[0-9]+}', requireToken(config.token), async (c) => {
    const { owner, repo, n } = c.req.param();
    const found = await issues.get(`${owner}/${repo}`, Number(n));
    return found.ok ? c.json(found.detail) : c.json({ error: found.error }, found.status);
  });
  // Worktrees (#16): the Worktrees tab asks for its project's sizes when it opens. A POST, so
  // it needs the token; the sizes arrive over /events as the walks finish.
  api.post('/worktrees/sizes', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { projectId?: unknown } | null;
    if (typeof body?.projectId !== 'string') return c.json({ error: 'projectId is required' }, 400);
    const queued = services.sizes?.requestSizes(body.projectId) ?? 0;
    return c.json({ queued }, 202);
  });
  app.route('/api', api);

  // 3. Live updates: a snapshot, then patches.
  app.use('/events', requireToken(config.token));
  app.route('/events', eventsRoute(store, services.events));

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
