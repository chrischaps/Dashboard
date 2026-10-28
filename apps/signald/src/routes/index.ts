import type { Hono, MiddlewareHandler } from 'hono';
import type { Config } from '../config.js';
import type { IssueDetails } from '../collectors/github/issue.js';
import type { Store } from '../store/store.js';
import type { VaultQuery } from '../vault/query.js';
import { issueRoutes } from './issue.js';
import { threadRoutes } from './threads.js';
import { vaultRoutes } from './vault.js';
import { worktreeRoutes } from './worktrees.js';

/**
 * The daemon's JSON routes, one module per feature, all mounted under `/api` by `createApp`
 * (#18). This list is the seam: a ticket that adds routes writes its own module and its own
 * line here, and never edits another ticket's module or `app.ts`. In M2 two tickets both
 * added routes at the same line of app.ts and collided; this is so that can't happen again.
 *
 * A module gets the `/api` router and `RouteDeps`. Middleware already ran: Host/Origin on
 * everything, the token on everything that isn't a GET. A GET that reads anything private
 * (GitHub through the user's sign-in, the Vault's text) adds `deps.requireToken` itself.
 */
export interface RouteDeps {
  config: Config;
  store: Store;
  /** `requireToken(config.token)`, for GETs that read something private. */
  requireToken: MiddlewareHandler;
  /** Issue focus (#17): one issue in full. */
  issues: IssueDetails;
  /** Worktrees (#16): the disk worker, behind POST /api/worktrees/sizes. */
  sizes?: { requestSizes(projectId: string): number };
  /** The Vault index (#18), read-only. Always present; empty until the collector fills it. */
  vault: VaultQuery;
}

export type RouteModule = (api: Hono, deps: RouteDeps) => void;

export const ROUTES: RouteModule[] = [
  /** #17: GET /api/issue/:owner/:repo/:n, one issue's body and comment count. */
  issueRoutes,
  /** #16: POST /api/worktrees/sizes, queue a project's worktree sizes. */
  worktreeRoutes,
  /** #19 fills: GET /api/issue-notes/:owner/:repo/:n, the Vault threads for one issue. */
  threadRoutes,
  /** #20 fills: GET /api/vault/note (one note's body, for the preview) and /api/vault/search. */
  vaultRoutes,
];
