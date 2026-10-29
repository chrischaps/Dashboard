import type { RouteModule } from './index.js';

/**
 * PR focus (#79): one pull request in full (body, checks, diff, conversation), fetched when the
 * pane opens. A read, but of the user's GitHub through their own sign-in, so it needs the token.
 */
export const pullRoutes: RouteModule = (api, { pulls, requireToken }) => {
  api.get('/pull/:owner/:repo/:n{[0-9]+}', requireToken, async (c) => {
    const { owner, repo, n } = c.req.param();
    const found = await pulls.get(`${owner}/${repo}`, Number(n));
    return found.ok ? c.json(found.detail) : c.json({ error: found.error }, found.status);
  });
};
