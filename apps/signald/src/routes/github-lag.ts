import { GITHUB_LAG_PATH } from '@signal/shared';
import type { RouteModule } from './index.js';

/**
 * `GET /api/github/lag` (#275): how far Signal trails GitHub over the last hour and day, p50,
 * p90 and max per source, against spike #267's targets. Token-guarded: it says which repos
 * changed and when.
 */
export const githubLagRoutes: RouteModule = (api, { store, requireToken }) => {
  api.get(GITHUB_LAG_PATH.replace(/^\/api/, ''), requireToken, (c) => c.json(store.githubLag()));
};
