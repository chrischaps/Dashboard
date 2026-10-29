import type { RouteModule } from './index.js';

/**
 * #26 fills: skill runs with structured results (DESIGN.md §8). Planned: `POST /api/skills/run`
 * with a skill id and its inputs: `claude -p "/<skill> <args>" --output-format json
 * --json-schema <schema>` through `deps.actions.claude` (`slashPrompt`, `parseClaudeJson` in
 * actions/claude.ts), recorded with `deps.actions.runs` (kind `skill`, `skillId`), the parsed
 * result in `run.result`. Empty until then.
 */
export const skillRunRoutes: RouteModule = () => {};
