import type { RouteModule } from './index.js';

/**
 * Worktrees (#16): the Worktrees tab asks for its project's sizes when it opens. A POST, so
 * it needs the token; the sizes arrive over /events as the walks finish.
 */
export const worktreeRoutes: RouteModule = (api, { sizes }) => {
  api.post('/worktrees/sizes', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { projectId?: unknown } | null;
    if (typeof body?.projectId !== 'string') return c.json({ error: 'projectId is required' }, 400);
    const queued = sizes?.requestSizes(body.projectId) ?? 0;
    return c.json({ queued }, 202);
  });
};
