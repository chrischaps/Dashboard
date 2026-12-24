import { isRunLive, type Run, type RunTarget, type Skill } from './actions.ts';
import {
  branchIssue,
  issueKey,
  type Issue,
  type PullRequest,
  type Session,
  type SessionStatus,
} from './model.ts';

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
  /** Ask the agent for a Vault note and a presentation when it's done, whichever are kept here. */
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
  /**
   * Waiting on what it depends on (#165): a sub-issue of an epic run, `blocked`, holding no slot
   * and spawning nothing until a merge closes the last of `blockedBy`.
   */
  blocked?: { blockedBy: number[]; elsewhere?: string[] } | null;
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

// --- The budget and the queue (#132, #133) --------------------------------------------------
//
// signald decides with these (`actions/launch.ts`); the Field, the launch form, the Board and PR
// focus draw the same numbers from the snapshot, so what they show is what signald counts.

/**
 * What holds one of this machine's slots (DESIGN.md §8, "The agent budget"):
 *
 * - a session `claude agents` lists as working or waiting (on a permission, on Chris), whoever
 *   started it: Signal, a terminal or the desktop app. Idle, done and failed sessions free it;
 * - a launch Signal has started (or is starting) whose session isn't listed yet. `link()` can
 *   take 10 s to find it, and counting from spawn is what stops two launches in that gap from
 *   both taking the last slot. One that never links stops counting after LINK_GRACE_MS, so a
 *   lost link can't hold a slot for ever.
 *
 * Cloud and laptop sessions run elsewhere, so they neither count nor wait.
 */
const HOLDS_SLOT: ReadonlySet<SessionStatus> = new Set(['working', 'waiting']);
export const LINK_GRACE_MS = 120_000;

/** Runs that spawn here: `--bg` in a worktree or the checkout. */
export const runsHere = (target: RunTarget | null): boolean =>
  target === 'worktree' || target === 'checkout';

/** A queued launch's place: when it joined, and what it needs to start without its request. */
export interface QueuedPlace {
  /**
   * The order key: epoch ms, strictly increasing within a signald, so the order is never a tie.
   * A reorder (#150) swaps keys between runs, so after one it is a place, not a time.
   */
  at: number;
  /** When it joined, once a reorder has moved its `at` (#150); `at` until then. */
  joined?: number;
  name: string;
  /** `Planned.cwd`, for #81's review fixer; null starts in the project's checkout. */
  cwd: string | null;
  /** `Planned.worktree`, the `--worktree` name (already in `args`). */
  worktree: string | null;
  /**
   * A paused session waiting to come back (#153): the drain resumes it with `claude --bg
   * --resume`, in its own worktree, rather than launching `args` afresh.
   */
  resume?: SessionPause;
}

/** The run's place in the queue, or null when it isn't waiting for a slot. */
export function queuedPlace(run: Run): QueuedPlace | null {
  if (run.kind !== 'agent' || run.status !== 'queued') return null;
  const r = run.result as { queued?: QueuedPlace } | null;
  return r && typeof r === 'object' && r.queued && typeof r.queued.at === 'number'
    ? r.queued
    : null;
}

/** When a queued launch joined the queue: its `at`, unless a reorder has moved it (#150). */
export const joinedAt = (place: QueuedPlace): number => place.joined ?? place.at;

/** The queue, next to start first. */
export const queueOf = (runs: readonly Run[]): Run[] =>
  runs
    .filter((r) => queuedPlace(r))
    .sort((a, b) => queuedPlace(a)!.at - queuedPlace(b)!.at || a.id.localeCompare(b.id));

/** What the budget counts against: the listed sessions and every live run. */
export interface Occupancy {
  sessions: readonly Session[];
  /** Every `queued` or `running` run, however old (`Store.liveRuns`). */
  runs: readonly Run[];
}

/**
 * How many slots are held now (HOLDS_SLOT's note says what holds one). A paused run (#153) holds
 * none, and nor does its session: straight after `claude stop` the row can still read working
 * for a poll or two (`docs/spikes/claude-pause.md` §1), and the slot is free from the pause.
 */
export function slotsUsed(o: Occupancy, now: number): number {
  const listed = new Set(o.sessions.map((s) => s.sessionId));
  const paused = new Set(o.runs.flatMap((r) => (pausedOf(r) ? [r.sessionId] : [])));
  let used = o.sessions.filter((s) => HOLDS_SLOT.has(s.status) && !paused.has(s.sessionId)).length;
  for (const r of o.runs) {
    if (r.kind !== 'agent' || !runsHere(r.target) || !isRunLive(r) || queuedPlace(r)) continue;
    if (r.status === 'blocked') continue; // waiting on a merge, not on a slot (#165)
    if (r.status === 'paused') continue; // stopped by a pause, until it's resumed (#153)
    if (r.sessionId && listed.has(r.sessionId)) continue; // its session counts, by its status
    if (now - Date.parse(r.startedAt) < LINK_GRACE_MS) used++;
  }
  return used;
}

/** This machine's budget, as `GET /api/launch/budget` answers it and `POST` takes it (#133). */
export interface AgentBudget {
  /** `agentBudget` as the config has it; null is no limit. */
  budget: number | null;
  /** The file a change is written to: this machine's config.local.json. */
  path: string;
}

/** The slots and the queue, as the views draw them (#133). */
export interface Slots {
  /** null: no budget, so nothing anywhere says "slots". */
  budget: number | null;
  used: number;
  /** Next to start first; `position` is 1 for the next. */
  queue: { run: Run; place: QueuedPlace; position: number }[];
}

export function slotsOf(o: Occupancy, budget: number | null, now: number): Slots {
  return {
    budget,
    used: slotsUsed(o, now),
    queue: queueOf(o.runs).map((run, i) => ({ run, place: queuedPlace(run)!, position: i + 1 })),
  };
}

/** "queued, 2nd of 3", or "queued, next" alone: a queued launch's place, as every view says it. */
export const queuedText = (position: number, of: number): string =>
  of > 1 ? `queued, ${ordinal(position)} of ${of}` : 'queued, next';

export const LAUNCH_BUDGET_PATH = '/api/launch/budget';

/** Cancels a queued launch (token required): it ends `stopped`, and nothing is ever spawned. */
export const cancelQueuedPath = (runId: string): string =>
  `/api/launch/queue/${encodeURIComponent(runId)}/cancel`;

/**
 * Moves a queued launch to `position` in the queue (token required, `{ position }`, 1 for next):
 * 409 once a drain has taken it, 404 for no such launch (#150).
 */
export const reorderQueuedPath = (runId: string): string =>
  `/api/launch/queue/${encodeURIComponent(runId)}/move`;

/** Puts a queued launch back to the front, or one place earlier or later: where it should go. */
export type QueueMove = 'next' | 'up' | 'down';

/** The 1-based place a move asks signald for, from where the run is now; null for no move. */
export function moveTarget(move: QueueMove, position: number, of: number): number | null {
  const to = move === 'next' ? 1 : move === 'up' ? position - 1 : position + 1;
  return to < 1 || to > of || to === position ? null : to;
}

// --- Pausing a session (#153) ----------------------------------------------------------------
//
// On what #152 measured (`docs/spikes/claude-pause.md`): `claude stop` then `claude --bg --resume
// <uuid> "<prompt>"` brings back the same session, name, worktree and conversation. It's safe
// between turns (idle, or waiting on a permission), so a pause of a busy session waits for one:
// the run is marked `pausing` and the pause is made when the sessions collector next sees it
// idle or waiting. Nothing in `claude agents` tells a paused session from a finished one, so the
// run is marked `paused` before the stop, and it is what remembers the session.

/** What a paused run keeps (`result.pause`): enough to bring the session back. */
export interface SessionPause {
  /** The full uuid: `--resume` takes it, never one rebuilt from the 8-hex id (spike §5). */
  sessionId: string;
  /** The session's worktree, stored at pause time: a stopped row's `cwd` reverts (spike §1). */
  worktree: string | null;
  name: string;
  /** When it was paused, ISO. */
  at: string;
  /** Why the last resume didn't take (a copy started, claude refused), if it didn't. */
  error?: string;
}

/** The run's pause, or null when it isn't paused. */
export function pausedOf(run: Run): SessionPause | null {
  if (run.kind !== 'agent' || run.status !== 'paused') return null;
  const r = run.result as { pause?: SessionPause } | null;
  return r && typeof r === 'object' && r.pause && typeof r.pause.sessionId === 'string'
    ? r.pause
    : null;
}

/** A running run asked to pause while its session was busy: when it was asked, ISO. */
export function pausingOf(run: Run): string | null {
  if (run.kind !== 'agent' || run.status !== 'running') return null;
  const r = run.result as { pausing?: unknown } | null;
  return r && typeof r === 'object' && typeof r.pausing === 'string' ? r.pausing : null;
}

/** The paused runs, longest paused first. */
export const pausedRuns = (runs: readonly Run[]): Run[] =>
  runs
    .filter((r) => pausedOf(r))
    .sort((a, b) => pausedOf(a)!.at.localeCompare(pausedOf(b)!.at) || a.id.localeCompare(b.id));

/** What a resumed session is told: a resume with no prompt only wakes it (spike §1). */
export const RESUME_PROMPT = 'You were paused and resumed. Continue where you left off.';

/**
 * Pauses a session (token required, `{ now?: boolean }`): `{ run, pausing }`. A busy session is
 * marked `pausing` and paused at its next idle or waiting, unless `now` stops it mid-work.
 * 409 for a session that runs elsewhere or is already paused.
 */
export const pauseSessionPath = (sessionId: string): string =>
  `/api/sessions/${encodeURIComponent(sessionId)}/pause`;

/**
 * Where a resume puts a paused run: `now` starts it at once, past the budget if it's full;
 * `next` and `last` put it at the front or the back of the queue.
 */
export type ResumeWhen = 'now' | 'next' | 'last';

/** Resumes a paused run, or cancels a pending pause (token required, `{ when }`): `{ run }`. */
export const resumePausedPath = (runId: string): string =>
  `/api/launch/paused/${encodeURIComponent(runId)}/resume`;

// --- Running an epic (#165) ------------------------------------------------------------------
//
// Hand Signal an epic and it launches each sub-issue once what it depends on has merged. The
// ready ones go through the budget and the queue as any launch; the rest are runs `blocked` on
// their open blockers (`epicGraph`, #164), holding no slot. A `pr.merged` that closes a blocker
// moves what it freed to `queued`, and the drain starts it. When every sub-issue is closed, a
// last blocked run, the close-out, launches `/close-epic <n>` the same way (or says what it does,
// where the project has no close-epic skill). Every one of them starts from main as GitHub has
// it: a run released by a merge is cut from the merge. Signal never merges: only a merge Chris
// made releases anything.

/** The skill the close-out runs (`.claude/skills/close-epic`). */
export const CLOSE_EPIC_SKILL = 'close-epic';

/**
 * The close-epic skill a project's close-out can run: its own, or one installed for every
 * project. Null where neither is: the skill lives in Signal's own repo, so in any other project
 * `/close-epic` is an unknown command and the session does nothing (found closing out #163).
 * There the close-out is asked in words instead (`closeOutBrief`).
 */
export function closeOutSkill(
  skills: Readonly<Record<string, Skill>>,
  projectId: string,
): Skill | null {
  return (
    Object.values(skills).find(
      (s) => s.name === CLOSE_EPIC_SKILL && (s.source !== 'repo' || s.projectId === projectId),
    ) ?? null
  );
}

/** The close-out where there's no close-epic skill: what the skill does, said plainly. */
export const closeOutBrief = (defaultBranch?: string | null): string =>
  'It is an epic, and every sub-issue of it has closed, so close it out. Start from ' +
  `${defaultBranch ?? 'the default branch'} as GitHub has it now. Check each box of its own ` +
  "Done when against the real, running system, end to end, not by the sub-issues' tests. File " +
  'each box that fails as a new sub-issue of the epic, and leave it open. When every box holds, ' +
  'tick them, comment with the evidence for each, and close the epic. Merge nothing.';

/**
 * Where an epic run's work lands (#200), as the launch form says it after the branch's name.
 * Only a merge into the default branch closes an issue, so only that releases what waits on it:
 * a PR merged into another branch (a plan doc's `feature/x`) leaves its issue open and its
 * dependants waiting.
 */
export const epicBaseText = (defaultBranch?: string | null): string =>
  defaultBranch
    ? `the default branch. Each session is told to open its PR against ${defaultBranch}, since ` +
      'only a merge there closes a sub-issue and starts the ones that wait on it.'
    : "Signal hasn't read this repo's default branch from GitHub yet. Each session is told to " +
      'open its PR against it, since only a merge there closes a sub-issue and starts the ones ' +
      'that wait on it.';

/**
 * What each session of an epic run is told about its PR's base (#200), after its brief. It
 * overrides a plan or doc in the repo that names another branch, which is how FlintKart's #15
 * merged into `feature/glow-up` and left #6 open.
 */
export const epicBaseBrief = (epic: number, defaultBranch?: string | null): string => {
  const base = defaultBranch ?? "the repo's default branch";
  return (
    `This issue is a sub-issue of epic #${epic}. Open its pull request against ${base}, even ` +
    `where a plan or doc in the repo names another branch: only a merge into ${base} closes the ` +
    'issue, and the sub-issues waiting on it start from there. File anything you find to do ' +
    `later as a new issue that names epic #${epic} in its text, not as a sub-issue of it: ` +
    'You decide which follow-ups join the run (#291).'
  );
};

/** How the launch form names the close-out: `/close-epic 12`, or `a close-out of #12`. */
export const closeOutText = (epic: number, skill: Skill | null): string =>
  skill ? `/${CLOSE_EPIC_SKILL} ${epic}` : `a close-out of #${epic}`;

/** `POST` (token required): `EpicRunBody` → `LaunchAnswer`, one outcome per sub-issue to run. */
export const LAUNCH_EPIC_PATH = '/api/launch/epic';
/** `POST` (token required): `{ projectId, epic }` → `{ runs }`, every waiting run it stopped. */
export const CANCEL_EPIC_PATH = '/api/launch/epic/cancel';
/**
 * `POST` (token required): `{ projectId, epic, n }` → `{ outcome, lifted }` (#203). Starts a
 * sub-issue whose run failed or was stopped again, as a run of the same epic, and lifts the
 * pause it put on the runs behind it. 409 while #n has a live run, or once it's closed.
 */
export const RELAUNCH_EPIC_PATH = '/api/launch/epic/relaunch';

/**
 * `POST` (token required): `{ projectId, epic }` → `EpicRunAnswer` (#291). Adds the sub-issues
 * linked to an epic after its run launched: a run for each, blocked or queued by what it depends
 * on as at launch, and the close-out waits on them too. 409 once the close-out has started, or
 * when there's nothing new.
 */
export const EXTEND_EPIC_PATH = '/api/launch/epic/extend';

/** What a relaunch answers: the new run's outcome, and the blocked runs whose pause it lifted. */
export interface RelaunchAnswer {
  outcome: LaunchOutcome;
  lifted: Run[];
}

/**
 * `{ projectId, n }` → `{ run }` (#199): closes sub-issue `n`, whose PR merged off the default
 * branch and so never closed it, with a comment linking the PR. Only for an `n` a stall names.
 */
export const CLOSE_MERGED_PATH = '/api/launch/epic/close-merged';

/** What a launch takes, for an epic: its sub-issues are the issues, one session each. */
export type EpicRunBody = Omit<LaunchBody, 'issues' | 'perIssue'> & { epic: number };

/**
 * An outcome per open sub-issue it ran (started, queued or blocked) and one for the close-out,
 * last. `alreadyRunning`: open sub-issues that had a live run already, left to it.
 */
export interface EpicRunAnswer extends LaunchAnswer {
  alreadyRunning: number[];
}

/**
 * A blocked run's `result`: the epic it belongs to, what it waits on, and what it needs to start
 * with no request in memory (as a queued launch keeps its place). Once released, the run keeps
 * `epic` in its `result` through the queue and its start, so the epic's runs stay findable.
 */
export interface EpicHold {
  epic: number;
  /** The open blockers in this repo, as numbers. */
  blockedBy: number[];
  /** Open blockers in other repos, `owner/repo#n`. They count as open until seen closed. */
  elsewhere?: string[];
  /** The close-out: blocked by every open sub-issue in the run, it runs `/close-epic <epic>`. */
  closeOut?: boolean;
  /**
   * The close-out's: the sub-issues this run covers (#291), those open at launch and those added
   * since. The close-out waits on these alone, so a follow-up linked to the epic mid-run is
   * shown as not in the run until Chris adds it. Close-outs stored before #291 have none, and
   * their members are read from the epic's runs (`epicMembers`).
   */
  members?: number[];
  /**
   * The close-out's: how the run was launched (#291), so a sub-issue added later is launched the
   * same way. Model, mode and the target are in the runs' own args; these aren't.
   */
  launch?: EpicLaunchSettings;
  /**
   * Everything it depends on that holds it back, one entry per sub-issue, so this branch of the
   * graph waits on Chris: a run that failed or was stopped, or a PR merged off the default branch
   * (#199). Every one is kept (#202), not only the first. It stays blocked, and still starts by
   * itself if its blockers close after all. Runs stored before #202 hold one object here;
   * `epicHold` reads that as a list of one, so the next write stores the list.
   */
  paused?: EpicPause[];
  /**
   * A dependency cycle among open sub-issues that it's in, or behind (#288), as `cycleHolding`
   * finds it, lowest first: none of them can ever start by themselves, so it never would either,
   * and Chris breaks the cycle on GitHub. Gone once nothing open goes round any more.
   */
  stalled?: number[];
  name: string;
  cwd: string | null;
  worktree: string | null;
}

/** What an epic run was launched with, kept on its close-out (#291). */
export type EpicLaunchSettings = Pick<
  LaunchBody,
  'skillId' | 'brief' | 'model' | 'mode' | 'present'
>;

/**
 * The sub-issues an epic run covers (#291): what its blocked close-out names as members, or,
 * for a close-out stored before #291 or one already released, every sub-issue a run of the epic
 * was made for. The close-out waits on these and no others.
 */
export function epicMembers(runs: Iterable<Run>, projectId: string, epic: number): Set<number> {
  const found = new Set<number>();
  for (const r of runs) {
    if (r.projectId !== projectId || epicOf(r) !== epic) continue;
    const hold = epicHold(r);
    if (hold?.closeOut && hold.members) return new Set(hold.members);
    if (r.issueN !== null && r.issueN !== epic) found.add(r.issueN);
  }
  return found;
}

/**
 * What holds a branch of an epic run back until Chris answers it. `by`'s run failed or was
 * stopped (#165); or `by`'s PR `pr` merged into `base`, not the default branch, so GitHub never
 * closed `by` and the runs behind it would start from a default that hasn't got the work (#199).
 */
export type EpicPause =
  | { by: number; status: 'failed' | 'stopped'; at: string }
  | { by: number; status: 'merged'; at: string; pr: number; base: string; defaultRef: string };

export type MergedPause = Extract<EpicPause, { status: 'merged' }>;

/** "#15 merged into feature/glow-up, not master": why a merged sub-issue still holds its branch. */
export const mergedText = (p: Pick<MergedPause, 'pr' | 'base' | 'defaultRef'>): string =>
  `#${p.pr} merged into ${p.base}, not ${p.defaultRef}`;

/** What Signal says on the issue when Chris closes it from the stall. */
export const closeMergedComment = (p: Pick<MergedPause, 'pr' | 'base' | 'defaultRef'>): string =>
  `Closed from Signal's epic run. Its work merged in #${p.pr} into \`${p.base}\`, not ` +
  `\`${p.defaultRef}\`, so GitHub didn't close it. The work isn't on \`${p.defaultRef}\` until ` +
  `\`${p.base}\` merges into it; the epic's next sub-issues start now, from \`${p.defaultRef}\`.`;

/** A merged PR whose base isn't its repo's default branch: GitHub closed nothing for it (#199). */
export const mergedOffDefault = (pr: Pick<PullRequest, 'state' | 'baseRef' | 'defaultRef'>) =>
  pr.state === 'merged' && !!pr.defaultRef && pr.baseRef !== pr.defaultRef;

/**
 * The sub-issue of `subs` a PR did the work of (#199), or null. GitHub ties a PR to the issue it
 * closes only on the default branch, so off it the epic run's own tie comes first: the run whose
 * `--worktree w` made the PR's branch, `worktree-w`. Then what GitHub says it closes, an
 * `issue-<n>` branch, and last a title that ends in `(#n)`, as `scripts/issue.sh land` titles them.
 */
export function pullSubIssue(
  pr: Pick<PullRequest, 'projectId' | 'headRef' | 'title' | 'closes'>,
  runs: Iterable<Run>,
  subs: ReadonlySet<number>,
): number | null {
  for (const run of runs) {
    if (run.projectId !== pr.projectId || run.issueN === null || !subs.has(run.issueN)) continue;
    const at = run.args.indexOf('--worktree');
    const w = at >= 0 ? run.args[at + 1] : undefined;
    if (w && (pr.headRef === `worktree-${w}` || pr.headRef === w)) return run.issueN;
  }
  const closes = pr.closes.find((n) => subs.has(n));
  if (closes !== undefined) return closes;
  const branch = branchIssue(pr.headRef);
  if (branch !== null && subs.has(branch)) return branch;
  const titled = /\(#(\d+)\)\s*$/.exec(pr.title);
  return titled && subs.has(Number(titled[1])) ? Number(titled[1]) : null;
}

/** The run's hold on an epic's graph, or null when it isn't blocked. */
export function epicHold(run: Run): EpicHold | null {
  if (run.kind !== 'agent' || run.status !== 'blocked') return null;
  const r = run.result as (Omit<Partial<EpicHold>, 'paused'> & { paused?: unknown }) | null;
  if (!r || typeof r !== 'object' || typeof r.epic !== 'number' || !Array.isArray(r.blockedBy))
    return null;
  // Before #202 a hold named one pause, as an object.
  if (r.paused == null || Array.isArray(r.paused)) return r as EpicHold;
  return { ...(r as EpicHold), paused: [r.paused as EpicPause] };
}

/**
 * A started run of an epic whose issue has closed while its session rests (#271): its work has
 * merged and nothing more is coming, so it no longer holds the epic. Such a session never exits
 * by itself, and its run used to stay `running` until Chris found its pid. Only `idle` and
 * `done` count as resting: a session still working, or waiting on a question, may be writing a
 * close-out (a Vault note, a presentation) after the merge, so its run carries on until it rests.
 * The issue's state is the one the epic graph releases blocked runs by (`state.issues`).
 */
export function doneOnClose(
  run: Run,
  issues: Readonly<Record<string, Pick<Issue, 'state'>>>,
  sessions: ReadonlyMap<string, Pick<Session, 'status'>>,
): boolean {
  if (run.kind !== 'agent' || run.status !== 'running' || epicOf(run) === null) return false;
  if (!run.projectId || run.issueN === null || !run.sessionId || pausingOf(run)) return false;
  if (issues[issueKey(run.projectId, run.issueN)]?.state !== 'closed') return false;
  const status = sessions.get(run.sessionId)?.status;
  return status === 'idle' || status === 'done';
}

/** The epic a run was launched for, blocked, queued or started; null for any other run. */
export function epicOf(run: Run): number | null {
  const r = run.result as { epic?: unknown } | null;
  return run.kind === 'agent' && r && typeof r === 'object' && typeof r.epic === 'number'
    ? r.epic
    : null;
}
