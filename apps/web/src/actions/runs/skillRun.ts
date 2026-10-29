import { create } from 'zustand';
import {
  SKILL_RUN_PATH,
  type Run,
  type Skill,
  type SkillRunRequest,
  type SkillRunStarted,
} from '@signal/shared';
import { signalFetch } from '../../token';

// The skill-run overlay's state (#26). A skill with a JSON result doesn't open the launch form:
// it opens this, which asks for its inputs (if it has any), runs it through POST
// /api/skills/run and shows the answer in the skill's panel. The run itself lives in
// `state.runs`; this only remembers which skill is open and which run to show.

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
  show(open: SkillRunOpen): void;
  close(): void;
  start(request: SkillRunRequest): Promise<void>;
}

export const useSkillRunStore = create<SkillRunStore>()((set, get) => ({
  open: null,
  error: null,
  busy: false,
  show: (open) => set({ open, error: null, busy: false }),
  close: () => set({ open: null, error: null, busy: false }),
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
export const openSkillRun = (open: SkillRunOpen): void => useSkillRunStore.getState().show(open);

/** True for a skill that runs here, with a panel, rather than as a session. */
export const runsAsPanel = (skill: Skill | null | undefined): boolean =>
  skill?.dashboard?.result === 'json' && !!skill.dashboard.schema;

/**
 * True when a click on the skill opens a further step: the launch form, or this overlay's
 * inputs form. False only for a panel skill with no inputs, which a click runs at once. The
 * dock ends the chip's label in `…` when it's true (#73).
 */
export const skillAsksFirst = (skill: Skill): boolean =>
  !runsAsPanel(skill) || (skill.dashboard?.inputs?.length ?? 0) > 0;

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
