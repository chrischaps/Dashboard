import type {
  CiRun,
  GitState,
  Issue,
  Note,
  Project,
  PullRequest,
  Session,
  StreamEntry,
  Worktree,
} from './model.ts';
import type { Run, Skill } from './actions.ts';
import type { CarriedSkillName } from './carried-skills.ts';
import type { Usage, UsageReading } from './usage.ts';
import type { ServedBuild } from './build.ts';
import type { SourceHealth, Sources } from './sources.ts';
import type { GithubQuota } from './quota.ts';
import type { DiskState } from './cleanup.ts';
import type { SweepProgress } from './sweep.ts';

/**
 * Everything a collector can tell the store (DESIGN.md §10). Each one is applied to SQLite,
 * logged to the `event` table with an id, and sent to every `/events` client as a patch.
 * Add a kind here, then handle it in signald's store and in `reduce()`; the compiler
 * points at every switch that's missing it.
 */
export type SignalEvent =
  | { kind: 'project.upserted'; project: Project }
  | { kind: 'project.removed'; id: string }
  | { kind: 'worktree.upserted'; worktree: Worktree }
  | { kind: 'worktree.removed'; path: string }
  /**
   * `local` (#275): Signal wrote this itself, ahead of GitHub's read (a claim's stub, a close
   * through its own button), so its `updatedAt` is Signal's clock, not GitHub's. The lag meter
   * leaves it out.
   */
  | { kind: 'issue.updated'; issue: Issue; local?: true }
  | { kind: 'claim.taken'; projectId: string; n: number; by: string; at: string }
  | { kind: 'claim.released'; projectId: string; n: number }
  | { kind: 'session.status'; session: Session }
  | { kind: 'session.ended'; sessionId: string }
  | { kind: 'note.added'; note: Note }
  // Git (#6)
  | { kind: 'git.updated'; git: GitState }
  | { kind: 'git.removed'; projectId: string }
  // GitHub (#7): a project's latest CI runs, replacing the ones it had.
  | { kind: 'ci.runs'; projectId: string; runs: CiRun[] }
  // Pull requests (#77). Each of the first four carries the PR, whole, and stores it; the kind
  // says what the Stream should make of it. `pr.updated` is any other change (a new commit, a
  // title, mergeability worked out), which the Stream leaves out. `pr.removed` is a PR closed
  // without merging, or one merged before today.
  | { kind: 'pr.opened'; pr: PullRequest }
  | { kind: 'pr.checks'; pr: PullRequest }
  | { kind: 'pr.merged'; pr: PullRequest }
  | { kind: 'pr.updated'; pr: PullRequest }
  | { kind: 'pr.removed'; projectId: string; n: number }
  // Vault (#18): notes that changed without being new (edited, renamed, re-assigned to a project,
  // gone cloud-only) and notes that are gone, in one batch. A first index of the whole Vault
  // lands as one of these too, so the Stream isn't flooded; `note.added` is for notes that
  // appear while signald is watching.
  | { kind: 'notes.synced'; upserted: Note[]; removed: string[] }
  // Skills (#24): the registry's changes in one batch, like notes.synced (not in the Stream).
  | { kind: 'skills.synced'; upserted: Skill[]; removed: string[] }
  // #316: the installed copy of a skill Signal runs by itself differs from Signal's, and in which
  // files. Said when that list changes (not stored).
  | { kind: 'skill.behind'; name: CarriedSkillName; behind: string[] }
  // Runs (#24's seam, apps/signald/src/actions/runs.ts): a run row, whole, each time it moves.
  | { kind: 'run.updated'; run: Run }
  // Claude usage (#88): a new status-line reading of the session and weekly limits (not in the Stream).
  | { kind: 'usage.reading'; reading: UsageReading }
  // #126: the commit this signald runs, read at start and again against `origin/main` (not stored).
  | { kind: 'build.checked'; build: ServedBuild }
  // #181: GitHub's hourly budget began a new window, paused Signal or changed tone (not in the
  // Stream). The readings in between ride the heartbeat.
  | { kind: 'github.quota'; quota: GithubQuota }
  // #277: the free space on the worktrees' drive moved by a GB, or crossed the low mark (not stored).
  | { kind: 'disk.checked'; disk: DiskState }
  // #31: a collector started or stopped failing (not stored; the clock rides the heartbeat).
  | { kind: 'source.health'; health: SourceHealth };

export type SignalEventKind = SignalEvent['kind'];

/** A logged event: its Stream row plus the event itself. The SSE `id:` is `entry.id`. */
export interface Patch {
  entry: StreamEntry;
  event: SignalEvent;
}

/** The whole picture, as `/events` sends it on connect. `cursor` is the last applied event id. */
export interface Snapshot {
  cursor: number;
  projects: Record<string, Project>;
  worktrees: Record<string, Worktree>;
  issues: Record<string, Issue>;
  sessions: Record<string, Session>;
  notes: Record<string, Note>;
  /** Keyed by project id (#6). */
  git: Record<string, GitState>;
  /** Each project's latest CI runs, newest first, keyed by project id (#7). */
  ci: Record<string, CiRun[]>;
  /** Open PRs and PRs merged since local midnight, keyed by `pullKey` (#77). */
  pulls: Record<string, PullRequest>;
  /** Every skill the registry found, keyed by `Skill.id` (#24). */
  skills: Record<string, Skill>;
  /** Every live run and the newest `RUN_WINDOW` ended ones, keyed by `Run.id` (#24, #290). */
  runs: Record<string, Run>;
  /** The latest Claude usage reading and a week of session peaks (#88). */
  usage: Usage;
  /** The commit this signald runs and how it stands against main (#126); null until read. */
  build: ServedBuild | null;
  /** GitHub's hourly budget and Signal's share of it (#181); null until the first read. */
  github: GithubQuota | null;
  /** The drive the worktrees are on (#277); null until the first read. */
  disk: DiskState | null;
  /** How each collector last fared, and when it last read (#31). */
  sources: Sources;
  /**
   * Each executing sweep's progress, by run id (#303). Held in memory, not in a table: it moves
   * every second or two and is of no use once the run ends. Absent from a signald before #303.
   */
  progress?: Record<string, SweepProgress>;
  /** The most recent Stream rows, newest first. */
  stream: StreamEntry[];
}

/**
 * The named SSE events on `GET /events`. `progress` (#303) carries a `ProgressPatch` and has no
 * id: it isn't in the event log, so a resumed stream gets it from the heartbeat instead.
 */
export type SseEventName = 'snapshot' | 'patch' | 'heartbeat' | 'progress';

export interface Heartbeat {
  at: string;
  cursor: number;
  /** Every source's health (#31), so how old the data is stays current between events. */
  sources?: Sources;
  /** The latest GitHub quota reading (#181), so the meter keeps up between events. */
  github?: GithubQuota | null;
  /** Every running sweep's progress (#303), whole, for a stream that resumed from its backlog. */
  progress?: Record<string, SweepProgress>;
}

/** How many Stream rows a snapshot carries and the UI keeps. */
export const STREAM_WINDOW = 200;
