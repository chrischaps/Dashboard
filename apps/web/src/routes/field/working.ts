import {
  issueKey,
  joinedAt,
  pausedOf,
  pausedRuns,
  pausingOf,
  type Run,
  type Session,
  type SessionStatus,
  type Slots,
  type Snapshot,
} from '@signal/shared';
import { blockedRuns, waitingText } from './epicRuns';

// The Working pane (#89): every session at work across the projects, in one column beside the
// Field. The sessions collector (#9) already knows all of it; this only arranges it.

/** Shown one row each, in the order they started. */
export const BUSY: readonly SessionStatus[] = ['working', 'waiting'];
/** Folded into one "n idle" line under the rows. Done sessions belong to Landed (#86). */
export const RESTING: readonly SessionStatus[] = ['idle', 'failed'];

/** One session as the pane draws it. */
export interface WorkingRow {
  key: string;
  session: Session;
  /** null for a session in a folder that isn't a registered project. */
  projectId: string | null;
  /** The project's name, or the folder's last segment when there's no project. */
  projectName: string;
  /** The issue it works on, with its title once GitHub has reported it. */
  issue: { n: number; title: string | null } | null;
  /** The session's name, or the start of its id when it has none. */
  name: string;
  /** How long it has been running, in ms; null when `startedAt` doesn't parse. */
  ms: number | null;
  /** Asked to pause while busy (#153): it pauses at its next idle or waiting. */
  pausing: boolean;
}

export interface WorkingView {
  /** Working and waiting, the longest-running first. */
  busy: WorkingRow[];
  /** Idle and failed, in the same order, behind the "n idle" line. */
  resting: WorkingRow[];
  /** How many projects the busy rows span. */
  projects: number;
}

const leaf = (p: string) =>
  p
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || p;

/**
 * The pane's rows from the snapshot. Sessions in hidden projects stay out, as they do
 * everywhere on the Field; sessions outside any project stay in, named by their folder.
 */
export function workingView(state: Snapshot, now = Date.now()): WorkingView {
  const busy: WorkingRow[] = [];
  const resting: WorkingRow[] = [];
  // A paused session (#153) is drawn from its run, under the queue: its row can read working
  // for a poll or two after the stop, and shouldn't show twice.
  const runs = Object.values(state.runs);
  const paused = new Set(runs.flatMap((r) => (pausedOf(r) ? [r.sessionId] : [])));
  const pausing = new Set(runs.flatMap((r) => (pausingOf(r) ? [r.sessionId] : [])));
  for (const session of Object.values(state.sessions)) {
    if (paused.has(session.sessionId)) continue;
    const into = BUSY.includes(session.status)
      ? busy
      : RESTING.includes(session.status)
        ? resting
        : null;
    if (!into) continue;
    const project = session.projectId ? state.projects[session.projectId] : undefined;
    if (project?.hidden) continue;
    const projectId = project ? session.projectId : null;
    const started = Date.parse(session.startedAt);
    into.push({
      key: session.sessionId,
      session,
      projectId,
      projectName: project?.name ?? leaf(session.cwd),
      issue:
        session.issueN === null
          ? null
          : {
              n: session.issueN,
              title:
                (projectId && state.issues[issueKey(projectId, session.issueN)]?.title) || null,
            },
      name: session.name || session.sessionId.slice(0, 8),
      ms: Number.isNaN(started) ? null : Math.max(0, now - started),
      pausing: pausing.has(session.sessionId),
    });
  }
  const order = (a: WorkingRow, b: WorkingRow) =>
    a.session.startedAt.localeCompare(b.session.startedAt) ||
    a.projectName.localeCompare(b.projectName) ||
    a.name.localeCompare(b.name);
  busy.sort(order);
  resting.sort(order);
  return { busy, resting, projects: new Set(busy.map((r) => r.projectName)).size };
}

/** "3 idle", "2 idle · 1 failed": the folded line, saying what's folded. */
export function restingLabel(resting: readonly WorkingRow[]): string {
  const idle = resting.filter((r) => r.session.status === 'idle').length;
  const failed = resting.length - idle;
  return [idle > 0 && `${idle} idle`, failed > 0 && `${failed} failed`].filter(Boolean).join(' · ');
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** `<1m`, `42m`, `3h 05m`, `2d 4h`: how long a session has run, to the minute. */
export function elapsed(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < MIN) return '<1m';
  if (ms < HOUR) return `${Math.floor(ms / MIN)}m`;
  if (ms < DAY)
    return `${Math.floor(ms / HOUR)}h ${String(Math.floor((ms % HOUR) / MIN)).padStart(2, '0')}m`;
  return `${Math.floor(ms / DAY)}d ${Math.floor((ms % DAY) / HOUR)}h`;
}

/**
 * The sessions that arrived or changed status between two snapshots, by id. The pane pulses
 * those rows once, in the color of where they are now.
 */
export function moved(
  before: Readonly<Record<string, Session>>,
  after: Readonly<Record<string, Session>>,
): Set<string> {
  const out = new Set<string>();
  for (const [id, s] of Object.entries(after)) if (before[id]?.status !== s.status) out.add(id);
  return out;
}

/** A launch waiting for a slot (#133), under the working sessions, next to start first. */
export interface QueuedRow {
  key: string;
  runId: string;
  projectId: string | null;
  projectName: string;
  issue: { n: number; title: string | null } | null;
  /** The session it will be, `#133 Show the budget…`. */
  name: string;
  position: number;
  /** How long it has waited, in ms. */
  ms: number;
  /** A paused session waiting to come back (#153), not a new launch. */
  resumes: boolean;
}

/** The queue as the pane lists it. Hidden projects' launches still wait, so they still show. */
export function queuedRows(
  slots: Pick<Slots, 'queue'>,
  state: Pick<Snapshot, 'projects' | 'issues'>,
  now = Date.now(),
): QueuedRow[] {
  return slots.queue.map(({ run, place, position }) => {
    const project = run.projectId ? state.projects[run.projectId] : undefined;
    return {
      key: run.id,
      runId: run.id,
      projectId: project ? run.projectId : null,
      projectName: project?.name ?? run.projectId ?? '—',
      issue:
        run.issueN === null
          ? null
          : {
              n: run.issueN,
              title:
                (run.projectId && state.issues[issueKey(run.projectId, run.issueN)]?.title) || null,
            },
      name: place.name,
      position,
      ms: Math.max(0, now - joinedAt(place)),
      resumes: !!place.resume,
    };
  });
}

/** A session Chris paused to free its slot (#153), as the pane lists it, under the queue. */
export interface PausedRow {
  key: string;
  runId: string;
  projectId: string | null;
  projectName: string;
  issue: { n: number; title: string | null } | null;
  name: string;
  /** How long it has been paused, in ms. */
  ms: number;
  /** Why the last resume didn't take, if it didn't. */
  error: string | null;
}

/** The paused sessions, longest paused first. They hold no slot, so the slot line skips them. */
export function pausedRows(
  state: Pick<Snapshot, 'projects' | 'issues' | 'runs'>,
  now = Date.now(),
): PausedRow[] {
  return pausedRuns(Object.values(state.runs)).map((run: Run) => {
    const pause = pausedOf(run)!;
    const project = run.projectId ? state.projects[run.projectId] : undefined;
    return {
      key: run.id,
      runId: run.id,
      projectId: project ? run.projectId : null,
      projectName: project?.name ?? run.projectId ?? '—',
      issue:
        run.issueN === null
          ? null
          : {
              n: run.issueN,
              title:
                (run.projectId && state.issues[issueKey(run.projectId, run.issueN)]?.title) || null,
            },
      name: pause.name,
      ms: Math.max(0, now - Date.parse(pause.at)),
      error: pause.error ?? null,
    };
  });
}

/** The pane's slot line: "3 / 5 slots", or null with no budget (then nothing says slots). */
export function slotsMeta(slots: Pick<Slots, 'budget' | 'used' | 'queue'>): string | null {
  if (slots.budget === null) return null;
  const waiting = slots.queue.length;
  return `${slots.used} / ${slots.budget} slots${waiting > 0 ? ` · ${waiting} queued` : ''}`;
}

/**
 * An epic run waiting on a merge (#167), under the queue. It takes no slot, so the slot line
 * doesn't count it, and it isn't in the queue's order: a merge releases it into the queue.
 */
export interface BlockedRow {
  key: string;
  runId: string;
  projectId: string;
  projectName: string;
  issue: { n: number; title: string };
  epic: number;
  closeOut: boolean;
  /** "waiting on #164", "paused · #164 failed". */
  note: string;
  paused: boolean;
  /** Held by a dependency cycle (#288): `note` names it. */
  stalled: boolean;
  /** How long it has waited, in ms. */
  ms: number;
}

/** The blocked epic runs as the pane lists them, oldest first. Like the queue, hidden ones show. */
export function blockedRows(
  state: Pick<Snapshot, 'projects' | 'issues' | 'runs'>,
  now = Date.now(),
): BlockedRow[] {
  return blockedRuns(state).map((b) => ({
    key: b.key,
    runId: b.run.id,
    projectId: b.projectId,
    projectName: state.projects[b.projectId]?.name ?? b.projectId,
    issue: { n: b.n, title: b.title },
    epic: b.hold.epic,
    closeOut: !!b.hold.closeOut,
    note: waitingText(b),
    paused: b.paused !== null,
    stalled: b.paused === null && b.stalled !== null,
    ms: Math.max(0, now - Date.parse(b.since)),
  }));
}
