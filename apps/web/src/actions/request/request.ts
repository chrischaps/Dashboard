import { create } from 'zustand';
import {
  SKILL_RUN_PATH,
  isRunLive,
  type RequestPaneKind,
  type Run,
  type Skill,
  type SkillInputValue,
  type SkillRunStarted,
} from '@signal/shared';
import { signalFetch } from '../../token';
import type { KeptImage } from '../runs/uploads';

// The Request Work pane's state (#107). What you've written lives here, one draft per project,
// in local storage until a run of it comes back done: closing the pane, or a reload, loses
// nothing (like #81's drafted comments). A draft also remembers the run it started, so reopening
// shows that run, live or finished, rather than starting another (#98). The run itself lives in
// `state.runs`.

// Above the store, which reads them as the module loads (#98's TDZ trap).
const DRAFTS_KEY = 'signal.requestWork.drafts';

export interface RequestDraft {
  text: string;
  kind: RequestPaneKind;
  images: KeptImage[];
  /** The run this draft started; null while it's still being written. */
  runId: string | null;
}

export const EMPTY_DRAFT: RequestDraft = { text: '', kind: 'decide', images: [], runId: null };

export interface RequestOpen {
  projectId: string;
}

interface RequestStore {
  open: RequestOpen | null;
  drafts: Record<string, RequestDraft>;
  /** Why the last POST was refused; the draft stays as it was. */
  error: string | null;
  busy: boolean;
  /**
   * Opens the pane in a project. `kind` presets the kind ("report a bug in …"); `runId` shows
   * that run (the tray, "last result").
   */
  show(projectId: string, preset?: { kind?: RequestPaneKind; runId?: string | null }): void;
  close(): void;
  edit(projectId: string, patch: Partial<RequestDraft>): void;
  /** Starts the skill on the draft. The draft keeps its text until the run comes back done. */
  submit(projectId: string, skill: Skill): Promise<void>;
}

export const useRequestStore = create<RequestStore>()((set, get) => {
  const put = (projectId: string, patch: Partial<RequestDraft>) => {
    const drafts = { ...get().drafts };
    const next = { ...(drafts[projectId] ?? EMPTY_DRAFT), ...patch };
    if (isEmpty(next)) delete drafts[projectId];
    else drafts[projectId] = next;
    set({ drafts });
    saveDrafts(drafts);
  };
  return {
    open: null,
    drafts: loadDrafts(),
    error: null,
    busy: false,
    show: (projectId, preset = {}) => {
      if (preset.kind) put(projectId, { kind: preset.kind });
      if (preset.runId) put(projectId, { runId: preset.runId });
      set({ open: { projectId }, error: null, busy: false });
    },
    close: () => set({ open: null, error: null, busy: false }),
    edit: put,
    submit: async (projectId, skill) => {
      const draft = get().drafts[projectId] ?? EMPTY_DRAFT;
      if (get().busy || !draft.text.trim()) return;
      set({ busy: true, error: null });
      try {
        const res = await signalFetch(SKILL_RUN_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ skillId: skill.id, projectId, inputs: inputsFor(skill, draft) }),
        });
        const body = (await res.json().catch(() => ({}))) as Partial<SkillRunStarted> & {
          error?: string;
        };
        if (!res.ok || !body.run) throw new Error(body.error ?? `signald said ${res.status}`);
        put(projectId, { runId: body.run.id });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        set({ busy: false });
      }
    },
  };
});

/** Opens the pane. The header button, `R`, the command bar and the tray call this. */
export const openRequest = (
  projectId: string,
  preset?: { kind?: RequestPaneKind; runId?: string | null },
): void => useRequestStore.getState().show(projectId, preset);

/**
 * The skill's inputs for a draft: the text, the images' ids, and the kind when it's said and
 * the installed skill takes one (an older copy without `kind` would refuse it).
 */
export function inputsFor(skill: Skill, draft: RequestDraft): Record<string, SkillInputValue> {
  const takes = new Set((skill.dashboard?.inputs ?? []).map((i) => i.name));
  const inputs: Record<string, SkillInputValue> = { request: draft.text };
  if (draft.images.length > 0 && takes.has('images')) inputs.images = draft.images.map((i) => i.id);
  if (draft.kind !== 'decide' && takes.has('kind')) inputs.kind = draft.kind;
  return inputs;
}

/**
 * The run the pane shows for a project: the draft's own, else one of this skill going in this
 * project that something else started (the dock, another tab). Null means write a request.
 */
export function paneRun(
  runs: Record<string, Run>,
  skillId: string | null,
  projectId: string,
  draft: RequestDraft,
): Run | null {
  if (draft.runId && runs[draft.runId]) return runs[draft.runId]!;
  if (!skillId) return null;
  return (
    Object.values(runs)
      .filter((r) => r.kind === 'skill' && r.skillId === skillId && r.projectId === projectId)
      .filter(isRunLive)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null
  );
}

/** This skill's finished runs in this project, newest first: "the last one took 1 m 52 s". */
export function pastRuns(runs: Record<string, Run>, skillId: string, projectId: string): Run[] {
  return Object.values(runs)
    .filter(
      (r) =>
        r.kind === 'skill' &&
        r.skillId === skillId &&
        r.projectId === projectId &&
        r.status === 'done' &&
        r.endedAt,
    )
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}

const isEmpty = (d: RequestDraft) =>
  !d.text && d.images.length === 0 && d.kind === 'decide' && !d.runId;

function loadDrafts(): Record<string, RequestDraft> {
  try {
    const raw = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, RequestDraft> = {};
    for (const [id, d] of Object.entries(raw as Record<string, Partial<RequestDraft>>)) {
      if (!d || typeof d !== 'object') continue;
      out[id] = {
        text: typeof d.text === 'string' ? d.text : '',
        kind: d.kind === 'feature' || d.kind === 'bug' ? d.kind : 'decide',
        images: Array.isArray(d.images)
          ? d.images.filter((i): i is KeptImage => typeof i?.id === 'string')
          : [],
        runId: typeof d.runId === 'string' ? d.runId : null,
      };
    }
    return out;
  } catch {
    // No storage (a private window, tests): drafts last as long as the tab.
    return {};
  }
}

function saveDrafts(drafts: Record<string, RequestDraft>): void {
  try {
    localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // Best effort: full or blocked storage keeps the draft for this tab only.
  }
}
