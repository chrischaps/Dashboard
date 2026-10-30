import { create } from 'zustand';
import {
  PROJECT_HIDDEN_PATH,
  type HideProjectAnswer,
  type HideProjectBody,
  type Project,
} from '@signal/shared';
import { signalFetch } from '../../token';
import type { Command, CommandSource } from '../seams';

// Hiding a project from the UI, and bringing it back (#154). signald writes `hidden` in this
// machine's config.local.json and flips the project in the snapshot, so its pane, Needs you
// rows, PRs and Working rows all go together: every view already leaves hidden projects out.
// What's hidden is still listed, in the Field bar's Hidden list and in the command bar, so a
// mis-click is never a loss; the toast after each change offers to undo it.

/** How long a toast stays when nothing went wrong. An error stays until it's closed. */
const TOAST_MS = 8_000;

export interface HideToast {
  /** Distinct per toast, so a second change restarts the timer. */
  id: number;
  text: string;
  tone: 'signal' | 'attention';
  /** Puts it back as it was; absent on an error and on an undo's own toast. */
  undo?: () => void;
}

interface HideStore {
  toast: HideToast | null;
  /** Projects with a change in flight, so their buttons wait. */
  busy: string[];
  show: (toast: Omit<HideToast, 'id'>) => void;
  dismiss: () => void;
}

let nextId = 1;
let timer: ReturnType<typeof setTimeout> | null = null;

export const useHideStore = create<HideStore>((set) => ({
  toast: null,
  busy: [],
  show: (toast) => {
    if (timer) clearTimeout(timer);
    const id = nextId++;
    set({ toast: { ...toast, id } });
    if (toast.tone !== 'attention')
      timer = setTimeout(() => {
        if (useHideStore.getState().toast?.id === id) set({ toast: null });
      }, TOAST_MS);
  },
  dismiss: () => {
    if (timer) clearTimeout(timer);
    set({ toast: null });
  },
}));

/** Asks signald to hide or bring back one project; its error, or null. */
export async function postHidden(projectId: string, hidden: boolean): Promise<string | null> {
  try {
    const res = await signalFetch(PROJECT_HIDDEN_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, hidden } satisfies HideProjectBody),
    });
    const json = (await res.json().catch(() => ({}))) as Partial<HideProjectAnswer> & {
      error?: string;
    };
    if (!res.ok || json.error) return json.error ?? `signald answered ${res.status}`;
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * Hides a project, or brings it back, and says so in the toast: with an undo after a change,
 * with signald's words when it couldn't (a config.local.json that doesn't validate is left
 * alone, and the toast says what's wrong with it).
 */
export async function setHidden(
  project: Pick<Project, 'id' | 'name'>,
  hidden: boolean,
  { undoable = true } = {},
): Promise<void> {
  const store = useHideStore.getState();
  if (store.busy.includes(project.id)) return;
  useHideStore.setState({ busy: [...store.busy, project.id] });
  const error = await postHidden(project.id, hidden);
  useHideStore.setState((s) => ({ busy: s.busy.filter((id) => id !== project.id) }));
  if (error) {
    store.show({
      tone: 'attention',
      text: `Couldn't ${hidden ? 'hide' : 'bring back'} ${project.name}. ${error}`,
    });
    return;
  }
  store.show({
    tone: 'signal',
    text: hidden ? `${project.name} hidden on this machine` : `${project.name} is back`,
    ...(undoable ? { undo: () => void setHidden(project, !hidden, { undoable: false }) } : {}),
  });
}

/** The projects hidden now, by name. */
export const hiddenProjects = (projects: Record<string, Project>): Project[] =>
  Object.values(projects)
    .filter((p) => p.hidden)
    .sort((a, b) => a.name.localeCompare(b.name));

/**
 * #154's verbs for the command bar: hide each project the UI shows, and bring back each one
 * it doesn't. The second is the one place the bar names a hidden project, since the Hidden
 * list is the only other way back.
 */
export const hideCommands: CommandSource = ({ state }) => {
  const out: Command[] = [];
  for (const p of Object.values(state.projects).sort((a, b) => a.name.localeCompare(b.name))) {
    const keywords = [p.id, ...p.aliases, 'project', 'config.local.json'];
    out.push(
      p.hidden
        ? {
            id: `project:show:${p.id}`,
            label: `Bring back ${p.name}`,
            group: 'go',
            hint: `hidden on this machine · ${p.id}`,
            keywords: ['unhide', 'show', 'restore', 'hidden', ...keywords],
            run: () => void setHidden(p, false),
          }
        : {
            id: `project:hide:${p.id}`,
            label: `Hide ${p.name} from Signal`,
            group: 'go',
            hint: `on this machine · ${p.id}`,
            keywords: ['hide', 'exclude', 'remove', 'mute', ...keywords],
            run: () => void setHidden(p, true),
          },
    );
  }
  return out;
};
