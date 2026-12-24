import type { ComponentType } from 'react';
import type { Run, Session, Skill, Snapshot } from '@signal/shared';
import { JsonPanel } from './JsonPanel';
import { useLaunchStore } from './launch';
import { LaunchForm } from './launch/LaunchForm';
import { launchCommands } from './launch/commands';
import { sessionCommands } from './sessions/commands';
import { SessionActions } from './sessions/SessionActions';
import { skillCommands } from './skills/commands';
import { goCommands } from '../command/goCommands';
import { reviewCommands } from '../command/reviewCommands';
import { skillRunCommands } from './runs/commands';
import { requestCommands } from './request/commands';
import { hideCommands } from './hide/hide';
import { alertCommands, deviceCommands } from './devices/devices';
import { setupCommands } from './setup/setup';
import { HaikuPanel } from './runs/HaikuPanel';
import { SweepPanel } from './runs/sweep/SweepPanel';
import { ProposalPanel } from './runs/proposal/ProposalPanel';

// Where M4 (Actions) plugs into the UI without tickets touching each other's files (#24).
// Each wave-2 ticket changes its own lines here and adds its own files:
//
//   #22 launch form and runner   `LaunchSlot`, a `launchCommands` line in COMMAND_SOURCES
//   #23 attach / stop / remove   `SessionActionsSlot`, a `sessionCommands` line
//   #25 command bar (Ctrl K)     reads `commandsFor()`; its own `goCommands` line (navigation)
//   #26 skill results as panels  entries in SKILL_PANELS, a `skillRunCommands` line
//
// The daemon's half is `apps/signald/src/routes/index.ts` (the M4 route lines) and
// `apps/signald/src/actions/` (`claude.ts`, `runs.ts`). Runs arrive in `state.runs` and
// skills in `state.skills`; nothing here fetches.

// --- Commands: what the command bar (#25) lists -------------------------------------------

/** Where the command bar was opened, which decides what's offered. */
export interface CommandContext {
  state: Snapshot;
  /** The project the user is in, or null on the Field. */
  projectId: string | null;
  /** react-router's navigate, for commands that go somewhere. */
  navigate: (to: string) => void;
}

export type CommandGroup = 'launch' | 'skill' | 'session' | 'go';

export interface Command {
  /** Stable across renders, e.g. `skill:global:sweep`. */
  id: string;
  label: string;
  group: CommandGroup;
  /** One line under the label. */
  hint?: string;
  /** Extra words the bar's search matches. */
  keywords?: string[];
  /** Set when the command is listed but can't act yet; says which ticket brings it. */
  pending?: string;
  run(ctx: CommandContext): void;
}

/** One ticket's verbs, worked out from the state each time the bar opens. */
export type CommandSource = (ctx: CommandContext) => Command[];

export const COMMAND_SOURCES: CommandSource[] = [
  /** #24: one command per docked skill; it opens the launch slot with that skill. */
  skillCommands,
  /** #25: going places (the Field, projects, tabs, issues) and each Issue focus action. */
  goCommands,
  /** #22: send an agent; launch the Issues tab's picks. */
  launchCommands,
  /** #23: Attach, Open in desktop, Stop and Remove for each background session here. */
  sessionCommands,
  /** #26: "run <skill>" for each docked skill with a JSON result, and its last result. */
  skillRunCommands,
  /** #78: "review #N" (PR focus) for each open PR, "open PRs" for each project with any. */
  reviewCommands,
  /** #107: "request work in <project>" and "report a bug in <project>". */
  requestCommands,
  /** #154: "hide <project> from Signal", and "bring back <project>" for each hidden one. */
  hideCommands,
  /** #247: "Pair a phone", on the machine itself. */
  deviceCommands,
  alertCommands,
  /** "Set up Signal": this machine's folders, on the machine itself. */
  setupCommands,
];

/** Every command for this context, in COMMAND_SOURCES order. The bar (#25) ranks them. */
export function commandsFor(ctx: CommandContext, sources = COMMAND_SOURCES): Command[] {
  return sources.flatMap((source) => source(ctx));
}

// --- The launch slot: one place every "go do this" opens (#22) ----------------------------

// The request, its store and `openLaunch()` live in launch.ts, so the files that open the
// form don't import this one (and it can import them).
export { LAUNCH_LIVE, openLaunch, useLaunchStore, type LaunchRequest } from './launch';

/**
 * The launch form, mounted once at the app's root (Shell.tsx) over everything, while a request
 * is open. #22 replaces the placeholder with its form: issues, skill, brief, model, target
 * (worktree, checkout, laptop, cloud: #21's findings), one `claude --bg` per issue through
 * `POST /api/launch`, then `close()` and the Issues selection's `clear()`.
 */
export function LaunchSlot() {
  const request = useLaunchStore((s) => s.request);
  const close = useLaunchStore((s) => s.close);
  if (!request) return null;
  // Keyed by the request, so opening it again starts a fresh form.
  return <LaunchForm key={JSON.stringify(request)} request={request} onClose={close} />;
}

// --- Session actions: the end of each Sessions tab row (#23) ------------------------------

/**
 * The last cell of a row on the Sessions tab (#23): Attach (a terminal on `claude attach
 * <id>`), Open in desktop, Stop and Remove, through `POST /api/sessions/:id/*`. Interactive
 * sessions get "close in the Claude app" instead.
 */
export function SessionActionsSlot(props: { session: Session; projectId: string }) {
  return <SessionActions {...props} />;
}

// --- Skill result panels (#26) -------------------------------------------------------------

/** What a result panel gets: the run, its skill when the registry still has it, the result. */
export interface SkillPanelProps {
  run: Run;
  skill: Skill | null;
  /** `run.result`: the JSON the skill printed, matching its `dashboard.schema`. */
  result: unknown;
}

/** Panels by skill name (`Skill.name`: `sweep`, `engineering:debug`). */
export const SKILL_PANELS: Record<string, ComponentType<SkillPanelProps>> = {
  /** #26's test skill, `.claude/skills/status-haiku` in this repo. */
  'status-haiku': HaikuPanel,
  /** #28: the drive, the strips by kind, RAM per session, and the plan's rows (DESIGN.md §9). */
  sweep: SweepPanel,
  /** #108: review, edit and file a RequestProposal (DESIGN.md §13, The panel). */
  'request-work': ProposalPanel,
};

/** The panel for a skill's result: its own, else the generic JSON view. */
export function skillPanelFor(
  name: string | null | undefined,
  panels = SKILL_PANELS,
): ComponentType<SkillPanelProps> {
  return (name && Object.hasOwn(panels, name) ? panels[name] : undefined) ?? JsonPanel;
}
