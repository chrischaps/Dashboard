import type { Run, RunTarget } from './actions.ts';

// --- Launch (#22): the form's request and the daemon's answer ------------------------------
//
// `POST /api/launch` (token required) starts one `claude --bg` per issue, or one for them all,
// and answers once each `claude` has said yes or no. Each launch is a `run` row; its session
// id arrives on that row (`run.updated`) a moment later, when `claude agents` lists it.

/** The model aliases claude takes (#21: `--model` also takes a full id). */
export const LAUNCH_MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const;
export type LaunchModel = (typeof LAUNCH_MODELS)[number];

/**
 * claude's `--permission-mode`s worth offering. `plan` is left out: it picks its own model
 * (#21 saw haiku + plan run on sonnet), and `manual` blocks on the first tool.
 */
export const LAUNCH_MODES = ['auto', 'acceptEdits', 'dontAsk'] as const;
export type LaunchMode = (typeof LAUNCH_MODES)[number];

export interface LaunchBody {
  projectId: string;
  /** Issue numbers in pick order; empty for a skill run with no issue. */
  issues: number[];
  /** `Skill.id`; the prompt then starts `/<name>`. */
  skillId: string | null;
  brief: string;
  model: LaunchModel;
  mode: LaunchMode;
  target: RunTarget;
  /** One session per issue (the default), or one session for the lot. */
  perIssue: boolean;
  /** Ask the agent for a Vault note and a presentation when it's done (Chris's CLAUDE.md). */
  present: boolean;
}

/** One `claude` the launch started, or tried to. */
export interface LaunchOutcome {
  run: Run;
  /** The session's name, `#557 Grass caps the faucet`. */
  name: string;
  ok: boolean;
  /** claude's refusal, exactly as it said it (stderr, else stdout): never rewritten. */
  error: string | null;
  /** Started, but short of what it needs: a cloud session with no GitHub App on the repo. */
  warning?: string | null;
  /**
   * Waiting for a slot (#132): this machine's `agentBudget` is full, so the run is `queued` and
   * nothing was spawned. `position` is 1 for the next to start. It starts by itself when a
   * session ends or goes idle; the run then moves to `running` like any launch.
   */
  queued?: { position: number } | null;
}

/** "1st", "2nd", "3rd", "11th": a queue position as Signal says it. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

export interface LaunchAnswer {
  outcomes: LaunchOutcome[];
}

/** A place a session can run, as `GET /api/launch/targets` offers it. */
export interface LaunchTargetInfo {
  target: RunTarget;
  label: string;
  /** One line on what happens there, and its caveat. */
  note: string;
}

export const LAUNCH_PATH = '/api/launch';
export const LAUNCH_TARGETS_PATH = '/api/launch/targets';

/**
 * A launched session's name, which the form previews and signald passes as `-n`. It keeps the
 * `#N` convention (DESIGN.md §8): the Board and the claims tie a session to its issue by it.
 */
export function sessionName(
  issues: readonly number[],
  titles: ReadonlyMap<number, string>,
  skillName: string | null,
): string {
  const tags = issues.map((n) => `#${n}`).join(' ');
  const title = issues.length > 0 ? titles.get(issues[0]!) : undefined;
  const what = title ?? (skillName ? `/${skillName}` : 'agent');
  const name = tags ? `${tags} ${what}` : what;
  return name.length > 80 ? `${name.slice(0, 79)}…` : name;
}

/** The sessions a launch makes: one per issue, or one for them all (a skill alone is one). */
export const sessionGroups = (issues: readonly number[], perIssue: boolean): number[][] =>
  issues.length === 0 ? [[]] : perIssue ? issues.map((n) => [n]) : [[...issues]];
