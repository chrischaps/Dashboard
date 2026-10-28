import type { RouteModule } from './index.js';

/**
 * Issue focus (#17): the body and comment count of one issue, fetched when it's focused.
 * A read, but of the user's GitHub through their own sign-in, so it needs the token too.
 */
export const issueRoutes: RouteModule = (api, { issues, requireToken }) => {
  api.get('/issue/:owner/:repo/:n{[0-9]+}', requireToken, async (c) => {
    const { owner, repo, n } = c.req.param();
    const found = await issues.get(`${owner}/${repo}`, Number(n));
    return found.ok ? c.json(found.detail) : c.json({ error: found.error }, found.status);
  });
};
