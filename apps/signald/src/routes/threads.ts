import type { RouteModule } from './index.js';

/**
 * #19's slot (Vault backlinks; it also finishes #17's Vault threads). Nothing is mounted yet.
 *
 * The plan this file was left for: `GET /api/issue-notes/:owner/:repo/:n`, behind
 * `deps.requireToken` (note titles and snippets are private), answering with the issue's
 * direct threads, then its keyword threads, in the shape of `IssueThread` in
 * `apps/web/src/routes/project/focus/threads.ts`. The raw material is
 * `deps.vault.mentionsOf(n)` and `deps.vault.search(...)`; the linking logic belongs in
 * `src/vault/threads.ts`. If the threads end up in the snapshot instead (as threads.ts on the
 * web side suggests), this route can stay empty.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- #19 fills it
export const threadRoutes: RouteModule = (api, deps) => {};
