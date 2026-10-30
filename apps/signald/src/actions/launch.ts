import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLOSE_EPIC_SKILL,
  LAUNCH_MODELS,
  LAUNCH_MODES,
  type EpicEdge,
  type EpicGraph,
  type EpicHold,
  type EpicRunAnswer,
  type EpicRunBody,
  type Issue,
  type LaunchAnswer,
  type LaunchBody,
  type LaunchOutcome,
  type LaunchTargetInfo,
  type Occupancy,
  type Project,
  type QueuedPlace,
  type Run,
  type RunTarget,
  type Skill,
  type Snapshot,
  LINK_GRACE_MS,
  epicGraph,
  epicHold,
  epicOf,
  issueKey,
  joinedAt,
  queueOf,
  queuedPlace,
  runsHere,
  sessionGroups,
  sessionName,
  slotsUsed,
} from '@signal/shared';
import type { IssueDetails } from '../collectors/github/issue.js';
import { run as spawnRun, type RunResult } from '../run.js';
import { slashPrompt, type Claude } from './claude.js';
import type { Runs } from './runs.js';

/**
 * Launching agents (#22, DESIGN.md §8), on what #21 measured (`docs/spikes/claude-bg.md`):
 *
 *   worktree / checkout  `claude --bg -n "#N title" --model m --permission-mode p [--worktree w]
 *                        prompt`, cwd the project's checkout. stdout says `backgrounded · <8 hex>
 *                        · <name>`; the full session id comes from `claude agents --json --all`,
 *                        which lists it within ~0.2 s (a cold start: up to ~4 s).
 *   cloud                `claude --cloud` needs a TTY and prints no JSON, so it runs in a Windows
 *                        Terminal tab with `--debug-file`, and the session id is read from that
 *                        log. The run keeps its claude.ai link; progress shows through claims.
 *   laptop               the same `--bg` over `ssh <host>`, offered only when `config.local.json`
 *                        names a host. #21 couldn't test it (no SSH to the laptop yet).
 *
 * Everything is an argument array; nothing goes through a local shell. A refusal (exit 1,
 * "Workspace not trusted…") is reported exactly as claude said it, and nothing tries to get
 * round it.
 */

// --- What claude prints (none of it is a documented contract, so it's read here only) -------

/**
 * claude colours its output when it thinks a terminal is there (signald inherits `TERM`), so
 * the id arrives as `\x1b[36m68b2a81a\x1b[39m`. Everything claude prints is read through this.
 */
// eslint-disable-next-line no-control-regex
export const plain = (text: string): string => text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

/** `backgrounded · 84ee74f4 · #21 spike probe A` (the dots are U+00B7), colours and all. */
export function parseBackgrounded(stdout: string): { shortId: string; name: string } | null {
  const m = /^backgrounded \u00b7 ([0-9a-f]{8}) \u00b7 (.*)$/m.exec(plain(stdout));
  return m ? { shortId: m[1]!, name: m[2]!.trim() } : null;
}

/**
 * The `claude agents --json --all` row whose 8-hex `id` is this one: its uuid, its folder, and
 * its pid once its process is up (a just-launched row has none for a moment).
 */
export function findAgent(
  stdout: string,
  shortId: string,
): { sessionId: string; cwd: string | null; pid: number | null } | null {
  let rows: unknown;
  try {
    rows = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(rows)) return null;
  for (const r of rows as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const sessionId = typeof r.sessionId === 'string' ? r.sessionId : null;
    if (sessionId && (r.id === shortId || sessionId.startsWith(`${shortId}-`)))
      return {
        sessionId,
        cwd: typeof r.cwd === 'string' ? r.cwd : null,
        pid: typeof r.pid === 'number' ? r.pid : null,
      };
  }
  return null;
}

/** The line `--debug-file` gets once a cloud session exists (#21 §6). */
export function parseCloudSession(log: string): string | null {
  return /Successfully created remote session: (session_\w+)/.exec(log)?.[1] ?? null;
}

export const cloudUrl = (sessionId: string): string => `https://claude.ai/code/${sessionId}`;

// --- What Signal says to claude --------------------------------------------------------------

export interface Planned {
  /** The issues this session is for, in pick order. */
  issues: number[];
  name: string;
  prompt: string;
  /** `--worktree`'s name, for the worktree target. */
  worktree: string | null;
  /**
   * A folder to start in other than the project's checkout: #81's review fixer starts in the
   * PR's own worktree, where its branch and its claim already are.
   */
  cwd?: string | null;
}

/**
 * One session per issue, or one for them all; a skill with no issue is one session too.
 * The name keeps the `#N` convention (DESIGN.md §8), which is how the Board and the claims tie
 * a session to its issue.
 */
export function plan(
  body: LaunchBody,
  project: Project,
  titles: Map<number, string>,
  skill: Skill | null,
  suffix: () => string = () => randomBytes(2).toString('hex'),
  texts: Map<number, IssueText> | null = null,
): Planned[] {
  return sessionGroups(body.issues, body.perIssue).map((issues) => ({
    issues,
    name: sessionName(issues, titles, skill?.name ?? null),
    prompt: launchPrompt(body, project, issues, titles, skill, texts),
    worktree: body.target === 'worktree' ? worktreeName(issues, skill, suffix()) : null,
  }));
}

/** `signal-557-ab12`: a folder and a branch (`worktree-signal-557-ab12`), so plain characters. */
export function worktreeName(issues: readonly number[], skill: Skill | null, suffix: string) {
  const what =
    issues.length > 0
      ? issues.slice(0, 3).join('-')
      : (skill?.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() ?? 'agent');
  return `signal-${what}-${suffix}`.replace(/-+/g, '-');
}

const PRESENT_ON =
  "When you're done, write a Vault note and make a presentation of the change, as CLAUDE.md asks.";
const PRESENT_OFF = 'Skip the Vault note and the presentation this time.';

// A cloud session has neither ~/.claude/CLAUDE.md nor the Vault (it's on OneDrive here), so
// "as CLAUDE.md asks" means nothing there; this says what it asks, and where the note goes.
const CLOUD_PRESENT_ON =
  "When you're done, two things my own CLAUDE.md would ask for, which this cloud machine " +
  "doesn't have. A Vault note: my Obsidian Vault isn't reachable from here, so write the note " +
  '(a descriptive title with the date, markdown, [[wiki links]] to related notes) in the pull ' +
  'request description under a "## Vault note" heading, and I\'ll file it. A presentation that ' +
  'shows the change (before and after, a diagram of the mechanism, a chart of what moved, or an ' +
  'annotated walk through the diff that matters), made from real output and never mocked: publish ' +
  'it with the Artifact tool if you have one, otherwise put it in the pull request description, ' +
  'and link it there.';
const CLOUD_ALONE =
  "Nobody is watching this session as it runs, so don't stop to ask: make the reasonable call " +
  "on open questions and list them in the pull request. If you can't push or open one, say so " +
  'plainly in your last message and summarise the diff there.';

/** An issue's text as Signal read it at launch, or why it couldn't. */
export type IssueText = { ok: true; body: string } | { ok: false; error: string };

/**
 * The prompt, one argv entry. With a skill it is `/<skill> <N…> <brief>` (#22's spec), the
 * skill's own instructions doing the rest; without one it names the issues and the brief.
 * `texts` is for the cloud, which can't count on `gh` (no GitHub App, no remote): when it has
 * an issue's text, the prompt carries it, and it says the rest out loud too.
 */
export function launchPrompt(
  body: Pick<LaunchBody, 'brief' | 'present'>,
  project: Pick<Project, 'id'>,
  issues: readonly number[],
  titles: Map<number, string>,
  skill: Skill | null,
  texts: Map<number, IssueText> | null = null,
): string {
  const brief = body.brief.trim();
  const present = body.present ? (texts ? CLOUD_PRESENT_ON : PRESENT_ON) : PRESENT_OFF;
  if (skill) return slashPrompt(skill.name, [issues.join(' '), brief, present].join(' '));
  const lines = issues.map((n) => {
    const title = titles.get(n);
    const head = `Issue #${n} in ${project.id}${title ? `: ${title}` : ''}`;
    const text = texts?.get(n);
    if (!texts) return `${head} (gh issue view ${n}).`;
    if (!text?.ok)
      return `${head}. Signal couldn't read its text at launch (${text?.error ?? 'not asked'}); try gh issue view ${n}.`;
    return [
      `${head}. Its text as it read on GitHub at launch, between the markers:`,
      `----- issue #${n} -----`,
      text.body.trim() || '(no description)',
      `----- end of #${n} -----`,
    ].join('\n');
  });
  lines.push(
    brief ||
      (issues.length > 0
        ? 'Work on it, and open a pull request that closes it.'
        : 'Ask what to work on.'),
  );
  if (texts) lines.push(CLOUD_ALONE);
  lines.push(present);
  return lines.join('\n');
}

/**
 * What `--debug-file` logs when the Claude GitHub App isn't on the repo (#21 §6): the CLI
 * uploads a bundle instead, and the session can't read issues, push or open a pull request.
 */
export const bundledWithoutGitHub = (log: string): boolean =>
  /github_preflight_failed|app likely not installed/i.test(log);

export const noGitHubWarning = (projectId: string): string =>
  `The Claude GitHub App isn't installed on ${projectId}, so the cloud got a copy of the ` +
  "checkout with no remote: it can't claim the issue (a claim is a pushed branch), push its " +
  'work or open a pull request. The prompt carries the issue text, but install the app ' +
  '(github.com/apps/claude) for the session to finish the job.';

export function bgArgs(
  p: Pick<Planned, 'name' | 'prompt' | 'worktree'>,
  body: Pick<LaunchBody, 'model' | 'mode'>,
): string[] {
  return [
    '--bg',
    '-n',
    p.name,
    '--model',
    body.model,
    '--permission-mode',
    body.mode,
    ...(p.worktree ? ['--worktree', p.worktree] : []),
    p.prompt,
  ];
}

/**
 * ssh joins its remote arguments with spaces and hands them to the laptop's shell, so each one
 * is quoted for a POSIX shell there ('…', with ' as '\''). Assumes bash or zsh on the laptop
 * (macOS, or Git Bash as the OpenSSH default shell on Windows); #21 couldn't check which.
 */
export const posixQuote = (arg: string): string => `'${arg.replaceAll("'", `'\\''`)}'`;

export function sshArgs(host: string, dir: string, args: readonly string[]): string[] {
  return [host, ['cd', posixQuote(dir), '&&', 'claude', ...args.map(posixQuote)].join(' ')];
}

/** The laptop's copy of a project, by the same path under its home folder (`~/dev/x`). */
export function laptopDir(projectPath: string, home = homedir()): string | null {
  const rel = relative(home, projectPath);
  if (!rel || rel.startsWith('..') || /^[a-z]:/i.test(rel)) return null;
  return `~/${rel.replaceAll('\\', '/')}`;
}

/**
 * A tab title Windows Terminal will carry: it reads `;` as "next command", drops `"`, and a
 * newline loses the tab, so those go (measured 2026-10-28).
 */
export const wtTitle = (title: string): string =>
  title
    .replace(/[;"\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'claude --cloud';

/** `cloud-tab.mjs`, which the tab runs with node: it starts `claude --cloud` from a prompt file. */
export const CLOUD_TAB = fileURLToPath(new URL('./cloud-tab.mjs', import.meta.url));

/**
 * The tab a cloud launch opens. Only plain paths go through Windows Terminal's command line
 * (it mangles anything else); the prompt goes through a file.
 */
export function cloudTerminalArgs(
  title: string,
  cwd: string,
  promptFile: string,
  debugFile: string,
  node = process.execPath,
): string[] {
  return [
    '-w',
    'new',
    'new-tab',
    '--title',
    wtTitle(title),
    '-d',
    cwd,
    node,
    CLOUD_TAB,
    promptFile,
    debugFile,
  ];
}

// --- Targets ---------------------------------------------------------------------------------

/** What #21 marked as working, and the laptop only once a host is configured. */
export function targetsFor(laptop: string | null): LaunchTargetInfo[] {
  const targets: LaunchTargetInfo[] = [
    {
      target: 'worktree',
      label: 'a new worktree',
      note: 'claude --bg --worktree: its own folder and branch, beside the checkout',
    },
    {
      target: 'checkout',
      label: 'this checkout',
      note: 'claude --bg in the project folder itself; one session at a time there',
    },
    {
      target: 'cloud',
      label: 'the cloud',
      note: 'claude --cloud in a terminal tab; a link to claude.ai, progress through claims',
    },
  ];
  if (laptop)
    targets.push({
      target: 'laptop',
      label: `the laptop (${laptop})`,
      note: 'claude --bg over ssh; untested (#21: not yet), assumes the same folders there',
    });
  return targets;
}

// --- The request -----------------------------------------------------------------------------

export type Checked = { ok: true; body: LaunchBody } | { ok: false; error: string };

/** The body as sent, checked against the state: a known project, skill and target. */
export function checkBody(input: unknown, state: Snapshot, targets: readonly RunTarget[]): Checked {
  const fail = (error: string): Checked => ({ ok: false, error });
  if (!input || typeof input !== 'object') return fail('the body must be a JSON object');
  const b = input as Record<string, unknown>;
  if (typeof b.projectId !== 'string' || !state.projects[b.projectId])
    return fail('no such project');
  const issues = b.issues ?? [];
  if (
    !Array.isArray(issues) ||
    issues.length > 20 ||
    !issues.every((n) => Number.isInteger(n) && (n as number) > 0)
  )
    return fail('issues must be up to 20 issue numbers');
  if (b.skillId !== null && b.skillId !== undefined) {
    if (typeof b.skillId !== 'string' || !state.skills[b.skillId]) return fail('no such skill');
  }
  const brief = typeof b.brief === 'string' ? b.brief : '';
  if (brief.length > 8000) return fail('the brief is too long (8000 characters at most)');
  if (!LAUNCH_MODELS.includes(b.model as never)) return fail(`model: ${LAUNCH_MODELS.join(', ')}`);
  const mode = b.mode ?? 'auto';
  if (!LAUNCH_MODES.includes(mode as never)) return fail(`mode: ${LAUNCH_MODES.join(', ')}`);
  if (!targets.includes(b.target as RunTarget)) return fail(`target: ${targets.join(', ')}`);
  const skillId = (b.skillId as string | null | undefined) ?? null;
  if (issues.length === 0 && !skillId && !brief.trim())
    return fail('pick an issue or a skill, or write a brief');
  return {
    ok: true,
    body: {
      projectId: b.projectId,
      issues: [...new Set(issues as number[])],
      skillId,
      brief,
      model: b.model as LaunchBody['model'],
      mode: mode as LaunchBody['mode'],
      target: b.target as RunTarget,
      perIssue: b.perIssue !== false,
      present: b.present !== false,
    },
  };
}

/**
 * An epic run's body (#165): as a launch's, with the epic in place of the issues. Only a new
 * worktree each: an epic runs several sessions at once, and the checkout takes one at a time;
 * blocked runs start later from this machine's queue, so never the cloud or the laptop.
 */
export function checkEpicBody(
  input: unknown,
  state: Snapshot,
): { ok: true; body: EpicRunBody } | { ok: false; error: string } {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (!Number.isInteger(b.epic) || (b.epic as number) < 1) return { ok: false, error: 'no epic' };
  if ((b.target ?? 'worktree') !== 'worktree')
    return { ok: false, error: 'an epic runs each sub-issue in a new worktree (target: worktree)' };
  const checked = checkBody({ ...b, target: 'worktree', issues: [b.epic] }, state, ['worktree']);
  if (!checked.ok) return checked;
  const { projectId, skillId, brief, model, mode, present } = checked.body;
  const epic = b.epic as number;
  return {
    ok: true,
    body: { projectId, epic, skillId, brief, model, mode, target: 'worktree', present },
  };
}

/** What an epic's run carries in every `result` it has, so it stays findable (#165). */
const epicField = (run: Run): { epic?: number } => {
  const epic = epicOf(run);
  return epic === null ? {} : { epic };
};

/** The sub-issues behind `n` in the epic's own graph, however far: what a failure of `n` holds up. */
function behind(edges: readonly Pick<EpicEdge, 'from' | 'to' | 'external'>[], n: number) {
  const found = new Set<number>();
  const next = [n];
  while (next.length) {
    const at = next.pop()!;
    for (const e of edges)
      if (!e.external && Number(e.from.slice(1)) === at && !found.has(e.to)) {
        found.add(e.to);
        next.push(e.to);
      }
  }
  return found;
}

/** `#12` and `owner/repo#12` apart: this repo's blockers as numbers, the rest as refs. */
function splitBlockers(waitingOn: readonly string[]): Pick<EpicHold, 'blockedBy' | 'elsewhere'> {
  const blockedBy = waitingOn.filter((r) => r.startsWith('#')).map((r) => Number(r.slice(1)));
  const elsewhere = waitingOn.filter((r) => !r.startsWith('#'));
  return elsewhere.length ? { blockedBy, elsewhere } : { blockedBy };
}

const sameBlockers = (a: Pick<EpicHold, 'blockedBy' | 'elsewhere'>, b: typeof a): boolean =>
  a.blockedBy.join() === b.blockedBy.join() &&
  (a.elsewhere ?? []).join() === (b.elsewhere ?? []).join();

/** What `launchEpic` answers: an outcome per sub-issue it ran, and those it left alone. */
export type EpicLaunched =
  ({ ok: true } & EpicRunAnswer) | { ok: false; status: 404 | 409; error: string };

// --- The budget (#132) -----------------------------------------------------------------------
//
// What holds a slot, and the queue's order, live in @signal/shared (#133), so the Field, the
// launch form and the Board count exactly what this does. Re-exported for signald's callers.
export { LINK_GRACE_MS, queueOf, queuedPlace, runsHere, slotsUsed };
export type { Occupancy, QueuedPlace };

// --- The runner ------------------------------------------------------------------------------

export interface LauncherDeps {
  claude: Claude;
  runs: Runs;
  snapshot: () => Snapshot;
  /** The laptop's SSH host, read per launch so an edit to `config.local.json` takes. */
  laptop: () => string | null;
  /** This machine's `agentBudget` (#132), read per launch likewise. Unset: no limit. */
  agentBudget?: () => number | null;
  /**
   * The sessions and live runs the budget counts (`Store.sessions`, `Store.liveRuns`). Defaults
   * to the snapshot's, whose run list is only the latest few hundred.
   */
  occupancy?: () => Occupancy;
  /** Issue text for cloud prompts (Issue focus's fetcher and its cache). */
  issues?: Pick<IssueDetails, 'get'>;
  /** Other programs (`git`, `ssh`, `wt.exe`), argument arrays only. Tests pass a recorder. */
  spawn?: (file: string, args: readonly string[], options?: { cwd?: string }) => Promise<RunResult>;
  readText?: (path: string) => Promise<string>;
  writeText?: (path: string, text: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  /** How long to look for a session in `claude agents` / the cloud's debug log. */
  linkTimeoutMs?: number;
  cloudTimeoutMs?: number;
  pollMs?: number;
  tmp?: string;
  /** Called when a background link step ends; tests await it. */
  onLinked?: (run: Run) => void;
  /**
   * A session on this machine was just listed by `claude agents --json --all` (its stdout,
   * and the uuid). The route puts it on the Board at once rather than at the sessions
   * collector's next poll, up to 5 s later.
   */
  onListed?: (agentsJson: string, sessionId: string) => void;
}

export interface Launcher {
  targets(): LaunchTargetInfo[];
  launch(body: LaunchBody): Promise<LaunchAnswer>;
  /**
   * One local `--bg` session the caller planned itself, its prompt and folder included (#81: a
   * new session to fix a PR, with the review as its brief). Recorded and linked like `launch`.
   */
  launchPlanned(body: LaunchBody, p: Planned): Promise<LaunchOutcome>;
  /**
   * Starts queued launches, oldest first, while the budget has room (#132); all of them once the
   * budget is unset. Synchronous up to each spawn, so two drains can't start the same run.
   * `runs` are the ones it took off the queue; `started` settles once each claude has answered.
   */
  drain(): { runs: Run[]; started: Promise<LaunchOutcome[]> };
  /**
   * Takes a queued launch off the queue (#133): it ends `stopped`, having spawned nothing. A run
   * a drain has already taken is starting, and isn't cancelled; stop its session instead.
   */
  cancel(runId: string): { ok: true; run: Run } | { ok: false; status: 404 | 409; error: string };
  /**
   * Moves a queued launch to `to` in the queue, 1 for next (#150), clamped to the queue's length.
   * Synchronous as `cancel` is, and refused the same way once a drain has taken the run.
   */
  reorder(
    runId: string,
    to: number,
  ): { ok: true; run: Run; position: number } | { ok: false; status: 404 | 409; error: string };
  /**
   * Runs an epic (#165): a run per open sub-issue, the ready ones launched or queued as any
   * launch, the rest `blocked` on what they wait on, and a blocked close-out behind them all.
   * Sub-issues that already have a live run are left to it (`alreadyRunning`).
   */
  launchEpic(body: EpicRunBody): Promise<EpicLaunched>;
  /**
   * Re-reads every blocked run against its epic's graph, the issues in `closed` counted closed
   * (a `pr.merged`'s, ahead of the issue's own update). A run with no open blocker left joins the
   * queue, where `drain` starts it; one whose own sub-issue closed ends `stopped`. Synchronous,
   * as `drain` and `cancel` are, so a release, a drain and a cancel can't interleave.
   */
  release(closed?: readonly { projectId: string; n: number }[]): { released: Run[]; ended: Run[] };
  /** A sub-issue's run failed or was stopped: the blocked runs behind it are marked paused. */
  pauseBehind(ended: Run): Run[];
  /** Ends every blocked and queued run of the epic, `stopped`. Started sessions carry on. */
  cancelEpic(projectId: string, epic: number): Run[];
}

export function launcher(deps: LauncherDeps): Launcher {
  const spawn = deps.spawn ?? spawnRun;
  const readText = deps.readText ?? ((p: string) => readFile(p, 'utf8'));
  const writeText = deps.writeText ?? ((p: string, text: string) => writeFile(p, text, 'utf8'));
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = deps.pollMs ?? 250;
  const { claude, runs } = deps;
  const budget = () => deps.agentBudget?.() ?? null;
  const occupancy =
    deps.occupancy ??
    (() => {
      const state = deps.snapshot();
      return { sessions: Object.values(state.sessions), runs: Object.values(state.runs) };
    });
  let lastAt = 0;
  const nextAt = () => (lastAt = Math.max(Date.now(), lastAt + 1));

  /**
   * Whether a launch to `target` may start now. Only a local one ever waits, and a new one never
   * jumps the queue. The caller creates its run before its first await, so the next caller
   * counts it.
   */
  const room = (target: RunTarget): boolean => {
    const b = budget();
    if (b === null || !runsHere(target)) return true;
    const o = occupancy();
    return queueOf(o.runs).length === 0 && slotsUsed(o, Date.now()) < b;
  };

  /** Puts a run in the queue: `queued`, its place on it, nothing spawned. An epic's keeps `epic`. */
  const enqueue = (run: Run, p: Pick<Planned, 'name' | 'worktree' | 'cwd'>): LaunchOutcome => {
    const place: QueuedPlace = {
      at: nextAt(),
      name: p.name,
      cwd: p.cwd ?? null,
      worktree: p.worktree,
    };
    const queued = runs.update(run.id, {
      status: 'queued',
      result: { queued: place, ...epicField(run) },
    });
    const position = queueOf(occupancy().runs).findIndex((r) => r.id === run.id) + 1;
    return { run: queued, name: p.name, ok: true, error: null, queued: { position } };
  };

  /** stderr as claude wrote it; stdout when stderr is only the cold-start notice or empty. */
  const refusal = (r: RunResult) => {
    const err = plain(r.stderr)
      .replace(/^Starting background service…\s*/m, '')
      .trim();
    return err || plain(r.stdout).trim() || `claude exited with ${r.exitCode}`;
  };

  /** Polls a lister until the 8-hex id shows up, then puts the uuid on the run. */
  const link = async (
    runId: string,
    shortId: string,
    list: () => Promise<RunResult>,
    local: boolean,
  ) => {
    const until = Date.now() + (deps.linkTimeoutMs ?? 10_000);
    for (;;) {
      const r = await list().catch(() => null);
      const found = r && r.exitCode === 0 ? findAgent(r.stdout, shortId) : null;
      if (found) {
        // Listed, maybe still without a pid (its process takes a second or more to start); the
        // sessions collector counts such a row too (`parseAgents`), so it stays on the Board.
        if (local) deps.onListed?.(r!.stdout, found.sessionId);
        return runs.update(runId, { sessionId: found.sessionId });
      }
      if (Date.now() >= until) return runs.get(runId)!;
      await sleep(pollMs);
    }
  };

  const launchBg = async (
    args: readonly string[],
    project: Project,
    p: Pick<Planned, 'name' | 'worktree' | 'cwd'>,
    run: Run,
    host: string | null,
  ): Promise<LaunchOutcome> => {
    let r: RunResult;
    let list: () => Promise<RunResult>;
    if (host) {
      const dir = laptopDir(project.path);
      if (!dir) return failed(run, p, `${project.path} isn't under the home folder`);
      r = await spawn('ssh', sshArgs(host, dir, [...args]));
      list = () => spawn('ssh', [host, 'claude agents --json --all']);
    } else {
      r = await claude([...args], { cwd: p.cwd ?? project.path, handsOff: true });
      list = () => claude(['agents', '--json', '--all'], { cwd: project.path });
    }
    const bg = r.exitCode === 0 ? parseBackgrounded(r.stdout) : null;
    if (!bg)
      return failed(run, p, r.exitCode === 0 ? `no session id in: ${plain(r.stdout)}` : refusal(r));
    const worktree = p.worktree
      ? join(project.path, '.claude', 'worktrees', p.worktree)
      : (p.cwd ?? null);
    // A run that waited for a slot (#132) keeps when it joined the queue; an epic's, its epic.
    const queuedAt = (run.result as { queuedAt?: string } | null)?.queuedAt;
    const started = runs.update(run.id, {
      status: 'running',
      result: {
        shortId: bg.shortId,
        ...(worktree ? { worktree } : {}),
        ...(queuedAt ? { queuedAt } : {}),
        ...epicField(run),
      },
    });
    void link(run.id, bg.shortId, list, !host).then((linked) => deps.onLinked?.(linked));
    return { run: started, name: p.name, ok: true, error: null };
  };

  const launchCloud = async (
    project: Project,
    p: Planned,
    run: Run,
    tmp: string,
  ): Promise<LaunchOutcome> => {
    const debugFile = join(tmp, `signal-cloud-${run.id}.log`);
    const promptFile = join(tmp, `signal-cloud-${run.id}.prompt`);
    await writeText(promptFile, p.prompt);
    const t = await spawn('wt.exe', cloudTerminalArgs(p.name, project.path, promptFile, debugFile));
    if (t.exitCode !== 0) return failed(run, p, refusal(t));
    const until = Date.now() + (deps.cloudTimeoutMs ?? 45_000);
    for (;;) {
      const log = await readText(debugFile).catch(() => '');
      const id = parseCloudSession(log);
      if (id) {
        const warning = bundledWithoutGitHub(log) ? noGitHubWarning(project.id) : null;
        const started = runs.update(run.id, {
          status: 'running',
          sessionId: id,
          url: cloudUrl(id),
          result: { debugFile, ...(warning ? { warning } : {}) },
        });
        deps.onLinked?.(started);
        return { run: started, name: p.name, ok: true, error: null, warning };
      }
      if (Date.now() >= until)
        return failed(
          run,
          p,
          `No cloud session id in ${debugFile} after ${Math.round((deps.cloudTimeoutMs ?? 45_000) / 1000)} s. ` +
            `The terminal tab "${p.name}" says what happened.`,
        );
      await sleep(500);
    }
  };

  const failed = (run: Run, p: Pick<Planned, 'name'>, error: string): LaunchOutcome => ({
    run: runs.finish(run.id, 'failed', { error, ...epicField(run) }),
    name: p.name,
    ok: false,
    error,
  });

  /**
   * Before a cloud launch: level the checkout with its upstream, so the cloud starts from what
   * GitHub has. Without the Claude GitHub App the cloud gets a bundle of this checkout, so one
   * that's behind sends old code: Terrarium #29 went out without the claim rule merged two
   * minutes earlier (2026-10-29). Ahead: push. Behind: fast-forward. Both: refuse. Never a
   * force push, a new remote branch or a merge commit; offline or no upstream, launch as is.
   */
  const syncFirst = async (project: Project): Promise<string | null> => {
    const git = (args: string[]) => spawn('git', args, { cwd: project.path });
    const words = (r: RunResult) => r.stderr.trim() || r.stdout.trim();
    if ((await git(['fetch', '--quiet'])).exitCode !== 0) return null;
    const counts = await git(['rev-list', '--left-right', '--count', '@{upstream}...HEAD']);
    if (counts.exitCode !== 0) return null;
    const [behind = 0, ahead = 0] = counts.stdout.trim().split(/\s+/).map(Number);
    if (behind > 0 && ahead > 0)
      return (
        `${project.path} has diverged from its upstream (${ahead} ahead, ${behind} behind), ` +
        'so the cloud would start from neither. Pull or rebase, then launch again.'
      );
    if (behind > 0) {
      const ff = await git(['merge', '--ff-only', '--quiet', '@{upstream}']);
      return ff.exitCode === 0 ? null : `git merge --ff-only failed: ${words(ff)}`;
    }
    if (ahead > 0) {
      const push = await git(['push']);
      return push.exitCode === 0 ? null : `git push failed: ${words(push)}`;
    }
    return null;
  };

  /** Each issue's text, read here because the cloud may have no way to read it (#21 §6). */
  const issueTexts = async (projectId: string, issues: readonly number[]) => {
    const texts = new Map<number, IssueText>();
    for (const n of issues) {
      const r = deps.issues
        ? await deps.issues.get(projectId, n).catch((e: unknown) => ({
            ok: false as const,
            error: String(e),
          }))
        : { ok: false as const, error: 'no issue reader' };
      texts.set(n, r.ok ? { ok: true, body: r.detail.body } : { ok: false, error: r.error });
    }
    return texts;
  };

  return {
    targets: () => targetsFor(deps.laptop()),

    async launchPlanned(body, p) {
      const project = deps.snapshot().projects[body.projectId]!;
      const args = bgArgs(p, body);
      const go = room(body.target);
      const run = runs.create({
        kind: 'agent',
        args,
        target: body.target,
        projectId: project.id,
        issueN: p.issues[0] ?? null,
        skillId: null,
      });
      if (!go) return enqueue(run, p);
      return launchBg(args, project, p, run, null);
    },

    drain() {
      const o = occupancy();
      const queue = queueOf(o.runs);
      if (queue.length === 0) return { runs: [], started: Promise.resolve([]) };
      const b = budget();
      const now = Date.now();
      const free = b === null ? queue.length : b - slotsUsed(o, now);
      const projects = deps.snapshot().projects;
      const taken: Run[] = [];
      const outcomes: Promise<LaunchOutcome>[] = [];
      for (const run of queue.slice(0, Math.max(free, 0))) {
        const place = queuedPlace(run)!;
        const project = run.projectId ? projects[run.projectId] : undefined;
        if (!project) {
          runs.finish(run.id, 'failed', { error: `${run.projectId} is no longer a project here` });
          continue;
        }
        // Off the queue before the first await: from here it holds a slot as a launch does.
        const next = runs.update(run.id, {
          startedAt: new Date(now).toISOString(),
          result: { queuedAt: new Date(joinedAt(place)).toISOString(), ...epicField(run) },
        });
        taken.push(next);
        outcomes.push(launchBg(run.args, project, place, next, null));
      }
      return { runs: taken, started: Promise.all(outcomes) };
    },

    cancel(runId) {
      const run = runs.get(runId);
      if (!run || run.kind !== 'agent') return { ok: false, status: 404, error: 'no such launch' };
      // A blocked run (#165) can be taken off its epic the same way: nothing was spawned either.
      const hold = epicHold(run);
      if (hold)
        return {
          ok: true,
          run: runs.finish(run.id, 'stopped', { cancelled: { name: hold.name }, epic: hold.epic }),
        };
      const place = queuedPlace(run);
      if (!place)
        return {
          ok: false,
          status: 409,
          error: `${run.status === 'queued' ? 'it is starting' : `it is ${run.status}`}, so it's no longer queued`,
        };
      // Synchronous, as drain is up to its spawn: a run can't be both cancelled and started.
      const stopped = runs.finish(run.id, 'stopped', {
        cancelled: { queuedAt: new Date(joinedAt(place)).toISOString(), name: place.name },
        ...epicField(run),
      });
      return { ok: true, run: stopped };
    },

    reorder(runId, to) {
      const run = runs.get(runId);
      if (!run || run.kind !== 'agent') return { ok: false, status: 404, error: 'no such launch' };
      if (!queuedPlace(run))
        return {
          ok: false,
          status: 409,
          error: `${run.status === 'queued' ? 'it is starting' : `it is ${run.status}`}, so it's no longer queued`,
        };
      // The queue keeps its keys and deals them out again in the new order: they were strictly
      // increasing, so they still are, and only the runs between the old place and the new move.
      const queue = queueOf(occupancy().runs);
      const keys = queue.map((r) => queuedPlace(r)!.at);
      const order = queue.filter((r) => r.id !== runId);
      const position = Math.min(Math.max(Math.trunc(to) || 1, 1), queue.length);
      order.splice(position - 1, 0, run);
      let moved = run;
      order.forEach((r, i) => {
        const place = queuedPlace(r)!;
        if (place.at === keys[i]) return;
        const next = runs.update(r.id, {
          result: { queued: { ...place, at: keys[i]!, joined: joinedAt(place) } },
        });
        if (r.id === runId) moved = next;
      });
      return { ok: true, run: moved, position };
    },

    async launchEpic(body) {
      const state = deps.snapshot();
      const project = state.projects[body.projectId]!;
      const epic = state.issues[issueKey(project.id, body.epic)];
      if (!epic) return { ok: false, status: 404, error: `no issue #${body.epic} here` };
      if (!epic.subIssueLinks?.length)
        return { ok: false, status: 409, error: `#${body.epic} has no sub-issues Signal has read` };
      const graph = epicGraph(epic, state.issues);
      if (!graph.ok) return { ok: false, status: 409, error: graph.error };
      const live = occupancy().runs.filter((r) => r.kind === 'agent' && r.projectId === project.id);
      if (live.some((r) => epicOf(r) === body.epic))
        return {
          ok: false,
          status: 409,
          error: `#${body.epic} is already running as an epic; cancel it first`,
        };
      const busy = new Set(live.map((r) => r.issueN));
      const open = graph.nodes.filter((n) => n.state !== 'done');
      const todo = open.filter((n) => !busy.has(n.n));
      const skill = body.skillId ? (state.skills[body.skillId] ?? null) : null;
      const titles = new Map(
        Object.values(state.issues)
          .filter((i) => i.projectId === project.id)
          .map((i) => [i.n, i.title]),
      );
      const planned = plan(
        { ...body, issues: todo.map((n) => n.n), perIssue: true },
        project,
        titles,
        skill,
      );

      // The close-out: `/close-epic <n>`, blocked by every sub-issue still open.
      const closer =
        Object.values(state.skills).find(
          (s) => s.name === CLOSE_EPIC_SKILL && (s.source !== 'repo' || s.projectId === project.id),
        ) ?? null;
      const closeOut: Planned = {
        issues: [body.epic],
        name: sessionName([body.epic], new Map([[body.epic, `close out ${epic.title}`]]), null),
        prompt: launchPrompt(
          { brief: '', present: body.present },
          project,
          [body.epic],
          titles,
          closer ?? ({ name: CLOSE_EPIC_SKILL } as Skill),
        ),
        worktree: worktreeName([body.epic], closer, randomBytes(2).toString('hex')),
      };
      const each = [
        ...planned.map((p, i) => ({
          p,
          waitingOn: todo[i]!.waitingOn,
          skillId: skill?.id ?? null,
          closeOut: false,
        })),
        {
          p: closeOut,
          waitingOn: open.map((n) => `#${n.n}`),
          skillId: closer?.id ?? null,
          closeOut: true,
        },
      ];

      // The blocked ones first, with no await between: a ready run that fails at once then
      // finds what's behind it to pause.
      const outcomes = each.map(({ p, waitingOn, skillId, closeOut }): LaunchOutcome | null => {
        if (waitingOn.length === 0) return null;
        const blocked = splitBlockers(waitingOn);
        const hold: EpicHold = {
          epic: body.epic,
          ...blocked,
          ...(closeOut ? { closeOut } : {}),
          name: p.name,
          cwd: null,
          worktree: p.worktree,
        };
        const run = runs.create({
          kind: 'agent',
          status: 'blocked',
          args: bgArgs(p, body),
          target: body.target,
          projectId: project.id,
          issueN: p.issues[0]!,
          skillId,
          result: hold,
        });
        return { run, name: p.name, ok: true, error: null, blocked };
      });
      const one = async (i: number): Promise<void> => {
        const { p, skillId } = each[i]!;
        // Decided and recorded with no await between, as in `launch`.
        const go = room(body.target);
        const run = runs.create({
          kind: 'agent',
          args: bgArgs(p, body),
          target: body.target,
          projectId: project.id,
          issueN: p.issues[0]!,
          skillId,
          result: { epic: body.epic },
        });
        outcomes[i] = go ? await launchBg(run.args, project, p, run, null) : enqueue(run, p);
      };
      // As `launch`: the first alone, since it may start claude's background service.
      const ready = outcomes.flatMap((o, i) => (o ? [] : [i]));
      if (ready.length) await one(ready[0]!);
      await Promise.all(ready.slice(1).map(one));
      return {
        ok: true,
        outcomes: outcomes as LaunchOutcome[],
        alreadyRunning: open.filter((n) => busy.has(n.n)).map((n) => n.n),
      };
    },

    release(closed = []) {
      const state = deps.snapshot();
      let issues: Record<string, Pick<Issue, 'state'>> = state.issues;
      if (closed.length) {
        issues = { ...issues };
        for (const c of closed) issues[issueKey(c.projectId, c.n)] = { state: 'closed' };
      }
      const graphs = new Map<string, EpicGraph | null>();
      const released: Run[] = [];
      const ended: Run[] = [];
      for (const run of occupancy().runs) {
        const hold = epicHold(run);
        if (!hold || !run.projectId) continue;
        const key = issueKey(run.projectId, hold.epic);
        if (!graphs.has(key)) {
          const epic = state.issues[key];
          graphs.set(key, epic?.subIssueLinks?.length ? epicGraph(epic, issues) : null);
        }
        // Not read yet, or a cycle: it waits. Nothing is released on a graph Signal can't trust.
        const graph = graphs.get(key);
        if (!graph?.ok) continue;
        let waitingOn: string[];
        if (hold.closeOut) {
          waitingOn = graph.nodes.filter((n) => n.state !== 'done').map((n) => `#${n.n}`);
        } else {
          const node = graph.nodes.find((n) => n.n === run.issueN);
          if (!node) continue; // no longer one of the epic's: Chris cancels it, or links it back
          if (node.state === 'done') {
            ended.push(
              runs.finish(run.id, 'stopped', {
                epic: hold.epic,
                skipped: `#${node.n} closed before it started`,
              }),
            );
            continue;
          }
          waitingOn = node.waitingOn;
        }
        if (waitingOn.length === 0) {
          released.push(enqueue(run, hold).run);
          continue;
        }
        const now = splitBlockers(waitingOn);
        if (sameBlockers(now, hold)) continue;
        const next: EpicHold = { ...hold, ...now };
        if (!now.elsewhere) delete next.elsewhere;
        runs.update(run.id, { result: next });
      }
      return { released, ended };
    },

    pauseBehind(ended) {
      const { issueN: n, projectId, status } = ended;
      if (ended.kind !== 'agent' || n === null || !projectId) return [];
      if (status !== 'failed' && status !== 'stopped') return [];
      const r = ended.result as { skipped?: unknown; epicCancelled?: unknown } | null;
      if (r?.skipped || r?.epicCancelled) return [];
      const state = deps.snapshot();
      const paused: Run[] = [];
      for (const run of occupancy().runs) {
        const hold = epicHold(run);
        if (!hold || hold.paused || run.projectId !== projectId) continue;
        const epic = state.issues[issueKey(projectId, hold.epic)];
        if (!epic?.subIssueLinks?.some((l) => l.n === n)) continue;
        // The close-out waits on every sub-issue; the others on their own branch of the graph.
        if (!hold.closeOut && !behind(epicGraph(epic, state.issues).edges, n).has(run.issueN!))
          continue;
        paused.push(
          runs.update(run.id, {
            result: { ...hold, paused: { by: n, status, at: new Date().toISOString() } },
          }),
        );
      }
      return paused;
    },

    cancelEpic(projectId, epic) {
      return occupancy()
        .runs.filter((r) => r.projectId === projectId && epicOf(r) === epic)
        .flatMap((r) => {
          const name = (epicHold(r) ?? queuedPlace(r))?.name;
          if (!name) return []; // started: stop its session instead
          return [runs.finish(r.id, 'stopped', { cancelled: { name }, epic, epicCancelled: true })];
        });
    },

    async launch(body) {
      const state = deps.snapshot();
      const project = state.projects[body.projectId]!;
      const skill = body.skillId ? (state.skills[body.skillId] ?? null) : null;
      const titles = new Map(
        Object.values(state.issues)
          .filter((i) => i.projectId === project.id)
          .map((i) => [i.n, i.title]),
      );
      const texts = body.target === 'cloud' ? await issueTexts(project.id, body.issues) : null;
      const planned = plan(body, project, titles, skill, undefined, texts);
      const host = body.target === 'laptop' ? deps.laptop() : null;
      const tmp = deps.tmp ?? tmpdir();
      const pushError = body.target === 'cloud' ? await syncFirst(project) : null;

      const one = async (p: Planned): Promise<LaunchOutcome> => {
        // Decided and recorded with no await between, so each launch counts the one before it.
        const go = room(body.target);
        const run = runs.create({
          kind: 'agent',
          args: body.target === 'cloud' ? ['--cloud', p.prompt] : bgArgs(p, body),
          target: body.target,
          projectId: project.id,
          issueN: p.issues[0] ?? null,
          skillId: skill?.id ?? null,
        });
        if (pushError) return failed(run, p, pushError);
        if (body.target === 'cloud') return launchCloud(project, p, run, tmp);
        if (!go) return enqueue(run, p);
        return launchBg(bgArgs(p, body), project, p, run, host);
      };
      // The first alone, since it may start claude's background service; the rest share it and
      // go together. Cloud launches open a terminal tab each, so those stay one at a time.
      const [first, ...rest] = planned;
      const outcomes = [await one(first!)];
      if (body.target === 'cloud') for (const p of rest) outcomes.push(await one(p));
      else outcomes.push(...(await Promise.all(rest.map(one))));
      return { outcomes };
    },
  };
}

/**
 * Agent runs follow their session: when the sessions collector says a linked session ended
 * (stopped or removed), its run is done. Cloud runs have no session to follow (#21 §6).
 */
export function finishEndedRuns(state: Snapshot, sessionId: string, runs: Runs): void {
  for (const run of Object.values(state.runs))
    if (run.kind === 'agent' && run.sessionId === sessionId && run.status === 'running')
      runs.finish(run.id, 'done');
}
