import { create } from 'zustand';
import {
  isRunLive,
  runsHere,
  sessionGroups,
  sessionName,
  type Slots,
  type LaunchBody,
  type LaunchMode,
  type LaunchModel,
  type LaunchOutcome,
  type Run,
  type RunTarget,
  type Snapshot,
} from '@signal/shared';

// The launch form's pure half (#22): what it would start, and how far each start has got.

/** What the form remembers between opens, for the life of the page. */
interface LaunchPrefs {
  model: LaunchModel;
  mode: LaunchMode;
  target: RunTarget;
  present: boolean;
  set(change: Partial<Omit<LaunchPrefs, 'set'>>): void;
}

export const useLaunchPrefs = create<LaunchPrefs>()((set) => ({
  model: 'opus',
  mode: 'auto',
  target: 'worktree',
  present: true,
  set: (change) => set(change),
}));

export interface PreviewSession {
  key: string;
  name: string;
  issues: number[];
}

/** The sessions the form would start, named as signald will name them. */
export function previewSessions(
  state: Pick<Snapshot, 'issues'>,
  projectId: string,
  issues: readonly number[],
  perIssue: boolean,
  skillName: string | null,
): PreviewSession[] {
  const titles = new Map<number, string>();
  for (const i of Object.values(state.issues))
    if (i.projectId === projectId) titles.set(i.n, i.title);
  return sessionGroups(issues, perIssue).map((group) => ({
    key: group.join('-') || 'one',
    name: sessionName(group, titles, skillName),
    issues: group,
  }));
}

/** `5`, `#5`, `5, 7 #9` → issue numbers, in order, without repeats. */
export function parseIssueList(text: string): number[] {
  const ns = [...text.matchAll(/\d+/g)].map((m) => Number(m[0])).filter((n) => n > 0);
  return [...new Set(ns)];
}

/** Why the form can't launch yet, or null when it can. */
export function launchBlocker(
  body: Pick<LaunchBody, 'projectId' | 'issues' | 'skillId' | 'brief'>,
): string | null {
  if (!body.projectId) return 'pick a project';
  if (body.issues.length === 0 && !body.skillId && !body.brief.trim())
    return 'pick an issue or a skill, or write a brief';
  return null;
}

/** One launched session's progress, read live from the state. */
export type Stage =
  | { stage: 'refused'; error: string }
  /** Waiting for a slot (#132): nothing spawned yet. `position` 1 starts next, of `of`. */
  | { stage: 'queued'; position: number; of: number }
  /** claude said yes; `claude agents` hasn't listed the session yet. */
  | { stage: 'starting' }
  /** The run knows its session id; the sessions collector hasn't seen it yet. */
  | { stage: 'linked'; sessionId: string }
  /** It's on the Board. `ms` is from pressing Launch. */
  | { stage: 'board'; sessionId: string; ms: number | null }
  /** A cloud session: nothing local to watch, only its link (#21 §6). */
  | { stage: 'cloud'; url: string | null }
  | { stage: 'ended'; status: Run['status'] };

export function stageOf(
  outcome: LaunchOutcome,
  run: Run | undefined,
  state: Pick<Snapshot, 'sessions'>,
  seenAt: Map<string, number>,
  launchedAt: number,
  /** Its place in the queue now (`placeIn`), null once it has left it. */
  place: { position: number; of: number } | null = null,
): Stage {
  if (!outcome.ok) return { stage: 'refused', error: outcome.error ?? 'refused' };
  if (place) return { stage: 'queued', ...place };
  const r = run ?? outcome.run;
  if (r.target === 'cloud') return { stage: 'cloud', url: r.url };
  if (!r.sessionId)
    return isRunLive(r) ? { stage: 'starting' } : { stage: 'ended', status: r.status };
  if (state.sessions[r.sessionId]) {
    const at = seenAt.get(r.sessionId);
    return { stage: 'board', sessionId: r.sessionId, ms: at ? at - launchedAt : null };
  }
  if (!isRunLive(r)) return { stage: 'ended', status: r.status };
  return { stage: 'linked', sessionId: r.sessionId };
}

/**
 * The line beside Launch (#133): "3 of 5 slots used", and whether this launch will wait. Null
 * when there's no budget, so the form says nothing about slots. Cloud and laptop sessions run
 * elsewhere and never take a slot here.
 */
export function slotsLine(
  slots: Pick<Slots, 'budget' | 'used' | 'queue'>,
  target: RunTarget,
  sessions: number,
): string | null {
  if (slots.budget === null) return null;
  const used = `${slots.used} of ${slots.budget} slots used`;
  if (!runsHere(target)) return `${used} · ${target} takes none`;
  const free = Math.max(slots.budget - slots.used, 0);
  const waiting = slots.queue.length;
  // A new launch never jumps the queue: with anything waiting, all of these wait too.
  const queues = waiting > 0 ? sessions : Math.max(sessions - free, 0);
  if (queues === 0) return used;
  const these =
    queues < sessions
      ? `${queues} of ${sessions} will queue`
      : sessions === 1
        ? 'this one will queue'
        : `all ${sessions} will queue`;
  return [used, waiting > 0 && `${waiting} waiting`, these].filter(Boolean).join(' · ');
}

/**
 * What to type when claude refuses a folder it doesn't trust (#21): Signal never gets round
 * trust, so the hint is to open claude there once.
 */
export const trustHint = (error: string): boolean => /not trusted/i.test(error);
