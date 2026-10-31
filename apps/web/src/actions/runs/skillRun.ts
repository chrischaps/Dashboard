import { create } from 'zustand';
import {
  SKILL_RUN_PATH,
  isRequestWork,
  isRunLive,
  type Run,
  type Skill,
  type SkillInputValue,
  type SkillRunRequest,
  type SkillRunStarted,
} from '@signal/shared';
import { useSignal } from '../../store/signal';
import { signalFetch } from '../../token';
import { openRequest } from '../request/request';

// The skill-run overlay's state (#26). A skill with a JSON result doesn't open the launch form:
// it opens this, which asks for its inputs (if it has any), runs it through POST
// /api/skills/run and shows the answer in the skill's panel. The run itself lives in
// `state.runs`; this only remembers which skill is open and which run to show, and which
// finished runs you have looked at (#98), so one that ended while the overlay was shut can wait
// for you as "ready" instead of being run again.

// Above the store, which reads them as the module loads (#98).
const SEEN_KEY = 'signal.skillRuns.seen';
/** Enough to cover `RUN_WINDOW` and then some; the oldest go first. */
const SEEN_KEEP = 300;

export interface SkillRunOpen {
  skillId: string;
  /** The project it was opened in; null on the Field. */
  projectId: string | null;
  /** A run to show straight away (the command bar's "last result"); else the newest. */
  runId?: string | null;
}

interface SkillRunStore {
  open: SkillRunOpen | null;
  /** Why the last POST was refused, shown in the form. */
  error: string | null;
  busy: boolean;
  /** What you have seen: finished runs, and when this browser started keeping count. */
  seen: Seen;
  /**
   * Opens the overlay. With `runId: null` it picks up where the skill stands: the run still
   * going, or the answer you haven't seen; only when there's neither does it start one (#98).
   */
  show(open: SkillRunOpen): void;
  close(): void;
  start(request: SkillRunRequest): Promise<void>;
  markSeen(runId: string): void;
  /** The inputs typed for each skill, kept while the page is open (#195). */
  drafts: Record<string, Record<string, SkillInputValue>>;
  keepDraft(skillId: string, values: Record<string, SkillInputValue>): void;
}

export const useSkillRunStore = create<SkillRunStore>()((set, get) => ({
  open: null,
  error: null,
  busy: false,
  seen: loadSeen(),
  drafts: {},
  keepDraft: (skillId, values) => set((s) => ({ drafts: { ...s.drafts, [skillId]: values } })),
  show: (open) => {
    const runId =
      open.runId ?? resumeRun(useSignal.getState().state.runs, open.skillId, get().seen)?.id;
    set({ open: { ...open, runId: runId ?? null }, error: null, busy: false });
  },
  close: () => set({ open: null, error: null, busy: false }),
  markSeen: (runId) => {
    const { seen } = get();
    if (seen.ids.has(runId)) return;
    const next = { since: seen.since, ids: new Set([...seen.ids, runId]) };
    set({ seen: next });
    saveSeen(next);
  },
  start: async (request) => {
    set({ busy: true, error: null });
    try {
      const res = await signalFetch(SKILL_RUN_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      const body = (await res.json().catch(() => ({}))) as Partial<SkillRunStarted> & {
        error?: string;
      };
      if (!res.ok || !body.run) throw new Error(body.error ?? `signald said ${res.status}`);
      const open = get().open;
      if (open) set({ open: { ...open, runId: body.run.id } });
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      set({ busy: false });
    }
  },
}));

/** Opens the overlay for a skill. The docks and the command bar call this. */
export const openSkillRun = (open: SkillRunOpen): void => {
  // Request Work's runs open in its own pane (#107), which shows the run and its proposal.
  const skill = useSignal.getState().state.skills[open.skillId];
  if (open.projectId && isRequestWork(skill))
    return openRequest(open.projectId, { runId: open.runId });
  useSkillRunStore.getState().show(open);
};

/** True for a skill that runs here, with a panel, rather than as a session. */
export const runsAsPanel = (skill: Skill | null | undefined): boolean =>
  skill?.dashboard?.result === 'json' && !!skill.dashboard.schema;

/**
 * True when a click on the skill opens a further step: the launch form, or this overlay's
 * inputs form. False only for a panel skill with no inputs, which a click runs at once. The
 * dock ends the chip's label in `…` when it's true (#73).
 */
export const skillAsksFirst = (skill: Skill): boolean =>
  !runsAsPanel(skill) || (skill.dashboard?.inputs ?? []).some((i) => !i.hidden);

/** A skill's runs from `state.runs`, newest first. */
export function runsOf(runs: Record<string, Run>, skillId: string): Run[] {
  return Object.values(runs)
    .filter((r) => r.kind === 'skill' && r.skillId === skillId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

/** `12.4 s`, `1 m 05 s`: how long a run took, or has taken so far. */
export function runTime(run: Pick<Run, 'startedAt' | 'endedAt'>, now = Date.now()): string {
  const end = run.endedAt ? Date.parse(run.endedAt) : now;
  const ms = Math.max(0, end - Date.parse(run.startedAt));
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)} m ${String(s % 60).padStart(2, '0')} s`;
}

// --- Runs that go on without you (#98) ----------------------------------------------------

/** Finished runs you've looked at, and since when we've counted (older ones count as seen). */
export interface Seen {
  since: string;
  ids: ReadonlySet<string>;
}

function loadSeen(): Seen {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? 'null') as {
      since?: unknown;
      ids?: unknown;
    } | null;
    if (raw && typeof raw.since === 'string' && Array.isArray(raw.ids))
      return { since: raw.since, ids: new Set(raw.ids.filter((i) => typeof i === 'string')) };
  } catch {
    // No storage (a private window, tests): count from now.
  }
  const seen = { since: new Date().toISOString(), ids: new Set<string>() };
  saveSeen(seen);
  return seen;
}

function saveSeen(seen: Seen): void {
  try {
    const ids = [...seen.ids].slice(-SEEN_KEEP);
    localStorage.setItem(SEEN_KEY, JSON.stringify({ since: seen.since, ids }));
  } catch {
    // Best effort: without it, a reload forgets which answers you've read.
  }
}

/** A finished skill run that ended after we started counting, and that you haven't opened. */
export const isUnseen = (run: Run, seen: Seen): boolean =>
  !isRunLive(run) && !seen.ids.has(run.id) && (run.endedAt ?? run.startedAt) > seen.since;

/**
 * What a click on a skill should show instead of starting it again: its run still going, else
 * the newest answer you haven't seen. Null means start one. Any project's run counts, so the
 * sweep you began in one project is the sweep you find from the Field.
 */
export function resumeRun(runs: Record<string, Run>, skillId: string, seen: Seen): Run | null {
  const mine = runsOf(runs, skillId);
  return mine.find(isRunLive) ?? mine.find((r) => isUnseen(r, seen)) ?? null;
}

export type SkillRunMark = 'running' | 'ready' | 'failed';

/** What the dock chip and the tray say about a skill: running, or an answer waiting. */
export function skillRunMark(
  runs: Record<string, Run>,
  skillId: string,
  seen: Seen,
): { mark: SkillRunMark; run: Run } | null {
  const run = resumeRun(runs, skillId, seen);
  if (!run) return null;
  return { mark: isRunLive(run) ? 'running' : run.status === 'done' ? 'ready' : 'failed', run };
}

/**
 * The tray (#98): one entry per skill that is running or has an answer you haven't seen,
 * running first, then newest.
 */
export function trayOf(runs: Record<string, Run>, seen: Seen): { mark: SkillRunMark; run: Run }[] {
  const skills = new Set(
    Object.values(runs)
      .filter((r) => r.kind === 'skill' && r.skillId)
      .map((r) => r.skillId!),
  );
  return [...skills]
    .map((id) => skillRunMark(runs, id, seen))
    .filter((m): m is { mark: SkillRunMark; run: Run } => m !== null)
    .sort(
      (a, b) =>
        Number(b.mark === 'running') - Number(a.mark === 'running') ||
        b.run.startedAt.localeCompare(a.run.startedAt),
    );
}
