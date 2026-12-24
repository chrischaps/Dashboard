import type { Hono, MiddlewareHandler } from 'hono';
import type { Machine, MergePolicy } from '@signal/shared';
import type { Claude } from '../actions/claude.js';
import type { LauncherDeps } from '../actions/launch.js';
import type { RunProcesses } from '../actions/run-processes.js';
import type { Runs } from '../actions/runs.js';
import type { Config } from '../config.js';
import type { Runner } from '../collectors/claims.js';
import type { IssueDetails } from '../collectors/github/issue.js';
import type { PullDetails } from '../collectors/github/pull.js';
import type { RunResult } from '../run.js';
import type { Store } from '../store/store.js';
import type { VaultQuery } from '../vault/query.js';
import { claimRoutes } from './claims.js';
import { claimsKitRoutes, type KitIO } from './claims-kit.js';
import type { Alerts } from '../remote/alerts.js';
import type { Devices } from '../remote/devices.js';
import { alertRoutes } from './alerts.js';
import { deviceRoutes } from './devices.js';
import { hiddenRoutes } from './hidden.js';
import { issueRoutes } from './issue.js';
import { launchRoutes } from './launch.js';
import { machineRoutes } from './machine.js';
import { githubLagRoutes } from './github-lag.js';
import { prActionRoutes } from './pr-actions.js';
import { presentationRoutes } from './presentations.js';
import { pullRoutes } from './pull.js';
import { requestWorkRoutes, type CarriedSkillDeps } from './request-work.js';
import { sessionRoutes } from './sessions.js';
import { skillRunRoutes } from './skill-runs.js';
import { skillRoutes } from './skills.js';
import { statusLineRoutes } from './statusline.js';
import type { StatusLineDeps } from '../statusline/wire.js';
import { requestRoutes, type FilingDeps } from './requests.js';
import { runRoutes } from './runs.js';
import { sweepRoutes, type SweepDeps } from './sweep.js';
import { threadRoutes } from './threads.js';
import { uploadRoutes } from './uploads.js';
import type { Uploads } from '../uploads/uploads.js';
import { setupRoutes, type SetupDeps } from './setup.js';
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
  /** #247: phones paired with this machine, and its tailnet names. */
  devices: Devices;
  remoteHosts: readonly string[];
  /** #250: what tells a paired phone that something needs it. */
  alerts: Alerts;
  /** #248: which Signal this is, and the other machines'. */
  machine: Machine;
  /** `requireToken(config.token)`, for GETs that read something private. */
  requireToken: MiddlewareHandler;
  /** Issue focus (#17): one issue in full. */
  issues: IssueDetails;
  /** PR focus (#79): one pull request in full, its diff cached by head commit. */
  pulls: PullDetails;
  /** Worktrees (#16): the disk worker, behind POST /api/worktrees/sizes. */
  sizes?: { requestSizes(projectId: string): number };
  /** The Vault index (#18), read-only. Always present; empty until the collector fills it. */
  vault: VaultQuery;
  /** #318: the folder presentations are saved in, or null; read per request, so an edit takes. */
  presentationsDir: () => string | null;
  /**
   * M4's actions (#24's seam): `claude` without a shell (`actions/claude.ts`) and the `run`
   * rows (`actions/runs.ts`). Launch (#22), session control (#23) and skill runs (#26) use
   * these rather than spawning or writing `run` themselves; tests swap `claude` for a fake.
   * `spawn` is for the other programs a launch runs (`git fetch` before an epic's run, #163);
   * unset, the real ones.
   */
  actions: {
    claude: Claude;
    runs: Runs;
    /** #305: the process each skill run started, to end its tree. Unset, none are kept. */
    processes?: RunProcesses;
    spawn?: LauncherDeps['spawn'];
  };
  /** PR actions (#80): `gh` with an argument array. Tests swap it for a recorder. */
  gh: (args: string[], options?: { input?: string }) => Promise<RunResult>;
  /** A project's merge method and branch deletion, from `signal.config.json` (#80). */
  mergePolicy: (projectId: string) => MergePolicy;
  /** Sweep (#29): its executor through `powershell.exe`, and the Vault folder for its note. */
  sweep: SweepDeps;
  /** #104: pictures and long text for skill inputs, under `<home>/uploads`. */
  uploads: Uploads;
  /** #120: a folder per skill run whose skill writes its result to a file, `<home>/runs`. */
  resultsDir: string;
  /** The skills Signal carries (#107, #156): where they are copied from and to. */
  carried: CarriedSkillDeps;
  /** #106: filing's module and pace, when a test wants other than file.mjs at its own pace. */
  filing?: FilingDeps;
  /**
   * Settles once every collector has made its first pass (#132): the launch queue waits for it
   * after a restart, so it counts the sessions live now. Absent in tests that don't need it.
   */
  ready?: Promise<void>;
  /**
   * The registry collector (#154): told to re-read the config after a route writes it, so the
   * change shows without waiting on a file watcher. Absent in the demo and in most tests.
   */
  registry?: { reload(): void };
  /**
   * The GitHub collector (#228): told to read a repo at once after PR focus merges or closes
   * one of its PRs, so the card leaves Review without waiting for the next poll. Absent in the
   * demo and in most tests.
   */
  github?: { refresh(projectId: string, pr?: number): void };
  /** #158: the usage hook in Claude Code's status line, and the files that wiring touches. */
  statusline: StatusLineDeps;
  /**
   * #209: releasing a stale claim. `runner` runs git and gh with argument arrays (the claims
   * collector's `Runner`); tests pass a fake. `now` is the clock a claim's age is read against.
   */
  claims: { runner: Runner; now: () => number };
  /**
   * #225: the claims-kit install's git, bash and gh, each with an argument array, and its clock.
   * Unset: the real ones (`bash` is Git Bash's `bash.exe` on Windows). Tests stub the push or PR.
   */
  claimsKit?: Partial<KitIO>;
  /** Setup's programs and home folder, when a test wants its own. */
  setup?: SetupDeps;
}

export type RouteModule = (api: Hono, deps: RouteDeps) => void;

export const ROUTES: RouteModule[] = [
  /** #247: pair a phone, list and revoke devices. */
  deviceRoutes,
  /** #250: a paired phone turns its alerts on and off, and says what it has dismissed. */
  alertRoutes,
  /** #248: GET /api/machine, which Signal this is and the machines to switch to. */
  machineRoutes,
  /** #275: GET /api/github/lag, how far Signal trails GitHub, per source. */
  githubLagRoutes,
  /** #318: GET /api/presentations/:project/:file, a presentation saved to disk. */
  presentationRoutes,
  /** #17: GET /api/issue/:owner/:repo/:n, one issue's body and comment count. */
  issueRoutes,
  /** #16: POST /api/worktrees/sizes, queue a project's worktree sizes. */
  worktreeRoutes,
  /** #19 fills: GET /api/issue-notes/:owner/:repo/:n, the Vault threads for one issue. */
  threadRoutes,
  /** #20 fills: GET /api/vault/note (one note's body, for the preview) and /api/vault/search. */
  vaultRoutes,
  // --- M4 · Actions ---
  /** #24: GET /api/skills/doc?id=, one skill's SKILL.md for the dock's peek. */
  skillRoutes,
  /** #22 fills: POST /api/launch, agents via `claude --bg`, one run per issue. */
  launchRoutes,
  /** #23 fills: POST /api/sessions/:id/{attach,stop,remove}. */
  sessionRoutes,
  /** #26 fills: POST /api/skills/run, a skill's JSON result into `run.result`. */
  skillRunRoutes,
  /** #104: POST /api/uploads, a picture for a skill's `images` input, checked by its bytes. */
  uploadRoutes,
  /** #308: GET /api/runs/:id/result, a run's whole result, when the snapshot left it behind. */
  runRoutes,
  // --- M7 · Review ---
  /** #79: GET /api/pull/:owner/:repo/:n, one PR's body, checks, diff and conversation. */
  pullRoutes,
  /** #80: POST /api/pull/:owner/:repo/:n/{merge,update,ready,close,comment}. */
  prActionRoutes,
  // --- M5 · Sweep ---
  /** #29: POST /api/sweep/execute, a plan by its hash, re-checked live; the report to the Vault. */
  sweepRoutes,
  // --- M8 · Request Work ---
  /**
   * #107: GET /api/request-work/status (gh sign-in, installable). #156: GET /api/skills/carried
   * and POST /api/skills/carried/:name/install, for request-work, sweep and decision-memo.
   */
  requestWorkRoutes,
  /** #106: POST /api/requests/file, an approved proposal by its hash becomes linked issues. */
  requestRoutes,
  /** #154: POST /api/projects/hidden, hide a project from the UI or bring it back. */
  hiddenRoutes,
  /** GET and POST /api/setup, GET /api/setup/tools: this machine's folders and programs. */
  setupRoutes,
  /** #158: GET /api/statusline, POST /api/statusline/{wire,unwire}, from the empty usage meter. */
  statusLineRoutes,
  /**
   * #216: GET /api/claims-kit?projectId=, a repo's vendored claims kit against Signal's.
   * #225: POST /api/claims-kit/install, the install on a branch, and its PR.
   */
  claimsKitRoutes,
  /** #209: GET /api/claims/check and POST /api/claims/release, one stale claim from the Board. */
  claimRoutes,
];
