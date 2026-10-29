// --- M4: skill runs with a JSON result (#26) ----------------------------------------------
//
// A skill whose `dashboard.result` is `json` runs as one `claude -p … --output-format json
// --json-schema <schema>` (DESIGN.md §8), and its answer lands in `run.result`, where a panel
// registered for that skill draws it. The run rides `state.runs` like every other run.

import type { Run, SkillInputValue } from './actions.ts';

/** Where the UI asks for a skill run (token required). */
export const SKILL_RUN_PATH = '/api/skills/run';

/** Body of `POST /api/skills/run`. */
export interface SkillRunRequest {
  /** `Skill.id`: `global:sweep`, `repo:<projectId>:<name>`. Its `dashboard.result` is `json`. */
  skillId: string;
  /** The project to run in (its checkout is the cwd); a repo skill's own project if omitted. */
  projectId?: string | null;
  /** By `SkillInput.name`; checked against the skill's inputs. An `images` input is upload ids. */
  inputs?: Record<string, SkillInputValue>;
  /** `--model`, e.g. `haiku`. Claude's default when omitted. */
  model?: string;
}

/** Response of `POST /api/skills/run`: 202 and the run, `running`. Its end comes as `run.updated`. */
export interface SkillRunStarted {
  run: Run;
  /** True, with a 200, when the skill was already running in that project: this is that run (#98). */
  resumed?: boolean;
}

/**
 * A finished run's `result` when the skill answered but the answer broke its schema: the run is
 * `failed`, and the panel host shows why next to what came back. Any other failed run carries
 * `{ error }` alone.
 */
export interface SkillRunInvalid {
  error: string;
  /** One line each: `$.lines: has 2 items, fewer than 3`. */
  problems: string[];
  /** What the skill printed, parsed. */
  value: unknown;
}

export function isSkillRunInvalid(result: unknown): result is SkillRunInvalid {
  return (
    typeof result === 'object' &&
    result !== null &&
    Array.isArray((result as SkillRunInvalid).problems) &&
    'value' in result
  );
}

/** One tool call `claude -p` denied: nobody was there to approve it (#90). */
export interface SkillRunDenial {
  /** `Bash`, `PowerShell`, `Write`… */
  tool: string;
  /** What it tried: the command, the path, or the input as JSON. */
  input: string;
}

/**
 * A finished run's `result` when claude denied a tool the skill asked for (#90): the run is
 * `failed` whatever the skill went on to answer, since an answer built without its tools (an
 * empty plan, say) reads as "all clear". The grant belongs in the skill's `allowed-tools`.
 */
export interface SkillRunDenied {
  error: string;
  denials: SkillRunDenial[];
  /** What the skill said, as text, when it said anything. */
  said: string | null;
}

export function isSkillRunDenied(result: unknown): result is SkillRunDenied {
  return (
    typeof result === 'object' &&
    result !== null &&
    Array.isArray((result as SkillRunDenied).denials)
  );
}

/** A failed run's reason, if its result says one. */
export function runError(run: Pick<Run, 'status' | 'result'>): string | null {
  if (run.status !== 'failed') return null;
  const r = run.result as { error?: unknown } | null;
  return typeof r?.error === 'string' ? r.error : 'the run failed';
}
