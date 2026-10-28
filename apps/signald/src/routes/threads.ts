import { issueThreads, issueTitle } from '../vault/threads.js';
import type { RouteModule } from './index.js';

/**
 * Vault threads (#19, finishing #17's): `GET /api/issue-notes/:owner/:repo/:n`, the notes that
 * link to one issue, direct then keyword (`IssueThreads`). Behind the token: note titles are
 * private. The keyword search uses the issue's title as the store has it; `?title=` stands in
 * when the store doesn't know the issue yet.
 */
export const threadRoutes: RouteModule = (api, { store, vault, requireToken }) => {
  api.get('/issue-notes/:owner/:repo/:n{[0-9]+}', requireToken, (c) => {
    const { owner, repo, n } = c.req.param();
    const projectId = `${owner}/${repo}`;
    const title = issueTitle(store.db, projectId, Number(n)) ?? c.req.query('title') ?? null;
    return c.json(issueThreads(store.db, vault, { projectId, n: Number(n), title }));
  });
};
