import type { RouteModule } from './index.js';

/**
 * A run's whole result (#308). The snapshot and its patches leave an ended run's result behind
 * when it's over `RESULT_INLINE_BYTES` (`store/wire.ts`); its panel reads it here when it opens.
 *
 *   GET /api/runs/:id/result   `RunResultAnswer`, `{ id, result }`; 404 for no such run. The
 *                              stored JSON goes out as it is, without parsing it again. Token
 *                              required: a Sweep plan names every worktree and session.
 */
export const runRoutes: RouteModule = (api, { store, requireToken }) => {
  api.get('/runs/:id/result', requireToken, (c) => {
    const id = c.req.param('id');
    const json = store.runResultJson(id);
    if (json === undefined) return c.json({ error: 'no such run' }, 404);
    c.header('content-type', 'application/json; charset=utf-8');
    c.header('cache-control', 'no-store');
    return c.body(`{"id":${JSON.stringify(id)},"result":${json ?? 'null'}}`);
  });
};
