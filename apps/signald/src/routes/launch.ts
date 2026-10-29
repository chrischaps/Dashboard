import type { LaunchAnswer, LaunchTargetInfo } from '@signal/shared';
import { checkBody, finishEndedRuns, launcher, type LauncherDeps } from '../actions/launch.js';
import { parseAgents, toSession } from '../collectors/sessions.js';
import { loadRegistryConfig } from '../registry/config.js';
import type { RouteModule } from './index.js';

/**
 * Launching agents (#22, DESIGN.md §8). The logic and what claude prints are in
 * `actions/launch.ts`; this is the HTTP side.
 *
 *   GET  /api/launch/targets   `LaunchTargetInfo[]`: where a session can run, only what #21
 *                              marked as working (the laptop once `config.local.json` names it).
 *   POST /api/launch           `LaunchBody` → `LaunchAnswer`: one `run` per session, answered
 *                              once each `claude` has said yes or no. A refusal comes back with
 *                              claude's own words (200, `ok: false` on that outcome); a bad body
 *                              is a 400. The session id arrives on the run a moment later.
 *
 * Both need the token (POSTs always do; the GET names this machine's SSH host).
 */
export const launchRoutesWith =
  (overrides: Partial<LauncherDeps> = {}): RouteModule =>
  (api, { config, store, requireToken, actions, issues }) => {
    const launch = launcher({
      claude: actions.claude,
      issues,
      runs: actions.runs,
      snapshot: () => store.snapshot(),
      laptop: () => loadRegistryConfig(config.home, config.sharedConfigPath).config.laptop,
      // The session's first row comes from the same reading of `claude agents` the sessions
      // collector would make; the collector carries on from it (memory, status) as usual.
      onListed: (agentsJson, sessionId) => {
        const state = store.snapshot();
        if (state.sessions[sessionId]) return;
        const row = parseAgents(agentsJson)?.find((r) => r.sessionId === sessionId);
        if (row)
          store.publish({
            kind: 'session.status',
            session: toSession(row, state, undefined, undefined, new Date()),
          });
      },
      ...overrides,
    });

    // A launched session that ends (stop, rm) finishes its run. Subscribed on the first launch,
    // so a daemon that never launches holds no subscription.
    let following = false;
    const follow = () => {
      if (following) return;
      following = true;
      store.subscribe(({ event }) => {
        if (event.kind === 'session.ended')
          finishEndedRuns(store.snapshot(), event.sessionId, actions.runs);
      });
    };

    api.get('/launch/targets', requireToken, (c) => c.json<LaunchTargetInfo[]>(launch.targets()));

    api.post('/launch', async (c) => {
      const input: unknown = await c.req.json().catch(() => null);
      const checked = checkBody(
        input,
        store.snapshot(),
        launch.targets().map((t) => t.target),
      );
      if (!checked.ok) return c.json({ error: checked.error }, 400);
      follow();
      return c.json<LaunchAnswer>(await launch.launch(checked.body));
    });
  };

export const launchRoutes: RouteModule = launchRoutesWith();
