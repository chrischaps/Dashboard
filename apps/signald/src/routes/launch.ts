import type { RouteModule } from './index.js';

/**
 * #22 fills: launching agents (DESIGN.md §8). Planned: `POST /api/launch` with the issues, the
 * skill, the brief, the model and the target, one `claude --bg` per issue through
 * `deps.actions.claude`, each recorded with `deps.actions.runs.create({ kind: 'agent', … })`.
 * Empty until then.
 */
export const launchRoutes: RouteModule = () => {};
