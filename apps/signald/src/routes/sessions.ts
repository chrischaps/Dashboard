import type { RouteModule } from './index.js';

/**
 * #23 fills: session control (DESIGN.md §8). Planned: `POST /api/sessions/:id/attach` (Windows
 * Terminal running `claude attach <id>`), `/stop` and `/remove` (`claude stop`, `claude rm`),
 * each through `deps.actions.claude` and recorded as a run of kind `action`. Empty until then.
 */
export const sessionRoutes: RouteModule = () => {};
