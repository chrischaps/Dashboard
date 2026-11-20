// --- M4: skills and runs (#24) ------------------------------------------------------------
//
// What the skills registry knows (DESIGN.md §8) and the `run` rows every M4 action writes.
// Skills ride the snapshot (`state.skills`), kept fresh by `skills.synced`; runs ride it too
// (`state.runs`: every live run and the newest RUN_WINDOW that have ended, #290), kept fresh
// by `run.updated`.

/** Where a SKILL.md was found. */
export type SkillSource =
  /** `~/.claude/skills/<name>/SKILL.md`: everywhere. */
  | 'global'
  /** `<project>/.claude/skills/<name>/SKILL.md`: that project only. */
  | 'repo'
  /** `skills/<name>/SKILL.md` inside an enabled plugin: everywhere, named `plugin:name`. */
  | 'plugin';

/** Where a skill with a `dashboard:` block asks to be offered. */
export type SkillScope = 'global' | 'project' | 'issue';

/** One typed input, rendered as a field of the launch form (#22). */
export interface SkillInput {
  name: string;
  label: string;
  type: SkillInputType;
  required: boolean;
  default?: string | number | boolean;
  /** For `choice`. */
  options?: string[];
  /** For `text`: the most characters it takes (`TEXT_MAX_LENGTH` when not given). */
  maxLength?: number;
  /** For `images`: how many it takes (`IMAGES_MAX` when not given). */
  max?: number;
  /** For `images`: the most bytes each may be, at most `IMAGE_MAX_BYTES` (the default). */
  maxBytes?: number;
  /**
   * Left out of the generic inputs form: a value a panel sends, never typed (request-work's
   * `previous` and `note`, which "Ask again" fills, #108).
   */
  hidden?: boolean;
}

/**
 * `string` is one line; `text` is paragraphs, a textarea that grows (#104); `images` is zero or
 * more pictures, uploaded first through `POST /api/uploads` and sent as their upload ids.
 */
export type SkillInputType =
  'string' | 'number' | 'boolean' | 'issue' | 'choice' | 'text' | 'images';

/** What an input's value can be in a `SkillRunRequest`: `images` sends a list of upload ids. */
export type SkillInputValue = string | number | boolean | string[];

/**
 * A skill's `dashboard:` frontmatter block (DESIGN.md §8), checked and filled with defaults.
 * Skills without one still appear in the docks and the command bar, and run as plain sessions.
 */
export interface SkillDashboard {
  label: string;
  scope: SkillScope;
  /** A short generic word (`broom`); the dock maps it to a glyph. */
  icon: string | null;
  inputs: SkillInput[];
  /** `json`: the skill prints one JSON object matching `schema`, and #26 renders it. */
  result: 'json' | 'session';
  /** The schema file, resolved to an absolute path; null when none is given or found. */
  schema: string | null;
  /**
   * `json` only (#120): the skill writes its answer to a file the daemon chose, passed as
   * `result-file=<path>`, and answers claude in a sentence. For a large answer (a sweep plan
   * is about 190 KB), which claude would otherwise spend minutes reading back.
   */
  resultFile?: boolean;
}

export interface Skill {
  /** `global:sweep`, `repo:<projectId>:next-issue`, `plugin:<plugin>:<skill>`. */
  id: string;
  /** What follows the slash: `sweep`, `next-issue`, `engineering:debug`. */
  name: string;
  source: SkillSource;
  /** A repo skill's project; null otherwise. */
  projectId: string | null;
  /** The SKILL.md, absolute, with `/`. */
  path: string;
  description: string | null;
  /** Null when the skill has no `dashboard:` block. */
  dashboard: SkillDashboard | null;
  /** What was wrong with its frontmatter, if anything; the skill is still listed. */
  problem?: string;
}

/** What the slash command looks like: `/sweep`, `/engineering:debug`. */
export const skillCommand = (skill: Pick<Skill, 'name'>): string => `/${skill.name}`;

/** The label a button shows: the dashboard label, else the name. */
export const skillLabel = (skill: Skill): string => skill.dashboard?.label ?? skill.name;

/**
 * The skills a dock offers, buttons with a `dashboard:` block first, then by label.
 *   Field (`projectId` null): global and plugin skills, except those scoped to a project or
 *     an issue, which need one to act on.
 *   A project: global and plugin skills, plus that project's own repo skills.
 * A repo skill never leaves its project.
 */
export function dockedSkills(skills: Record<string, Skill>, projectId: string | null): Skill[] {
  return Object.values(skills)
    .filter((s) => {
      if (s.source === 'repo') return projectId !== null && s.projectId === projectId;
      if (projectId === null) return !s.dashboard || s.dashboard.scope === 'global';
      return true;
    })
    .sort(
      (a, b) =>
        Number(!a.dashboard) - Number(!b.dashboard) ||
        Number(a.source === 'plugin') - Number(b.source === 'plugin') ||
        skillLabel(a).localeCompare(skillLabel(b)),
    );
}

// --- Runs --------------------------------------------------------------------------------

/** DESIGN.md §7: an agent launch, a skill run, or a one-shot action (attach, stop, rm). */
export type RunKind = 'agent' | 'skill' | 'action';

/**
 * `blocked` (#165): a sub-issue of an epic run, waiting for what it depends on to merge. It is
 * live (it will start by itself) but holds no slot; a merge moves it to `queued`.
 * `paused` (#153): a session Chris paused to free its slot. Its session is stopped, its run is
 * live and holds no slot; a resume puts it back in the queue (or starts it at once).
 */
export type RunStatus = 'blocked' | 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'stopped';

/** Where a run's session works (#21 measures each; #22 offers them). */
export type RunTarget = 'worktree' | 'checkout' | 'laptop' | 'cloud';

export interface Run {
  id: string;
  kind: RunKind;
  /** The argv it was started with, minus the binary, as stored in `args_json`. */
  args: string[];
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  /** The Claude session it started, once known. */
  sessionId: string | null;
  /** A skill run's parsed JSON result (#26 renders it); a failed run's `{ error }`. */
  result: unknown;
  // Migration 6 (#24)
  target: RunTarget | null;
  /** A cloud session's page, a PR: something to open. */
  url: string | null;
  projectId: string | null;
  issueN: number | null;
  /** `Skill.id`, for a skill run or an agent launched with a skill. */
  skillId: string | null;
  /**
   * #308: set only on the wire, when an ended run's result was too big to carry
   * (`RESULT_INLINE_BYTES`). `result` is then null, and `runResultPath(id)` has the whole of it.
   */
  resultOmitted?: true;
  /** With `resultOmitted`: the size of the result left behind, as JSON. */
  resultBytes?: number;
}

/**
 * #308: the biggest result an ended run carries in the snapshot and its patches. A Sweep plan
 * was 280–750 KB and one was a third of msi's 2.28 MB snapshot; everything else measured under
 * 55 KB, cleanup-on-close the largest (the Disk notice adds those up, so they stay).
 */
export const RESULT_INLINE_BYTES = 64 * 1024;

/** Where a run's whole result is read (token required): `{ result }`, 404 for no such run. */
export const runResultPath = (id: string): string => `/api/runs/${encodeURIComponent(id)}/result`;

/** `GET runResultPath(id)`'s answer. */
export interface RunResultAnswer {
  id: string;
  result: unknown;
}

/**
 * How many ended runs the snapshot carries and the UI keeps, newest first. Live runs ride on top
 * of it, however old (#290): an epic's blocked runs can wait a day while a hundred others start.
 */
export const RUN_WINDOW = 100;

/** The statuses of a run that hasn't ended. */
export const LIVE_RUN_STATUSES = ['blocked', 'queued', 'running', 'paused'] as const;

export const isRunLive = (run: Pick<Run, 'status'>): boolean =>
  (LIVE_RUN_STATUSES as readonly string[]).includes(run.status);

/**
 * Every live run, and the newest `RUN_WINDOW` of the rest (#290): what the store's snapshot
 * carries and the client keeps. Returns `runs` itself when there's nothing to trim.
 */
export function windowRuns(runs: Record<string, Run>): Record<string, Run> {
  const all = Object.values(runs);
  const ended = all.filter((r) => !isRunLive(r));
  if (ended.length <= RUN_WINDOW) return runs;
  ended.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id));
  const kept = new Set(ended.slice(0, RUN_WINDOW));
  return Object.fromEntries(all.filter((r) => isRunLive(r) || kept.has(r)).map((r) => [r.id, r]));
}

// --- The dock's peek ---------------------------------------------------------------------

/** One skill and its SKILL.md after the frontmatter, from `GET /api/skills/doc?id=`. */
export interface SkillDoc {
  skill: Skill;
  /** Markdown, exactly as written; render it, never inject it. */
  body: string;
}

/** Where the UI asks for a `SkillDoc` (token required). */
export const skillDocPath = (id: string): string => `/api/skills/doc?id=${encodeURIComponent(id)}`;
